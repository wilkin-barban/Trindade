import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type Database from 'better-sqlite3';
import jwt from 'jsonwebtoken';
import { buildTestApp, TEST_VAULT_KEY, type TestFixtures } from '../../test-helper.js';
import { getSaoPauloDateString } from '../../utils/date.js';
import { PLANT_WS_URL } from './aero.bridge-security.js';
import { saveAeroVaultSettings } from './aero.settings.service.js';
import { claimLaunchesForDispatch } from '../massas/massas-dispatch.service.js';
import { migrateDispatchUnits } from '../../db/dispatch-units-migration.js';
import { resolveDispatchUnitsFromStoredSnapshots } from './aero.dispatch-units.service.js';

/**
 * Regresión anti-duplicado por timeout/incertidumbre ERP.
 *
 * Caso real: Masas #546 (MASSA ROLO 2KG, 27 cajas = 162 unidades), ticket
 * Scriptable canjeado, timeout sin resultado guardado, el ERP sí grabó el
 * asiento ENT_LAN 36869 y el reintento inmediato creó el duplicado 36871.
 * La fila incierta tiene que quedar bloqueada en el backend —no solo en la
 * UI— hasta que una lectura posterior concilie el asiento o verifique su
 * ausencia en una lectura completa del día/lado correcto.
 */
