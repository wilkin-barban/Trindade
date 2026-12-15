import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type Database from 'better-sqlite3';
import { buildTestApp, TEST_VAULT_KEY, type TestFixtures } from '../../test-helper.js';
import { saveAeroVaultSettings } from './aero.settings.service.js';
import {
  issueBridgeTicket,
  newAeroAttemptId,
  redeemBridgeTicket,
  resolveBridgeCallbackUrl,
  storeBridgeTicketResult,
  readLastBridgeTicketResult,
} from './aero.tickets.service.js';
import { aeroVaultSettingsRow } from './aero.settings.service.js';
import type { AeroBridgeActionName } from './aero.vault.schema.js';
import type { AeroMovementSide } from './aero.payloads.service.js';

describe('aero bridge tickets service', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>['app'];
  let db: Database.Database;
  let fixtures: TestFixtures;
  const vaultKey = Buffer.from(TEST_VAULT_KEY, 'base64');

  before(async () => {
    const built = await buildTestApp();
    app = built.app;
    db = built.db;
    fixtures = built.fixtures;

    saveAeroVaultSettings(
      db,
      fixtures.admin.id,
      { wsUrl: 'http://192.168.25.250:1453/api', username: 'ADMIN', password: 'erp-password' },
      vaultKey,
    );
    saveAeroVaultSettings(
      db,
      fixtures.worker.id,
      { wsUrl: 'http://192.168.25.250:1453/api', username: 'WORKER', password: 'worker-password' },
      vaultKey,
    );
  });

  after(async () => {
    await app.close();
    db.close();
  });

  beforeEach(() => {
    db.prepare('DELETE FROM aero_bridge_tickets').run();
    db.prepare('DELETE FROM aero_movement_snapshots').run();
  });

  function issue(args: {
    userId: number;
    action: AeroBridgeActionName;
    payloads: Record<string, unknown>[];
    callbackPath?: string;
    movementDate?: string | null;
    movementSides?: AeroMovementSide[];
  }) {
    const attemptId = newAeroAttemptId();
    const publicAppUrl = 'http://localhost:3000';
    return issueBridgeTicket(db, {
      userId: args.userId,
      action: args.action,
      payloadBodies: args.payloads.map((payload) => JSON.stringify(payload)),
      callbackUrl: resolveBridgeCallbackUrl(args.action, args.callbackPath ?? '/massas-launch', publicAppUrl, attemptId)!,
      publicAppUrl,
      attemptId,
      vaultVersion: aeroVaultSettingsRow(db, args.userId)!.vault_version,
      movementDate: args.movementDate ?? (
        typeof args.payloads[0]?.ENT_DTA === 'string' ? args.payloads[0].ENT_DTA :
        typeof args.payloads[0]?.PED_DTA === 'string' ? args.payloads[0].PED_DTA :
        typeof args.payloads[0]?.DTINI === 'string' ? args.payloads[0].DTINI : null
      ),
      movementSides: args.movementSides ?? (args.action === 'saida' ? ['S'] : args.action === 'test' ? [] : ['E']),
    });
  }

  it('redeem envelope carries absolute resultUrl and attemptId', () => {
    const issued = issue({
      userId: fixtures.admin.id,
      action: 'test',
      payloads: [{}],
      callbackPath: '/massas-launch',
    });

    const redeemed = redeemBridgeTicket(db, issued.ticket, vaultKey);
    assert.equal(redeemed.ok, true);
    if (!redeemed.ok) return;
    assert.equal(redeemed.envelope.resultUrl, 'http://localhost:3000/api/integration/aero/bridge-tickets/result');
    assert.equal(redeemed.envelope.attemptId, issued.attemptId);
    assert.equal(redeemed.envelope.steps, undefined);
  });

  it('redeem envelope carries steps for entrada with step 1 launch and step 2 day read (S1)', () => {
    const payload = { PRO_COD: '000001', ENT_DTA: '2026-11-18', PRO_QTD: 3000 };
    const issued = issue({
      userId: fixtures.admin.id,
      action: 'entrada',
      payloads: [payload],
      callbackPath: '/massas-history',
    });

    const redeemed = redeemBridgeTicket(db, issued.ticket, vaultKey);
    assert.equal(redeemed.ok, true);
    if (!redeemed.ok) return;

    // Legacy fields intact
    assert.equal(redeemed.envelope.url, 'http://192.168.25.250:1453/api/entradasitem');
    assert.equal(redeemed.envelope.method, 'POST');
    assert.equal(redeemed.envelope.body, JSON.stringify(payload));
    assert.equal(redeemed.envelope.bodies, undefined);
    assert.equal(redeemed.envelope.callback, `http://localhost:3000/massas-history?aero_attempt=${issued.attemptId}&aero_action=entrada&aero_data=`);
    assert.equal(redeemed.envelope.resultUrl, 'http://localhost:3000/api/integration/aero/bridge-tickets/result');
    assert.equal(redeemed.envelope.attemptId, issued.attemptId);

    // Multi-step array
    assert.ok(Array.isArray(redeemed.envelope.steps));
    assert.equal(redeemed.envelope.steps.length, 2);

    const [step1, step2] = redeemed.envelope.steps;
    assert.equal(step1.url, 'http://192.168.25.250:1453/api/entradasitem');
    assert.equal(step1.method, 'POST');
    assert.deepEqual(step1.headers, redeemed.envelope.headers);
    assert.equal(step1.body, JSON.stringify(payload));
    assert.equal(step1.bodies, undefined);

    assert.equal(step2.url, 'http://192.168.25.250:1453/api/movimentoitem?_method=PATCH');
    assert.equal(step2.method, 'POST');
    assert.deepEqual(step2.headers, redeemed.envelope.headers);
    assert.deepEqual(JSON.parse(step2.body), {
      CODFOR: null,
      NOMUSU: null,
      CODPRO: null,
      DTINI: '2026-11-18',
      DTFIM: '2026-11-18',
      ENTSAI: 'E',
      _method: 'PATCH',
    });
  });

  it('redeem envelope carries steps for entrada_lote with bodies on step 1 and day read on step 2 (S1)', () => {
    const payloads = [
      { PRO_COD: '000001', ENT_DTA: '2026-11-18', PRO_QTD: 1000 },
      { PRO_COD: '000002', ENT_DTA: '2026-11-18', PRO_QTD: 2000 },
    ];
    const issued = issue({
      userId: fixtures.admin.id,
      action: 'entrada_lote',
      payloads,
      callbackPath: '/massas-history',
    });

    const redeemed = redeemBridgeTicket(db, issued.ticket, vaultKey);
    assert.equal(redeemed.ok, true);
    if (!redeemed.ok) return;

    // Legacy fields intact
    assert.equal(redeemed.envelope.url, 'http://192.168.25.250:1453/api/entradasitem');
    assert.equal(redeemed.envelope.body, JSON.stringify(payloads[0]));
    assert.deepEqual(redeemed.envelope.bodies, payloads.map((p) => JSON.stringify(p)));

    // Multi-step array
    assert.ok(Array.isArray(redeemed.envelope.steps));
    assert.equal(redeemed.envelope.steps.length, 2);

    const [step1, step2] = redeemed.envelope.steps;
    assert.equal(step1.url, 'http://192.168.25.250:1453/api/entradasitem');
    assert.equal(step1.body, JSON.stringify(payloads[0]));
    assert.deepEqual(step1.bodies, payloads.map((p) => JSON.stringify(p)));

    assert.equal(step2.url, 'http://192.168.25.250:1453/api/movimentoitem?_method=PATCH');
    assert.deepEqual(JSON.parse(step2.body), {
      CODFOR: null,
      NOMUSU: null,
      CODPRO: null,
      DTINI: '2026-11-18',
      DTFIM: '2026-11-18',
      ENTSAI: 'E',
      _method: 'PATCH',
    });
  });

  it('redeem envelope carries steps for a single-payload saida: saidasitem write, then the day read on the S side', () => {
    // La salida lleva la fecha en `PED_DTA`, no en `ENT_DTA`: la lectura del día tiene que derivarla de
    // ahí y pedir el lado `S`, o conciliaría contra las entradas de otro día.
    const payload = {
      PRO_COD: '001474',
      PRO_QTD: 2000,
      PED_DTA: '2026-11-13',
      PED_USU: 'WILKIN',
      PED_SER: 'APL',
      PED_DTANOT: '2026-11-13',
      PED_OBS: 'Saida de insumos via Trindade',
    };
    const issued = issue({
      userId: fixtures.admin.id,
      action: 'saida',
      payloads: [payload],
      callbackPath: '/salida-history',
    });

    const redeemed = redeemBridgeTicket(db, issued.ticket, vaultKey);
    assert.equal(redeemed.ok, true);
    if (!redeemed.ok) return;

    // Legacy fields intact for a bridge script that ignores `steps`.
    assert.equal(redeemed.envelope.url, 'http://192.168.25.250:1453/api/saidasitem');
    assert.equal(redeemed.envelope.method, 'POST');
    assert.equal(redeemed.envelope.body, JSON.stringify(payload));
    assert.equal(redeemed.envelope.bodies, undefined);
    assert.equal(redeemed.envelope.callback, `http://localhost:3000/salida-history?aero_attempt=${issued.attemptId}&aero_action=saida&aero_data=`);
    assert.equal(redeemed.envelope.resultUrl, 'http://localhost:3000/api/integration/aero/bridge-tickets/result');
    assert.equal(redeemed.envelope.attemptId, issued.attemptId);

    assert.ok(Array.isArray(redeemed.envelope.steps));
    assert.equal(redeemed.envelope.steps.length, 2);

    const [step1, step2] = redeemed.envelope.steps;
    assert.equal(step1.url, 'http://192.168.25.250:1453/api/saidasitem');
    assert.equal(step1.method, 'POST');
    assert.deepEqual(step1.headers, redeemed.envelope.headers);
    assert.equal(step1.body, JSON.stringify(payload));
    assert.equal(step1.bodies, undefined);

    assert.equal(step2.url, 'http://192.168.25.250:1453/api/movimentoitem?_method=PATCH');
    assert.equal(step2.method, 'POST');
    assert.deepEqual(step2.headers, redeemed.envelope.headers);
    assert.equal(step2.bodies, undefined);
    assert.deepEqual(JSON.parse(step2.body), {
      CODFOR: null,
      NOMUSU: null,
      CODPRO: null,
      DTINI: '2026-11-13',
      DTFIM: '2026-11-13',
      ENTSAI: 'S',
      _method: 'PATCH',
    });
  });

  it('redeem envelope carries steps for a multi-payload saida with bodies on step 1 and the S day read on step 2', () => {
    const payloads = [
      { PRO_COD: '001474', PRO_QTD: 2000, PED_DTA: '2026-11-13', PED_SER: 'APL' },
      { PRO_COD: '001475', PRO_QTD: 500, PED_DTA: '2026-11-13', PED_SER: 'APL' },
      { PRO_COD: '001476', PRO_QTD: 100, PED_DTA: '2026-11-13', PED_SER: 'APL' },
    ];
    const issued = issue({
      userId: fixtures.admin.id,
      action: 'saida',
      payloads,
      callbackPath: '/salida-history',
    });

    const redeemed = redeemBridgeTicket(db, issued.ticket, vaultKey);
    assert.equal(redeemed.ok, true);
    if (!redeemed.ok) return;

    // Legacy fields intact: a bridge script that ignores `steps` still writes every body.
    assert.equal(redeemed.envelope.url, 'http://192.168.25.250:1453/api/saidasitem');
    assert.equal(redeemed.envelope.body, JSON.stringify(payloads[0]));
    assert.deepEqual(redeemed.envelope.bodies, payloads.map((p) => JSON.stringify(p)));

    assert.ok(Array.isArray(redeemed.envelope.steps));
    assert.equal(redeemed.envelope.steps.length, 2);

    const [step1, step2] = redeemed.envelope.steps;
    assert.equal(step1.url, 'http://192.168.25.250:1453/api/saidasitem');
    assert.equal(step1.method, 'POST');
    assert.deepEqual(step1.headers, redeemed.envelope.headers);
    assert.equal(step1.body, JSON.stringify(payloads[0]));
    assert.deepEqual(step1.bodies, payloads.map((p) => JSON.stringify(p)));

    assert.equal(step2.url, 'http://192.168.25.250:1453/api/movimentoitem?_method=PATCH');
    assert.equal(step2.method, 'POST');
    assert.deepEqual(step2.headers, redeemed.envelope.headers);
    assert.deepEqual(JSON.parse(step2.body), {
      CODFOR: null,
      NOMUSU: null,
      CODPRO: null,
      DTINI: '2026-11-13',
      DTFIM: '2026-11-13',
      ENTSAI: 'S',
      _method: 'PATCH',
    });
  });

  it('redeem envelope omits steps for movimentos', () => {
    const movIssued = issue({
      userId: fixtures.admin.id,
      action: 'movimentos',
      payloads: [{ ENTSAI: 'E' }],
      callbackPath: '/massas-history',
    });
    const movRedeemed = redeemBridgeTicket(db, movIssued.ticket, vaultKey);
    assert.equal(movRedeemed.ok, true);
    if (movRedeemed.ok) {
      assert.equal(movRedeemed.envelope.steps, undefined);
    }
  });

  it('carries a two-sided movimentos trip as bodies, keeping the legacy entries body', () => {
    // El Relatório pide el día entero en un viaje: entradas y salidas, dos peticiones que Aero32 entiende.
    // Ninguna lleva `ENTSAI` nulo -- con ese filtro abierto el ERP arma una consulta vacía y falla.
    const payloads = [
      { _method: 'PATCH', CODFOR: null, NOMUSU: null, CODPRO: null, DTINI: '2026-11-18', DTFIM: '2026-11-18', ENTSAI: 'E' },
      { _method: 'PATCH', CODFOR: null, NOMUSU: null, CODPRO: null, DTINI: '2026-11-18', DTFIM: '2026-11-18', ENTSAI: 'S' },
    ];
    const issued = issue({
      userId: fixtures.admin.id,
      action: 'movimentos',
      payloads,
      callbackPath: '/reports',
    });

    const redeemed = redeemBridgeTicket(db, issued.ticket, vaultKey);
    assert.equal(redeemed.ok, true);
    if (!redeemed.ok) return;

    assert.equal(redeemed.envelope.url, 'http://192.168.25.250:1453/api/movimentoitem?_method=PATCH');
    // El guion viejo ignora `bodies` y ejecuta el `body` legacy: completa las entradas y no rompe.
    assert.equal(redeemed.envelope.body, JSON.stringify(payloads[0]));
    assert.deepEqual(redeemed.envelope.bodies, payloads.map((payload) => JSON.stringify(payload)));
    for (const body of redeemed.envelope.bodies ?? []) {
      const parsed = JSON.parse(body) as { ENTSAI: string | null };
      assert.ok(parsed.ENTSAI === 'E' || parsed.ENTSAI === 'S', 'ningún cuerpo puede pedir los dos lados');
    }
    // `movimentos` no arma `steps`: el guion recorre los cuerpos del sobre simple.
    assert.equal(redeemed.envelope.steps, undefined);
  });

  it('stores a result for an already consumed ticket', () => {
    const issued = issue({
      userId: fixtures.admin.id,
      action: 'entrada',
      payloads: [{ PRO_COD: '000001' }],
      callbackPath: '/massas-launch',
    });

    const redeemed = redeemBridgeTicket(db, issued.ticket, vaultKey);
    assert.equal(redeemed.ok, true);

    const stored = storeBridgeTicketResult(db, issued.ticket, { status: 'OK', id: 123 });
    assert.deepEqual(stored, { ok: true, attemptId: issued.attemptId, snapshotId: null });

    const row = db
      .prepare('SELECT result, result_at FROM aero_bridge_tickets WHERE token_hash = ?')
      .get((db.prepare('SELECT token_hash FROM aero_bridge_tickets').get() as { token_hash: string }).token_hash) as {
      result: string;
      result_at: string;
    };
    assert.deepEqual(JSON.parse(row.result), { status: 'OK', id: 123 });
    assert.ok(row.result_at, 'result_at must be populated');
  });

  it('result is immutable for every action; identical retry is idempotent', () => {
    const issued = issue({
      userId: fixtures.admin.id,
      action: 'movimentos',
      payloads: [{ ENTSAI: 'E' }],
      callbackPath: '/massas-launch',
    });
    // Before redemption no result is accepted.
    assert.deepEqual(storeBridgeTicketResult(db, issued.ticket, { attempt: 0 }), {
      ok: false, code: 'AERO_TICKET_RESULT_NOT_REDEEMED',
    });
    redeemBridgeTicket(db, issued.ticket, vaultKey);
    assert.equal(storeBridgeTicketResult(db, issued.ticket, { attempt: 1 }).ok, true);
    assert.equal(storeBridgeTicketResult(db, issued.ticket, { attempt: 1 }).ok, true);
    assert.deepEqual(storeBridgeTicketResult(db, issued.ticket, { attempt: 2 }), {
      ok: false, code: 'AERO_TICKET_RESULT_CONFLICT',
    });
    const read = readLastBridgeTicketResult(db, fixtures.admin.id, 'movimentos', issued.attemptId);
    assert.deepEqual(read, { ok: true, data: { attempt: 1 }, attemptId: issued.attemptId, action: 'movimentos' });
  });

  it('storeBridgeTicketResult returns not found for an unknown token', () => {
    const stored = storeBridgeTicketResult(db, 'nonexistent-token', { test: true });
    assert.deepEqual(stored, { ok: false, code: 'AERO_TICKET_NOT_FOUND' });
  });

  it('readLastBridgeTicketResult returns only the caller result inside the 15-minute window and 404 outside it', () => {
    const issued = issue({
      userId: fixtures.admin.id,
      action: 'saida',
      payloads: [{ PRO_COD: '000002' }],
      callbackPath: '/massas-launch',
    });

    redeemBridgeTicket(db, issued.ticket, vaultKey);
    storeBridgeTicketResult(db, issued.ticket, { exitNumber: 99 });

    // Inside the 15-minute window
    const inside = readLastBridgeTicketResult(db, fixtures.admin.id, 'saida', issued.attemptId);
    assert.deepEqual(inside, { ok: true, data: { exitNumber: 99 }, attemptId: issued.attemptId, action: 'saida' });

    // Outside the 10-minute window
    db.prepare("UPDATE aero_bridge_tickets SET result_at = ?").run(new Date(Date.now() - 16 * 60_000).toISOString());
    const outside = readLastBridgeTicketResult(db, fixtures.admin.id, 'saida', issued.attemptId);
    assert.deepEqual(outside, { ok: false, code: 'AERO_TICKET_RESULT_NOT_FOUND' });
  });

  it('readLastBridgeTicketResult never returns another user result', () => {
    const issuedWorker = issue({
      userId: fixtures.worker.id,
      action: 'entrada',
      payloads: [{ PRO_COD: '000003' }],
      callbackPath: '/massas-launch',
    });

    redeemBridgeTicket(db, issuedWorker.ticket, vaultKey);
    storeBridgeTicketResult(db, issuedWorker.ticket, { workerData: true });

    // Worker can read their result
    const workerResult = readLastBridgeTicketResult(db, fixtures.worker.id, 'entrada', issuedWorker.attemptId);
    assert.deepEqual(workerResult, { ok: true, data: { workerData: true }, attemptId: issuedWorker.attemptId, action: 'entrada' });

    // Admin cannot read worker's result
    const adminResult = readLastBridgeTicketResult(db, fixtures.admin.id, 'entrada', issuedWorker.attemptId);
    assert.deepEqual(adminResult, { ok: false, code: 'AERO_TICKET_RESULT_NOT_FOUND' });
  });
});
