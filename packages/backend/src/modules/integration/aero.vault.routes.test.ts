import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { buildTestApp, TEST_VAULT_KEY, type TestFixtures } from '../../test-helper.js';
import { createSalidaMovement } from '../salida/salida.service.js';
import { getSaoPauloDateString } from '../../utils/date.js';
import { REFERENCE_DATASET } from '../../db/reference-data.js';

const ORIGIN = 'https://trindade.test';

describe('ERP vault and bridge tickets', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>['app'];
  let db: Awaited<ReturnType<typeof buildTestApp>>['db'];
  let fixtures: TestFixtures;
  let wilkinToken: string;
  let otherAdminToken: string;
  let workerToken: string;
  let otherAdminId: number;

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  function ticketCount(where = ''): number {
    return (db.prepare(`SELECT COUNT(*) AS n FROM aero_bridge_tickets ${where}`).get() as { n: number }).n;
  }

  async function configure(password = 'senha-do-erp', wsUrl = 'http://192.168.25.250:1453/api') {
    return app.inject({
      method: 'PUT',
      url: '/api/integration/aero/settings',
      headers: auth(wilkinToken),
      payload: { wsUrl, username: 'WILKIN', password, current_password: 'wilkin-pass' },
    });
  }

  async function configureAs(
    token: string,
    username: string,
    password = 'senha-do-erp',
    wsUrl = 'http://192.168.25.250:1453/api',
  ) {
    // Cada cuenta configura su propia credencial Aero32 con su reauth.
    const current_password = token === workerToken ? fixtures.worker.password : fixtures.admin.password;
    return app.inject({
      method: 'PUT',
      url: '/api/integration/aero/settings',
      headers: auth(token),
      payload: { wsUrl, username, password, current_password },
    });
  }

  async function clearAs(token: string) {
    const current_password = token === workerToken ? fixtures.worker.password : fixtures.admin.password;
    return app.inject({
      method: 'DELETE',
      url: '/api/integration/aero/settings',
      headers: auth(token),
      payload: { current_password },
    });
  }

  function insertExpiredTicket(action = 'test'): string {
    const token = randomBytes(32).toString('base64url');
    db.prepare(
      `INSERT INTO aero_bridge_tickets
        (token_hash, user_id, action, endpoint, body, bodies, callback_url, expires_at, created_at)
       VALUES (?, ?, ?, 'usuarios', '{}', NULL, ?, ?, ?)`,
    ).run(
      createHash('sha256').update(token).digest('hex'),
      fixtures.admin.id,
      action,
      `${ORIGIN}/massas-launch?aero_action=${action}&aero_data=`,
      new Date(Date.now() - 60_000).toISOString(),
      new Date().toISOString(),
    );
    return token;
  }

  before(async () => {
    process.env.PUBLIC_APP_URL = ORIGIN;
    const built = await buildTestApp();
    app = built.app;
    db = built.db;
    fixtures = built.fixtures;

    const adminRoleId = REFERENCE_DATASET.roles.find((role) => role.name === 'Administrador')!.id;
    const hash = await bcrypt.hash('wilkin-pass', 4);
    const inserted = db
      .prepare(
        'INSERT INTO users (username, password_hash, display_name, role_id, is_active, security_version) VALUES (?, ?, ?, ?, 1, 1)',
      )
      .run('wilkin', hash, 'Wilkin Admin', adminRoleId);
    const wilkinId = Number(inserted.lastInsertRowid);
    otherAdminId = fixtures.admin.id;

    const sign = (sub: number, username: string, role: string) =>
      jwt.sign({ sub, username, role, security_version: 1 }, fixtures.jwtSecret);

    wilkinToken = sign(wilkinId, 'wilkin', 'Administrador');
    otherAdminToken = sign(fixtures.admin.id, fixtures.admin.username, 'Administrador');
    workerToken = sign(fixtures.worker.id, fixtures.worker.username, 'Trabalhador');
  });

  after(async () => {
    await app.close();
    db.close();
  });

  describe('settings', () => {
    it('refuses every method without a token', async () => {
      for (const method of ['GET', 'PUT', 'DELETE'] as const) {
        const response = await app.inject({
          method,
          url: '/api/integration/aero/settings',
          ...(method === 'PUT' ? { payload: { wsUrl: 'http://10.0.0.1/api', username: 'X' } } : {}),
        });
        assert.equal(response.statusCode, 401, `${method} must be 401 without a token`);
      }
    });

    it('worker configures and changes only their own vault; admin sees state and can reset without value', async () => {
      const seeded = await configureAs(workerToken, 'ALICE');
      assert.equal(seeded.statusCode, 200, seeded.body);
      assert.equal(seeded.json().username, 'ALICE');
      assert.equal(seeded.body.includes('senha-do-erp'), false);

      const wrongReauth = await app.inject({
        method: 'PUT',
        url: '/api/integration/aero/settings',
        headers: auth(workerToken),
        payload: {
          wsUrl: 'http://192.168.25.250:1453/api',
          username: 'ALICE',
          password: 'senha-nueva',
          current_password: 'no-es-mi-clave',
        },
      });
      assert.equal(wrongReauth.statusCode, 401);
      assert.equal(wrongReauth.json().code, 'auth.reauth_failed');

      const changed = await app.inject({
        method: 'PUT',
        url: '/api/integration/aero/settings',
        headers: auth(workerToken),
        payload: {
          wsUrl: 'http://192.168.25.250:1453/api',
          username: 'ALICE',
          password: 'senha-nueva',
          current_password: fixtures.worker.password,
        },
      });
      assert.equal(changed.statusCode, 200, changed.body);
      assert.equal(changed.body.includes('senha-nueva'), false);

      const own = await app.inject({
        method: 'GET',
        url: '/api/integration/aero/settings',
        headers: auth(workerToken),
      });
      assert.equal(own.json().configured, true);
      assert.equal(own.json().username, 'ALICE');

      const wilkin = await app.inject({
        method: 'GET',
        url: '/api/integration/aero/settings',
        headers: auth(wilkinToken),
      });
      assert.equal(wilkin.json().configured, false, 'the worker vault is not the wilkin vault');

      const users = await app.inject({
        method: 'GET',
        url: '/api/admin/users',
        headers: auth(wilkinToken),
      });
      assert.equal(users.statusCode, 200, users.body);
      const listedWorker = users.json().users.find((u: { id: number }) => u.id === fixtures.worker.id);
      assert.equal(listedWorker.erp_credential_configured, true);
      assert.equal(users.body.includes('senha-nueva'), false, 'admin solo ve estado, nunca el valor');

      const workerResetOther = await app.inject({
        method: 'DELETE',
        url: `/api/integration/aero/settings/users/${fixtures.admin.id}`,
        headers: auth(workerToken),
        payload: { current_password: fixtures.worker.password },
      });
      assert.equal(workerResetOther.statusCode, 403);
      assert.equal(workerResetOther.json().code, 'auth.admin_required');

      const adminReset = await app.inject({
        method: 'DELETE',
        url: `/api/integration/aero/settings/users/${fixtures.worker.id}`,
        headers: auth(wilkinToken),
        payload: { current_password: 'wilkin-pass' },
      });
      assert.equal(adminReset.statusCode, 204, adminReset.body);
      const cleared = await app.inject({
        method: 'GET',
        url: '/api/integration/aero/settings',
        headers: auth(workerToken),
      });
      assert.equal(cleared.json().configured, false);
    });


    it('admin sets, tests and deletes a worker credential; only the worker syncs it to Android', async () => {
      await clearAs(workerToken);

      const workerPutOther = await app.inject({
        method: 'PUT',
        url: `/api/integration/aero/settings/users/${fixtures.worker.id}`,
        headers: auth(workerToken),
        payload: { username: 'JAIME', password: 'senha-admin', current_password: fixtures.worker.password },
      });
      assert.equal(workerPutOther.statusCode, 403);
      assert.equal(workerPutOther.json().code, 'auth.admin_required');

      const wrongAdminReauth = await app.inject({
        method: 'PUT',
        url: `/api/integration/aero/settings/users/${fixtures.worker.id}`,
        headers: auth(wilkinToken),
        payload: { username: 'JAIME', password: 'senha-admin', current_password: 'errada' },
      });
      assert.equal(wrongAdminReauth.statusCode, 401);

      const saved = await app.inject({
        method: 'PUT',
        url: `/api/integration/aero/settings/users/${fixtures.worker.id}`,
        headers: auth(wilkinToken),
        payload: { username: 'JAIME', password: 'senha-admin', current_password: 'wilkin-pass' },
      });
      assert.equal(saved.statusCode, 200, saved.body);
      assert.equal(saved.json().configured, true);
      assert.equal(saved.json().username, 'JAIME');
      assert.equal(saved.body.includes('senha-admin'), false, 'admin no recibe el valor guardado');

      const status = await app.inject({
        method: 'GET',
        url: `/api/integration/aero/settings/users/${fixtures.worker.id}`,
        headers: auth(wilkinToken),
      });
      assert.equal(status.statusCode, 200, status.body);
      assert.equal(status.json().configured, true);
      assert.equal(status.body.includes('senha-admin'), false);

      const workerStatusOther = await app.inject({
        method: 'GET',
        url: `/api/integration/aero/settings/users/${fixtures.worker.id}`,
        headers: auth(workerToken),
      });
      assert.equal(workerStatusOther.statusCode, 403);

      const sync = await app.inject({
        method: 'GET',
        url: '/api/integration/aero/settings/credential',
        headers: auth(workerToken),
      });
      assert.equal(sync.statusCode, 200, sync.body);
      assert.equal(sync.headers['cache-control'], 'no-store');
      assert.deepEqual(
        {
          configured: sync.json().configured,
          username: sync.json().username,
          password: sync.json().password,
        },
        { configured: true, username: 'JAIME', password: 'senha-admin' },
      );

      const adminSync = await app.inject({
        method: 'GET',
        url: '/api/integration/aero/settings/credential',
        headers: auth(wilkinToken),
      });
      assert.equal(adminSync.body.includes('senha-admin'), false, 'sync solo entrega la credencial propia');

      const workerTestOther = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(workerToken),
        payload: {
          action: 'test',
          targetUserId: fixtures.worker.id,
          current_password: fixtures.worker.password,
        },
      });
      assert.equal(workerTestOther.statusCode, 403);

      const issued = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: {
          action: 'test',
          targetUserId: fixtures.worker.id,
          current_password: 'wilkin-pass',
        },
      });
      assert.equal(issued.statusCode, 201, issued.body);
      assert.equal(issued.body.includes('senha-admin'), false);
      const redeemed = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/redeem',
        headers: { 'x-trindade-ticket': issued.json().ticket },
      });
      assert.equal(redeemed.statusCode, 200, redeemed.body);
      assert.equal(
        redeemed.json().headers.Authorization,
        `Basic ${Buffer.from('JAIME:senha-admin').toString('base64')}`,
      );

      const audit = db
        .prepare("SELECT action, details FROM audit_logs WHERE entity_type = 'aero_vault' ORDER BY id DESC LIMIT 20")
        .all() as Array<{ action: string; details: string | null }>;
      assert.ok(audit.some((row) => row.action === 'erp_vault_admin_update'));
      assert.ok(audit.some((row) => row.action === 'erp_vault_admin_test'));
      assert.ok(audit.some((row) => row.action === 'erp_vault_credential_sync'));
      assert.equal(JSON.stringify(audit).includes('senha-admin'), false, 'auditoría sin valores');

      const deleted = await app.inject({
        method: 'DELETE',
        url: `/api/integration/aero/settings/users/${fixtures.worker.id}`,
        headers: auth(wilkinToken),
        payload: { current_password: 'wilkin-pass' },
      });
      assert.equal(deleted.statusCode, 204, deleted.body);
      const syncAfterDelete = await app.inject({
        method: 'GET',
        url: '/api/integration/aero/settings/credential',
        headers: auth(workerToken),
      });
      assert.equal(syncAfterDelete.json().configured, false);
      assert.equal(syncAfterDelete.json().password, null);
    });

    it('answers an empty vault before anything is configured', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/integration/aero/settings', headers: auth(wilkinToken) });

      assert.equal(response.statusCode, 200);
      assert.deepEqual(response.json(), {
        configured: false,
        wsUrl: null,
        username: null,
        hasPassword: false,
        vaultVersion: null,
        updatedAt: null,
      });
    });

    it('stores the password encrypted and never returns it', async () => {
      const password = 'senha-que-no-vuelve-123';
      const saved = await configure(password);

      assert.equal(saved.statusCode, 200);
      const body = saved.json();
      assert.equal(body.configured, true);
      assert.equal(body.hasPassword, true);
      assert.equal(body.wsUrl, 'http://192.168.25.250:1453/api');
      assert.equal(body.username, 'WILKIN');
      assert.equal(typeof body.updatedAt, 'string');

      const serialized = saved.body;
      assert.equal(serialized.includes(password), false, 'the response must not carry the password');
      assert.equal(Object.hasOwn(body, 'password'), false);
      assert.equal(Object.hasOwn(body, 'passwordCiphertext'), false);

      const read = await app.inject({ method: 'GET', url: '/api/integration/aero/settings', headers: auth(wilkinToken) });
      assert.equal(read.body.includes(password), false);

      const row = db
        .prepare('SELECT * FROM aero_integration_settings')
        .get() as Record<string, unknown>;
      for (const [column, value] of Object.entries(row)) {
        assert.equal(
          String(value).includes(password),
          false,
          `column ${column} stored the password in clear`,
        );
      }
      assert.equal(row.key_version, 1);
      assert.ok(String(row.password_ciphertext).length > 0);
      assert.ok(String(row.password_iv).length > 0);
      assert.ok(String(row.password_tag).length > 0);
    });

    it('rejects a malformed URL or an empty username', async () => {
      for (const wsUrl of ['ftp://10.0.0.1/api', 'not a url', 'http://', '']) {
        const response = await configure('senha', wsUrl);
        assert.equal(response.statusCode, 400, `${wsUrl} must be refused`);
        assert.equal(response.json().code, 'AERO_VAULT_INVALID_SETTINGS');
      }
      const emptyUser = await app.inject({
        method: 'PUT',
        url: '/api/integration/aero/settings',
        headers: auth(wilkinToken),
        payload: { wsUrl: 'http://192.168.25.250:1453/api', username: '   ', password: 'x', current_password: 'wilkin-pass' },
      });
      assert.equal(emptyUser.statusCode, 400);
    });

    it('refuses a first save with no password', async () => {
      await app.inject({ method: 'DELETE', url: '/api/integration/aero/settings', headers: auth(wilkinToken), payload: { current_password: 'wilkin-pass' } });

      const response = await app.inject({
        method: 'PUT',
        url: '/api/integration/aero/settings',
        headers: auth(wilkinToken),
        payload: { wsUrl: 'http://192.168.25.250:1453/api', username: 'WILKIN', current_password: 'wilkin-pass' },
      });

      assert.equal(response.statusCode, 400);
      assert.equal(response.json().code, 'AERO_VAULT_PASSWORD_REQUIRED');
    });

    it('worker tests typed credentials ephemerally without saving or revealing them', async () => {
      await clearAs(workerToken);
      const wrongReauth = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(workerToken),
        payload: {
          action: 'test',
          testCredential: { username: 'JAIME', password: 'senha-escrita', current_password: 'errada' },
        },
      });
      assert.equal(wrongReauth.statusCode, 401, wrongReauth.body);

      const issued = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(workerToken),
        payload: {
          action: 'test',
          testCredential: {
            username: 'JAIME',
            password: 'senha-escrita',
            current_password: fixtures.worker.password,
          },
        },
      });
      assert.equal(issued.statusCode, 201, issued.body);
      assert.equal(issued.body.includes('senha-escrita'), false);

      const redeemed = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/redeem',
        headers: { 'x-trindade-ticket': issued.json().ticket },
      });
      assert.equal(redeemed.statusCode, 200, redeemed.body);
      assert.equal(redeemed.json().url, 'http://192.168.25.250:1453/api/usuarios');
      assert.equal(
        redeemed.json().headers.Authorization,
        `Basic ${Buffer.from('JAIME:senha-escrita').toString('base64')}`,
      );

      const read = await app.inject({
        method: 'GET',
        url: '/api/integration/aero/settings',
        headers: auth(workerToken),
      });
      assert.equal(read.json().configured, false, 'probar no guarda la credencial');
    });

    it('deletes the vault and its pending tickets, and only then reports it gone', async () => {
      await configure();
      const issued = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: { action: 'test' },
      });
      assert.equal(issued.statusCode, 201);

      const deleted = await app.inject({ method: 'DELETE', url: '/api/integration/aero/settings', headers: auth(wilkinToken), payload: { current_password: 'wilkin-pass' } });
      assert.equal(deleted.statusCode, 204);
      assert.equal(ticketCount(`WHERE user_id = (SELECT id FROM users WHERE username = 'wilkin')`), 0);

      const read = await app.inject({ method: 'GET', url: '/api/integration/aero/settings', headers: auth(wilkinToken) });
      assert.equal(read.json().configured, false);
    });
  });

  describe('tickets', () => {
    before(async () => {
      await configure('senha-do-erp');
    });

    /**
     * El cuerpo que viaja al ERP nombra sus lanzamientos en la observación.
     *
     * Decisión del 2026-11-29: el puente no puede despachar la producción de otro operario. Se mira el id local
     * escrito en la observación, que es lo único que ata el viaje a una fila de Trindade sin tocar el sobre
     * certificado; un id que no existe no prueba propiedad de nadie y no bloquea.
     */
    function launchOwnedBy(username: string, boxes = 2): number {
      const owner = db.prepare('SELECT id FROM users WHERE username = ?').pluck().get(username) as number;
      const row = db
        .prepare(
          `INSERT INTO massa_launches (launch_date, product_code, boxes, user_id, ent_lan, created_at, updated_at)
           VALUES ('2026-11-29', '1045', ?, ?, NULL, ?, ?)`,
        )
        .run(boxes, owner, new Date().toISOString(), new Date().toISOString());
      return Number(row.lastInsertRowid);
    }

    it('refuses a ticket that names another operator launch', async () => {
      // La bóveda es por cuenta: el trabajador necesita la suya para llegar siquiera al permiso.
      await configureAs(workerToken, 'ALICE');
      const adminLaunch = launchOwnedBy('wilkin');

      const refused = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(workerToken),
        payload: { action: 'entrada', launchGroups: [[adminLaunch]] },
      });

      assert.equal(refused.statusCode, 403, refused.body);
      assert.equal(JSON.parse(refused.body).code, 'AERO_BRIDGE_FORBIDDEN');

      // La bóveda del trabajador se limpia: los casos que siguen en este archivo esperan que no tenga una.
      await clearAs(workerToken);
    });

    it('lets a worker quote their own launch and an administrator quote anybody', async () => {
      const vault = await configureAs(workerToken, 'ALICE');
      assert.equal(vault.statusCode, 200, vault.body);
      const workerUser = db.prepare('SELECT username FROM users WHERE id = ?').pluck().get(fixtures.worker.id) as string;
      const own = launchOwnedBy(workerUser);

      const mine = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(workerToken),
        payload: { action: 'entrada', launchGroups: [[own]] },
      });
      assert.equal(mine.statusCode, 201, mine.body);

      // El Administrador conserva la facultad de corregir la línea de otro... pero no de repetir el envío: el
      // lanzamiento ya tiene un ticket vigente en viaje, y dos asientos de la misma fila son un duplicado en la
      // empresa. Se comprueba el rechazo, que es el que faltaba el 2026-11-30.
      const admin = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: { action: 'entrada', launchGroups: [[own]] },
      });
      assert.equal(admin.statusCode, 409, admin.body);
      assert.equal(JSON.parse(admin.body).code, 'AERO_BRIDGE_IN_FLIGHT');

      await clearAs(workerToken);
    });

    it('claims a baixa so two tabs cannot send the same exit', async () => {
      const movement = createSalidaMovement(db, {
        items: [{ code: '1673', quantity: 5 }],
        userId: fixtures.worker.id,
        date: getSaoPauloDateString(),
      });
      const payload = {
        action: 'saida',
        movementId: movement.id,
        itemIds: [movement.items[0].id],
      };

      const first = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload,
      });
      assert.equal(first.statusCode, 201, first.body);

      // La segunda pestaña, o el segundo dispositivo, no puede emitir otro ticket para la misma baja: sería un
      // segundo documento de las mismas cajas en la empresa.
      const second = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload,
      });
      assert.equal(second.statusCode, 409, second.body);
      assert.equal(JSON.parse(second.body).code, 'AERO_BRIDGE_IN_FLIGHT');
    });

    it('refuses a launch that already carries its ERP entry', async () => {      // `ent_lan` es el número que puso la empresa: la fila ya está en el ERP y reenviarla crea otro documento.
      const own = launchOwnedBy('wilkin');
      db.prepare('UPDATE massa_launches SET ent_lan = 36435 WHERE id = ?').run(own);

      const refused = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: { action: 'entrada', launchGroups: [[own]] },
      });

      assert.equal(refused.statusCode, 409, refused.body);
      assert.equal(JSON.parse(refused.body).code, 'AERO_BRIDGE_ALREADY_SENT');
    });

    it('refuses client payloads instead of trusting a hand-written observation', async () => {
      await configureAs(workerToken, 'ALICE');
      const response = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(workerToken),
        payload: { action: 'entrada', payloads: [{ ENT_OBS: 'Lancamento de massas via Trindade' }] } as never,
      });
      assert.equal(response.statusCode, 400, response.body);

      await clearAs(workerToken);
    });

    it('deletes the vault and its pending tickets, and only then reports it gone', async () => {
      await configure();
      const issued = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: { action: 'test' },
      });
      assert.equal(issued.statusCode, 201);

      const deleted = await app.inject({ method: 'DELETE', url: '/api/integration/aero/settings', headers: auth(wilkinToken), payload: { current_password: 'wilkin-pass' } });
      assert.equal(deleted.statusCode, 204);
      assert.equal(ticketCount(`WHERE user_id = (SELECT id FROM users WHERE username = 'wilkin')`), 0);

      const read = await app.inject({ method: 'GET', url: '/api/integration/aero/settings', headers: auth(wilkinToken) });
      assert.equal(read.json().configured, false);
    });
  });

  describe('tickets', () => {
    before(async () => {
      await configure('senha-do-erp');
    });

    /**
     * El cuerpo que viaja al ERP nombra sus lanzamientos en la observación.
     *
     * Decisión del 2026-11-29: el puente no puede despachar la producción de otro operario. Se mira el id local
     * escrito en la observación, que es lo único que ata el viaje a una fila de Trindade sin tocar el sobre
     * certificado; un id que no existe no prueba propiedad de nadie y no bloquea.
     */

    it('refuses anonymous ticket requests, and asks for a vault when the caller has none', async () => {
      const anonymous = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        payload: { action: 'test' },
      });
      assert.equal(anonymous.statusCode, 401);


      for (const token of [workerToken, otherAdminToken]) {
        const response = await app.inject({
          method: 'POST',
          url: '/api/integration/aero/bridge-tickets',
          headers: auth(token),
          payload: { action: 'test' },
        });
        assert.equal(response.statusCode, 503, 'a caller without their own vault has nothing to redeem');
      }
    });

    it('issues a ticket for a worker who configured their own vault', async () => {
      const saved = await configureAs(workerToken, 'ALICE');
      assert.equal(saved.statusCode, 200);

      const issued = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(workerToken),
        payload: { action: 'test' },
      });
      assert.equal(issued.statusCode, 201);
      assert.equal(ticketCount('WHERE used_at IS NULL'), 1, 'the worker ticket is not the admin one');

      assert.equal((await clearAs(workerToken)).statusCode, 204);
      assert.equal(ticketCount(`WHERE user_id = (SELECT id FROM users WHERE username = 'wilkin')`), 0);
    });

    it('stores only the hash of a random one-time token with a short TTL', async () => {
      const before = Date.now();
      const response = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: { action: 'test' },
      });

      assert.equal(response.statusCode, 201);
      const body = response.json() as { ticket: string; ticketUrl: string; expiresAt: string; attemptId: string };
      assert.ok(body.attemptId);
      assert.match(body.ticket, /^[A-Za-z0-9_-]{43}$/, '32 random bytes as base64url');
      assert.equal(body.ticketUrl, `${ORIGIN}/api/integration/aero/bridge-tickets/redeem`);
      assert.equal(body.ticketUrl.includes(body.ticket), false, 'the token must not travel in the URL');

      const ttl = new Date(body.expiresAt).getTime() - before;
      assert.ok(ttl > 110_000 && ttl < 130_000, `TTL must be about 120 s, got ${ttl}`);

      const row = db.prepare('SELECT * FROM aero_bridge_tickets WHERE token_hash = ?').get(
        createHash('sha256').update(body.ticket).digest('hex'),
      ) as Record<string, unknown> | undefined;
      assert.ok(row, 'the ticket is stored under its sha256 hash');
      for (const [column, value] of Object.entries(row!)) {
        assert.equal(String(value).includes(body.ticket), false, `column ${column} stored the raw token`);
      }
    });

    it('rejects a callback that leaves the public origin', async () => {
      for (const callbackPath of ['https://evil.example/massas', '//evil.example/massas', 'http://trindade.test.evil.example/x']) {
        const response = await app.inject({
          method: 'POST',
          url: '/api/integration/aero/bridge-tickets',
          headers: auth(wilkinToken),
          payload: { action: 'test', callbackPath },
        });
        assert.equal(response.statusCode, 400, `${callbackPath} must be refused`);
        assert.equal(response.json().code, 'AERO_BRIDGE_INVALID_CALLBACK');
      }
    });

    it('accepts movimentos date+sides, one payload per side built by server', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: { action: 'movimentos', date: getSaoPauloDateString(), sides: ['E', 'S'] },
      });
      assert.equal(response.statusCode, 201);
    });

    it('rejects intentions that do not match the action', async () => {
      const cases: unknown[] = [
        { action: 'entrada', launchGroups: [] },
        { action: 'entrada', launchGroups: [[1], [2]] },
        { action: 'entrada', payloads: [{ PRO_COD: '000001' }] },
        { action: 'movimentos', date: getSaoPauloDateString(), sides: ['E', 'S', 'E'] },
        { action: 'movimentos', sides: ['E'] },
        { action: 'test', payloads: [{}] },
        { action: 'entrada_lote', launchGroups: [[1]] },
        { action: 'entrada_lote', launchGroups: Array.from({ length: 9 }, (_, i) => [i + 1]) },
        { action: 'saida', movementId: 1, itemIds: [] },
        { action: 'saida', movementIds: [1], itemIds: [1] },
      ];
      for (const testCase of cases) {
        const response = await app.inject({
          method: 'POST',
          url: '/api/integration/aero/bridge-tickets',
          headers: auth(wilkinToken),
          payload: testCase as never,
        });
        assert.equal(response.statusCode, 400, `${JSON.stringify(testCase)} must be refused`);
      }
    });

    it('rejects every ticket operation while the vault is not configured', async () => {
      await app.inject({ method: 'DELETE', url: '/api/integration/aero/settings', headers: auth(wilkinToken), payload: { current_password: 'wilkin-pass' } });

      const response = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: { action: 'test' },
      });

      assert.equal(response.statusCode, 503);
      assert.equal(response.json().code, 'AERO_VAULT_NOT_CONFIGURED');
      await configure();
    });

    it('redeems once, with the envelope the shortcut already understands', async () => {
      const wilkinId = db.prepare("SELECT id FROM users WHERE username = 'wilkin'").pluck().get() as number;
      const launch = db.prepare(
        `INSERT INTO massa_launches (launch_date, product_code, boxes, user_id, ent_lan, created_at, updated_at)
         VALUES ('2026-11-09', '22', 3, ?, NULL, ?, ?)`,
      ).run(wilkinId, new Date().toISOString(), new Date().toISOString());
      const launchId = Number(launch.lastInsertRowid);
      const issued = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: { action: 'entrada', launchGroups: [[launchId]], callbackPath: '/massas-launch?date=2026-11-09' },
      });
      assert.equal(issued.statusCode, 201, issued.body);
      const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };

      const redeemed = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/redeem',
        headers: { 'x-trindade-ticket': ticket },
      });

      assert.equal(redeemed.statusCode, 200);
      assert.equal(redeemed.headers['cache-control'], 'no-store');
      const envelope = redeemed.json() as Record<string, unknown>;
      assert.deepEqual(Object.keys(envelope).sort(), ['attemptId', 'body', 'callback', 'headers', 'method', 'resultUrl', 'steps', 'url']);
      assert.equal(envelope.attemptId, attemptId);
      assert.ok(Array.isArray(envelope.steps));
      assert.equal((envelope.steps as unknown[]).length, 2);
      assert.equal(envelope.url, 'http://192.168.25.250:1453/api/entradasitem');
      assert.equal(envelope.method, 'POST');
      assert.equal(envelope.resultUrl, `${ORIGIN}/api/integration/aero/bridge-tickets/result`);
      assert.deepEqual(envelope.headers, {
        Authorization: `Basic ${Buffer.from('WILKIN:senha-do-erp').toString('base64')}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      });
      assert.equal(typeof envelope.body, 'string', 'the shortcut sends this text as the request body');
      assert.deepEqual(JSON.parse(envelope.body as string), {
        PRO_COD: '000022', PRO_DES: 'MASSA ROLO 500G', PRO_QTD: 4500, PRO_CST: '000',
        ENT_DTA: '2026-11-09', ENT_USU: 'WILKIN ADMIN', ENT_SER: 'APL',
        ENT_DTANOT: '2026-11-09', ENT_DTMOVI: '2026-11-09', ENT_OBS: `Trindade #${launchId}`, LOTES: [],
      });
      assert.equal(envelope.bodies, undefined);
      assert.equal(
        envelope.callback,
        `${ORIGIN}/massas-launch?date=2026-11-09&aero_attempt=${attemptId}&aero_action=entrada&aero_data=`,
      );
      assert.equal(redeemed.body.includes('senha-do-erp'), false, 'the password never leaves on its own');

      const again = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/redeem',
        headers: { 'x-trindade-ticket': ticket },
      });
      assert.equal(again.statusCode, 410);
    });

    it('answers a missing, unknown and expired ticket without saying which kind it was', async () => {
      const missing = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/redeem',
      });
      assert.equal(missing.statusCode, 401);
      assert.equal(missing.json().code, 'AERO_TICKET_MISSING');

      const unknown = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/redeem',
        headers: { 'x-trindade-ticket': randomBytes(32).toString('base64url') },
      });
      assert.equal(unknown.statusCode, 404);

      const expiredToken = insertExpiredTicket();
      const expired = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/redeem',
        headers: { 'x-trindade-ticket': expiredToken },
      });
      assert.equal(expired.statusCode, 410);
      assert.equal(expired.json().code, 'AERO_TICKET_UNUSABLE');
    });

    it('maps the endpoint on the server and sends every batch body', async () => {
      const wilkinId = db.prepare("SELECT id FROM users WHERE username = 'wilkin'").pluck().get() as number;
      const launchGroups = ['1045', '60', '22'].map((code) => {
        const row = db.prepare(
          `INSERT INTO massa_launches (launch_date, product_code, boxes, user_id, ent_lan, created_at, updated_at)
           VALUES ('2026-11-09', ?, 1, ?, NULL, ?, ?)`,
        ).run(code, wilkinId, new Date().toISOString(), new Date().toISOString());
        return [Number(row.lastInsertRowid)];
      });
      const batch = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: { action: 'entrada_lote', launchGroups },
      });
      assert.equal(batch.statusCode, 201, batch.body);
      const batchEnvelope = (
        await app.inject({
          method: 'POST',
          url: '/api/integration/aero/bridge-tickets/redeem',
          headers: { 'x-trindade-ticket': (batch.json() as { ticket: string }).ticket },
        })
      ).json() as { url: string; body: string; bodies: string[] };
      assert.equal(batchEnvelope.url, 'http://192.168.25.250:1453/api/entradasitem');
      assert.equal(batchEnvelope.bodies.length, 3);
      assert.deepEqual(batchEnvelope.bodies.map((entry) => JSON.parse(entry).PRO_COD), ['001045', '000060', '000022']);

      const movimentos = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: { action: 'movimentos', date: getSaoPauloDateString(), sides: ['E'] },
      });
      const movimentosEnvelope = (
        await app.inject({
          method: 'POST',
          url: '/api/integration/aero/bridge-tickets/redeem',
          headers: { 'x-trindade-ticket': (movimentos.json() as { ticket: string }).ticket },
        })
      ).json() as { url: string };
      assert.equal(movimentosEnvelope.url, 'http://192.168.25.250:1453/api/movimentoitem?_method=PATCH');

      const test = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: { action: 'test' },
      });
      const testEnvelope = (
        await app.inject({
          method: 'POST',
          url: '/api/integration/aero/bridge-tickets/redeem',
          headers: { 'x-trindade-ticket': (test.json() as { ticket: string }).ticket },
        })
      ).json() as { url: string; body: string };
      assert.equal(testEnvelope.url, 'http://192.168.25.250:1453/api/usuarios');
      assert.equal(testEnvelope.body, '{}');
    });

    it('keeps the stored password when a later save omits it, and replaces it when one arrives', async () => {
      const issueAndRedeem = async () => {
        const issued = await app.inject({
          method: 'POST',
          url: '/api/integration/aero/bridge-tickets',
          headers: auth(wilkinToken),
          payload: { action: 'test' },
        });
        const redeemed = await app.inject({
          method: 'POST',
          url: '/api/integration/aero/bridge-tickets/redeem',
          headers: { 'x-trindade-ticket': (issued.json() as { ticket: string }).ticket },
        });
        const authorization = (redeemed.json() as { headers: { Authorization: string } }).headers.Authorization;
        return Buffer.from(authorization.replace('Basic ', ''), 'base64').toString('utf8');
      };

      const kept = await app.inject({
        method: 'PUT',
        url: '/api/integration/aero/settings',
        headers: auth(wilkinToken),
        payload: { wsUrl: 'http://192.168.25.250:1453/api', username: 'WILKIN', password: '', current_password: 'wilkin-pass' },
      });
      assert.equal(kept.statusCode, 200);
      assert.equal(await issueAndRedeem(), 'WILKIN:senha-do-erp');

      const replaced = await app.inject({
        method: 'PUT',
        url: '/api/integration/aero/settings',
        headers: auth(wilkinToken),
        payload: { wsUrl: 'http://192.168.25.250:1453/api', username: 'WILKIN', password: 'senha-nueva', current_password: 'wilkin-pass' },
      });
      assert.equal(replaced.statusCode, 200);
      assert.equal(await issueAndRedeem(), 'WILKIN:senha-nueva');
    });

    it('caps the pending tickets of the owner and clears what can no longer be used', async () => {
      for (let index = 0; index < 12; index += 1) {
        const response = await app.inject({
          method: 'POST',
          url: '/api/integration/aero/bridge-tickets',
          headers: auth(wilkinToken),
          payload: { action: 'test' },
        });
        assert.equal(response.statusCode, 201);
      }

      const pending = ticketCount('WHERE used_at IS NULL');
      assert.ok(pending <= 8, `at most 8 pending tickets, got ${pending}`);
    });

    it('does not delete another owner tickets when the vault is cleared', async () => {
      db.prepare('DELETE FROM aero_bridge_tickets').run();
      db.prepare(
        `INSERT INTO aero_bridge_tickets
          (token_hash, user_id, action, endpoint, body, bodies, callback_url, expires_at, created_at)
         VALUES ('foreign-hash', ?, 'test', 'usuarios', '{}', NULL, ?, ?, ?)`,
      ).run(
        otherAdminId,
        `${ORIGIN}/massas-launch?aero_action=test&aero_data=`,
        new Date(Date.now() + 60_000).toISOString(),
        new Date().toISOString(),
      );

      const deleted = await app.inject({ method: 'DELETE', url: '/api/integration/aero/settings', headers: auth(wilkinToken), payload: { current_password: 'wilkin-pass' } });
      assert.equal(deleted.statusCode, 204);
      assert.equal(ticketCount(), 1, 'the other owner ticket survives');
      db.prepare('DELETE FROM aero_bridge_tickets').run();
    });

    it('never writes the ticket or the password to the audit log or to a URL', async () => {
      const password = 'senha-auditada';
      await configure(password);
      const issued = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: { action: 'test' },
      });
      const body = issued.json() as { ticket: string; ticketUrl: string };
      const redeemed = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/redeem',
        headers: { 'x-trindade-ticket': body.ticket },
      });

      for (const response of [issued, redeemed]) {
        assert.equal(response.body.includes(body.ticket), response === issued, 'only the issue response carries the token');
        assert.equal(response.body.includes(password), false);
      }
      assert.equal(body.ticketUrl.includes('?'), false);
      const audited = db
        .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE details LIKE '%" + body.ticket + "%'")
        .get() as { n: number };
      assert.equal(audited.n, 0);
      assert.equal(TEST_VAULT_KEY.length > 0, true);
    });

    it('includes resultUrl in the redeemed envelope', async () => {
      await configure();
      const issued = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: { action: 'test' },
      });
      const redeemed = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/redeem',
        headers: { 'x-trindade-ticket': (issued.json() as { ticket: string }).ticket },
      });
      assert.equal(redeemed.statusCode, 200);
      assert.equal(redeemed.json().resultUrl, `${ORIGIN}/api/integration/aero/bridge-tickets/result`);
    });
  });

  describe('bridge ticket results', () => {
    before(async () => {
      await configure();
    });

    it('POST /bridge-tickets/result requires the x-trindade-ticket header (401)', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/result',
        payload: { data: { success: true } },
      });
      assert.equal(response.statusCode, 401);
      assert.equal(response.json().code, 'AERO_TICKET_MISSING');
    });

    it('POST /bridge-tickets/result answers 404 for an unknown ticket', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/result',
        headers: { 'x-trindade-ticket': 'unknown-token-12345' },
        payload: { data: { success: true } },
      });
      assert.equal(response.statusCode, 404);
      assert.equal(response.json().code, 'AERO_TICKET_NOT_FOUND');
    });

    it('POST /bridge-tickets/result answers 413 when data exceeds 2 MB', async () => {
      const issued = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: { action: 'test' },
      });
      const ticket = (issued.json() as { ticket: string }).ticket;

      const largeString = 'a'.repeat(2 * 1024 * 1024 + 10);
      const response = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/result',
        headers: { 'x-trindade-ticket': ticket },
        payload: { data: largeString },
      });
      assert.equal(response.statusCode, 413);
      assert.equal(response.json().code, 'AERO_TICKET_TOO_LARGE');
    });

    it('POST /bridge-tickets/result stores result for a consumed ticket and is idempotent', async () => {
      const issued = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: { action: 'test' },
      });
      const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };

      // Consume the ticket
      const redeemed = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/redeem',
        headers: { 'x-trindade-ticket': ticket },
      });
      assert.equal(redeemed.statusCode, 200);

      // Store result on consumed ticket
      const firstPost = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/result',
        headers: { 'x-trindade-ticket': ticket },
        payload: { data: { lancamento: 100 } },
      });
      assert.equal(firstPost.statusCode, 200);
      assert.deepEqual(firstPost.json(), { ok: true, attemptId, snapshotId: null });
      assert.equal(firstPost.headers['cache-control'], 'no-store');

      // Identical retry is idempotent; a different result conflicts (immutable).
      const secondPost = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/result',
        headers: { 'x-trindade-ticket': ticket },
        payload: { data: { lancamento: 100 } },
      });
      assert.equal(secondPost.statusCode, 200);
      const conflict = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/result',
        headers: { 'x-trindade-ticket': ticket },
        payload: { data: { lancamento: 200 } },
      });
      assert.equal(conflict.statusCode, 409);

      // Verify GET last-result returns updated result
      const lastResult = await app.inject({
        method: 'GET',
        url: `/api/integration/aero/bridge-tickets/last-result?action=test&attemptId=${attemptId}`,
        headers: auth(wilkinToken),
      });
      assert.equal(lastResult.statusCode, 200);
      assert.deepEqual(lastResult.json(), { data: { lancamento: 100 }, attemptId, action: 'test' });
    });

    it('GET last-result selects the exact server attempt without exposing stale or foreign results', async () => {
      const issue = async () => {
        const response = await app.inject({
          method: 'POST', url: '/api/integration/aero/bridge-tickets', headers: auth(wilkinToken),
          payload: { action: 'movimentos', date: getSaoPauloDateString(), sides: ['E'], callbackPath: '/salida-history' },
        });
        assert.equal(response.statusCode, 201, response.body);
        return response.json() as { ticket: string; attemptId: string };
      };
      const redeemAndSave = async (issued: { ticket: string }, data: unknown) => {
        await app.inject({ method: 'POST', url: '/api/integration/aero/bridge-tickets/redeem', headers: { 'x-trindade-ticket': issued.ticket } });
        return app.inject({ method: 'POST', url: '/api/integration/aero/bridge-tickets/result', headers: { 'x-trindade-ticket': issued.ticket }, payload: { data } });
      };
      const old = await issue();
      await redeemAndSave(old, { result: 'old' });
      const newer = await issue();
      const missing = await app.inject({ method: 'GET', url: `/api/integration/aero/bridge-tickets/last-result?action=movimentos&attemptId=${newer.attemptId}`, headers: auth(wilkinToken) });
      assert.equal(missing.statusCode, 404);
      await redeemAndSave(newer, { result: 'new' });
      const exact = await app.inject({ method: 'GET', url: `/api/integration/aero/bridge-tickets/last-result?action=movimentos&attemptId=${old.attemptId}`, headers: auth(wilkinToken) });
      assert.equal(exact.statusCode, 200);
      assert.deepEqual(exact.json(), { data: { result: 'old' }, attemptId: old.attemptId, action: 'movimentos' });
      const foreign = await app.inject({ method: 'GET', url: `/api/integration/aero/bridge-tickets/last-result?action=movimentos&attemptId=${old.attemptId}`, headers: auth(workerToken) });
      assert.equal(foreign.statusCode, 404);
      const legacy = await app.inject({ method: 'GET', url: '/api/integration/aero/bridge-tickets/last-result?action=movimentos', headers: auth(wilkinToken) });
      assert.equal(legacy.statusCode, 400, 'attemptId is required; no fallback to latest');
    });

    it('never overwrites a correlated movements result with a different replay', async () => {
      const issued = await app.inject({
        method: 'POST', url: '/api/integration/aero/bridge-tickets', headers: auth(wilkinToken),
        payload: { action: 'movimentos', date: getSaoPauloDateString(), sides: ['E'], callbackPath: '/salida-history' },
      });
      assert.equal(issued.statusCode, 201);
      const { ticket: token, attemptId: replayAttempt } = issued.json() as { ticket: string; attemptId: string };
      await app.inject({ method: 'POST', url: '/api/integration/aero/bridge-tickets/redeem', headers: { 'x-trindade-ticket': token } });
      const save = (data: unknown) => app.inject({ method: 'POST', url: '/api/integration/aero/bridge-tickets/result', headers: { 'x-trindade-ticket': token }, payload: { data } });
      assert.equal((await save({ value: 'original' })).statusCode, 200);
      assert.equal((await save({ value: 'original' })).statusCode, 200);
      assert.equal((await save({ value: 'replacement' })).statusCode, 409);
      const stored = await app.inject({ method: 'GET', url: `/api/integration/aero/bridge-tickets/last-result?action=movimentos&attemptId=${replayAttempt}`, headers: auth(wilkinToken) });
      assert.equal(stored.statusCode, 200);
      assert.deepEqual(stored.json(), { data: { value: 'original' }, attemptId: replayAttempt, action: 'movimentos' });
    });

    it('GET /bridge-tickets/last-result requires session authentication (401)', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/integration/aero/bridge-tickets/last-result?action=entrada&attemptId=x',
      });
      assert.equal(response.statusCode, 401);
    });

    it('GET /bridge-tickets/last-result validates action query parameter (400)', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/integration/aero/bridge-tickets/last-result?action=invalid_action',
        headers: auth(wilkinToken),
      });
      assert.equal(response.statusCode, 400);
    });

    it('GET /bridge-tickets/last-result returns 404 when result is outside 15-minute window', async () => {
      const issued = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(wilkinToken),
        payload: { action: 'movimentos', date: getSaoPauloDateString(), sides: ['E'] },
      });
      const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };
      await app.inject({ method: 'POST', url: '/api/integration/aero/bridge-tickets/redeem', headers: { 'x-trindade-ticket': ticket } });
      await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/result',
        headers: { 'x-trindade-ticket': ticket },
        payload: { data: { seat: 'old' } },
      });

      db.prepare('UPDATE aero_bridge_tickets SET result_at = ? WHERE attempt_id = ?').run(new Date(Date.now() - 16 * 60_000).toISOString(), attemptId);

      const response = await app.inject({
        method: 'GET',
        url: `/api/integration/aero/bridge-tickets/last-result?action=movimentos&attemptId=${attemptId}`,
        headers: auth(wilkinToken),
      });
      assert.equal(response.statusCode, 404);
      assert.equal(response.json().code, 'AERO_TICKET_RESULT_NOT_FOUND');
    });

    it('GET /bridge-tickets/last-result never returns another user result', async () => {
      await configureAs(workerToken, 'WORKER');

      const issued = await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets',
        headers: auth(workerToken),
        payload: { action: 'test' },
      });
      const { ticket, attemptId } = issued.json() as { ticket: string; attemptId: string };
      await app.inject({ method: 'POST', url: '/api/integration/aero/bridge-tickets/redeem', headers: { 'x-trindade-ticket': ticket } });
      await app.inject({
        method: 'POST',
        url: '/api/integration/aero/bridge-tickets/result',
        headers: { 'x-trindade-ticket': ticket },
        payload: { data: { secretWorkerData: true } },
      });

      // Wilkin requests the result for action test
      const wilkinResponse = await app.inject({
        method: 'GET',
        url: `/api/integration/aero/bridge-tickets/last-result?action=test&attemptId=${attemptId}`,
        headers: auth(wilkinToken),
      });
      assert.equal(wilkinResponse.statusCode, 404);
      assert.equal(wilkinResponse.json().code, 'AERO_TICKET_RESULT_NOT_FOUND');

      // Worker requests their own result
      const workerResponse = await app.inject({
        method: 'GET',
        url: `/api/integration/aero/bridge-tickets/last-result?action=test&attemptId=${attemptId}`,
        headers: auth(workerToken),
      });
      assert.equal(workerResponse.statusCode, 200);
      assert.deepEqual(workerResponse.json(), { data: { secretWorkerData: true }, attemptId, action: 'test' });
    });
  });
});