describe('anti-duplicado por incertidumbre ERP', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>['app'];
  let db: Database.Database;
  let fixtures: TestFixtures;
  const today = getSaoPauloDateString();
  const vaultKey = Buffer.from(TEST_VAULT_KEY, 'base64');
  let headers: Record<string, string>;

  before(async () => {
    const built = await buildTestApp();
    app = built.app;
    db = built.db;
    fixtures = built.fixtures;
    saveAeroVaultSettings(
      db,
      fixtures.admin.id,
      { wsUrl: PLANT_WS_URL, username: 'ADMIN', password: 'erp-password' },
      vaultKey,
    );
    const token = jwt.sign(
      {
        sub: fixtures.admin.id,
        username: fixtures.admin.username,
        role: 'Administrador',
        security_version: 1,
      },
      fixtures.jwtSecret,
    );
    headers = { authorization: `Bearer ${token}` };
  });
  after(async () => {
    await app.close();
    db.close();
  });

  function launch(code: string, boxes: number, explicitId?: number): number {
    const now = new Date().toISOString();
    const row = explicitId
      ? db
          .prepare(
            `INSERT INTO massa_launches (id, launch_date, product_code, boxes, user_id, ent_lan, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
          )
          .run(explicitId, today, code, boxes, fixtures.admin.id, now, now)
      : db
          .prepare(
            `INSERT INTO massa_launches (launch_date, product_code, boxes, user_id, ent_lan, created_at, updated_at)
             VALUES (?, ?, ?, ?, NULL, ?, ?)`,
          )
          .run(today, code, boxes, fixtures.admin.id, now, now);
    return Number(row.lastInsertRowid);
  }

  async function issueTicket(payload: Record<string, unknown>) {
    return app.inject({
      method: 'POST',
      url: '/api/integration/aero/bridge-tickets',
      headers,
      payload,
    });
  }

  async function redeem(ticket: string) {
    return app.inject({
      method: 'POST',
      url: '/api/integration/aero/bridge-tickets/redeem',
      headers: { 'x-trindade-ticket': ticket },
    });
  }

  async function storeResult(ticket: string, data: unknown) {
    return app.inject({
      method: 'POST',
      url: '/api/integration/aero/bridge-tickets/result',
      headers: { 'x-trindade-ticket': ticket },
      payload: { data },
    });
  }

  function expireMassasClaim(launchId: number) {
    db.prepare(
      "UPDATE massa_launch_dispatches SET expires_at = '2000-01-01T00:00:00.000Z' WHERE launch_id = ?",
    ).run(launchId);
  }

  function unitStatus(attemptId: string, unitIndex = 0): string | undefined {
    return db
      .prepare('SELECT status FROM aero_dispatch_units WHERE attempt_id = ? AND unit_index = ?')
      .pluck()
      .get(attemptId, unitIndex) as string | undefined;
  }

  /** Verificar = lectura movimentos del lado correcto, canjeada y guardada. */
  async function verifyRead(side: 'E' | 'S', seats: unknown[]) {
    const issued = await issueTicket({ action: 'movimentos', date: today, sides: [side] });
    assert.equal(issued.statusCode, 201, issued.body);
    const { ticket } = issued.json() as { ticket: string };
    assert.equal((await redeem(ticket)).statusCode, 200);
    const stored = await storeResult(ticket, { success: true, data: seats });
    assert.equal(stored.statusCode, 200, stored.body);
    return stored.json() as { snapshotId: number | null };
  }

  it('caso #546: canjeado sin resultado bloquea el reintento y la lectura con asiento concilia sin reenviar', async () => {
    const launchId = launch('1047', 27, 546);
    const issued = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
    assert.equal(issued.statusCode, 201, issued.body);
    const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };
    assert.equal((await redeem(ticket)).statusCode, 200);
    // Timeout: el resultado nunca se guarda. El ERP sí grabó ENT_LAN 36869.
    assert.equal(unitStatus(attemptId), 'uncertain');

    expireMassasClaim(launchId);
    const retry = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
    assert.equal(retry.statusCode, 409, retry.body);
    assert.equal(retry.json().code, 'AERO_BRIDGE_UNCERTAIN');

    // Android tampoco puede reclamarla: el backend es la autoridad.
    const androidClaim = await app.inject({
      method: 'POST',
      url: '/api/integration/aero/dispatch-claims',
      headers,
      payload: { launchGroups: [[launchId]] },
    });
    assert.equal(androidClaim.statusCode, 409, androidClaim.body);
    assert.equal(androidClaim.json().code, 'AERO_BRIDGE_UNCERTAIN');

    // El DTO nombra el estado para que la UI ofrezca Verificar, no reenviar.
    const day = await app.inject({ method: 'GET', url: `/api/massas-launch?date=${today}`, headers });
    assert.equal(day.statusCode, 200, day.body);
    const dto = (day.json().launches as Array<{ id: number; erp_dispatch_state: string | null }>).find(
      (row) => row.id === launchId,
    );
    assert.equal(dto?.erp_dispatch_state, 'uncertain');

    // Verificar: la lectura posterior trae el asiento coincidente.
    await verifyRead('E', [
      {
        ENT_LAN: 36869,
        PRO_COD: '001047',
        PRO_DES: 'MASSA ROLO 2KG',
        PRO_QTD: 162,
        ENT_DTA: today,
        ENT_USU: fixtures.admin.username.toUpperCase(),
        ENTSAI: 'E',
      },
    ]);
    assert.equal(unitStatus(attemptId), 'reconciled');
    const resolvedEntLan = db
      .prepare('SELECT resolved_ent_lan FROM aero_dispatch_units WHERE attempt_id = ?')
      .pluck()
      .get(attemptId);
    assert.equal(resolvedEntLan, 36869);

    // Conciliada: ningún reenvío, con código de ya-en-ERP y no de incertidumbre.
    const afterReconcile = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
    assert.equal(afterReconcile.statusCode, 409, afterReconcile.body);
    assert.equal(afterReconcile.json().code, 'AERO_BRIDGE_ALREADY_SENT');
  });

  it('lectura completa posterior sin asiento permite el reintento seguro; sin lectura sigue bloqueado', async () => {
    const launchId = launch('5000', 4);
    const issued = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
    const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };
    assert.equal((await redeem(ticket)).statusCode, 200);
    expireMassasClaim(launchId);

    const blocked = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
    assert.equal(blocked.statusCode, 409);
    assert.equal(blocked.json().code, 'AERO_BRIDGE_UNCERTAIN');

    // Una lectura del lado equivocado no prueba nada de esta fila.
    await verifyRead('S', []);
    assert.equal(unitStatus(attemptId), 'uncertain');
    const stillBlocked = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
    assert.equal(stillBlocked.statusCode, 409);
    assert.equal(stillBlocked.json().code, 'AERO_BRIDGE_UNCERTAIN');

    // Lectura completa del día/lado correcto sin el asiento: reintento seguro.
    await verifyRead('E', []);
    assert.equal(unitStatus(attemptId), 'verified_absent');
    const retry = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
    assert.equal(retry.statusCode, 201, retry.body);
  });

  it('un descartado que podría ser el asiento de la fila no prueba la ausencia (revisión 25)', async () => {
    const launchId = launch('22', 2);
    const issued = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
    const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };
    assert.equal((await redeem(ticket)).statusCode, 200);
    expireMassasClaim(launchId);

    // El descartado coincide con la unidad en producto, cantidad y
    // operador: solo le falta la descripción (el patrón PRO_DES vacío).
    // Podría ser el asiento grabado de esta fila: la ausencia no se prueba.
    const unit = db
      .prepare('SELECT product_code, quantity, operator_names FROM aero_dispatch_units WHERE attempt_id = ?')
      .get(attemptId) as { product_code: string; quantity: number; operator_names: string };
    const operator = (JSON.parse(unit.operator_names) as string[])[0];
    await verifyRead('E', [
      {
        ENT_LAN: 39999,
        PRO_COD: unit.product_code,
        PRO_DES: '',
        PRO_QTD: unit.quantity,
        ENT_DTA: today,
        ENT_USU: operator,
        ENTSAI: 'E',
      },
    ]);
    assert.equal(unitStatus(attemptId), 'uncertain');
    const blocked = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
    assert.equal(blocked.statusCode, 409);
    assert.equal(blocked.json().code, 'AERO_BRIDGE_UNCERTAIN');

    // Y el descartado quedó registrado con su identidad y motivo.
    const skip = db
      .prepare(
        `SELECT side, reason, ent_lan, product_code, quantity, operator_name
           FROM aero_movement_skipped_seats ORDER BY id DESC LIMIT 1`,
      )
      .get() as {
      side: string;
      reason: string;
      ent_lan: number;
      product_code: string;
      quantity: number;
      operator_name: string;
    };
    assert.equal(skip.side, 'E');
    assert.equal(skip.reason, 'missing_product_desc');
    assert.equal(skip.ent_lan, 39999);
    assert.equal(skip.product_code, unit.product_code);
    assert.equal(skip.quantity, unit.quantity);
    assert.equal(skip.operator_name, operator?.toUpperCase());
  });

  it('escenario 21/12/2026: el descartado de otro producto y operador no bloquea la ausencia de #615/#616', async () => {
    // Dos filas inciertas por timeout del host, como las unidades 93/94.
    const attemptIds: string[] = [];
    for (const code of ['84', '91']) {
      const launchId = launch(code, 10);
      const issued = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
      const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };
      assert.equal((await redeem(ticket)).statusCode, 200);
      expireMassasClaim(launchId);
      assert.equal(unitStatus(attemptId), 'uncertain');
      attemptIds.push(attemptId);
    }

    // La lectura de verificación descarta un solo asiento: otro producto,
    // otra cantidad y otra operadora (JOSIANE, PRO_DES vacío, como el de
    // aquel día). No puede ser el asiento de ninguna de las dos filas.
    await verifyRead('E', [
      {
        ENT_LAN: 36813,
        PRO_COD: '000039',
        PRO_DES: '',
        PRO_QTD: 528,
        ENT_DTA: today,
        ENT_USU: 'JOSIANE',
        ENTSAI: 'E',
      },
    ]);
    for (const attemptId of attemptIds) {
      assert.equal(unitStatus(attemptId), 'verified_absent');
    }
  });

  it('un descartado sin producto ni cantidad legibles bloquea todo su lado (revisión 25)', async () => {
    const launchId = launch('5000', 3);
    const issued = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
    const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };
    assert.equal((await redeem(ticket)).statusCode, 200);
    expireMassasClaim(launchId);

    // Producto vacío y cantidad no numérica: no se puede excluir que sea
    // el asiento de la fila, aunque el operador declarado sea otro.
    await verifyRead('E', [
      {
        ENT_LAN: 39998,
        PRO_COD: '',
        PRO_DES: 'MASSA ROLO 2KG',
        PRO_QTD: 'n/a',
        ENT_DTA: today,
        ENT_USU: 'JOSIANE',
        ENTSAI: 'E',
      },
    ]);
    assert.equal(unitStatus(attemptId), 'uncertain');
    const blocked = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
    assert.equal(blocked.statusCode, 409);
    assert.equal(blocked.json().code, 'AERO_BRIDGE_UNCERTAIN');
    const skip = db
      .prepare(
        'SELECT reason, product_code, quantity FROM aero_movement_skipped_seats ORDER BY id DESC LIMIT 1',
      )
      .get() as { reason: string; product_code: string | null; quantity: number | null };
    assert.equal(skip.reason, 'invalid_quantity');
    assert.equal(skip.product_code, null);
    assert.equal(skip.quantity, null);
  });

  it('lote parcial: solo la fila incierta bloquea; la fallida cierta reintenta y la confirmada no se reenvía', async () => {
    const confirmed = launch('1047', 1);
    const uncertain = launch('5000', 1);
    const failed = launch('22', 1);
    const issued = await issueTicket({
      action: 'entrada_lote',
      launchGroups: [[confirmed], [uncertain], [failed]],
    });
    assert.equal(issued.statusCode, 201, issued.body);
    const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };
    assert.equal((await redeem(ticket)).statusCode, 200);
    const stored = await storeResult(ticket, {
      launch: [
        { success: true, message: 'Gravado' },
        { success: false, code: 'erp_timeout', uncertain: true, message: 'timeout' },
        { success: false, message: 'Produto sem saldo' },
      ],
      read: { success: false, code: 'erp_timeout', message: 'timeout' },
    });
    assert.equal(stored.statusCode, 200, stored.body);
    assert.equal(unitStatus(attemptId, 0), 'confirmed');
    assert.equal(unitStatus(attemptId, 1), 'uncertain');
    assert.equal(unitStatus(attemptId, 2), 'failed');

    for (const id of [confirmed, uncertain, failed]) expireMassasClaim(id);

    const failedRetry = await issueTicket({ action: 'entrada', launchGroups: [[failed]] });
    assert.equal(failedRetry.statusCode, 201, failedRetry.body);

    const uncertainRetry = await issueTicket({ action: 'entrada', launchGroups: [[uncertain]] });
    assert.equal(uncertainRetry.statusCode, 409);
    assert.equal(uncertainRetry.json().code, 'AERO_BRIDGE_UNCERTAIN');

    const confirmedRetry = await issueTicket({ action: 'entrada', launchGroups: [[confirmed]] });
    assert.equal(confirmedRetry.statusCode, 409);
    assert.equal(confirmedRetry.json().code, 'AERO_BRIDGE_ALREADY_SENT');
  });

  it('Android Masas: claim sin desenlace bloquea tras vencer; liberar un rechazo cierto lo resuelve', async () => {
    const launchId = launch('1047', 3);
    const claim = await app.inject({
      method: 'POST',
      url: '/api/integration/aero/dispatch-claims',
      headers,
      payload: { launchGroups: [[launchId]] },
    });
    assert.equal(claim.statusCode, 201, claim.body);
    const { attemptId } = claim.json() as { attemptId: string };
    assert.equal(unitStatus(attemptId), 'uncertain');

    expireMassasClaim(launchId);
    const retry = await app.inject({
      method: 'POST',
      url: '/api/integration/aero/dispatch-claims',
      headers,
      payload: { launchGroups: [[launchId]] },
    });
    assert.equal(retry.statusCode, 409, retry.body);
    assert.equal(retry.json().code, 'AERO_BRIDGE_UNCERTAIN');

    const release = await app.inject({
      method: 'POST',
      url: '/api/integration/aero/dispatch-claims/release',
      headers,
      payload: { launchIds: [launchId], attemptId },
    });
    assert.equal(release.statusCode, 200, release.body);
    assert.equal(unitStatus(attemptId), 'failed');

    const afterRelease = await app.inject({
      method: 'POST',
      url: '/api/integration/aero/dispatch-claims',
      headers,
      payload: { launchGroups: [[launchId]] },
    });
    assert.equal(afterRelease.statusCode, 201, afterRelease.body);
  });

  function salidaMovement(itemCount: number): { movementId: number; itemIds: number[] } {
    const now = new Date().toISOString();
    const movementId = Number(
      db
        .prepare('INSERT INTO salida_movements (movement_date, user_id, created_at) VALUES (?, ?, ?)')
        .run(today, fixtures.admin.id, now).lastInsertRowid,
    );
    const codes = ['1356', '1357', '1358'];
    const itemIds = Array.from({ length: itemCount }, (_, index) =>
      Number(
        db
          .prepare(
            `INSERT INTO salida_movement_items (movement_id, product_code, product_name, block, quantity, position)
             VALUES (?, ?, ?, 'embalagens', ?, ?)`,
          )
          .run(movementId, codes[index], `ITEM ${index}`, 10 + index, index).lastInsertRowid,
      ),
    );
    return { movementId, itemIds };
  }

  it('Salida: claim Android incierto bloquea el mismo item y verificar ausente lo libera', async () => {
    const { movementId, itemIds } = salidaMovement(2);
    const claim = await app.inject({
      method: 'POST',
      url: `/api/salida/${movementId}/dispatch-claim`,
      headers,
      payload: { itemIds },
    });
    assert.equal(claim.statusCode, 200, claim.body);
    const { attemptId } = claim.json() as { attemptId: string };
    assert.equal(unitStatus(attemptId, 0), 'uncertain');
    assert.equal(unitStatus(attemptId, 1), 'uncertain');

    db.prepare(
      "UPDATE salida_movement_dispatches SET expires_at = '2000-01-01T00:00:00.000Z' WHERE movement_id = ?",
    ).run(movementId);
    const retry = await app.inject({
      method: 'POST',
      url: `/api/salida/${movementId}/dispatch-claim`,
      headers,
      payload: { itemIds },
    });
    assert.equal(retry.statusCode, 409, retry.body);
    assert.equal(retry.json().code, 'SALIDA_ERP_UNCERTAIN');

    const list = await app.inject({ method: 'GET', url: `/api/salida?date=${today}`, headers });
    assert.equal(list.statusCode, 200, list.body);
    const dto = (
      list.json().movements as Array<{
        id: number;
        erp_uncertain_item_ids: number[];
        erp_verified_absent_item_ids: number[];
      }>
    ).find((row) => row.id === movementId);
    assert.deepEqual(dto?.erp_uncertain_item_ids, itemIds);

    await verifyRead('S', []);
    assert.equal(unitStatus(attemptId, 0), 'verified_absent');
    const afterVerify = await app.inject({
      method: 'POST',
      url: `/api/salida/${movementId}/dispatch-claim`,
      headers,
      payload: { itemIds },
    });
    assert.equal(afterVerify.statusCode, 200, afterVerify.body);
  });

  it('Salida parcial con desenlace por item: el fallido cierto reintenta sin esperar al confirmado', async () => {
    const { movementId, itemIds } = salidaMovement(2);
    const claim = await app.inject({
      method: 'POST',
      url: `/api/salida/${movementId}/dispatch-claim`,
      headers,
      payload: { itemIds },
    });
    assert.equal(claim.statusCode, 200, claim.body);
    const { attemptId } = claim.json() as { attemptId: string };

    const verdict = await app.inject({
      method: 'POST',
      url: `/api/salida/${movementId}/erp-result`,
      headers,
      payload: {
        status: 'partial',
        message: null,
        attemptId,
        sentItemIds: [itemIds[0]],
        failedItemIds: [itemIds[1]],
        uncertainItemIds: [],
      },
    });
    assert.equal(verdict.statusCode, 200, verdict.body);
    assert.equal(unitStatus(attemptId, 0), 'confirmed');
    assert.equal(unitStatus(attemptId, 1), 'failed');

    db.prepare(
      "UPDATE salida_movement_dispatches SET expires_at = '2000-01-01T00:00:00.000Z' WHERE movement_id = ?",
    ).run(movementId);
    const failedRetry = await app.inject({
      method: 'POST',
      url: `/api/salida/${movementId}/dispatch-claim`,
      headers,
      payload: { itemIds: [itemIds[1]] },
    });
    assert.equal(failedRetry.statusCode, 200, failedRetry.body);
  });


  it('caso Salida #66: deadlock incierto verificado ausente libera el claim y relanza sin esperar el TTL', async () => {
    const now = new Date().toISOString();
    const movementId = Number(
      db
        .prepare(
          'INSERT INTO salida_movements (id, movement_date, user_id, created_at) VALUES (66, ?, ?, ?)',
        )
        .run(today, fixtures.admin.id, now).lastInsertRowid,
    );
    const itemId = Number(
      db
        .prepare(
          `INSERT INTO salida_movement_items (movement_id, product_code, product_name, block, quantity, position)
           VALUES (?, '1673', 'GORDURA VEGETAL', 'materia-prima', 6, 0)`,
        )
        .run(movementId).lastInsertRowid,
    );

    const issued = await issueTicket({ action: 'saida', movementId, itemIds: [itemId] });
    assert.equal(issued.statusCode, 201, issued.body);
    const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };
    assert.equal((await redeem(ticket)).statusCode, 200);

    // El host respondió HTTP 404 con deadlock SQLSTATE -913: incierto hasta
    // que la auto-lectura S posterior (sin el asiento) pruebe que no grabó.
    const stored = await storeResult(ticket, {
      launch: [
        {
          success: false,
          code: 'erp_http_error',
          uncertain: true,
          httpStatus: 404,
          message: 'deadlock update conflicts with concurrent update SQLSTATE -913',
        },
      ],
      read: { success: true, data: [] },
    });
    assert.equal(stored.statusCode, 200, stored.body);
    assert.equal(unitStatus(attemptId), 'verified_absent');

    // Claim liberado en el acto (vencido, no borrado): el veredicto failed de
    // ese attempt todavía se registra y el relanzamiento no espera 10 min.
    const claim = db
      .prepare('SELECT expires_at FROM salida_movement_dispatches WHERE movement_id = ?')
      .get(movementId) as { expires_at: string };
    assert.ok(claim.expires_at <= new Date().toISOString(), claim.expires_at);

    const verdict = await app.inject({
      method: 'POST',
      url: `/api/salida/${movementId}/erp-result`,
      headers,
      payload: {
        status: 'failed',
        message: 'deadlock SQLSTATE -913',
        attemptId,
        uncertainItemIds: [itemId],
      },
    });
    assert.equal(verdict.statusCode, 200, verdict.body);
    // El veredicto incierto tardío no degrada lo verificado ausente.
    assert.equal(unitStatus(attemptId), 'verified_absent');

    const relaunch = await issueTicket({ action: 'saida', movementId, itemIds: [itemId] });
    assert.equal(relaunch.statusCode, 201, relaunch.body);
  });

  it('Salida incierta sin lectura posterior sigue bloqueada con 409 incierto, no en-vuelo', async () => {
    const { movementId, itemIds } = salidaMovement(1);
    const issued = await issueTicket({ action: 'saida', movementId, itemIds });
    assert.equal(issued.statusCode, 201, issued.body);
    const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };
    assert.equal((await redeem(ticket)).statusCode, 200);
    const stored = await storeResult(ticket, {
      launch: [
        {
          success: false,
          code: 'erp_http_error',
          uncertain: true,
          httpStatus: 404,
          message: 'deadlock SQLSTATE -913',
        },
      ],
      read: { success: false, code: 'erp_timeout', message: 'timeout' },
    });
    assert.equal(stored.statusCode, 200, stored.body);
    assert.equal(unitStatus(attemptId), 'uncertain');

    const relaunch = await issueTicket({ action: 'saida', movementId, itemIds });
    assert.equal(relaunch.statusCode, 409, relaunch.body);
    assert.equal(relaunch.json().code, 'AERO_BRIDGE_UNCERTAIN');
  });


  it('caso #66: verificar E+S con descartados solo en E prueba la ausencia en S y permite enviar', async () => {
    const { movementId, itemIds } = salidaMovement(1);
    const issued = await issueTicket({ action: 'saida', movementId, itemIds });
    assert.equal(issued.statusCode, 201, issued.body);
    const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };
    assert.equal((await redeem(ticket)).statusCode, 200);
    const stored = await storeResult(ticket, {
      launch: [{ success: false, code: 'erp_http_error', uncertain: true, message: 'deadlock SQLSTATE -913' }],
      read: { success: false, code: 'erp_timeout', message: 'timeout' },
    });
    assert.equal(stored.statusCode, 200, stored.body);
    assert.equal(unitStatus(attemptId), 'uncertain');

    // La verificación vieja leía E+S: cinco ilegibles de entrada no pueden
    // bloquear la prueba de ausencia de la salida, que vino completa.
    const verify = await issueTicket({ action: 'movimentos', date: today, sides: ['E', 'S'] });
    assert.equal(verify.statusCode, 201, verify.body);
    const verifyTicket = (verify.json() as { ticket: string }).ticket;
    assert.equal((await redeem(verifyTicket)).statusCode, 200);
    const discardedEntry = (entLan: number) => ({
      ENT_LAN: entLan,
      PRO_COD: '000039',
      PRO_DES: '',
      PRO_QTD: 528,
      ENT_DTA: today,
      ENT_USU: 'JOSIANE',
      ENTSAI: 'E',
    });
    const verified = await storeResult(verifyTicket, [
      { success: true, data: [36813, 36814, 36815, 36816, 36817].map(discardedEntry) },
      { success: true, data: [] },
    ]);
    assert.equal(verified.statusCode, 200, verified.body);
    assert.equal(unitStatus(attemptId), 'verified_absent');

    const list = await app.inject({ method: 'GET', url: `/api/salida?date=${today}`, headers });
    const dto = (
      list.json().movements as Array<{
        id: number;
        erp_uncertain_item_ids: number[];
        erp_verified_absent_item_ids: number[];
      }>
    ).find((row) => row.id === movementId);
    assert.deepEqual(dto?.erp_uncertain_item_ids, []);
    assert.deepEqual(dto?.erp_verified_absent_item_ids, itemIds);

    const relaunch = await issueTicket({ action: 'saida', movementId, itemIds });
    assert.equal(relaunch.statusCode, 201, relaunch.body);
  });

  it('caso #66 backfill: snapshot S completo ya guardado resuelve la unidad incierta sin reenviar', async () => {
    const { movementId, itemIds } = salidaMovement(1);
    const issued = await issueTicket({ action: 'saida', movementId, itemIds });
    const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };
    assert.equal((await redeem(ticket)).statusCode, 200);
    const stored = await storeResult(ticket, {
      launch: [{ success: false, code: 'erp_http_error', uncertain: true, message: 'deadlock SQLSTATE -913' }],
      read: { success: false, code: 'erp_timeout', message: 'timeout' },
    });
    assert.equal(stored.statusCode, 200, stored.body);
    assert.equal(unitStatus(attemptId), 'uncertain');

    const now = new Date().toISOString();
    const insertSnapshot = (
      attempt: string,
      sides: string[],
      skipped: number,
    ) => {
      db.prepare(
        `INSERT INTO aero_movement_read_attempts
           (attempt_id, user_id, movement_date, sides, expires_at, used_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(attempt, fixtures.admin.id, today, JSON.stringify(sides), now, now, now);
      db.prepare(
        `INSERT INTO aero_movement_snapshots
           (source_kind, attempt_id, user_id, movement_date, sides, saved_count, skipped_count, created_at)
         VALUES ('android_read_attempt', ?, ?, ?, ?, 0, ?, ?)`,
      ).run(attempt, fixtures.admin.id, today, JSON.stringify(sides), skipped, now);
    };

    // La verificación E+S incompleta de las 10:26 no prueba nada.
    insertSnapshot('stored-verify-es-incomplete', ['E', 'S'], 5);
    let list = await app.inject({ method: 'GET', url: `/api/salida?date=${today}`, headers });
    let dto = (
      list.json().movements as Array<{
        id: number;
        erp_uncertain_item_ids: number[];
        erp_verified_absent_item_ids: number[];
      }>
    ).find((row) => row.id === movementId);
    assert.deepEqual(dto?.erp_uncertain_item_ids, itemIds);
    assert.equal(unitStatus(attemptId), 'uncertain');

    // Las lecturas S completas posteriores al intento sí prueban ausencia,
    // aunque la unidad haya nacido después en el backfill.
    insertSnapshot('stored-verify-s-complete', ['S'], 0);
    list = await app.inject({ method: 'GET', url: `/api/salida?date=${today}`, headers });
    dto = (
      list.json().movements as Array<{
        id: number;
        erp_uncertain_item_ids: number[];
        erp_verified_absent_item_ids: number[];
      }>
    ).find((row) => row.id === movementId);
    assert.deepEqual(dto?.erp_uncertain_item_ids, []);
    assert.deepEqual(dto?.erp_verified_absent_item_ids, itemIds);
    assert.equal(unitStatus(attemptId), 'verified_absent');

    const relaunch = await issueTicket({ action: 'saida', movementId, itemIds });
    assert.equal(relaunch.statusCode, 201, relaunch.body);
  });

  it('snapshots guardados (revisión 25): la identidad del descartado decide por unidad; sin identidad bloquea como antes', async () => {
    // Dos unidades inciertas del mismo día/lado, nacidas antes que los
    // snapshots que se insertan abajo (el caso del backfill, vía almacenada).
    const attemptIds: string[] = [];
    const units: Array<{ product_code: string; quantity: number; operator_names: string }> = [];
    for (const code of ['84', '91']) {
      const launchId = launch(code, 7);
      const issued = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
      const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };
      assert.equal((await redeem(ticket)).statusCode, 200);
      expireMassasClaim(launchId);
      assert.equal(unitStatus(attemptId), 'uncertain');
      attemptIds.push(attemptId);
      units.push(
        db
          .prepare('SELECT product_code, quantity, operator_names FROM aero_dispatch_units WHERE attempt_id = ?')
          .get(attemptId) as { product_code: string; quantity: number; operator_names: string },
      );
    }
    const unitA = units[0]!;

    const insertStoredSnapshot = (attempt: string, skippedCount: number): number => {
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO aero_movement_read_attempts
           (attempt_id, user_id, movement_date, sides, expires_at, used_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(attempt, fixtures.admin.id, today, JSON.stringify(['E']), now, now, now);
      return Number(
        db
          .prepare(
            `INSERT INTO aero_movement_snapshots
               (source_kind, attempt_id, user_id, movement_date, sides, saved_count, skipped_count, created_at)
             VALUES ('android_read_attempt', ?, ?, ?, ?, 0, ?, ?)`,
          )
          .run(attempt, fixtures.admin.id, today, JSON.stringify(['E']), skippedCount, now)
          .lastInsertRowid,
      );
    };

    // Snapshot con un descartado que coincide con la unidad A (producto,
    // cantidad y operador; solo falta la descripción): bloquea a A y no a B.
    const withIdentity = insertStoredSnapshot('stored-25-with-identity', 1);
    db.prepare(
      `INSERT INTO aero_movement_skipped_seats
         (snapshot_id, side, reason, ent_lan, product_code, product_desc, quantity,
          entry_date, operator_name, movement_type, created_at)
       VALUES (?, 'E', 'missing_product_desc', 39997, ?, NULL, ?, ?, ?, 'E', ?)`,
    ).run(
      withIdentity,
      unitA.product_code,
      unitA.quantity,
      today,
      (JSON.parse(unitA.operator_names) as string[])[0]?.toUpperCase(),
      new Date().toISOString(),
    );
    resolveDispatchUnitsFromStoredSnapshots(db, {});
    assert.equal(unitStatus(attemptIds[0]!), 'uncertain');
    assert.equal(unitStatus(attemptIds[1]!), 'verified_absent');

    // Snapshot con descartados contados pero sin identidad (legado,
    // anterior a la revisión 25): sigue bloqueando como antes.
    insertStoredSnapshot('stored-25-legacy-no-identity', 1);
    resolveDispatchUnitsFromStoredSnapshots(db, {});
    assert.equal(unitStatus(attemptIds[0]!), 'uncertain');

    // Un snapshot completo posterior sí prueba la ausencia de A.
    insertStoredSnapshot('stored-25-clean', 0);
    resolveDispatchUnitsFromStoredSnapshots(db, {});
    assert.equal(unitStatus(attemptIds[0]!), 'verified_absent');
  });

  it('backfill 22→23: ticket canjeado sin resultado y claim huérfano nacen inciertos y bloquean', () => {
    const now = new Date().toISOString();
    const ticketLaunch = launch('1047', 27);
    db.prepare(
      `INSERT INTO aero_bridge_tickets
         (token_hash, user_id, action, endpoint, body, bodies, callback_url, expires_at, used_at,
          created_at, attempt_id, movement_date, movement_sides, launch_groups)
       VALUES (?, ?, 'entrada', 'entradasitem', ?, NULL, ?, ?, ?, ?, 'backfill-546', ?, '["E"]', ?)`,
    ).run(
      'backfill-hash-546',
      fixtures.admin.id,
      JSON.stringify({
        PRO_COD: '001047',
        PRO_DES: 'MASSA ROLO 2KG',
        PRO_QTD: 16200,
        ENT_USU: fixtures.admin.username.toUpperCase(),
      }),
      'https://trindademasas.duckdns.org/massas-history',
      now,
      now,
      now,
      today,
      JSON.stringify([[ticketLaunch]]),
    );

    const claimLaunch = launch('5000', 2);
    db.prepare(
      `INSERT INTO massa_launch_dispatches (launch_id, user_id, claimed_at, expires_at, attempt_id)
       VALUES (?, ?, ?, ?, 'backfill-claim')`,
    ).run(claimLaunch, fixtures.admin.id, now, now);

    migrateDispatchUnits(db);
    assert.equal(db.pragma('user_version', { simple: true }), 23);
    assert.equal(unitStatus('backfill-546'), 'uncertain');
    assert.equal(unitStatus('backfill-claim'), 'uncertain');

    const retry = claimLaunchesForDispatch(db, [ticketLaunch], fixtures.admin.id, {
      attemptId: 'backfill-retry',
    });
    assert.deepEqual(retry.refused, [{ launchId: ticketLaunch, reason: 'uncertain' }]);
  });

  it('fallida cierta de Masas: la lectura completa posterior sin asiento persiste verified_absent', async () => {
    const launchId = launch('1045', 2);
    const issued = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
    assert.equal(issued.statusCode, 201, issued.body);
    const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };
    assert.equal((await redeem(ticket)).statusCode, 200);
    // El ERP rechaza con certeza (senha recusada): desenlace failed.
    const stored = await storeResult(ticket, {
      launch: [{ success: false, message: 'Senha recusada pelo ERP' }],
      read: { success: false, code: 'erp_timeout', message: 'timeout' },
    });
    assert.equal(stored.statusCode, 200, stored.body);
    assert.equal(unitStatus(attemptId), 'failed');

    // Sin lectura posterior la prueba no existe en el servidor: sigue
    // failed y el DTO de Masas no nombra ningún estado bloqueante.
    const dayBefore = await app.inject({
      method: 'GET',
      url: `/api/massas-launch?date=${today}`,
      headers,
    });
    assert.equal(dayBefore.statusCode, 200, dayBefore.body);
    const dtoBefore = (
      dayBefore.json().launches as Array<{ id: number; erp_dispatch_state: string | null }>
    ).find((row) => row.id === launchId);
    assert.equal(dtoBefore?.erp_dispatch_state, null);

    // Verificar: lectura completa del día/lado correcto, sin el asiento.
    const { snapshotId } = await verifyRead('E', []);
    assert.equal(unitStatus(attemptId), 'verified_absent');
    const row = db
      .prepare(
        'SELECT resolved_snapshot_id, resolved_ent_lan FROM aero_dispatch_units WHERE attempt_id = ?',
      )
      .get(attemptId) as { resolved_snapshot_id: number | null; resolved_ent_lan: number | null };
    assert.equal(row.resolved_snapshot_id, snapshotId);
    assert.equal(row.resolved_ent_lan, null);

    // El contrato del DTO no cambia: verified_absent no es bloqueante y
    // erp_dispatch_state solo nombra bloqueantes.
    const day = await app.inject({ method: 'GET', url: `/api/massas-launch?date=${today}`, headers });
    const dto = (day.json().launches as Array<{ id: number; erp_dispatch_state: string | null }>).find(
      (row) => row.id === launchId,
    );
    assert.equal(dto?.erp_dispatch_state, null);
  });

  it('fallida cierta de Masas: si la lectura posterior trae el asiento, concilia y bloquea del todo', async () => {
    const launchId = launch('1192', 1);
    const issued = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
    assert.equal(issued.statusCode, 201, issued.body);
    const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };
    assert.equal((await redeem(ticket)).statusCode, 200);
    const stored = await storeResult(ticket, {
      launch: [{ success: false, message: 'Senha recusada pelo ERP' }],
      read: { success: false, code: 'erp_timeout', message: 'timeout' },
    });
    assert.equal(stored.statusCode, 200, stored.body);
    assert.equal(unitStatus(attemptId), 'failed');

    const unit = db
      .prepare('SELECT product_code, quantity, operator_names FROM aero_dispatch_units WHERE attempt_id = ?')
      .get(attemptId) as { product_code: string; quantity: number; operator_names: string };
    const operator = (JSON.parse(unit.operator_names) as string[])[0];
    await verifyRead('E', [
      {
        ENT_LAN: 37123,
        PRO_COD: unit.product_code,
        PRO_DES: 'ITEM DO ENVIO FALHADO',
        PRO_QTD: unit.quantity,
        ENT_DTA: today,
        ENT_USU: operator,
        ENTSAI: 'E',
      },
    ]);
    assert.equal(unitStatus(attemptId), 'reconciled');
    const resolvedEntLan = db
      .prepare('SELECT resolved_ent_lan FROM aero_dispatch_units WHERE attempt_id = ?')
      .pluck()
      .get(attemptId);
    assert.equal(resolvedEntLan, 37123);

    // Conciliada: bloqueada del todo, con código de ya-en-ERP.
    expireMassasClaim(launchId);
    const retry = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
    assert.equal(retry.statusCode, 409, retry.body);
    assert.equal(retry.json().code, 'AERO_BRIDGE_ALREADY_SENT');
  });

  it('fallida cierta de Masas: un descartado que podría ser su asiento no prueba la ausencia; la lectura limpia sí', async () => {
    const launchId = launch('1616', 2);
    const issued = await issueTicket({ action: 'entrada', launchGroups: [[launchId]] });
    assert.equal(issued.statusCode, 201, issued.body);
    const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };
    assert.equal((await redeem(ticket)).statusCode, 200);
    const stored = await storeResult(ticket, {
      launch: [{ success: false, message: 'Senha recusada pelo ERP' }],
      read: { success: false, code: 'erp_timeout', message: 'timeout' },
    });
    assert.equal(stored.statusCode, 200, stored.body);
    assert.equal(unitStatus(attemptId), 'failed');

    // El descartado coincide con la unidad en producto, cantidad y
    // operador (solo falta la descripción): la lectura es incompleta
    // para esta fila y la ausencia no se declara (revisión 25).
    const unit = db
      .prepare('SELECT product_code, quantity, operator_names FROM aero_dispatch_units WHERE attempt_id = ?')
      .get(attemptId) as { product_code: string; quantity: number; operator_names: string };
    const operator = (JSON.parse(unit.operator_names) as string[])[0];
    await verifyRead('E', [
      {
        ENT_LAN: 39996,
        PRO_COD: unit.product_code,
        PRO_DES: '',
        PRO_QTD: unit.quantity,
        ENT_DTA: today,
        ENT_USU: operator,
        ENTSAI: 'E',
      },
    ]);
    assert.equal(unitStatus(attemptId), 'failed');

    // Una lectura limpia posterior sí prueba la ausencia y la persiste.
    await verifyRead('E', []);
    assert.equal(unitStatus(attemptId), 'verified_absent');
  });

  it('Salida: item fallido verificado ausente queda persistido y el DTO lo nombra al reabrir', async () => {
    const { movementId, itemIds } = salidaMovement(1);
    const claim = await app.inject({
      method: 'POST',
      url: `/api/salida/${movementId}/dispatch-claim`,
      headers,
      payload: { itemIds },
    });
    assert.equal(claim.statusCode, 200, claim.body);
    const { attemptId } = claim.json() as { attemptId: string };

    // El ERP rechaza el envío (senha errada): desenlace por item failed,
    // el escenario del PR #31 que solo se resolvía en sesión.
    const verdict = await app.inject({
      method: 'POST',
      url: `/api/salida/${movementId}/erp-result`,
      headers,
      payload: {
        status: 'failed',
        message: 'Senha recusada pelo ERP',
        attemptId,
        sentItemIds: [],
        failedItemIds: itemIds,
        uncertainItemIds: [],
      },
    });
    assert.equal(verdict.statusCode, 200, verdict.body);
    assert.equal(unitStatus(attemptId, 0), 'failed');

    // Al reabrir (DTO fresco del servidor) el item no consta verificado:
    // la prueba todavía no existe en el servidor.
    const listBefore = await app.inject({ method: 'GET', url: `/api/salida?date=${today}`, headers });
    assert.equal(listBefore.statusCode, 200, listBefore.body);
    const dtoBefore = (
      listBefore.json().movements as Array<{ id: number; erp_verified_absent_item_ids: number[] }>
    ).find((row) => row.id === movementId);
    assert.deepEqual(dtoBefore?.erp_verified_absent_item_ids, []);

    // Verificar con lectura completa S sin coincidencia: persiste.
    await verifyRead('S', []);
    assert.equal(unitStatus(attemptId, 0), 'verified_absent');

    const list = await app.inject({ method: 'GET', url: `/api/salida?date=${today}`, headers });
    const dto = (
      list.json().movements as Array<{ id: number; erp_verified_absent_item_ids: number[] }>
    ).find((row) => row.id === movementId);
    assert.deepEqual(dto?.erp_verified_absent_item_ids, itemIds);
  });

  it('fallida de Salida: un snapshot guardado completo posterior al fallo prueba la ausencia; uno incompleto no', async () => {
    const { movementId, itemIds } = salidaMovement(1);
    const claim = await app.inject({
      method: 'POST',
      url: `/api/salida/${movementId}/dispatch-claim`,
      headers,
      payload: { itemIds },
    });
    assert.equal(claim.statusCode, 200, claim.body);
    const { attemptId } = claim.json() as { attemptId: string };
    const verdict = await app.inject({
      method: 'POST',
      url: `/api/salida/${movementId}/erp-result`,
      headers,
      payload: {
        status: 'failed',
        message: 'Senha recusada pelo ERP',
        attemptId,
        sentItemIds: [],
        failedItemIds: itemIds,
        uncertainItemIds: [],
      },
    });
    assert.equal(verdict.statusCode, 200, verdict.body);
    assert.equal(unitStatus(attemptId, 0), 'failed');

    const now = new Date().toISOString();
    const insertSnapshot = (attempt: string, skipped: number) => {
      db.prepare(
        `INSERT INTO aero_movement_read_attempts
           (attempt_id, user_id, movement_date, sides, expires_at, used_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(attempt, fixtures.admin.id, today, JSON.stringify(['S']), now, now, now);
      db.prepare(
        `INSERT INTO aero_movement_snapshots
           (source_kind, attempt_id, user_id, movement_date, sides, saved_count, skipped_count, created_at)
         VALUES ('android_read_attempt', ?, ?, ?, ?, 0, ?, ?)`,
      ).run(attempt, fixtures.admin.id, today, JSON.stringify(['S']), skipped, now);
    };

    // Snapshot posterior al fallo pero incompleto (descartados contados
    // sin identidad): no prueba nada, la unidad sigue failed.
    insertSnapshot('stored-failed-incomplete', 5);
    let list = await app.inject({ method: 'GET', url: `/api/salida?date=${today}`, headers });
    let dto = (
      list.json().movements as Array<{ id: number; erp_verified_absent_item_ids: number[] }>
    ).find((row) => row.id === movementId);
    assert.deepEqual(dto?.erp_verified_absent_item_ids, []);
    assert.equal(unitStatus(attemptId, 0), 'failed');

    // Snapshot completo posterior al fallo: la ausencia queda persistida
    // y el DTO la sirve sin re-verificar (vía almacenada).
    insertSnapshot('stored-failed-complete', 0);
    list = await app.inject({ method: 'GET', url: `/api/salida?date=${today}`, headers });
    dto = (
      list.json().movements as Array<{ id: number; erp_verified_absent_item_ids: number[] }>
    ).find((row) => row.id === movementId);
    assert.deepEqual(dto?.erp_verified_absent_item_ids, itemIds);
    assert.equal(unitStatus(attemptId, 0), 'verified_absent');
  });
});
