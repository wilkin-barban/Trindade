import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { buildTestApp, type TestFixtures } from '../../test-helper.js';
import * as service from './salida.service.js';
import { REFERENCE_DATASET } from '../../db/reference-data.js';
import { getSaoPauloDateString } from '../../utils/date.js';

/**
 * The salida (baixa) endpoints over http.
 *
 * The rule of this module is a permission, not an arithmetic: the beta is over, so every route that reads or
 * writes a movement answers any signed-in account and 401 to nobody signed in. What is asserted here is that
 * boundary, the shape of the answer, and the photo edge — three, 5 MB, JPEG, PNG or WebP by magic bytes and not by
 * what the browser declares.
 */
describe('salida routes', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>['app'];
  let db: Awaited<ReturnType<typeof buildTestApp>>['db'];
  let photosDir: string;
  let fixtures: TestFixtures;
  let wilkinToken: string;
  let workerToken: string;

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });
  const wilkin = () => auth(wilkinToken);

  const fakeJpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
    0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
    0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
  ]);

  /**
   * An iPhone still in its container form: `ftyp` at bytes 4..8 and the brand at bytes 8..12.
   *
   * That is the whole of what the server may trust — a HEIC and a HEIF differ only in the brand, and neither can
   * be told apart from a JPEG without reading the bytes.
   */
  function isoBmffStill(brand: string): Buffer {
    return Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftyp', 'ascii'),
      Buffer.from(brand, 'ascii'),
      Buffer.from([0x00, 0x00, 0x00, 0x00]),
      Buffer.from('mif1heic', 'ascii'),
      Buffer.from([0x00, 0x00, 0x00, 0x00]),
    ]);
  }

  const fakeHeic = isoBmffStill('heic');
  const fakePng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]),
  ]);
  const fakeWebp = Buffer.concat([
    Buffer.from('RIFF', 'ascii'),
    Buffer.from([0x24, 0x00, 0x00, 0x00]),
    Buffer.from('WEBPVP8 ', 'ascii'),
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
  ]);

  function multipartBody(mimeType: string, data: Buffer): { body: Buffer; boundary: string } {
    const boundary = `----SalidaBoundary${randomUUID()}`;
    const CRLF = '\r\n';
    return {
      body: Buffer.concat([
        Buffer.from(`--${boundary}${CRLF}`),
        Buffer.from(`Content-Disposition: form-data; name="file"; filename="photo.bin"${CRLF}`),
        Buffer.from(`Content-Type: ${mimeType}${CRLF}${CRLF}`),
        data,
        Buffer.from(`${CRLF}--${boundary}--${CRLF}`),
      ]),
      boundary,
    };
  }

  async function launch(items: { code: string; quantity: number }[], token = wilkinToken) {
    return app.inject({
      method: 'POST',
      url: '/api/salida',
      headers: auth(token),
      payload: { items },
    });
  }

  async function launchOne(code = '1357', quantity = 10): Promise<number> {
    const response = await launch([{ code, quantity }]);
    assert.equal(response.statusCode, 201, response.body);
    return JSON.parse(response.body).movement.id as number;
  }

  /** ItemIds del movimiento, en orden de posición: la intención que el claim declara. */
  const movementItemIds = (movementId: number): number[] =>
    (db.prepare('SELECT id FROM salida_movement_items WHERE movement_id = ? ORDER BY position ASC').all(movementId) as
      { id: number }[]).map((row) => row.id);

  /** Reclama el viaje (todos los items salvo que se pase un subconjunto) y devuelve su attemptId. */
  async function claimAttempt(
    movementId: number,
    token = wilkinToken,
    itemIds?: number[],
    previousAttemptId?: string,
  ): Promise<string> {
    const response = await app.inject({
      method: 'POST',
      url: `/api/salida/${movementId}/dispatch-claim`,
      headers: auth(token),
      payload: {
        itemIds: itemIds ?? movementItemIds(movementId).slice(0, 8),
        ...(previousAttemptId ? { previousAttemptId } : {}),
      },
    });
    assert.equal(response.statusCode, 200, response.body);
    return JSON.parse(response.body).attemptId as string;
  }

  async function releaseAttempt(movementId: number, attemptId: string, token = wilkinToken) {
    const response = await app.inject({
      method: 'POST',
      url: `/api/salida/${movementId}/dispatch-release`,
      headers: auth(token),
      payload: { attemptId },
    });
    assert.equal(response.statusCode, 200, response.body);
    return response;
  }

  async function uploadPhoto(movementId: number, mimeType = 'image/jpeg', data: Buffer = fakeJpeg) {
    const { body, boundary } = multipartBody(mimeType, data);
    return app.inject({
      method: 'POST',
      url: `/api/salida/${movementId}/photos`,
      headers: { ...wilkin(), 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });
  }

  before(async () => {
    const built = await buildTestApp();
    app = built.app;
    db = built.db;
    photosDir = built.photosDir;
    fixtures = built.fixtures;

    // El usuario de la beta se crea acá y no en el ayudante compartido: una fila más en `users` movería
    // los conteos de los tests que ya existen.
    const adminRoleId = REFERENCE_DATASET.roles.find((role) => role.name === 'Administrador')!.id;
    const inserted = db
      .prepare(
        `INSERT INTO users (username, password_hash, display_name, role_id, is_active, security_version)
         VALUES (?, ?, ?, ?, 1, 1)`,
      )
      .run('wilkin', await bcrypt.hash('wilkin-pass', 4), 'Wilkin Admin', adminRoleId);
    const wilkinId = Number(inserted.lastInsertRowid);

    const sign = (sub: number, username: string, role: string) =>
      jwt.sign({ sub, username, role, security_version: 1 }, fixtures.jwtSecret);

    wilkinToken = sign(wilkinId, 'wilkin', 'Administrador');
    workerToken = sign(fixtures.worker.id, fixtures.worker.username, 'Trabalhador');
  });

  after(async () => {
    await app.close();
    db.close();
  });

  describe('catalog', () => {
    it('serves the fixed 19 products in the S1 order, split 11/3/5', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/salida/catalog', headers: wilkin() });
      assert.equal(response.statusCode, 200, response.body);

      const { products } = JSON.parse(response.body) as {
        products: { code: string; name: string; block: string }[];
      };
      assert.equal(products.length, 19);
      assert.deepEqual(
        {
          embalagens: products.filter((p) => p.block === 'embalagens').length,
          bobinas: products.filter((p) => p.block === 'bobinas').length,
          'materia-prima': products.filter((p) => p.block === 'materia-prima').length,
        },
        { embalagens: 11, bobinas: 3, 'materia-prima': 5 },
      );

      assert.equal(products[0].code, '1357');
      assert.equal(products[0].name, 'EMBALAG. DISCO 200g');
      assert.equal(products[18].code, '1673');
    });

    it('leaves out the wrong list entry and lists 1673 once', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/salida/catalog', headers: wilkin() });
      const { products } = JSON.parse(response.body) as { products: { code: string }[] };
      assert.equal(products.filter((product) => product.code === '1040').length, 0);
      assert.equal(products.filter((product) => product.code === '1673').length, 1);
    });
  });

  describe('launching a movement', () => {
    it('persists the header and its ordered items and answers 201', async () => {
      const response = await launch([
        { code: '1357', quantity: 20 },
        { code: '1900', quantity: 3 },
        { code: '1673', quantity: 5 },
      ]);
      assert.equal(response.statusCode, 201, response.body);

      const { movement } = JSON.parse(response.body);
      assert.equal(movement.movement_date, getSaoPauloDateString());
      assert.equal(movement.username, 'wilkin');
      assert.equal(movement.display_name, 'Wilkin Admin');
      assert.equal(typeof movement.created_at, 'string');

      assert.deepEqual(
        movement.items.map((item: { product_code: string; position: number; quantity: number; block: string }) => [
          item.product_code,
          item.position,
          item.quantity,
          item.block,
        ]),
        [
          ['1357', 0, 20, 'embalagens'],
          ['1900', 1, 3, 'bobinas'],
          ['1673', 2, 5, 'materia-prima'],
        ],
      );
      assert.equal(movement.items[0].product_name, 'EMBALAG. DISCO 200g');
      assert.equal(movement.total_units, 28);
      assert.deepEqual(movement.photos, []);
      assert.deepEqual(movement.reconciliation, { status: 'pending', ent_lans: [], matched_item_ids: [] });

      const stored = db
        .prepare('SELECT product_code, quantity, position FROM salida_movement_items WHERE movement_id = ? ORDER BY position')
        .all(movement.id);
      assert.deepEqual(
        stored.map((row) => Object.values(row as Record<string, unknown>)),
        [
          ['1357', 20, 0],
          ['1900', 3, 1],
          ['1673', 5, 2],
        ],
      );
    });

    it('refuses an empty list', async () => {
      const response = await launch([]);
      assert.equal(response.statusCode, 400);
      assert.equal(JSON.parse(response.body).code, 'SALIDA_INVALID_ITEMS');
    });

    it('refuses more than 19 items', async () => {
      const response = await launch(
        Array.from({ length: 20 }, () => ({ code: '1357', quantity: 1 })),
      );
      assert.equal(response.statusCode, 400);
    });

    it('refuses a duplicated code', async () => {
      const response = await launch([
        { code: '1357', quantity: 1 },
        { code: '1357', quantity: 2 },
      ]);
      assert.equal(response.statusCode, 400);
    });

    it('refuses codes the catalog does not offer, including 1040, 1474 and 1473', async () => {
      for (const unknownCode of ['1040', '1474', '1473']) {
        const response = await launch([{ code: unknownCode, quantity: 1 }]);
        assert.equal(response.statusCode, 400);
        assert.equal(JSON.parse(response.body).code, 'SALIDA_UNKNOWN_PRODUCT');
        assert.equal(
          (db.prepare('SELECT COUNT(*) AS n FROM salida_movement_items WHERE product_code = ?').get(unknownCode) as { n: number }).n,
          0,
        );
      }
    });

    const refusedQuantities: [string, unknown][] = [
      ['zero', 0],
      ['a negative number', -3],
      ['a fraction', 1.5],
      ['a string', '10'],
    ];
    for (const [what, quantity] of refusedQuantities) {
      it(`refuses a quantity of ${what}`, async () => {
        const response = await app.inject({
          method: 'POST',
          url: '/api/salida',
          headers: wilkin(),
          payload: { items: [{ code: '1357', quantity }] },
        });
        assert.equal(response.statusCode, 400, response.body);
        assert.equal(JSON.parse(response.body).code, 'SALIDA_INVALID_ITEMS');
      });
    }
  });

  /**
   * Borrar un borrador: sólo el dueño -- o el Administrador -- y sólo mientras el ERP no lo confirmó.
   *
   * El asiento del ERP manda sobre lo que Trindade registró. Un movimiento `sent` o `partial` es un hecho de la
   * empresa: borrarlo dejaría dos libros contando cosas distintas, así que la respuesta es 409 y la tarjeta no
   * ofrece la acción.
   */
  describe('deleting a movement the ERP has not confirmed', () => {
    it('deletes the movement, its items and its photo files for its owner', async () => {
      const movementId = await launchOne('1357', 10);
      const uploaded = await uploadPhoto(movementId);
      assert.equal(uploaded.statusCode, 201, uploaded.body);
      const photo = JSON.parse(uploaded.body).photo as { id: number; file_path: string };
      const filePath = join(photosDir, photo.file_path);
      assert.ok(existsSync(filePath));

      const response = await app.inject({ method: 'DELETE', url: `/api/salida/${movementId}`, headers: wilkin() });
      assert.equal(response.statusCode, 200, response.body);
      assert.deepEqual(JSON.parse(response.body), { success: true });

      const day = await app.inject({ method: 'GET', url: '/api/salida', headers: wilkin() });
      assert.equal(day.statusCode, 200, day.body);
      const ids = (JSON.parse(day.body).movements as { id: number }[]).map((row) => row.id);
      assert.equal(ids.includes(movementId), false);
      assert.equal(existsSync(filePath), false);
    });

    it('refuses another operator with 403 and keeps the movement', async () => {
      const movementId = await launchOne('1357', 10);
      const response = await app.inject({ method: 'DELETE', url: `/api/salida/${movementId}`, headers: auth(workerToken) });
      assert.equal(response.statusCode, 403, response.body);
      assert.equal(JSON.parse(response.body).code, 'SALIDA_NOT_OWNER');
      assert.ok(service.salidaMovementExists(db, movementId));
    });

    it('lets the Administrador delete a movement of another operator', async () => {
      const created = await launch([{ code: '1357', quantity: 10 }], workerToken);
      assert.equal(created.statusCode, 201, created.body);
      const movementId = JSON.parse(created.body).movement.id as number;
      const response = await app.inject({ method: 'DELETE', url: `/api/salida/${movementId}`, headers: wilkin() });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(service.salidaMovementExists(db, movementId), false);
    });

    it('refuses a movement the ERP already confirmed with 409 and a clear message', async () => {
      const movementId = await launchOne('1357', 10);
      db.prepare("UPDATE salida_movements SET erp_status = 'sent' WHERE id = ?").run(movementId);

      const response = await app.inject({ method: 'DELETE', url: `/api/salida/${movementId}`, headers: wilkin() });
      assert.equal(response.statusCode, 409, response.body);
      const body = JSON.parse(response.body);
      assert.equal(body.code, 'erp.locked');
      assert.deepEqual(body.details.reasons, ['erp-sent']);
      // Ampliación de Wilkin (21/12/2026): el veredicto sent es absoluto,
      // también frente al override de Administrador.
      assert.equal(body.details.absolute, true);
      assert.ok(service.salidaMovementExists(db, movementId));

      const refused = await app.inject({
        method: 'DELETE',
        url: `/api/salida/${movementId}`,
        headers: { ...wilkin(), 'x-admin-override': 'true', 'x-override-reason': 'correccion de planta' },
      });
      assert.equal(refused.statusCode, 409, refused.body);
      assert.equal(JSON.parse(refused.body).details.absolute, true);
      assert.ok(service.salidaMovementExists(db, movementId));
    });

    it('accepts a movement the ERP tried and failed to send', async () => {
      const movementId = await launchOne('1357', 10);
      db.prepare("UPDATE salida_movements SET erp_status = 'failed', erp_message = 'timeout' WHERE id = ?").run(movementId);
      const response = await app.inject({ method: 'DELETE', url: `/api/salida/${movementId}`, headers: wilkin() });
      assert.equal(response.statusCode, 200, response.body);
    });

    it('answers 404 for a movement that does not exist and 400 for a bad id', async () => {
      const missing = await app.inject({ method: 'DELETE', url: '/api/salida/99999', headers: wilkin() });
      assert.equal(missing.statusCode, 404, missing.body);
      assert.equal(JSON.parse(missing.body).code, 'SALIDA_NOT_FOUND');

      const bad = await app.inject({ method: 'DELETE', url: '/api/salida/abc', headers: wilkin() });
      assert.equal(bad.statusCode, 400, bad.body);
      assert.equal(JSON.parse(bad.body).code, 'SALIDA_INVALID_ID');
    });

    it('answers 401 without a session', async () => {
      const movementId = await launchOne('1357', 10);
      const response = await app.inject({ method: 'DELETE', url: `/api/salida/${movementId}` });
      assert.equal(response.statusCode, 401, response.body);
      assert.ok(service.salidaMovementExists(db, movementId));
    });
  });

  describe('reading the day and the history', () => {
    it('answers the movements of a day with their items, photos and reconciliation', async () => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/salida?date=${getSaoPauloDateString()}`,
        headers: wilkin(),
      });
      assert.equal(response.statusCode, 200, response.body);

      const body = JSON.parse(response.body);
      assert.equal(body.date, getSaoPauloDateString());
      assert.ok(Array.isArray(body.movements) && body.movements.length > 0);
      const movement = body.movements[0];
      assert.deepEqual(
        Object.keys(movement).sort(),
        [
          'created_at',
          'display_name',
          'erp',
          'erp_blocked_item_ids',
          'erp_uncertain_item_ids',
          'erp_verified_absent_item_ids',
          'id',
          'items',
          'lock',
          'movement_date',
          'photos',
          'reconciliation',
          'total_units',
          'user_id',
          'username',
        ].sort(),
      );
      assert.deepEqual(Object.keys(movement.reconciliation).sort(), ['ent_lans', 'matched_item_ids', 'status']);
    });

    it('publishes the lock summary from the server and marks a sent movement as absolute', async () => {
      const movementId = await launchOne('1357', 10);
      db.prepare("UPDATE salida_movements SET erp_status = 'sent' WHERE id = ?").run(movementId);
      const response = await app.inject({
        method: 'GET',
        url: `/api/salida?date=${getSaoPauloDateString()}`,
        headers: wilkin(),
      });
      assert.equal(response.statusCode, 200, response.body);
      const movement = (JSON.parse(response.body).movements as { id: number; lock: unknown }[])
        .find((row) => row.id === movementId);
      assert.deepEqual(movement?.lock, { reason: 'erp-sent', absolute: true });

      const attemptId = await claimAttempt(movementId);
      const claimed = await app.inject({
        method: 'GET',
        url: `/api/salida?date=${getSaoPauloDateString()}`,
        headers: wilkin(),
      });
      const claimedMovement = (JSON.parse(claimed.body).movements as { id: number; lock: unknown }[])
        .find((row) => row.id === movementId);
      // La causa absoluta sigue mandando en el motivo cuando además hay un viaje en curso.
      assert.deepEqual(claimedMovement?.lock, { reason: 'erp-sent', absolute: true });

      await releaseAttempt(movementId, attemptId);
      db.prepare("UPDATE salida_movements SET erp_status = NULL WHERE id = ?").run(movementId);
    });

    it('answers today when no date is asked for', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/salida', headers: wilkin() });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(JSON.parse(response.body).date, getSaoPauloDateString());
    });

    it('refuses a date that is not YYYY-MM-DD', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/salida?date=13/11/2026', headers: wilkin() });
      assert.equal(response.statusCode, 400);
      assert.equal(JSON.parse(response.body).code, 'SALIDA_INVALID_DATE_FORMAT');
    });

    it('lists the days newest first, each with its movements and total units', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/salida/history', headers: wilkin() });
      assert.equal(response.statusCode, 200, response.body);

      const { days } = JSON.parse(response.body) as {
        days: { date: string; total_units: number; movements: unknown[] }[];
      };
      assert.ok(days.length > 0);
      assert.equal(days[0].date, getSaoPauloDateString());
      assert.ok(days[0].total_units > 0);
      assert.ok(days[0].movements.length > 0);
      const dates = days.map((day) => day.date);
      assert.deepEqual(dates, [...dates].sort().reverse());
    });

    it('limits how many days it builds when days is asked, and refuses a bad bound', async () => {
      // El fixture de rutas tiene un solo día; se crea otro para que el límite signifique algo.
      const owner = db.prepare("SELECT id FROM users WHERE username = 'wilkin'").get() as { id: number };
      service.createSalidaMovement(db, {
        items: [{ code: '1673', quantity: 2 }],
        userId: owner.id,
        date: '2026-01-05',
      });

      const full = await app.inject({ method: 'GET', url: '/api/salida/history', headers: wilkin() });
      const all = (JSON.parse(full.body) as { days: { date: string }[] }).days;
      assert.ok(all.length >= 2, 'the fixture must have more than one day for this test to mean anything');

      const limited = await app.inject({ method: 'GET', url: '/api/salida/history?days=1', headers: wilkin() });
      assert.equal(limited.statusCode, 200, limited.body);
      const { days } = JSON.parse(limited.body) as { days: { date: string; movements: unknown[] }[] };
      assert.equal(days.length, 1, 'one day asked, one day built');
      assert.deepEqual(days[0], all[0], 'the newest day, with the same shape');

      for (const bad of ['0', '367', 'abc', '-1', '']) {
        const response = await app.inject({
          method: 'GET',
          url: `/api/salida/history?days=${encodeURIComponent(bad)}`,
          headers: wilkin(),
        });
        assert.equal(response.statusCode, 400, `days=${bad} must be refused`);
        assert.equal(JSON.parse(response.body).code, 'SALIDA_INVALID_DATE_FORMAT');
      }
    });

    it('never mutates anything on a read', async () => {
      const snapshot = () =>
        JSON.stringify({
          movements: db.prepare('SELECT * FROM salida_movements ORDER BY id').all(),
          items: db.prepare('SELECT * FROM salida_movement_items ORDER BY id').all(),
          photos: db.prepare('SELECT * FROM salida_photos ORDER BY id').all(),
          seats: db.prepare('SELECT * FROM aero_movements ORDER BY id').all(),
        });

      const before = snapshot();
      await app.inject({ method: 'GET', url: '/api/salida', headers: wilkin() });
      await app.inject({ method: 'GET', url: '/api/salida/history', headers: wilkin() });
      await app.inject({ method: 'GET', url: '/api/salida/catalog', headers: wilkin() });
      assert.equal(snapshot(), before);
    });
  });

  describe('photos', () => {
    /**
     * Las fotos son del turno, no del operario.
     *
     * Cualquier cuenta con sesión anexa la foto de una baja de hoy y puede borrarla, aunque el movimiento lo haya
     * lanzado otro: la evidencia la toma quien está en el depósito. Lo único que no se mueve es el día -- el
     * pasado es de sólo lectura -- y el envío al ERP, que sigue la regla de propiedad.
     */
    it('lets an operator attach a photo to another operator movement of today', async () => {
      const movementId = await launchOne('1357', 4);

      const { body, boundary } = multipartBody('image/jpeg', fakeJpeg);
      const response = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/photos`,
        headers: { ...auth(workerToken), 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload: body,
      });

      assert.equal(response.statusCode, 201, response.body);
      const count = db
        .prepare('SELECT COUNT(*) AS total FROM salida_photos WHERE movement_id = ?')
        .get(movementId) as { total: number };
      assert.equal(count.total, 1);
    });

    it('refuses attaching or deleting a photo on a movement of another day', async () => {
      const movementId = await launchOne('1357', 4);
      const uploaded = await uploadPhoto(movementId);
      assert.equal(uploaded.statusCode, 201, uploaded.body);
      const photoId = JSON.parse(uploaded.body).photo.id as number;

      // Ayer en la planta: el mismo registro, otro día. Es lo que la pantalla ve como histórico.
      db.prepare('UPDATE salida_movements SET movement_date = ? WHERE id = ?').run('2020-01-01', movementId);

      const { body, boundary } = multipartBody('image/jpeg', fakeJpeg);
      const attach = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/photos`,
        headers: { ...auth(workerToken), 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload: body,
      });
      assert.equal(attach.statusCode, 409, attach.body);
      assert.equal(JSON.parse(attach.body).code, 'SALIDA_HISTORY_FROZEN');

      const removed = await app.inject({
        method: 'DELETE',
        url: `/api/salida/photos/${photoId}`,
        headers: auth(workerToken),
      });
      assert.equal(removed.statusCode, 409, removed.body);
      assert.equal(JSON.parse(removed.body).code, 'SALIDA_HISTORY_FROZEN');
      const still = db.prepare('SELECT COUNT(*) AS total FROM salida_photos WHERE id = ?').get(photoId) as {
        total: number;
      };
      assert.equal(still.total, 1);
    });

    it('accepts three photos and refuses the fourth', async () => {
      const movementId = await launchOne('1357', 4);

      for (let index = 0; index < 3; index += 1) {
        const response = await uploadPhoto(movementId);
        assert.equal(response.statusCode, 201, response.body);
        const { photo } = JSON.parse(response.body);
        assert.equal(photo.mime_type, 'image/jpeg');
        assert.ok(photo.file_path.endsWith('.jpg'));
        assert.equal(photo.url, `/api/salida/photos/${photo.id}`);
        assert.ok(photo.publicUrl.startsWith('https://example.test/api/salida/photos/public/'));
        assert.ok(existsSync(join(photosDir, photo.file_path)), 'the bytes must be on disk');
      }

      const fourth = await uploadPhoto(movementId);
      assert.equal(fourth.statusCode, 409, fourth.body);

      const listed = await app.inject({
        method: 'GET',
        url: `/api/salida/${movementId}/photos`,
        headers: wilkin(),
      });
      assert.equal(listed.statusCode, 200, listed.body);
      assert.equal(JSON.parse(listed.body).photos.length, 3);
    });

    it('refuses a MIME type that is not an image', async () => {
      const movementId = await launchOne('1356', 4);
      const response = await uploadPhoto(movementId, 'application/pdf', Buffer.from('PDF content'));
      assert.equal(response.statusCode, 415, response.body);
    });

    it('refuses a declared image whose bytes are not one', async () => {
      const movementId = await launchOne('1355', 4);
      const response = await uploadPhoto(movementId, 'image/jpeg', Buffer.from('not an image at all'));
      assert.equal(response.statusCode, 415, response.body);
    });

    it('accepts an iPhone HEIC, stores `.heic` and serves the bytes back', async () => {
      const movementId = await launchOne('1307', 3);
      const created = await uploadPhoto(movementId, 'image/heic', fakeHeic);
      assert.equal(created.statusCode, 201, created.body);

      const { photo } = JSON.parse(created.body);
      assert.equal(photo.mime_type, 'image/heic');
      assert.ok(photo.file_path.endsWith('.heic'), `file_path should end with .heic, got ${photo.file_path}`);
      assert.ok(existsSync(join(photosDir, photo.file_path)), 'the bytes must be on disk');

      const served = await app.inject({
        method: 'GET',
        url: `/api/salida/photos/${photo.id}`,
        headers: wilkin(),
      });
      assert.equal(served.statusCode, 200, served.body);
      assert.equal(served.headers['content-type'], 'image/heic');
      assert.deepEqual(served.rawPayload, fakeHeic);
    });

    it('maps the HEIF family of the same header to `image/heif` and `.heif`', async () => {
      const movementId = await launchOne('1625', 2);
      const created = await uploadPhoto(movementId, 'image/heif', isoBmffStill('mif1'));
      assert.equal(created.statusCode, 201, created.body);

      const { photo } = JSON.parse(created.body);
      assert.equal(photo.mime_type, 'image/heif');
      assert.ok(photo.file_path.endsWith('.heif'), `file_path should end with .heif, got ${photo.file_path}`);
    });

    it('keeps accepting JPEG, PNG and WebP and keeps their extensions', async () => {
      const movementId = await launchOne('1354', 1);
      const cases: { mime: string; data: Buffer; ext: string }[] = [
        { mime: 'image/jpeg', data: fakeJpeg, ext: '.jpg' },
        { mime: 'image/png', data: fakePng, ext: '.png' },
        { mime: 'image/webp', data: fakeWebp, ext: '.webp' },
      ];

      for (const item of cases) {
        const response = await uploadPhoto(movementId, item.mime, item.data);
        assert.equal(response.statusCode, 201, `${item.mime}: ${response.body}`);
        const { photo } = JSON.parse(response.body);
        assert.equal(photo.mime_type, item.mime);
        assert.ok(photo.file_path.endsWith(item.ext), `${item.mime} should store ${item.ext}`);
      }
    });

    it('refuses a declared HEIC whose bytes are not an ISO-BMFF container', async () => {
      const movementId = await launchOne('1528', 4);
      const response = await uploadPhoto(movementId, 'image/heic', Buffer.from('not a heic at all'));
      assert.equal(response.statusCode, 415, response.body);
    });

    it('refuses a HEIC file declared as `image/jpeg`', async () => {
      const movementId = await launchOne('1781', 5);
      const response = await uploadPhoto(movementId, 'image/jpeg', fakeHeic);
      assert.equal(response.statusCode, 415, response.body);
    });

    it('refuses more than 5 MB', async () => {
      const movementId = await launchOne('1358', 4);
      const big = Buffer.alloc(6 * 1024 * 1024, 0x41);
      big[0] = 0x89;
      big[1] = 0x50;
      big[2] = 0x4e;
      big[3] = 0x47;
      const response = await uploadPhoto(movementId, 'image/png', big);
      assert.equal(response.statusCode, 413, response.body);
    });

    it('deletes the row and the file', async () => {
      const movementId = await launchOne('1359', 2);
      const created = await uploadPhoto(movementId);
      const { photo } = JSON.parse(created.body);
      const filePath = join(photosDir, photo.file_path);
      assert.ok(existsSync(filePath));

      const deleted = await app.inject({
        method: 'DELETE',
        url: `/api/salida/photos/${photo.id}`,
        headers: wilkin(),
      });
      assert.equal(deleted.statusCode, 200, deleted.body);
      assert.equal(
        (db.prepare('SELECT COUNT(*) AS n FROM salida_photos WHERE id = ?').get(photo.id) as { n: number }).n,
        0,
      );
      assert.equal(existsSync(filePath), false);
    });

    it('serves the bytes through the public token without a session', async () => {
      const movementId = await launchOne('1361', 2);
      const created = await uploadPhoto(movementId);
      const { photo } = JSON.parse(created.body);
      const token = (
        db.prepare('SELECT public_token FROM salida_photos WHERE id = ?').get(photo.id) as { public_token: string }
      ).public_token;

      const response = await app.inject({
        method: 'GET',
        url: `/api/salida/photos/public/${token}`,
      });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.headers['content-type'], 'image/jpeg');
      assert.deepEqual(response.rawPayload, fakeJpeg);
    });

    it('answers 404 for a token that belongs to no photo', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/salida/photos/public/0123456789abcdef0123456789abcdef',
      });
      assert.equal(response.statusCode, 404);
    });
  });

  describe('who may call the module', () => {
    const routes: { method: 'GET' | 'POST' | 'DELETE'; url: string; payload?: Record<string, unknown> }[] = [
      { method: 'GET', url: '/api/salida/catalog' },
      { method: 'POST', url: '/api/salida', payload: { items: [{ code: '1357', quantity: 1 }] } },
      { method: 'GET', url: '/api/salida' },
      { method: 'GET', url: '/api/salida/history' },
      { method: 'POST', url: '/api/salida/1/erp-result', payload: { status: 'sent' } },
      { method: 'POST', url: '/api/salida/1/photos' },
      { method: 'GET', url: '/api/salida/1/photos' },
      { method: 'GET', url: '/api/salida/photos/1' },
      { method: 'DELETE', url: '/api/salida/photos/1' },
    ];

    for (const route of routes) {
      it(`${route.method} ${route.url} answers 401 without a session`, async () => {
        const response = await app.inject(route);
        assert.equal(response.statusCode, 401, response.body);
      });
    }

    // La beta terminó: un trabajador ya no recibe 403. Lo que cambia es el permiso, no la regla del
    // recurso, así que cada ruta contesta lo suyo -- 200 en las lecturas, 400 en un alta inválida, 404 donde el id
    // no existe.
    it('gives a worker the catalogue and the history', async () => {
      const catalog = await app.inject({ method: 'GET', url: '/api/salida/catalog', headers: auth(workerToken) });
      assert.equal(catalog.statusCode, 200, catalog.body);
      assert.equal((JSON.parse(catalog.body) as { products: unknown[] }).products.length, 19);

      const history = await app.inject({ method: 'GET', url: '/api/salida/history', headers: auth(workerToken) });
      assert.equal(history.statusCode, 200, history.body);
    });


    it('lets a worker launch a movement and read the day back', async () => {
      const created = await app.inject({
        method: 'POST',
        url: '/api/salida',
        headers: { ...auth(workerToken), 'content-type': 'application/json' },
        payload: { items: [{ code: '1357', quantity: 4 }] },
      });
      assert.equal(created.statusCode, 201, created.body);

      const day = await app.inject({
        method: 'GET',
        url: `/api/salida?date=${getSaoPauloDateString()}`,
        headers: auth(workerToken),
      });
      assert.equal(day.statusCode, 200, day.body);
      assert.equal((JSON.parse(day.body) as { movements: unknown[] }).movements.length >= 1, true);
    });

    it('still refuses what the rules refuse', async () => {
      // El alta vacía es inválida para un trabajador: abrir la beta no cambia la validación.
      const empty = await app.inject({
        method: 'POST',
        url: '/api/salida',
        headers: { ...auth(workerToken), 'content-type': 'application/json' },
        payload: { items: [] },
      });
      assert.equal(empty.statusCode, 400, empty.body);

    });

    it('answers 404 instead of 401 for a photo id that does not exist', async () => {
      for (const token of [wilkinToken, workerToken]) {
        const response = await app.inject({ method: 'GET', url: '/api/salida/photos/999999', headers: auth(token) });
        assert.equal(response.statusCode, 404, response.body);
      }
    });
  });

  /**
   * El Administrador puede con una foto suelta lo mismo que ya puede con el movimiento entero.
   *
   * Borrar el documento ajeno se lleva sus fotos en cascada; negarle una foto individual era una asimetría sin
   * motivo. El trabajador sigue sin poder tocar la foto de otro.
   */
  describe('an administrator and the photos of another operator', () => {
    it('lets the administrator attach and delete a photo of somebody else movement', async () => {
      const created = await launch([{ code: '1357', quantity: 4 }], workerToken);
      assert.equal(created.statusCode, 201, created.body);
      const movementId = JSON.parse(created.body).movement.id as number;

      const uploaded = await uploadPhoto(movementId);
      assert.equal(uploaded.statusCode, 201, uploaded.body);
      const photoId = JSON.parse(uploaded.body).photo.id as number;

      const removed = await app.inject({
        method: 'DELETE',
        url: `/api/salida/photos/${photoId}`,
        headers: wilkin(),
      });
      assert.equal(removed.statusCode, 200, removed.body);
    });

    it('lets the worker delete a photo of an administrator movement of today', async () => {
      // El movimiento lo lanza el Administrador y la foto la borra el trabajador: la evidencia del día se corrige
      // entre todos, y lo que queda reservado por rol es el envío al ERP, no la foto.
      const created = await launch([{ code: '1357', quantity: 4 }]);
      const movementId = JSON.parse(created.body).movement.id as number;
      const uploaded = await uploadPhoto(movementId);
      const photoId = JSON.parse(uploaded.body).photo.id as number;

      const removed = await app.inject({
        method: 'DELETE',
        url: `/api/salida/photos/${photoId}`,
        headers: auth(workerToken),
      });
      assert.equal(removed.statusCode, 200, removed.body);
      const gone = db.prepare('SELECT COUNT(*) AS total FROM salida_photos WHERE id = ?').get(photoId) as {
        total: number;
      };
      assert.equal(gone.total, 0);
    });
  });

  describe('claiming the ERP re-send: POST /api/salida/:id/dispatch-claim', () => {
    const claim = (movementId: number | string, headers: Record<string, string>) => {
      const item = typeof movementId === 'number'
        ? db.prepare('SELECT id FROM salida_movement_items WHERE movement_id = ? ORDER BY position LIMIT 1').get(movementId) as { id: number } | undefined
        : undefined;
      return app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/dispatch-claim`,
        headers,
        payload: { itemIds: [item?.id ?? 999999] },
      });
    };

    it('claims a movement and answer with when the claim expires', async () => {
      const movementId = await launchOne('1673', 5);
      const response = await claim(movementId, wilkin());
      assert.equal(response.statusCode, 200, response.body);
      const body = JSON.parse(response.body) as { movement_id: number; claimed_at: string; expires_at: string; attemptId: string; payloadBodies: string[] };
      assert.ok(body.attemptId);
      assert.equal(body.payloadBodies.length, 1);
      assert.equal(body.movement_id, movementId);
      assert.ok(Date.parse(body.expires_at) > Date.parse(body.claimed_at));
    });

    it('refuses a second claim while the first is on its way', async () => {
      const movementId = await launchOne('1673', 5);
      assert.equal((await claim(movementId, wilkin())).statusCode, 200, 'the first trip takes the movement');

      const second = await claim(movementId, wilkin());
      assert.equal(second.statusCode, 409, second.body);
      // El plan ya salió: la unidad incierta manda y pide verificar, no esperar el TTL.
      assert.match(second.body, /SALIDA_ERP_UNCERTAIN/);
    });

    it('hands the movement back when the trip that took it releases it', async () => {
      const movementId = await launchOne('1673', 5);
      const claimed = await claim(movementId, wilkin());
      assert.equal(claimed.statusCode, 200, 'claim');
      const attemptId = JSON.parse(claimed.body).attemptId as string;

      const released = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/dispatch-release`,
        headers: wilkin(),
        payload: { attemptId },
      });
      assert.equal(released.statusCode, 200, released.body);

      const again = await claim(movementId, wilkin());
      assert.equal(again.statusCode, 200, again.body);
    });

    it('refuses the claim to another operator who did not launch the baixa', async () => {
      const movementId = await launchOne('1673', 5);
      const response = await claim(movementId, auth(workerToken));
      assert.equal(response.statusCode, 403, response.body);
      assert.match(response.body, /SALIDA_NOT_OWNER/);
    });

    it('refuses another day: the past is read-only', async () => {
      const owner = db.prepare("SELECT id FROM users WHERE username = 'wilkin'").get() as { id: number };
      const past = service.createSalidaMovement(db, {
        items: [{ code: '1673', quantity: 5 }],
        userId: owner.id,
        date: '2026-01-02',
      });

      const response = await claim(past.id, wilkin());
      assert.equal(response.statusCode, 409, response.body);
      assert.match(response.body, /SALIDA_OUTSIDE_TODAY/);
    });

    it('answers 404 for an unknown movement and 400 for an invalid id', async () => {
      assert.equal((await claim(999999, wilkin())).statusCode, 404);
      assert.equal((await claim('not-an-id', wilkin())).statusCode, 400);
    });
  });

  describe('recording ERP result: POST /api/salida/:id/erp-result', () => {
    it('answers 404 for an unknown movement', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/salida/999999/erp-result',
        headers: wilkin(),
        payload: { status: 'sent' },
      });
      assert.equal(response.statusCode, 404, response.body);
    });

    it('answers 400 for an invalid id', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/salida/not-an-id/erp-result',
        headers: wilkin(),
        payload: { status: 'sent' },
      });
      assert.equal(response.statusCode, 400, response.body);
    });

    it('answers 400 for an invalid body: missing status', async () => {
      const movementId = await launchOne('1357', 5);
      const response = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: {},
      });
      assert.equal(response.statusCode, 400, response.body);
    });

    it('answers 400 for an invalid body: unknown status', async () => {
      const movementId = await launchOne('1357', 5);
      const response = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'bogus' },
      });
      assert.equal(response.statusCode, 400, response.body);
    });

    it('answers 400 for an invalid body: extra properties (strict)', async () => {
      const movementId = await launchOne('1357', 5);
      const response = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'sent', extra: 'forbidden' },
      });
      assert.equal(response.statusCode, 400, response.body);
    });

    it('answers 400 for an invalid body: message exceeds 512 characters', async () => {
      const movementId = await launchOne('1357', 5);
      const response = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'failed', message: 'e'.repeat(513) },
      });
      assert.equal(response.statusCode, 400, response.body);
    });

    it('records sent verdict and reflects it in list and history', async () => {
      const movementId = await launchOne('1357', 5);
      const attemptId = await claimAttempt(movementId);
      const response = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'sent', attemptId },
      });
      assert.equal(response.statusCode, 200, response.body);
      const { movement } = JSON.parse(response.body);
      assert.equal(movement.id, movementId);
      assert.deepEqual(movement.erp, {
        status: 'sent',
        message: null,
        sentAt: movement.erp.sentAt,
      });
      assert.ok(movement.erp.sentAt);

      // Shows in GET /api/salida
      const listRes = await app.inject({
        method: 'GET',
        url: '/api/salida',
        headers: wilkin(),
      });
      assert.equal(listRes.statusCode, 200);
      const { movements } = JSON.parse(listRes.body);
      const foundInList = movements.find((m: { id: number }) => m.id === movementId);
      assert.equal(foundInList.erp.status, 'sent');

      // Shows in GET /api/salida/history
      const historyRes = await app.inject({
        method: 'GET',
        url: '/api/salida/history',
        headers: wilkin(),
      });
      assert.equal(historyRes.statusCode, 200);
      const { days } = JSON.parse(historyRes.body);
      const allHistoryMovements = days.flatMap((d: { movements: any[] }) => d.movements);
      const foundInHistory = allHistoryMovements.find((m: { id: number }) => m.id === movementId);
      assert.equal(foundInHistory.erp.status, 'sent');
    });

    it('records failed verdict with message', async () => {
      const movementId = await launchOne('1357', 8);
      const attemptId = await claimAttempt(movementId);
      const response = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'failed', message: 'AERO_BRIDGE_UNREADABLE', attemptId },
      });
      assert.equal(response.statusCode, 200, response.body);
      const { movement } = JSON.parse(response.body);
      assert.equal(movement.erp.status, 'failed');
      assert.equal(movement.erp.message, 'AERO_BRIDGE_UNREADABLE');
    });

    it('overwrites on relaunch (idempotent)', async () => {
      const movementId = await launchOne('1357', 12);
      const firstAttempt = await claimAttempt(movementId);
      const first = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'failed', message: 'Host unreachable', attemptId: firstAttempt },
      });
      assert.equal(first.statusCode, 200, first.body);
      assert.equal(JSON.parse(first.body).movement.erp.status, 'failed');

      // Registrar no consume el claim: liberar y reclamar de nuevo es el reintento limpio.
      await releaseAttempt(movementId, firstAttempt);
      const secondAttempt = await claimAttempt(movementId);
      const second = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'sent', attemptId: secondAttempt },
      });
      assert.equal(second.statusCode, 200);
      const { movement } = JSON.parse(second.body);
      assert.equal(movement.erp.status, 'sent');
      assert.equal(movement.erp.message, null);
    });

    it('refuses another operator with 403 and does not record the verdict', async () => {
      const created = await launch([{ code: '1357', quantity: 4 }]);
      assert.equal(created.statusCode, 201, created.body);
      const movementId = JSON.parse(created.body).movement.id as number;

      // Otra cuenta de la planta, sin ser el dueño ni administrador: el documento no es suyo.
      const refused = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: auth(workerToken),
        payload: { status: 'sent', attemptId: 'fabricated-attempt' },
      });
      assert.equal(refused.statusCode, 403, refused.body);
      assert.equal(JSON.parse(refused.body).code, 'SALIDA_NOT_OWNER');

      // El veredicto no se escribió: el documento sigue pendiente.
      const day = await app.inject({ method: 'GET', url: '/api/salida', headers: wilkin() });
      const stored = (JSON.parse(day.body).movements as { id: number; erp: { status: string } | null }[])
        .find((row) => row.id === movementId);
      assert.equal(stored?.erp ?? null, null);
    });

    it('lets the owner record the verdict of their own movement', async () => {
      const created = await launch([{ code: '1357', quantity: 4 }], workerToken);
      const movementId = JSON.parse(created.body).movement.id as number;
      const attemptId = await claimAttempt(movementId, workerToken);

      const response = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: auth(workerToken),
        payload: { status: 'sent', attemptId },
      });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(JSON.parse(response.body).movement.erp.status, 'sent');
    });

    it('lets the Administrador record the verdict of another operator movement', async () => {
      const created = await launch([{ code: '1357', quantity: 4 }], workerToken);
      const movementId = JSON.parse(created.body).movement.id as number;
      const attemptId = await claimAttempt(movementId);

      const response = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'sent', attemptId },
      });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(JSON.parse(response.body).movement.erp.status, 'sent');
    });

    it('refuses a fabricated sent without a claim, and without attemptId at all', async () => {
      const movementId = await launchOne('1357', 5);
      const noAttempt = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'sent' },
      });
      assert.equal(noAttempt.statusCode, 400, noAttempt.body);

      const fabricated = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'sent', attemptId: 'never-claimed' },
      });
      assert.equal(fabricated.statusCode, 409, fabricated.body);
      assert.equal(JSON.parse(fabricated.body).code, 'SALIDA_ERP_RESULT_ATTEMPT_MISMATCH');
      assert.equal(service.salidaMovementErpStatus(db, movementId), null);
    });

    it('refuses a wrong attempt and a verdict from someone who is not the claim holder', async () => {
      const created = await launch([{ code: '1357', quantity: 4 }], workerToken);
      const movementId = JSON.parse(created.body).movement.id as number;
      // El Administrador reclama el viaje de otro operario; el dueño conoce el attempt
      // pero no es el titular del claim, así que no puede registrar ese viaje.
      const attemptId = await claimAttempt(movementId);
      const wrong = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'sent', attemptId: 'some-other-attempt' },
      });
      assert.equal(wrong.statusCode, 409, wrong.body);
      assert.equal(JSON.parse(wrong.body).code, 'SALIDA_ERP_RESULT_ATTEMPT_MISMATCH');

      const notHolder = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: auth(workerToken),
        payload: { status: 'sent', attemptId },
      });
      assert.equal(notHolder.statusCode, 409, notHolder.body);
      assert.equal(service.salidaMovementErpStatus(db, movementId), null);

      const holder = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'sent', attemptId },
      });
      assert.equal(holder.statusCode, 200, holder.body);
    });

    it('refuses the verdict after the claim was released or replaced', async () => {
      const releasedId = await launchOne('1357', 5);
      const releasedAttempt = await claimAttempt(releasedId);
      await releaseAttempt(releasedId, releasedAttempt);
      const afterRelease = await app.inject({
        method: 'POST',
        url: `/api/salida/${releasedId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'failed', attemptId: releasedAttempt },
      });
      assert.equal(afterRelease.statusCode, 409, afterRelease.body);
      assert.equal(service.salidaMovementErpStatus(db, releasedId), null);

      const replacedId = await launchOne('1357', 5);
      const oldAttempt = await claimAttempt(replacedId);
      // Liberar afirma rechazo cierto y resuelve la unidad; sin liberar, un
      // claim vencido con desenlace incierto bloquea el reemplazo (anti-duplicado).
      await releaseAttempt(replacedId, oldAttempt);
      const newAttempt = await claimAttempt(replacedId);
      const stale = await app.inject({
        method: 'POST',
        url: `/api/salida/${replacedId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'sent', attemptId: oldAttempt },
      });
      assert.equal(stale.statusCode, 409, stale.body);
      const current = await app.inject({
        method: 'POST',
        url: `/api/salida/${replacedId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'sent', attemptId: newAttempt },
      });
      assert.equal(current.statusCode, 200, current.body);
    });

    it('accepts a late verdict from an expired claim nobody replaced', async () => {
      const movementId = await launchOne('1357', 5);
      const attemptId = await claimAttempt(movementId);
      db.prepare('UPDATE salida_movement_dispatches SET expires_at = ? WHERE movement_id = ?')
        .run(new Date(Date.now() - 1000).toISOString(), movementId);
      const response = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'sent', attemptId },
      });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(JSON.parse(response.body).movement.erp.status, 'sent');
    });

    it('does not let the verdict regress: partial never returns to failed, sent is terminal', async () => {
      const movementId = await launchOne('1357', 5);
      const attemptId = await claimAttempt(movementId);
      const post = (status: string) => app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status, attemptId },
      });
      assert.equal((await post('partial')).statusCode, 200);
      const regression = await post('failed');
      assert.equal(regression.statusCode, 409, regression.body);
      assert.equal(JSON.parse(regression.body).code, 'SALIDA_ERP_CONFIRMED');
      assert.equal(service.salidaMovementErpStatus(db, movementId), 'partial');
      assert.equal((await post('sent')).statusCode, 200);
      assert.equal((await post('partial')).statusCode, 409);
      assert.equal((await post('sent')).statusCode, 200, 'sent idempotente con el mismo attempt');
    });

    it('refuses sent when the claimed chain does not cover every item', async () => {
      const created = await launch([{ code: '1357', quantity: 4 }, { code: '1361', quantity: 2 }]);
      const movementId = JSON.parse(created.body).movement.id as number;
      const [firstItem, secondItem] = movementItemIds(movementId);
      const attemptId = await claimAttempt(movementId, wilkinToken, [firstItem]);
      const post = (status: string, attempt: string) => app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status, attemptId: attempt },
      });
      const uncovered = await post('sent', attemptId);
      assert.equal(uncovered.statusCode, 409, uncovered.body);
      assert.equal(JSON.parse(uncovered.body).code, 'SALIDA_ERP_RESULT_ATTEMPT_MISMATCH');
      assert.equal(service.salidaMovementErpStatus(db, movementId), null);

      // Viaje parcial registrado y renovación disjunta: la cadena cubre todo y sent vale.
      assert.equal((await post('partial', attemptId)).statusCode, 200);
      const renewed = await claimAttempt(movementId, wilkinToken, [secondItem], attemptId);
      assert.equal((await post('sent', renewed)).statusCode, 200);
    });

    it('lets a subset claim complete a movement that was already partial', async () => {
      const created = await launch([{ code: '1357', quantity: 4 }, { code: '1361', quantity: 2 }]);
      const movementId = JSON.parse(created.body).movement.id as number;
      const [firstItem, secondItem] = movementItemIds(movementId);
      const firstAttempt = await claimAttempt(movementId, wilkinToken, [firstItem]);
      const partial = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'partial', attemptId: firstAttempt },
      });
      assert.equal(partial.statusCode, 200, partial.body);
      await releaseAttempt(movementId, firstAttempt);
      // Reintento posterior de lo que faltaba: reclama solo el subconjunto pendiente.
      const retryAttempt = await claimAttempt(movementId, wilkinToken, [secondItem]);
      const sent = await app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: wilkin(),
        payload: { status: 'sent', attemptId: retryAttempt },
      });
      assert.equal(sent.statusCode, 200, sent.body);
    });
  });

  /**
   * El desenlace del ERP pertenece al día de planta del movimiento.
   *
   * Un viaje que vuelve tres días después, o un cliente que reintenta tarde, llegaba acá y escribía el veredicto
   * en un movimiento de otro día: el histórico ya se leyó y se firmó, y ese veredicto lo reescribía. La regla es
   * la misma que congela las fotos y, a propósito, el mismo reloj: las dos rutas no pueden discrepar sobre qué día
   * es hoy.
   */
  describe('ERP result outside the plant day', () => {
    interface StoredMovementRow {
      id: number;
      movement_date: string;
      user_id: number;
      created_at: string;
      erp_status: string | null;
      erp_message: string | null;
      erp_sent_at: string | null;
    }

    interface StoredItemRow {
      id: number;
      movement_id: number;
      product_code: string;
      quantity: number;
      position: number;
    }

    let logDir: string;

    beforeEach(() => {
      logDir = mkdtempSync(join(tmpdir(), 'salida-erp-day-'));
      process.env.AERO_LOG_DIR = logDir;
    });

    afterEach(() => {
      delete process.env.AERO_LOG_DIR;
      rmSync(logDir, { recursive: true, force: true });
    });

    const logFile = () => join(logDir, 'aero-integration.log');

    /** Las líneas del rastro local, que es lo que un 409 no debe agregar. */
    const auditLines = (): unknown[] =>
      existsSync(logFile())
        ? readFileSync(logFile(), 'utf8')
            .split('\n')
            .filter((line) => line.trim().length > 0)
            .map((line) => JSON.parse(line))
        : [];

    const postErpResult = (
      movementId: number,
      token = wilkinToken,
      body: Record<string, unknown> = { status: 'sent' },
    ) =>
      app.inject({
        method: 'POST',
        url: `/api/salida/${movementId}/erp-result`,
        headers: auth(token),
        payload: body,
      });

    /** La fila entera y sus items, para comparar «exactamente como estaba» contra todo y no contra una columna. */
    const storedMovement = (movementId: number) => ({
      row: db.prepare('SELECT * FROM salida_movements WHERE id = ?').get(movementId) as StoredMovementRow,
      items: db
        .prepare('SELECT * FROM salida_movement_items WHERE movement_id = ? ORDER BY position ASC')
        .all(movementId) as StoredItemRow[],
    });

    /** El mismo registro, fechado donde la prueba lo necesita: así se ve un movimiento de otro día. */
    const dateMovement = (movementId: number, date: string) =>
      db.prepare('UPDATE salida_movements SET movement_date = ? WHERE id = ?').run(date, movementId);

    it('records the verdict of a movement of today, with its own audit', async () => {
      const movementId = await launchOne('1357', 5);
      const attemptId = await claimAttempt(movementId);

      const response = await postErpResult(movementId, wilkinToken, { status: 'sent', attemptId });

      assert.equal(response.statusCode, 200, response.body);
      const { movement } = JSON.parse(response.body) as { movement: { erp: { status: string; sentAt: string } } };
      assert.equal(movement.erp.status, 'sent');

      // El veredicto se guarda con su instante, que es lo que después se lee como la auditoría del viaje: lo que
      // el cliente afirma y lo que la planta conservó son el mismo dato.
      const stored = db
        .prepare('SELECT erp_status AS status, erp_sent_at AS sentAt FROM salida_movements WHERE id = ?')
        .get(movementId) as { status: string; sentAt: string };
      assert.equal(stored.status, 'sent');
      assert.equal(stored.sentAt, movement.erp.sentAt);
      assert.ok(stored.sentAt.length > 0);
    });

    it('refuses a movement of yesterday and leaves it exactly as it was', async () => {
      const movementId = await launchOne('1357', 5);
      const attemptId = await claimAttempt(movementId);
      dateMovement(movementId, '2020-01-01');

      const before = storedMovement(movementId);
      const linesBefore = auditLines().length;

      const response = await postErpResult(movementId, wilkinToken, { status: 'sent', attemptId });

      assert.equal(response.statusCode, 409, response.body);
      const body = JSON.parse(response.body) as { error: string; code: string };
      assert.equal(body.code, 'SALIDA_OUTSIDE_TODAY');
      // La frase dice qué pasó y qué sigue siendo posible, no sólo que no.
      assert.match(body.error, /resultado do ERP só pode ser registrado hoje/);

      // Ni estado, ni instante, ni items, ni una línea de auditoría nueva.
      assert.equal((before.row as StoredMovementRow).erp_status, null);
      assert.deepEqual(storedMovement(movementId), before);
      assert.equal(auditLines().length, linesBefore);
    });

    it('refuses a movement dated in the future', async () => {
      const movementId = await launchOne('1357', 5);
      const attemptId = await claimAttempt(movementId);
      // Mañana mirado por el mismo reloj de la planta que decide el día, no por el del servidor.
      const tomorrow = getSaoPauloDateString(new Date(Date.now() + 24 * 60 * 60 * 1000));
      assert.notEqual(tomorrow, getSaoPauloDateString(), 'the fixture has to sit on another plant day');
      dateMovement(movementId, tomorrow);

      const before = storedMovement(movementId);
      const response = await postErpResult(movementId, wilkinToken, { status: 'sent', attemptId });

      assert.equal(response.statusCode, 409, response.body);
      assert.equal(JSON.parse(response.body).code, 'SALIDA_OUTSIDE_TODAY');
      assert.deepEqual(storedMovement(movementId), before);
    });

    it('does not let an Administrador skip the day', async () => {
      const created = await launch([{ code: '1357', quantity: 4 }], workerToken);
      assert.equal(created.statusCode, 201, created.body);
      const movementId = JSON.parse(created.body).movement.id as number;
      const attemptId = await claimAttempt(movementId);
      dateMovement(movementId, '2020-01-01');

      const before = storedMovement(movementId);
      const response = await postErpResult(movementId, wilkinToken, { status: 'sent', attemptId });

      assert.equal(response.statusCode, 409, response.body);
      assert.equal(JSON.parse(response.body).code, 'SALIDA_OUTSIDE_TODAY');
      assert.deepEqual(storedMovement(movementId), before);
    });

    it('refuses the retry of a past movement without touching the verdict it already had', async () => {
      const movementId = await launchOne('1357', 5);
      const attemptId = await claimAttempt(movementId);
      // Un movimiento que la empresa ya registró guarda su veredicto y su instante.
      const recorded = await postErpResult(movementId, wilkinToken, { status: 'sent', attemptId });
      assert.equal(recorded.statusCode, 200, recorded.body);
      dateMovement(movementId, '2020-01-01');

      const before = storedMovement(movementId);
      assert.equal((before.row as StoredMovementRow).erp_status, 'sent');

      // El reintento idempotente de un día pasado no reescribe el instante con el de ahora.
      const sameVerdict = await postErpResult(movementId, wilkinToken, { status: 'sent', attemptId });
      assert.equal(sameVerdict.statusCode, 409, sameVerdict.body);
      assert.equal(JSON.parse(sameVerdict.body).code, 'SALIDA_OUTSIDE_TODAY');

      // Y el retroceso tampoco llega a escribirse: el día se pregunta antes que el veredicto anterior.
      const regression = await postErpResult(movementId, wilkinToken, { status: 'failed', message: 'late retry', attemptId });
      assert.equal(regression.statusCode, 409, regression.body);
      assert.equal(JSON.parse(regression.body).code, 'SALIDA_OUTSIDE_TODAY');

      assert.deepEqual(storedMovement(movementId), before);

      // El cuerpo, en cambio, se valida antes que el estado: una petición malformada es un 400 en cualquier día.
      const malformed = await postErpResult(movementId, wilkinToken, { status: 'bogus' });
      assert.equal(malformed.statusCode, 400, malformed.body);
      assert.equal(JSON.parse(malformed.body).code, 'SALIDA_INVALID_ERP_RESULT');
    });

    it('keeps 403 for another operator movement, today or any other day', async () => {
      const created = await launch([{ code: '1357', quantity: 4 }]);
      assert.equal(created.statusCode, 201, created.body);
      const movementId = JSON.parse(created.body).movement.id as number;

      // Hoy: la propiedad se pregunta primero y el 403 no se convierte en el 409 del día.
      const today = await postErpResult(movementId, workerToken, { status: 'sent' });
      assert.equal(today.statusCode, 403, today.body);
      assert.equal(JSON.parse(today.body).code, 'SALIDA_NOT_OWNER');

      // Ayer: sigue siendo 403, porque la ruta pregunta la propiedad antes que la fecha.
      dateMovement(movementId, '2020-01-01');
      const yesterday = await postErpResult(movementId, workerToken, { status: 'sent' });
      assert.equal(yesterday.statusCode, 403, yesterday.body);
      assert.equal(JSON.parse(yesterday.body).code, 'SALIDA_NOT_OWNER');

      // Y el veredicto sigue sin existir: el 403 tampoco escribió nada.
      const stored = db
        .prepare('SELECT erp_status AS status FROM salida_movements WHERE id = ?')
        .get(movementId) as { status: string | null };
      assert.equal(stored.status, null);
    });
  });

  /**
   * The local audit trail of the baixa.
   *
   * `aero-integration.log` was, until now, only a record of what left the plant towards the ERP. These lines are
   * the other half: what the plant kept. The point of asserting them over http instead of calling the emitter is
   * that the ordering is the rule -- a line written before the row would claim a movement that a refusal never
   * stored.
   */
  describe('the local audit line', () => {
    interface LocalLine {
      event: string;
      user: string;
      role: string;
      destinationUrl: string;
      phase: string | null;
      httpStatus: number | null;
      response: string | null;
      error: string | null;
      launchId: number | null;
      note: string;
      payload: Record<string, unknown>;
    }

    const logFile = () => join(logDir, 'aero-integration.log');
    const readLog = (): LocalLine[] =>
      readFileSync(logFile(), 'utf8')
        .split('\n')
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as LocalLine);

    let logDir: string;

    beforeEach(() => {
      logDir = mkdtempSync(join(tmpdir(), 'salida-audit-'));
      process.env.AERO_LOG_DIR = logDir;
    });

    afterEach(() => {
      delete process.env.AERO_LOG_DIR;
      rmSync(logDir, { recursive: true, force: true });
    });

    it('records salida_create with the movement it stored, and no credentials', async () => {
      const response = await launch([
        { code: '1357', quantity: 20 },
        { code: '1900', quantity: 3 },
      ]);
      assert.equal(response.statusCode, 201, response.body);
      const { movement } = JSON.parse(response.body) as {
        movement: { id: number; movement_date: string; items: { block: string }[] };
      };

      const lines = readLog();
      assert.equal(lines.length, 1);
      const [line] = lines;
      assert.equal(line.event, 'salida_create');
      assert.equal(line.user, 'wilkin');
      assert.equal(line.role, 'Administrador');
      assert.equal(line.destinationUrl, 'local://salida');
      assert.equal(line.note, 'local=salida · action=create');
      // A local write has no phase and no HTTP status: it is not an attempt against anybody.
      assert.equal(line.phase, null);
      assert.equal(line.httpStatus, null);
      assert.equal(line.response, null);
      assert.equal(line.error, null);
      assert.equal(line.launchId, null);

      assert.equal(line.payload.movementId, movement.id);
      assert.equal(line.payload.movementDate, movement.movement_date);
      assert.equal(line.payload.itemCount, 2);
      assert.equal(line.payload.totalUnits, 23);
      assert.deepEqual(
        line.payload.blocks,
        [...new Set(movement.items.map((item) => item.block))],
      );

      const text = JSON.stringify(line).toLowerCase();
      for (const forbidden of ['authorization', 'password', 'senha', 'credential', 'basic ']) {
        assert.equal(text.includes(forbidden), false, `the line carries ${forbidden}`);
      }
    });

    it('records salida_photo with the photo it stored', async () => {
      const movementId = await launchOne('1357', 7);
      const upload = await uploadPhoto(movementId);
      assert.equal(upload.statusCode, 201, upload.body);
      const { photo } = JSON.parse(upload.body) as { photo: { id: number; file_size: number } };

      const lines = readLog().filter((line) => line.event === 'salida_photo');
      assert.equal(lines.length, 1);
      const [line] = lines;
      assert.equal(line.user, 'wilkin');
      assert.equal(line.role, 'Administrador');
      assert.equal(line.destinationUrl, 'local://salida');
      assert.equal(line.note, 'local=salida · action=photo');
      assert.equal(line.phase, null);
      assert.equal(line.payload.movementId, movementId);
      assert.equal(line.payload.photoId, photo.id);
      assert.equal(line.payload.fileSize, photo.file_size);
      assert.equal(line.payload.mimeType, 'image/jpeg');
    });

    it('writes nothing when the launch is refused', async () => {
      // The line records a fact, so a 400 has nothing to record: a log that mentioned the refused attempt would
      // make a refused quantity look like a movement somebody has to reconcile.
      const refused = await launch([{ code: '1357', quantity: 0 }]);
      assert.equal(refused.statusCode, 400, refused.body);
      assert.equal(existsSync(logFile()), false);
    });

    it('answers 201 when the audit file cannot be written, because the movement is already stored', async () => {
      // The log is a witness, not the transaction. A read-only or full volume has to degrade to a warning: a 500
      // here would tell the operator the baixa failed and invite a second, duplicated movement.
      const unwritable = join(logDir, 'not-a-directory');
      writeFileSync(unwritable, 'this path is a file, so the log directory cannot be created');
      process.env.AERO_LOG_DIR = unwritable;

      const response = await launch([{ code: '1357', quantity: 4 }]);
      assert.equal(response.statusCode, 201, response.body);
      const movementId = (JSON.parse(response.body) as { movement: { id: number } }).movement.id;
      const stored = db.prepare('SELECT COUNT(*) AS count FROM salida_movements WHERE id = ?').get(movementId) as {
        count: number;
      };
      assert.equal(stored.count, 1);
    });
  });
});
