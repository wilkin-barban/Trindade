import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import { createAuthenticate } from '../auth/auth.middleware.js';
import { getSaoPauloDateString } from '../../utils/date.js';
import { AuthAdmissionLimiter } from '../auth/auth.admission-limiter.js';
import { authRoutes } from '../auth/auth.routes.js';
import { REFERENCE_DATASET, verifyReferencePrerequisites } from '../../db/reference-data.js';
import { stockRoutes } from './stock.routes.js';

/**
 * The counting endpoints over http, with the same guard the rest of the API uses.
 *
 * The service owns the arithmetic and has its own tests; what is asserted here is the wire: who may
 * call, what a refusal looks like, and that the body the caller sends is the body that reaches the
 * counter. A route that accepted an unauthenticated call would be a way to rewrite a day's count.
 */
// El conteo solo se escribe hoy: los casos usan el día de la planta y no una fecha fija que envejece.
const TODAY = getSaoPauloDateString();

describe('stock routes', () => {
  let app: FastifyInstance;
  let db: Database.Database;
  let jwtSecret = '';
  let token = '';
  let userId = 0;
  const username = `stock-${randomUUID()}`;
  const password = randomUUID();
  const workerUsername = `stock-worker-${randomUUID()}`;
  const workerPassword = randomUUID();

  before(async () => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec(readFileSync(join(import.meta.dirname, '../../db/schema.sql'), 'utf8'));
    db.exec(readFileSync(join(import.meta.dirname, '../../db/seed.sql'), 'utf8'));
    verifyReferencePrerequisites(db);
    const inserted = db
      .prepare('INSERT INTO users (username, password_hash, display_name, role_id, is_active) VALUES (?, ?, ?, ?, 1)')
      .run(username, await bcrypt.hash(password, 4), username, REFERENCE_DATASET.roles.find((r) => r.name === 'Administrador')!.id);
    userId = Number(inserted.lastInsertRowid);
    db.prepare('INSERT INTO users (username, password_hash, display_name, role_id, is_active) VALUES (?, ?, ?, ?, 1)').run(
      workerUsername,
      await bcrypt.hash(workerPassword, 4),
      workerUsername,
      REFERENCE_DATASET.roles.find((r) => r.name === 'Trabalhador')!.id
    );

    jwtSecret = randomUUID();
    app = Fastify({ logger: false });
    app.decorate('db', db);
    app.decorate('authenticate', createAuthenticate(jwtSecret));
    const admissionLimiter = new AuthAdmissionLimiter({ maxUsernameLogin: 10_000, maxGlobalLogin: 10_000 });
    await app.register(authRoutes, { prefix: '/api/auth', jwtSecret, authAdmissionLimiter: admissionLimiter });
    await app.register(stockRoutes, { prefix: '/api/stock' });
    await app.ready();
  });

  after(async () => {
    await app.close();
    db.close();
  });

  function headers(): Record<string, string> {
    return { authorization: `Bearer ${token}` };
  }

  it('refuses every call without a session', async () => {
    const list = await app.inject({ method: 'GET', url: `/api/stock?date=${TODAY}` });
    const add = await app.inject({ method: 'POST', url: '/api/stock/add-entry', payload: { date: TODAY, product_code: '787', boxes_added: 1 } });
    const reset = await app.inject({ method: 'POST', url: '/api/stock/reset-product', payload: { date: TODAY, product_code: '787' } });
    const history = await app.inject({ method: 'GET', url: '/api/stock/history' });
    assert.deepStrictEqual([list.statusCode, add.statusCode, reset.statusCode, history.statusCode], [401, 401, 401, 401]);
  });

  /**
   * El borde contesta 400 antes que el servicio.
   *
   * `boxes_added: z.number()` aceptaba 2.5, -1 o Infinity y el rechazo llegaba recién en el servicio, como error
   * genérico. El contrato OpenAPI también decía «number» donde la regla es entero positivo.
   */
  /**
   * Contar el futuro no es un conteo.
   *
   * El pasado queda abierto a propósito: corregir el número de ayer es trabajo de la oficina y ninguna otra
   * pantalla lo impide. El futuro, en cambio, solo puede ser un error de tecleo.
   */
  it('refuses a count dated in the future', async () => {
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    assert.strictEqual(login.statusCode, 200);
    token = (login.json() as { token: string }).token;

    const add = await app.inject({
      method: 'POST',
      url: '/api/stock/add-entry',
      headers: headers(),
      payload: { date: '2099-01-01', product_code: '787', boxes_added: 1 },
    });
    assert.equal(add.statusCode, 400, add.body);
    assert.equal((add.json() as { code?: string }).code, 'STOCK_FUTURE_DATE');

    const reset = await app.inject({
      method: 'POST',
      url: '/api/stock/reset-product',
      headers: headers(),
      payload: { date: '2099-01-01', product_code: '787' },
    });
    assert.equal(reset.statusCode, 400, reset.body);
  });

  /**
   * Ayer es de sólo lectura.
   *
   * Decisión del 2026-11-29: sólo se cuenta hoy. Corregir un conteo de ayer deja de ser el documento de ese día,
   * así que el pasado se cierra con 409 y el futuro se rechaza con 400.
   */
  it('refuses a count dated in the past with 409', async () => {
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    assert.strictEqual(login.statusCode, 200);
    token = (login.json() as { token: string }).token;

    for (const path of ['/api/stock/add-entry', '/api/stock/reset-product']) {
      const response = await app.inject({
        method: 'POST',
        url: path,
        headers: headers(),
        payload: { date: '2015-05-10', product_code: '787', boxes_added: 1 },
      });
      assert.equal(response.statusCode, 409, `${path} debe cerrar el pasado`);
      assert.equal((response.json() as { code?: string }).code, 'STOCK_HISTORY_FROZEN');
    }
  });

  it('refuses a boxes_added that is not a positive whole number', async () => {
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    assert.strictEqual(login.statusCode, 200);
    token = (login.json() as { token: string }).token;

    for (const boxes of [2.5, -1, 0]) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/stock/add-entry',
        headers: headers(),
        payload: { date: TODAY, product_code: '787', boxes_added: boxes },
      });
      assert.equal(response.statusCode, 400, `boxes_added=${boxes} debe ser 400`);
    }
  });

  it('answers the day with the whole catalog, accumulates through the wire, and lists the history', async () => {
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    assert.strictEqual(login.statusCode, 200);
    token = (login.json() as { token: string }).token;
    assert.ok(token.length > 0 && userId > 0);

    const empty = await app.inject({ method: 'GET', url: `/api/stock?date=${TODAY}`, headers: headers() });
    assert.strictEqual(empty.statusCode, 200);
    assert.strictEqual((empty.json() as { products: unknown[] }).products.length, 25);

    const first = await app.inject({ method: 'POST', url: '/api/stock/add-entry', headers: headers(), payload: { date: TODAY, product_code: '1800', boxes_added: 2 } });
    assert.strictEqual(first.statusCode, 200);
    const second = await app.inject({ method: 'POST', url: '/api/stock/add-entry', headers: headers(), payload: { date: TODAY, product_code: '1800', boxes_added: 3 } });
    assert.strictEqual(second.statusCode, 200);
    const day = await app.inject({ method: 'GET', url: `/api/stock?date=${TODAY}`, headers: headers() });
    const brotinho = (day.json() as { products: Array<{ code: string; boxes: number; units: number }> }).products.find((p) => p.code === '1800')!;
    assert.deepStrictEqual([brotinho.boxes, brotinho.units], [5, 250]);

    const refused = await app.inject({ method: 'POST', url: '/api/stock/add-entry', headers: headers(), payload: { date: TODAY, product_code: '999999', boxes_added: 1 } });
    assert.strictEqual(refused.statusCode, 400);
    const zero = await app.inject({ method: 'POST', url: '/api/stock/add-entry', headers: headers(), payload: { date: TODAY, product_code: '1800', boxes_added: 0 } });
    assert.strictEqual(zero.statusCode, 400);

    const reset = await app.inject({ method: 'POST', url: '/api/stock/reset-product', headers: headers(), payload: { date: TODAY, product_code: '1800' } });
    assert.strictEqual(reset.statusCode, 200);
    const after = await app.inject({ method: 'GET', url: `/api/stock?date=${TODAY}`, headers: headers() });
    assert.strictEqual((after.json() as { products: Array<{ code: string; boxes: number }> }).products.find((p) => p.code === '1800')!.boxes, 0);

    const history = await app.inject({ method: 'GET', url: '/api/stock/history', headers: headers() });
    assert.strictEqual(history.statusCode, 200);
    assert.deepStrictEqual((history.json() as { days: Array<{ date: string }> }).days.map((d) => d.date), [TODAY]);
  });

  it('lets a worker read the day but refuses to let it write one', async () => {
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: workerUsername, password: workerPassword } });
    assert.strictEqual(login.statusCode, 200);
    const workerHeaders = { authorization: `Bearer ${(login.json() as { token: string }).token}` };

    const read = await app.inject({ method: 'GET', url: `/api/stock?date=${TODAY}`, headers: workerHeaders });
    const history = await app.inject({ method: 'GET', url: '/api/stock/history', headers: workerHeaders });
    assert.deepStrictEqual([read.statusCode, history.statusCode], [200, 200], 'leer es de todos');

    const add = await app.inject({ method: 'POST', url: '/api/stock/add-entry', headers: workerHeaders, payload: { date: TODAY, product_code: '787', boxes_added: 1 } });
    const reset = await app.inject({ method: 'POST', url: '/api/stock/reset-product', headers: workerHeaders, payload: { date: TODAY, product_code: '787' } });
    assert.deepStrictEqual([add.statusCode, reset.statusCode], [403, 403], 'escribir es del administrador');
    // Y la prueba de que no escribio: una negativa que igual deja fila no es una negativa.
    assert.strictEqual((db.prepare("SELECT COUNT(*) n FROM stock_counts WHERE product_code = '787'").get() as { n: number }).n, 0);
  });
});
