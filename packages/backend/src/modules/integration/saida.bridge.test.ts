import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { buildTestApp, TEST_VAULT_KEY, type TestFixtures } from '../../test-helper.js';
import { saveAeroVaultSettings } from './aero.settings.service.js';
import { REFERENCE_DATASET } from '../../db/reference-data.js';
import { hashBridgeTicket } from './aero.tickets.service.js';
import { createSalidaMovement } from '../salida/salida.service.js';
import { getSaoPauloDateString } from '../../utils/date.js';

/** Acción saida del puente: intención movementId+itemIds, payloads construidos por el servidor. */
describe('the saida bridge action', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>['app'];
  let db: Awaited<ReturnType<typeof buildTestApp>>['db'];
  let fixtures: TestFixtures;
  let wilkinToken: string;
  let otherAdminToken: string;
  let workerToken: string;
  let wilkinId: number;
  const ORIGIN = 'https://salida.test';
  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  async function issue(token: string, payload: Record<string, unknown>) {
    return app.inject({
      method: 'POST',
      url: '/api/integration/aero/bridge-tickets',
      headers: auth(token),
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
  function movement(codes: string[], userId = wilkinId) {
    return createSalidaMovement(db, {
      items: codes.map((code) => ({ code, quantity: 5 })),
      userId,
      date: getSaoPauloDateString(),
    });
  }
  function launch(code: string) {
    const now = new Date().toISOString();
    const row = db.prepare(
      `INSERT INTO massa_launches (launch_date, product_code, boxes, user_id, ent_lan, created_at, updated_at)
       VALUES (?, ?, 1, ?, NULL, ?, ?)`,
    ).run(getSaoPauloDateString(), code, wilkinId, now, now);
    return Number(row.lastInsertRowid);
  }

  before(async () => {
    process.env.PUBLIC_APP_URL = ORIGIN;
    const built = await buildTestApp();
    app = built.app;
    db = built.db;
    fixtures = built.fixtures;
    const adminRoleId = REFERENCE_DATASET.roles.find((role) => role.name === 'Administrador')!.id;
    const inserted = db.prepare(
      `INSERT INTO users (username, password_hash, display_name, role_id, is_active, security_version)
       VALUES (?, ?, ?, ?, 1, 1)`,
    ).run('wilkin', await bcrypt.hash('wilkin-pass', 4), 'Wilkin Admin', adminRoleId);
    wilkinId = Number(inserted.lastInsertRowid);
    const sign = (sub: number, username: string, role: string) =>
      jwt.sign({ sub, username, role, security_version: 1 }, fixtures.jwtSecret);
    wilkinToken = sign(wilkinId, 'wilkin', 'Administrador');
    otherAdminToken = sign(fixtures.admin.id, fixtures.admin.username, 'Administrador');
    workerToken = sign(fixtures.worker.id, fixtures.worker.username, 'Trabalhador');
    // Fase 3: solo Administrador reautenticado cambia el cofre; la fila del
    // worker se siembra directo, como quedó guardada antes del cambio.
    for (const [token, currentPassword] of [
      [wilkinToken, 'wilkin-pass'],
      [otherAdminToken, fixtures.admin.password],
    ] as const) {
      const response = await app.inject({
        method: 'PUT',
        url: '/api/integration/aero/settings',
        headers: auth(token),
        payload: {
          wsUrl: 'http://192.168.25.250:1453/api',
          username: 'WILKIN',
          password: 'senha-do-erp',
          current_password: currentPassword,
        },
      });
      assert.equal(response.statusCode, 200, response.body);
    }
    const seeded = saveAeroVaultSettings(
      db,
      fixtures.worker.id,
      { wsUrl: 'http://192.168.25.250:1453/api', username: 'WILKIN', password: 'senha-do-erp' },
      Buffer.from(TEST_VAULT_KEY, 'base64'),
    );
    assert.equal(seeded.ok, true);
  });
  after(async () => {
    await app.close();
    db.close();
  });

  it('single item: no bodies, saidasitem write then S day read, server payload exact', async () => {
    const today = getSaoPauloDateString();
    const mov = movement(['1673']);
    const issued = await issue(wilkinToken, { action: 'saida', movementId: mov.id, itemIds: [mov.items[0].id] });
    assert.equal(issued.statusCode, 201, issued.body);
    const stored = db.prepare('SELECT action, endpoint, bodies FROM aero_bridge_tickets WHERE token_hash = ?')
      .get(hashBridgeTicket(issued.json().ticket)) as { action: string; endpoint: string; bodies: string | null };
    assert.equal(stored.action, 'saida');
    assert.equal(stored.endpoint, 'saidasitem');
    assert.equal(stored.bodies, null);
    const envelope = (await redeem(issued.json().ticket)).json();
    assert.equal(envelope.url, 'http://192.168.25.250:1453/api/saidasitem');
    assert.deepEqual(JSON.parse(envelope.body), {
      PRO_COD: '001673', PRO_DES: 'GORDURA VEGETAL', PRO_QTD: 500,
      PED_DTA: today, PED_USU: 'WILKIN', PED_SER: 'APL', PED_DTANOT: today,
      PED_OBS: 'Saida de insumos via Trindade', LOTES: [],
    });
    assert.equal(envelope.bodies, undefined);
    assert.equal(envelope.steps.length, 2);
    assert.deepEqual(JSON.parse(envelope.steps[1].body), {
      CODFOR: null, NOMUSU: null, CODPRO: null, DTINI: today, DTFIM: today, ENTSAI: 'S', _method: 'PATCH',
    });
  });

  it('batch items keep order in bodies; 1-8 accepted, 9/0 refused', async () => {
    const mov = movement(['1357', '1356', '1355']);
    const issued = await issue(wilkinToken, {
      action: 'saida', movementId: mov.id, itemIds: mov.items.map((item) => item.id),
    });
    assert.equal(issued.statusCode, 201, issued.body);
    const envelope = (await redeem(issued.json().ticket)).json();
    assert.deepEqual(envelope.bodies.map((entry: string) => JSON.parse(entry).PRO_COD), ['001357', '001356', '001355']);
    assert.deepEqual(envelope.steps[0].bodies, envelope.bodies);

    const eight = movement(['1357', '1356', '1355', '1358', '1359', '1361', '1307', '1625']);
    assert.equal((await issue(wilkinToken, {
      action: 'saida', movementId: eight.id, itemIds: eight.items.map((item) => item.id),
    })).statusCode, 201);
    assert.equal((await issue(wilkinToken, {
      action: 'saida', movementId: eight.id, itemIds: [...eight.items.map((item) => item.id), 999999],
    })).statusCode, 400);
    assert.equal((await issue(wilkinToken, { action: 'saida', movementId: eight.id, itemIds: [] })).statusCode, 400);
    assert.equal((await issue(wilkinToken, { action: 'saida', payloads: [{}] })).statusCode, 400);
  });

  it('owner/admin may issue; foreign worker and anonymous may not', async () => {
    const own = movement(['1673'], fixtures.worker.id);
    assert.equal((await issue(workerToken, {
      action: 'saida', movementId: own.id, itemIds: [own.items[0].id],
    })).statusCode, 201);
    const adminMov = movement(['1673']);
    assert.equal((await issue(otherAdminToken, {
      action: 'saida', movementId: adminMov.id, itemIds: [adminMov.items[0].id],
    })).statusCode, 201);
    const foreign = movement(['1673']);
    assert.equal((await issue(workerToken, {
      action: 'saida', movementId: foreign.id, itemIds: [foreign.items[0].id],
    })).statusCode, 403);
    const anonymous = await app.inject({
      method: 'POST', url: '/api/integration/aero/bridge-tickets',
      payload: { action: 'saida', movementId: foreign.id, itemIds: [foreign.items[0].id] },
    });
    assert.equal(anonymous.statusCode, 401);
  });

  it('existing actions keep endpoint map with discriminated intention', async () => {
    const cases: Array<{ payload: Record<string, unknown>; endpoint: string; bodies: boolean }> = [
      { payload: { action: 'entrada', launchGroups: [[launch('22')]] }, endpoint: 'entradasitem', bodies: false },
      {
        payload: { action: 'entrada_lote', launchGroups: [[launch('1045')], [launch('60')]] },
        endpoint: 'entradasitem', bodies: true,
      },
      {
        payload: { action: 'movimentos', date: getSaoPauloDateString(), sides: ['E'] },
        endpoint: 'movimentoitem?_method=PATCH', bodies: false,
      },
      { payload: { action: 'test' }, endpoint: 'usuarios', bodies: false },
    ];
    for (const testCase of cases) {
      const issued = await issue(wilkinToken, testCase.payload);
      assert.equal(issued.statusCode, 201, issued.body);
      assert.ok(issued.json().attemptId);
      const envelope = (await redeem(issued.json().ticket)).json();
      assert.equal(envelope.url, `http://192.168.25.250:1453/api/${testCase.endpoint}`);
      assert.equal(envelope.bodies !== undefined, testCase.bodies);
      assert.equal(envelope.callback.includes(`aero_attempt=${issued.json().attemptId}`), true);
    }
    assert.equal((await issue(wilkinToken, { action: 'entrada_lote', launchGroups: [[launch('22')]] })).statusCode, 400);
    assert.equal((await issue(wilkinToken, {
      action: 'movimentos', date: getSaoPauloDateString(), sides: ['E', 'S', 'E'],
    })).statusCode, 400);
  });
});
