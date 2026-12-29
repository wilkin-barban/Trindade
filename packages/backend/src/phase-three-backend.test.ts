import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';

import { buildTemperatureReadings, buildTestApp, type TestFixtures } from './test-helper.js';
import { getSaoPauloDateString } from './utils/date.js';
import { migrateDatabase } from './db/migrations.js';

/**
 * Fase 3, frente backend: idempotencia en creaciones críticas, bloqueo ERP
 * con override auditado, reauth/vault y Salida multi-viaje >8.
 *
 * El helper simula el cliente Fase 3 (UUID nuevo por POST crítico sin clave);
 * aquí la clave se manda explícita, y la ausencia se prueba con cabecera vacía.
 */
describe('phase three backend', () => {
  let app: FastifyInstance;
  let db: Database.Database;
  let fixtures: TestFixtures;
  let adminToken: string;
  let workerToken: string;
  const today = getSaoPauloDateString();

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });
  const admin = () => auth(adminToken);
  const worker = () => auth(workerToken);
  const key = () => randomUUID();

  const fakeJpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
    0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
    0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
  ]);

  function multipart(data: Buffer) {
    const boundary = `----P3Boundary${randomUUID()}`;
    const CRLF = '\r\n';
    return {
      boundary,
      body: Buffer.concat([
        Buffer.from(`--${boundary}${CRLF}`),
        Buffer.from(`Content-Disposition: form-data; name="file"; filename="photo.jpg"${CRLF}`),
        Buffer.from(`Content-Type: image/jpeg${CRLF}${CRLF}`),
        data,
        Buffer.from(`${CRLF}--${boundary}--${CRLF}`),
      ]),
    };
  }

  async function login(username: string, password: string): Promise<string> {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    assert.equal(res.statusCode, 200, res.body);
    return JSON.parse(res.body).token as string;
  }

  const count = (sql: string, ...params: unknown[]) =>
    (db.prepare(sql).get(...(params as never[])) as { total: number }).total;

  before(async () => {
    const built = await buildTestApp();
    app = built.app;
    db = built.db;
    fixtures = built.fixtures;
    adminToken = await login(fixtures.admin.username, fixtures.admin.password);
    workerToken = await login(fixtures.worker.username, fixtures.worker.password);
  });

  after(async () => {
    await app.close();
    db.close();
  });

  describe('idempotencia: Masas', () => {
    const payload = () => ({ date: today, product_code: '1045', boxes: 3 });

    it('replay con misma clave y payload no duplica', async () => {
      const k = key();
      const before = count('SELECT COUNT(*) AS total FROM massa_launches');
      const first = await app.inject({
        method: 'POST', url: '/api/massas-launch',
        headers: { ...admin(), 'idempotency-key': k }, payload: payload(),
      });
      assert.equal(first.statusCode, 201, first.body);
      const replay = await app.inject({
        method: 'POST', url: '/api/massas-launch',
        headers: { ...admin(), 'idempotency-key': k }, payload: payload(),
      });
      assert.equal(replay.statusCode, 201, replay.body);
      assert.deepEqual(JSON.parse(replay.body), JSON.parse(first.body));
      assert.equal(count('SELECT COUNT(*) AS total FROM massa_launches'), before + 1);
    });

    it('misma clave con otro payload es 409 idempotency.conflict', async () => {
      const k = key();
      const first = await app.inject({
        method: 'POST', url: '/api/massas-launch',
        headers: { ...admin(), 'idempotency-key': k }, payload: payload(),
      });
      assert.equal(first.statusCode, 201, first.body);
      const conflict = await app.inject({
        method: 'POST', url: '/api/massas-launch',
        headers: { ...admin(), 'idempotency-key': k },
        payload: { date: today, product_code: '1045', boxes: 4 },
      });
      assert.equal(conflict.statusCode, 409, conflict.body);
      assert.equal(JSON.parse(conflict.body).code, 'idempotency.conflict');
    });

    it('sin clave 400 key_required y clave no-UUID 400 key_invalid', async () => {
      const missing = await app.inject({
        method: 'POST', url: '/api/massas-launch',
        headers: { ...admin(), 'idempotency-key': '' }, payload: payload(),
      });
      assert.equal(missing.statusCode, 400, missing.body);
      assert.equal(JSON.parse(missing.body).code, 'idempotency.key_required');

      const invalid = await app.inject({
        method: 'POST', url: '/api/massas-launch',
        headers: { ...admin(), 'idempotency-key': 'no-es-uuid' }, payload: payload(),
      });
      assert.equal(invalid.statusCode, 400, invalid.body);
      assert.equal(JSON.parse(invalid.body).code, 'idempotency.key_invalid');
    });

    it('concurrencia con la misma clave crea una sola fila', async () => {
      const k = key();
      const before = count('SELECT COUNT(*) AS total FROM massa_launches');
      const send = () => app.inject({
        method: 'POST', url: '/api/massas-launch',
        headers: { ...admin(), 'idempotency-key': k },
        payload: { date: today, product_code: '1047', boxes: 2 },
      });
      const [a, b] = await Promise.all([send(), send()]);
      assert.equal(a.statusCode, 201, a.body);
      assert.equal(b.statusCode, 201, b.body);
      assert.deepEqual(JSON.parse(a.body), JSON.parse(b.body));
      assert.equal(count('SELECT COUNT(*) AS total FROM massa_launches'), before + 1);
    });

    it('la misma clave en otro usuario no colisiona', async () => {
      const k = key();
      const mine = await app.inject({
        method: 'POST', url: '/api/massas-launch',
        headers: { ...admin(), 'idempotency-key': k },
        payload: { date: today, product_code: '1045', boxes: 1 },
      });
      assert.equal(mine.statusCode, 201, mine.body);
      const theirs = await app.inject({
        method: 'POST', url: '/api/massas-launch',
        headers: { ...worker(), 'idempotency-key': k },
        payload: { date: today, product_code: '1045', boxes: 9 },
      });
      assert.equal(theirs.statusCode, 201, theirs.body);
    });
  });

  describe('idempotencia: Salida, reportes, Loading y fotos', () => {
    it('Salida: replay y conflicto', async () => {
      const k = key();
      const payload = { items: [{ code: '1357', quantity: 7 }] };
      const before = count('SELECT COUNT(*) AS total FROM salida_movements');
      const first = await app.inject({
        method: 'POST', url: '/api/salida',
        headers: { ...admin(), 'idempotency-key': k }, payload,
      });
      assert.equal(first.statusCode, 201, first.body);
      const replay = await app.inject({
        method: 'POST', url: '/api/salida',
        headers: { ...admin(), 'idempotency-key': k }, payload,
      });
      assert.equal(replay.statusCode, 201, replay.body);
      assert.equal(JSON.parse(replay.body).movement.id, JSON.parse(first.body).movement.id);
      assert.equal(count('SELECT COUNT(*) AS total FROM salida_movements'), before + 1);

      const conflict = await app.inject({
        method: 'POST', url: '/api/salida',
        headers: { ...admin(), 'idempotency-key': k },
        payload: { items: [{ code: '1357', quantity: 8 }] },
      });
      assert.equal(conflict.statusCode, 409, conflict.body);
      assert.equal(JSON.parse(conflict.body).code, 'idempotency.conflict');

      const missing = await app.inject({
        method: 'POST', url: '/api/salida',
        headers: { ...admin(), 'idempotency-key': '' }, payload,
      });
      assert.equal(missing.statusCode, 400, missing.body);
      assert.equal(JSON.parse(missing.body).code, 'idempotency.key_required');
    });

    it('reportes: el reintento devuelve el reporte, no "ya existe"', async () => {
      const k = key();
      const payload = {
        turno: 'tarde',
        notes: 'Fase tres',
        temperatures: buildTemperatureReadings(db),
      };
      const first = await app.inject({
        method: 'POST', url: '/api/reports',
        headers: { ...admin(), 'idempotency-key': k }, payload,
      });
      assert.equal(first.statusCode, 201, first.body);
      const replay = await app.inject({
        method: 'POST', url: '/api/reports',
        headers: { ...admin(), 'idempotency-key': k }, payload,
      });
      assert.equal(replay.statusCode, 201, replay.body);
      assert.equal(JSON.parse(replay.body).report.id, JSON.parse(first.body).report.id);

      const conflict = await app.inject({
        method: 'POST', url: '/api/reports',
        headers: { ...admin(), 'idempotency-key': k },
        payload: { ...payload, notes: 'Otra nota' },
      });
      assert.equal(conflict.statusCode, 409, conflict.body);
      assert.equal(JSON.parse(conflict.body).code, 'idempotency.conflict');
    });

    it('Loading: replay, conflicto y rechazo no memorizado', async () => {
      const delta = (3 - new Date(`${today}T12:00:00Z`).getUTCDay() + 7) % 7 || 7;
      const wednesday = new Date(`${today}T12:00:00Z`);
      wednesday.setUTCDate(wednesday.getUTCDate() + delta);
      const scheduleDate = wednesday.toISOString().slice(0, 10);
      const casaDriverId = (db.prepare("SELECT id FROM drivers WHERE driver_type = 'casa' ORDER BY id LIMIT 1").get() as { id: number }).id;
      const vehicleId = (db.prepare("SELECT id FROM vehicles WHERE license_plate = 'BDG'").get() as { id: number }).id;
      const payload = {
        schedule_date: scheduleDate,
        time_slot: '05:00',
        driver_type: 'casa',
        driver_id: casaDriverId,
        vehicle_id: vehicleId,
      };
      const k = key();
      const first = await app.inject({
        method: 'POST', url: '/api/loading/schedules',
        headers: { ...admin(), 'idempotency-key': k }, payload,
      });
      assert.equal(first.statusCode, 201, first.body);
      const replay = await app.inject({
        method: 'POST', url: '/api/loading/schedules',
        headers: { ...admin(), 'idempotency-key': k }, payload,
      });
      assert.equal(replay.statusCode, 201, replay.body);
      assert.deepEqual(JSON.parse(replay.body), JSON.parse(first.body));

      const conflict = await app.inject({
        method: 'POST', url: '/api/loading/schedules',
        headers: { ...admin(), 'idempotency-key': k },
        payload: { ...payload, time_slot: '06:00' },
      });
      assert.equal(conflict.statusCode, 409, conflict.body);
      assert.equal(JSON.parse(conflict.body).code, 'idempotency.conflict');

      // Un rechazo de negocio no se memoriza: corregir con la misma clave no es conflicto.
      const k2 = key();
      const rejected = await app.inject({
        method: 'POST', url: '/api/loading/schedules',
        headers: { ...admin(), 'idempotency-key': k2 },
        payload: { ...payload, driver_id: 999999 },
      });
      assert.notEqual(rejected.statusCode, 201, rejected.body);
      const friday = new Date(wednesday);
      friday.setUTCDate(friday.getUTCDate() + 2);
      const corrected = await app.inject({
        method: 'POST', url: '/api/loading/schedules',
        headers: { ...admin(), 'idempotency-key': k2 },
        payload: { ...payload, schedule_date: friday.toISOString().slice(0, 10), time_slot: '07:00' },
      });
      assert.equal(corrected.statusCode, 201, corrected.body);
    });

    it('foto de Salida: replay no consume cupo y otros bytes conflictúan', async () => {
      const created = await app.inject({
        method: 'POST', url: '/api/salida', headers: admin(),
        payload: { items: [{ code: '1356', quantity: 2 }] },
      });
      assert.equal(created.statusCode, 201, created.body);
      const movementId = JSON.parse(created.body).movement.id as number;

      const k = key();
      const upload = (data: Buffer) => {
        const { body, boundary } = multipart(data);
        return app.inject({
          method: 'POST', url: `/api/salida/${movementId}/photos`,
          headers: {
            ...admin(),
            'content-type': `multipart/form-data; boundary=${boundary}`,
            'idempotency-key': k,
          },
          payload: body,
        });
      };
      const first = await upload(fakeJpeg);
      assert.equal(first.statusCode, 201, first.body);
      const replay = await upload(fakeJpeg);
      assert.equal(replay.statusCode, 201, replay.body);
      assert.equal(JSON.parse(replay.body).photo.id, JSON.parse(first.body).photo.id);
      assert.equal(count('SELECT COUNT(*) AS total FROM salida_photos WHERE movement_id = ?', movementId), 1);

      const other = Buffer.concat([fakeJpeg, Buffer.from([0x00])]);
      const conflict = await upload(other);
      assert.equal(conflict.statusCode, 409, conflict.body);
      assert.equal(JSON.parse(conflict.body).code, 'idempotency.conflict');
    });
  });

  describe('bloqueo ERP y override: Masas', () => {
    async function launchMassas(boxes = 2): Promise<number> {
      const res = await app.inject({
        method: 'POST', url: '/api/massas-launch', headers: admin(),
        payload: { date: today, product_code: '1045', boxes },
      });
      assert.equal(res.statusCode, 201, res.body);
      return JSON.parse(res.body).created[0].id as number;
    }

    const put = (id: number, headers: Record<string, string>, boxes = 5) =>
      app.inject({ method: 'PUT', url: `/api/massas-launch/${id}`, headers, payload: { boxes } });
    const del = (id: number, headers: Record<string, string>) =>
      app.inject({ method: 'DELETE', url: `/api/massas-launch/${id}`, headers });

    it('claim activo bloquea editar y borrar con erp.locked', async () => {
      const id = await launchMassas();
      const now = new Date();
      db.prepare(
        `INSERT INTO massa_launch_dispatches (launch_id, user_id, claimed_at, expires_at, attempt_id)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(id, fixtures.admin.id, now.toISOString(), new Date(now.getTime() + 600_000).toISOString(), 'p3-attempt');

      const edited = await put(id, admin());
      assert.equal(edited.statusCode, 409, edited.body);
      assert.equal(JSON.parse(edited.body).code, 'erp.locked');
      assert.ok(JSON.parse(edited.body).details.reasons.includes('claim-active'));

      const deleted = await del(id, admin());
      assert.equal(deleted.statusCode, 409, deleted.body);
      assert.equal(JSON.parse(deleted.body).code, 'erp.locked');
    });

    it('conciliado por espejo bloquea siempre: ni el override de administrador lo sortea', async () => {
      // Regla de Wilkin (21/12/2026): con el asiento presente en el ERP, el
      // lanzamiento no se desbloquea, no se edita y no se borra, sin excepción.
      // 7 cajas: cantidad única del día, para que ningún lanzamiento previo consuma el asiento.
      const id = await launchMassas(7);
      // 1045 = 10 un/cx: el asiento E de 70 unidades del propio operador concilia.
      db.prepare(
        `INSERT INTO aero_movements
           (movement_date, ent_lan, product_code, product_desc, quantity, entry_date, operator_name, movement_type, synced_at)
         VALUES (?, ?, '1045', 'MASSA', 70, ?, ?, 'E', ?)`,
      ).run(today, 910001, today, fixtures.admin.username.toUpperCase(), new Date().toISOString());

      const blocked = await put(id, admin());
      assert.equal(blocked.statusCode, 409, blocked.body);
      assert.equal(JSON.parse(blocked.body).code, 'erp.locked');
      assert.ok(JSON.parse(blocked.body).details.reasons.includes('reconciled'));
      assert.equal(JSON.parse(blocked.body).details.absolute, true);

      // Override incompleto: 400 estable (la validación del flujo sigue viva).
      const noReason = await put(id, { ...admin(), 'x-admin-override': 'true' });
      assert.equal(noReason.statusCode, 400, noReason.body);
      assert.equal(JSON.parse(noReason.body).code, 'erp.override_reason_required');

      // No-admin con override bien formado: 403.
      const forbidden = await put(id, {
        ...worker(), 'x-admin-override': 'true', 'x-override-reason': 'correccion de planta',
      });
      assert.equal(forbidden.statusCode, 403, forbidden.body);
      assert.equal(JSON.parse(forbidden.body).code, 'erp.override_forbidden');

      // Admin con override + motivo: TAMBIÉN 409 absoluto; el lanzamiento no
      // cambia y no queda auditoría de override.
      const refused = await put(id, {
        ...admin(), 'x-admin-override': 'true', 'x-override-reason': 'cajas mal cargadas',
      }, 6);
      assert.equal(refused.statusCode, 409, refused.body);
      assert.equal(JSON.parse(refused.body).code, 'erp.locked');
      assert.equal(JSON.parse(refused.body).details.absolute, true);
      assert.ok(JSON.parse(refused.body).details.reasons.includes('reconciled'));
      const boxes = (db.prepare('SELECT boxes FROM massa_launches WHERE id = ?').get(id) as { boxes: number }).boxes;
      assert.equal(boxes, 7, 'el lanzamiento conciliado no se editó');
      assert.equal(
        count(`SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'erp_lock_override' AND entity_type = 'massa_launch' AND entity_id = ?`, id),
        0,
        'sin auditoría de override: el desbloqueo no ocurrió',
      );

      // Borrar con override: también 409 absoluto.
      const refusedDelete = await del(id, {
        ...admin(), 'x-admin-override': 'true', 'x-override-reason': 'cajas mal cargadas',
      });
      assert.equal(refusedDelete.statusCode, 409, refusedDelete.body);
      assert.equal(JSON.parse(refusedDelete.body).details.absolute, true);
    });

    it('claim activo: el override auditado del administrador sigue funcionando', async () => {
      // El claim es un viaje en curso, sin asiento todavía: es el caso
      // legítimo que el override conserva.
      const id = await launchMassas(14);
      const now = new Date();
      db.prepare(
        `INSERT INTO massa_launch_dispatches (launch_id, user_id, claimed_at, expires_at, attempt_id)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(id, fixtures.admin.id, now.toISOString(), new Date(now.getTime() + 600_000).toISOString(), 'p3-attempt-override');

      const allowed = await put(id, {
        ...admin(), 'x-admin-override': 'true', 'x-override-reason': 'corregir durante el viaje',
      }, 15);
      assert.equal(allowed.statusCode, 200, allowed.body);
      const audit = db.prepare(
        `SELECT details FROM audit_logs
          WHERE action = 'erp_lock_override' AND entity_type = 'massa_launch' AND entity_id = ?
          ORDER BY id DESC LIMIT 1`,
      ).get(id) as { details: string } | undefined;
      assert.ok(audit, 'override auditado');
      assert.ok(JSON.parse(audit.details).lockReasons.includes('claim-active'));
    });

    const insertMassasUnit = (
      launchId: number,
      status: 'uncertain' | 'confirmed' | 'reconciled',
      boxes: number,
      entLan?: number,
    ) => {
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO aero_dispatch_units
           (attempt_id, unit_index, kind, source, user_id, movement_date, side, launch_ids,
            movement_id, item_ids, product_code, quantity, operator_names, status, armed_at,
            uncertain_since, resolved_at, resolved_ent_lan, created_at, updated_at)
         VALUES (?, 0, 'massas', 'android_claim', ?, ?, 'E', ?, NULL, '[]', '1045', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        `p3-unit-${status}-${launchId}`, fixtures.admin.id, today, JSON.stringify([launchId]),
        boxes * 10, JSON.stringify([fixtures.admin.username]), status, nowIso,
        status === 'uncertain' ? nowIso : null,
        status === 'reconciled' ? nowIso : null,
        entLan ?? null, nowIso, nowIso,
      );
    };

    it('unidad confirmada por el ERP bloquea siempre: ni el override la sortea', async () => {
      const id = await launchMassas(11);
      insertMassasUnit(id, 'confirmed', 11);

      const blocked = await put(id, admin());
      assert.equal(blocked.statusCode, 409, blocked.body);
      assert.ok(JSON.parse(blocked.body).details.reasons.includes('erp-confirmed'));
      assert.equal(JSON.parse(blocked.body).details.absolute, true);

      const refused = await del(id, {
        ...admin(), 'x-admin-override': 'true', 'x-override-reason': 'cajas mal cargadas',
      });
      assert.equal(refused.statusCode, 409, refused.body);
      assert.equal(JSON.parse(refused.body).details.absolute, true);
      assert.ok(JSON.parse(refused.body).details.reasons.includes('erp-confirmed'));
    });

    it('unidad conciliada bloquea siempre: ni el override la sortea', async () => {
      const id = await launchMassas(12);
      insertMassasUnit(id, 'reconciled', 12, 910050);

      const refused = await put(id, {
        ...admin(), 'x-admin-override': 'true', 'x-override-reason': 'cajas mal cargadas',
      }, 9);
      assert.equal(refused.statusCode, 409, refused.body);
      assert.equal(JSON.parse(refused.body).details.absolute, true);
      assert.ok(JSON.parse(refused.body).details.reasons.includes('reconciled'));
    });

    it('unidad incierta: el override auditado sigue funcionando', async () => {
      // Incierto no es asiento probado: el Administrador puede asumir la
      // corrección con motivo, como hasta ahora.
      const id = await launchMassas(13);
      insertMassasUnit(id, 'uncertain', 13);

      const blocked = await put(id, admin());
      assert.equal(blocked.statusCode, 409, blocked.body);
      assert.ok(JSON.parse(blocked.body).details.reasons.includes('erp-uncertain'));
      assert.notEqual(JSON.parse(blocked.body).details.absolute, true);

      const allowed = await put(id, {
        ...admin(), 'x-admin-override': 'true', 'x-override-reason': 'verificado en planta',
      }, 10);
      assert.equal(allowed.statusCode, 200, allowed.body);
      const audit = db.prepare(
        `SELECT details FROM audit_logs
          WHERE action = 'erp_lock_override' AND entity_type = 'massa_launch' AND entity_id = ?
          ORDER BY id DESC LIMIT 1`,
      ).get(id) as { details: string } | undefined;
      assert.ok(audit, 'override auditado');
      assert.ok(JSON.parse(audit.details).lockReasons.includes('erp-uncertain'));
    });

    it('asiento importado (ent_lan) bloquea como erp-sent y es absoluto: ni el override lo sortea', async () => {
      // Ampliación de Wilkin (21/12/2026): el lanzamiento importado ES el
      // asiento del ERP, aunque el espejo ya no lo traiga; su bloqueo no
      // admite desbloqueo de Administrador ni para editar ni para borrar.
      const id = await launchMassas(1);
      db.prepare('UPDATE massa_launches SET ent_lan = ? WHERE id = ?').run(910002, id);
      const blocked = await del(id, admin());
      assert.equal(blocked.statusCode, 409, blocked.body);
      assert.equal(JSON.parse(blocked.body).code, 'erp.locked');
      assert.ok(JSON.parse(blocked.body).details.reasons.includes('erp-sent'));
      assert.equal(JSON.parse(blocked.body).details.absolute, true);

      const refusedDelete = await del(id, {
        ...admin(), 'x-admin-override': 'true', 'x-override-reason': 'cajas mal cargadas',
      });
      assert.equal(refusedDelete.statusCode, 409, refusedDelete.body);
      assert.equal(JSON.parse(refusedDelete.body).details.absolute, true);
      assert.ok(JSON.parse(refusedDelete.body).details.reasons.includes('erp-sent'));

      const refusedEdit = await put(id, {
        ...admin(), 'x-admin-override': 'true', 'x-override-reason': 'cajas mal cargadas',
      }, 9);
      assert.equal(refusedEdit.statusCode, 409, refusedEdit.body);
      assert.equal(JSON.parse(refusedEdit.body).details.absolute, true);
    });
  });

  describe('bloqueo ERP y override: Salida', () => {
    async function launchSalida(items: { code: string; quantity: number }[]): Promise<number> {
      const res = await app.inject({
        method: 'POST', url: '/api/salida', headers: admin(), payload: { items },
      });
      assert.equal(res.statusCode, 201, res.body);
      return JSON.parse(res.body).movement.id as number;
    }

    const delMovement = (id: number, headers: Record<string, string>) =>
      app.inject({ method: 'DELETE', url: `/api/salida/${id}`, headers });

    it('veredicto sent y partial bloquean el borrado y son absolutos: ni el override los sortea', async () => {
      // Ampliación de Wilkin (21/12/2026): el veredicto registrado ya es la
      // aceptación del ERP de todo o parte del movimiento, aunque ninguna
      // unidad ni el espejo lo prueben por separado; sin desbloqueo posible.
      for (const [status, reason] of [['sent', 'erp-sent'], ['partial', 'erp-partial']] as const) {
        const id = await launchSalida([{ code: '1355', quantity: 3 }]);
        db.prepare('UPDATE salida_movements SET erp_status = ? WHERE id = ?').run(status, id);
        const blocked = await delMovement(id, admin());
        assert.equal(blocked.statusCode, 409, blocked.body);
        assert.equal(JSON.parse(blocked.body).code, 'erp.locked');
        assert.ok(JSON.parse(blocked.body).details.reasons.includes(reason));
        assert.equal(JSON.parse(blocked.body).details.absolute, true);

        const refused = await delMovement(id, {
          ...admin(), 'x-admin-override': 'true', 'x-override-reason': 'correccion de planta',
        });
        assert.equal(refused.statusCode, 409, refused.body);
        assert.equal(JSON.parse(refused.body).details.absolute, true);
        assert.ok(JSON.parse(refused.body).details.reasons.includes(reason));
        assert.equal(count('SELECT COUNT(*) AS total FROM salida_movements WHERE id = ?', id), 1);
      }
    });

    it('conciliado total y parcial por espejo bloquean', async () => {
      const total = await launchSalida([{ code: '1358', quantity: 11 }]);
      db.prepare(
        `INSERT INTO aero_movements
           (movement_date, ent_lan, product_code, product_desc, quantity, entry_date, operator_name, movement_type, synced_at)
         VALUES (?, ?, '1358', 'SALIDA', 11, ?, ?, 'S', ?)`,
      ).run(today, 910101, today, fixtures.admin.username.toUpperCase(), new Date().toISOString());
      const blockedTotal = await delMovement(total, admin());
      assert.equal(blockedTotal.statusCode, 409, blockedTotal.body);
      assert.ok(JSON.parse(blockedTotal.body).details.reasons.includes('reconciled'));
      assert.equal(JSON.parse(blockedTotal.body).details.absolute, true);

      // Regla de Wilkin (21/12/2026): conciliado no se desbloquea ni siendo
      // Administrador con motivo; el override también recibe 409 absoluto.
      const refusedTotal = await delMovement(total, {
        ...admin(), 'x-admin-override': 'true', 'x-override-reason': 'correccion de planta',
      });
      assert.equal(refusedTotal.statusCode, 409, refusedTotal.body);
      assert.equal(JSON.parse(refusedTotal.body).details.absolute, true);

      const partial = await launchSalida([
        { code: '1359', quantity: 4 },
        { code: '1361', quantity: 6 },
      ]);
      db.prepare(
        `INSERT INTO aero_movements
           (movement_date, ent_lan, product_code, product_desc, quantity, entry_date, operator_name, movement_type, synced_at)
         VALUES (?, ?, '1359', 'SALIDA', 4, ?, ?, 'S', ?)`,
      ).run(today, 910102, today, fixtures.admin.username.toUpperCase(), new Date().toISOString());
      const blockedPartial = await delMovement(partial, admin());
      assert.equal(blockedPartial.statusCode, 409, blockedPartial.body);
      assert.ok(JSON.parse(blockedPartial.body).details.reasons.includes('reconciled-partial'));
      assert.equal(JSON.parse(blockedPartial.body).details.absolute, true);

      // Parcial también es absoluto: el item conciliado ya tiene su asiento
      // en el ERP y borrar el movimiento lo dejaría sin registro local.
      const refusedPartial = await delMovement(partial, {
        ...admin(), 'x-admin-override': 'true', 'x-override-reason': 'correccion de planta',
      });
      assert.equal(refusedPartial.statusCode, 409, refusedPartial.body);
      assert.equal(JSON.parse(refusedPartial.body).details.absolute, true);
      assert.ok(JSON.parse(refusedPartial.body).details.reasons.includes('reconciled-partial'));
    });

    const insertSalidaUnit = (
      movementId: number,
      itemId: number,
      status: 'uncertain' | 'confirmed' | 'reconciled',
      productCode: string,
      quantity: number,
      entLan?: number,
    ) => {
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO aero_dispatch_units
           (attempt_id, unit_index, kind, source, user_id, movement_date, side, launch_ids,
            movement_id, item_ids, product_code, quantity, operator_names, status, armed_at,
            uncertain_since, resolved_at, resolved_ent_lan, created_at, updated_at)
         VALUES (?, 0, 'salida', 'android_claim', ?, ?, 'S', '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        `p3-salida-unit-${status}-${movementId}`, fixtures.admin.id, today, movementId,
        JSON.stringify([itemId]), productCode, quantity,
        JSON.stringify([fixtures.admin.username]), status, nowIso,
        status === 'uncertain' ? nowIso : null,
        status === 'reconciled' ? nowIso : null,
        entLan ?? null, nowIso, nowIso,
      );
    };

    const firstItemId = (movementId: number): number =>
      (db.prepare('SELECT id FROM salida_movement_items WHERE movement_id = ? ORDER BY id LIMIT 1').get(movementId) as { id: number }).id;

    it('unidad de salida confirmada por el ERP bloquea siempre: ni el override la sortea', async () => {
      const id = await launchSalida([{ code: '1625', quantity: 5 }]);
      insertSalidaUnit(id, firstItemId(id), 'confirmed', '1625', 5);

      const refused = await delMovement(id, {
        ...admin(), 'x-admin-override': 'true', 'x-override-reason': 'correccion de planta',
      });
      assert.equal(refused.statusCode, 409, refused.body);
      assert.equal(JSON.parse(refused.body).details.absolute, true);
      assert.ok(JSON.parse(refused.body).details.reasons.includes('erp-confirmed'));
      assert.equal(count('SELECT COUNT(*) AS total FROM salida_movements WHERE id = ?', id), 1);
    });

    it('unidad de salida conciliada bloquea siempre: ni el override la sortea', async () => {
      const id = await launchSalida([{ code: '1528', quantity: 7 }]);
      insertSalidaUnit(id, firstItemId(id), 'reconciled', '1528', 7, 910150);

      const refused = await delMovement(id, {
        ...admin(), 'x-admin-override': 'true', 'x-override-reason': 'correccion de planta',
      });
      assert.equal(refused.statusCode, 409, refused.body);
      assert.equal(JSON.parse(refused.body).details.absolute, true);
      assert.ok(JSON.parse(refused.body).details.reasons.includes('reconciled'));
    });

    it('unidad de salida incierta: el override auditado sigue funcionando', async () => {
      const id = await launchSalida([{ code: '1781', quantity: 9 }]);
      insertSalidaUnit(id, firstItemId(id), 'uncertain', '1781', 9);

      const blocked = await delMovement(id, admin());
      assert.equal(blocked.statusCode, 409, blocked.body);
      assert.ok(JSON.parse(blocked.body).details.reasons.includes('erp-uncertain'));
      assert.notEqual(JSON.parse(blocked.body).details.absolute, true);

      const allowed = await delMovement(id, {
        ...admin(), 'x-admin-override': 'true', 'x-override-reason': 'verificado en planta',
      });
      assert.equal(allowed.statusCode, 200, allowed.body);
      assert.equal(count('SELECT COUNT(*) AS total FROM salida_movements WHERE id = ?', id), 0);
      const audit = db.prepare(
        `SELECT details FROM audit_logs
          WHERE action = 'erp_lock_override' AND entity_type = 'salida_movement' AND entity_id = ?
          ORDER BY id DESC LIMIT 1`,
      ).get(id) as { details: string } | undefined;
      assert.ok(audit, 'override auditado');
      assert.ok(JSON.parse(audit.details).lockReasons.includes('erp-uncertain'));
    });

    it('la foto visual se anexa y se quita tras claim, enviado, parcial y conciliado; el movimiento sigue bloqueado', async () => {
      // La foto es control visual de la empresa y viaja en el relatório de WhatsApp: no forma
      // parte del ERP, así que ningún estado ERP la bloquea. Borrar el movimiento sí sigue
      // bloqueado en todos esos estados.
      const upload = (movementId: number, headers: Record<string, string>, idempotencyKey = key()) => {
        const { body, boundary } = multipart(fakeJpeg);
        return app.inject({
          method: 'POST', url: `/api/salida/${movementId}/photos`,
          headers: {
            ...headers,
            'content-type': `multipart/form-data; boundary=${boundary}`,
            'idempotency-key': idempotencyKey,
          },
          payload: body,
        });
      };
      const removePhoto = (photoId: number, headers: Record<string, string>) =>
        app.inject({ method: 'DELETE', url: `/api/salida/photos/${photoId}`, headers });

      // Claim activo: el trabajador anexa y quita la foto; borrar el movimiento sigue 409.
      const claimed = await launchSalida([{ code: '1307', quantity: 2 }]);
      const claim = await app.inject({
        method: 'POST', url: `/api/salida/${claimed}/dispatch-claim`, headers: admin(),
        payload: { itemIds: (db.prepare('SELECT id FROM salida_movement_items WHERE movement_id = ?').all(claimed) as { id: number }[]).map((r) => r.id) },
      });
      assert.equal(claim.statusCode, 200, claim.body);
      const claimPhotoKey = key();
      const claimPhoto = await upload(claimed, worker(), claimPhotoKey);
      assert.equal(claimPhoto.statusCode, 201, claimPhoto.body);
      const claimPhotoId = JSON.parse(claimPhoto.body).photo.id as number;
      // Idempotencia intacta: el reintento con la misma clave devuelve la misma foto.
      const claimReplay = await upload(claimed, worker(), claimPhotoKey);
      assert.equal(claimReplay.statusCode, 201, claimReplay.body);
      assert.equal(JSON.parse(claimReplay.body).photo.id, claimPhotoId);
      assert.equal(count('SELECT COUNT(*) AS total FROM salida_photos WHERE movement_id = ?', claimed), 1);
      assert.equal((await removePhoto(claimPhotoId, worker())).statusCode, 200);
      const blockedClaimDelete = await delMovement(claimed, admin());
      assert.equal(blockedClaimDelete.statusCode, 409, blockedClaimDelete.body);
      assert.equal(JSON.parse(blockedClaimDelete.body).code, 'erp.locked');

      // Enviado y parcial: admin y trabajador anexan/quitan sin override.
      for (const status of ['sent', 'partial'] as const) {
        const id = await launchSalida([{ code: '1355', quantity: 3 }]);
        db.prepare('UPDATE salida_movements SET erp_status = ? WHERE id = ?').run(status, id);
        const attached = await upload(id, worker());
        assert.equal(attached.statusCode, 201, attached.body);
        const photoId = JSON.parse(attached.body).photo.id as number;
        assert.equal((await removePhoto(photoId, admin())).statusCode, 200);
        const blocked = await delMovement(id, admin());
        assert.equal(blocked.statusCode, 409, blocked.body);
        assert.equal(JSON.parse(blocked.body).code, 'erp.locked');
      }

      // Conciliado por espejo: la foto entra, queda en la lectura del día para compartir por
      // WhatsApp (publicUrl presente) y el movimiento sigue sin poder borrarse.
      const reconciled = await launchSalida([{ code: '1361', quantity: 13 }]);
      db.prepare(
        `INSERT INTO aero_movements
           (movement_date, ent_lan, product_code, product_desc, quantity, entry_date, operator_name, movement_type, synced_at)
         VALUES (?, ?, '1361', 'SALIDA', 13, ?, ?, 'S', ?)`,
      ).run(today, 910103, today, fixtures.admin.username.toUpperCase(), new Date().toISOString());
      const reconciledPhoto = await upload(reconciled, worker());
      assert.equal(reconciledPhoto.statusCode, 201, reconciledPhoto.body);
      const day = await app.inject({ method: 'GET', url: `/api/salida?date=${today}`, headers: worker() });
      assert.equal(day.statusCode, 200, day.body);
      const shared = (JSON.parse(day.body).movements as { id: number; photos: { publicUrl?: string }[] }[])
        .find((movement) => movement.id === reconciled);
      assert.equal(shared?.photos.length, 1);
      assert.ok(shared?.photos[0]?.publicUrl, 'la foto conciliada viaja en el relatório compartido');
      const blockedReconciledDelete = await delMovement(reconciled, admin());
      assert.equal(blockedReconciledDelete.statusCode, 409, blockedReconciledDelete.body);
      assert.equal(JSON.parse(blockedReconciledDelete.body).code, 'erp.locked');
    });
  });

  describe('reauth y vault', () => {
    it('POST /api/auth/reauth: cualquier rol con su contraseña, sin tokens', async () => {
      const asWorker = await app.inject({
        method: 'POST', url: '/api/auth/reauth', headers: worker(),
        payload: { password: fixtures.worker.password },
      });
      assert.equal(asWorker.statusCode, 200, asWorker.body);
      assert.deepEqual(JSON.parse(asWorker.body), { ok: true, role: 'Trabalhador' });

      const wrong = await app.inject({
        method: 'POST', url: '/api/auth/reauth', headers: admin(),
        payload: { password: 'no-es-mi-clave' },
      });
      assert.equal(wrong.statusCode, 401, wrong.body);
      assert.equal(JSON.parse(wrong.body).code, 'auth.reauth_failed');

      const ok = await app.inject({
        method: 'POST', url: '/api/auth/reauth', headers: admin(),
        payload: { password: fixtures.admin.password },
      });
      assert.equal(ok.statusCode, 200, ok.body);
      const body = JSON.parse(ok.body);
      assert.deepEqual(body, { ok: true, role: 'Administrador' });
      assert.equal('token' in body, false);
      assert.equal('refreshToken' in body, false);
    });

    it('vault: cada cuenta cambia/borra la suya con current_password; nunca revela', async () => {
      const erpPassword = 'senha-erp-fase-tres';
      const base = { wsUrl: 'http://192.168.25.250:1453/api', username: 'WILKIN', password: erpPassword };

      const asWorker = await app.inject({
        method: 'PUT', url: '/api/integration/aero/settings', headers: worker(),
        payload: { ...base, username: 'JAIME', current_password: fixtures.worker.password },
      });
      assert.equal(asWorker.statusCode, 200, asWorker.body);
      assert.equal(JSON.parse(asWorker.body).username, 'JAIME');
      assert.equal(asWorker.body.includes(erpPassword), false);
      const workerDelete = await app.inject({
        method: 'DELETE', url: '/api/integration/aero/settings', headers: worker(),
        payload: { current_password: fixtures.worker.password },
      });
      assert.equal(workerDelete.statusCode, 204, workerDelete.body);

      const wrong = await app.inject({
        method: 'PUT', url: '/api/integration/aero/settings', headers: admin(),
        payload: { ...base, current_password: 'clave-equivocada' },
      });
      assert.equal(wrong.statusCode, 401, wrong.body);
      assert.equal(JSON.parse(wrong.body).code, 'auth.reauth_failed');

      const saved = await app.inject({
        method: 'PUT', url: '/api/integration/aero/settings', headers: admin(),
        payload: { ...base, current_password: fixtures.admin.password },
      });
      assert.equal(saved.statusCode, 200, saved.body);
      assert.equal(saved.body.includes(erpPassword), false);
      assert.equal(saved.body.includes(fixtures.admin.password), false);

      const read = await app.inject({
        method: 'GET', url: '/api/integration/aero/settings', headers: admin(),
      });
      assert.equal(read.statusCode, 200, read.body);
      assert.equal(read.body.includes(erpPassword), false);
      assert.equal('password' in JSON.parse(read.body), false);

      const audit = db.prepare(
        `SELECT details FROM audit_logs WHERE action = 'erp_vault_update' ORDER BY id DESC LIMIT 1`,
      ).get() as { details: string } | undefined;
      assert.ok(audit, 'vault update auditado');
      assert.equal(audit.details.includes(erpPassword), false);

      const wrongDelete = await app.inject({
        method: 'DELETE', url: '/api/integration/aero/settings', headers: admin(),
        payload: { current_password: 'clave-equivocada' },
      });
      assert.equal(wrongDelete.statusCode, 401, wrongDelete.body);

      const deleted = await app.inject({
        method: 'DELETE', url: '/api/integration/aero/settings', headers: admin(),
        payload: { current_password: fixtures.admin.password },
      });
      assert.equal(deleted.statusCode, 204, deleted.body);
      const deleteAudit = db.prepare(
        `SELECT id FROM audit_logs WHERE action = 'erp_vault_delete' ORDER BY id DESC LIMIT 1`,
      ).get();
      assert.ok(deleteAudit, 'vault delete auditado');
    });
  });

  describe('Salida multi-viaje >8', () => {
    it('11 items en dos viajes disjuntos con veredicto atado al attempt', async () => {
      const codes = ['1357', '1356', '1355', '1358', '1359', '1361', '1307', '1625', '1354', '1528', '1781'];
      const created = await app.inject({
        method: 'POST', url: '/api/salida', headers: admin(),
        payload: { items: codes.map((code) => ({ code, quantity: 1 })) },
      });
      assert.equal(created.statusCode, 201, created.body);
      const movementId = JSON.parse(created.body).movement.id as number;
      const itemIds = (db.prepare(
        'SELECT id FROM salida_movement_items WHERE movement_id = ? ORDER BY position ASC',
      ).all(movementId) as { id: number }[]).map((r) => r.id);
      assert.equal(itemIds.length, 11);

      const claim = (ids: number[], previousAttemptId?: string) => app.inject({
        method: 'POST', url: `/api/salida/${movementId}/dispatch-claim`, headers: admin(),
        payload: { itemIds: ids, ...(previousAttemptId ? { previousAttemptId } : {}) },
      });
      const verdict = (status: string, attemptId: string) => app.inject({
        method: 'POST', url: `/api/salida/${movementId}/erp-result`, headers: admin(),
        payload: { status, attemptId },
      });

      const first = await claim(itemIds.slice(0, 8));
      assert.equal(first.statusCode, 200, first.body);
      const firstBody = JSON.parse(first.body);
      assert.equal(firstBody.claimedItemIds.length, 8);
      const attemptA = firstBody.attemptId as string;

      const partial = await verdict('partial', attemptA);
      assert.equal(partial.statusCode, 200, partial.body);

      // Solapado con el propio claim: rechazado aunque sea el titular.
      const overlap = await claim(itemIds.slice(6, 9), attemptA);
      assert.equal(overlap.statusCode, 409, overlap.body);

      // Segundo viaje disjunto: renueva sin chocar con el propio claim.
      const second = await claim(itemIds.slice(8), attemptA);
      assert.equal(second.statusCode, 200, second.body);
      const secondBody = JSON.parse(second.body);
      assert.equal(secondBody.renewed, true);
      assert.equal(secondBody.claimedItemIds.length, 11);
      assert.equal(secondBody.payloadBodies.length, 3);
      const attemptB = secondBody.attemptId as string;
      assert.notEqual(attemptB, attemptA);

      // El veredicto con el attempt viejo ya no vale.
      const stale = await verdict('sent', attemptA);
      assert.equal(stale.statusCode, 409, stale.body);
      assert.equal(JSON.parse(stale.body).code, 'SALIDA_ERP_RESULT_ATTEMPT_MISMATCH');

      const sent = await verdict('sent', attemptB);
      assert.equal(sent.statusCode, 200, sent.body);
      const row = db.prepare('SELECT erp_status FROM salida_movements WHERE id = ?').get(movementId) as { erp_status: string };
      assert.equal(row.erp_status, 'sent');
    });
  });

  describe('migración 20 → 21', () => {
    it('crea idempotency_keys y llega a la revisión soportada sin tocar datos', () => {
      const fresh = new Database(':memory:');
      try {
        fresh.exec(readFileSync(join(import.meta.dirname, 'db/schema.sql'), 'utf-8'));
        // Simula una DB rev20: sin la tabla nueva y sellada en 20.
        fresh.exec('DROP TABLE idempotency_keys');
        fresh.pragma('user_version = 20');
        const result = migrateDatabase(fresh);
        assert.equal(result.outcome, 'migrated', JSON.stringify(result));
        assert.equal(fresh.pragma('user_version', { simple: true }), 26);
        const table = fresh.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'idempotency_keys'",
        ).get();
        assert.ok(table, 'tabla creada');
        // Idempotente: segunda corrida no hace nada.
        assert.equal(migrateDatabase(fresh).outcome, 'already-current');
      } finally {
        fresh.close();
      }
    });
  });
});
