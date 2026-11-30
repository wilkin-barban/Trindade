import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { DISPATCH_TTL_MS, claimLaunchesForDispatch, purgeExpiredDispatchClaims, releaseDispatchClaim } from './massas-dispatch.service.js';

/**
 * El reclamo de despacho es lo único que separa «dos cuentas autorizadas» de «dos asientos en el ERP», así que
 * sus tres reglas se prueban acá: una fila con `ent_lan` ya está en la empresa, un reclamo vigente bloquea a la
 * otra cuenta, y un reclamo vencido no bloquea a nadie.
 */
function setup(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL);
    CREATE TABLE massa_launches (
      id INTEGER PRIMARY KEY,
      launch_date TEXT NOT NULL,
      product_code TEXT NOT NULL,
      boxes INTEGER NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id),
      ent_lan INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE massa_launch_dispatches (
      launch_id INTEGER PRIMARY KEY REFERENCES massa_launches(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id),
      claimed_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
  `);
  db.prepare("INSERT INTO users (id, username) VALUES (1, 'gustavo'), (2, 'wilkin')").run();
  db.prepare(
    `INSERT INTO massa_launches (id, launch_date, product_code, boxes, user_id, ent_lan, created_at, updated_at)
     VALUES (274, '2026-11-30', '005000', 10, 1, NULL, '2026-11-30T17:39:54Z', '2026-11-30T17:39:54Z')`,
  ).run();
  return db;
}

test('the owner claims the launch and a second account is refused while the claim lives', () => {
  const db = setup();
  const at = new Date('2026-11-30T17:39:55Z');

  const owner = claimLaunchesForDispatch(db, [274], 1, () => at);
  assert.deepEqual(owner.claimed, [274]);
  assert.deepEqual(owner.refused, []);

  const admin = claimLaunchesForDispatch(db, [274], 2, () => new Date(at.getTime() + 60_000));
  assert.deepEqual(admin.claimed, []);
  assert.deepEqual(admin.refused, [{ launchId: 274, reason: 'in-flight' }]);
  db.close();
});

test('an expired claim lets the launch be sent again, so a lost trip does not block the row forever', () => {
  const db = setup();
  const at = new Date('2026-11-30T17:39:55Z');
  claimLaunchesForDispatch(db, [274], 1, () => at);

  const later = new Date(at.getTime() + DISPATCH_TTL_MS + 1000);
  const retry = claimLaunchesForDispatch(db, [274], 1, () => later);
  assert.deepEqual(retry.claimed, [274]);

  // El barrido no toca el reclamo vigente y sí borra los vencidos.
  claimLaunchesForDispatch(db, [274], 1, () => new Date(at.getTime() + 5_000));
  assert.equal(purgeExpiredDispatchClaims(db, () => later), 0);
  assert.equal(purgeExpiredDispatchClaims(db, () => new Date(later.getTime() + DISPATCH_TTL_MS * 2)), 1);
  db.close();
});

test('a launch that already carries its ERP entry is refused even with no claim at all', () => {
  const db = setup();
  db.prepare('UPDATE massa_launches SET ent_lan = 36435 WHERE id = 274').run();

  const outcome = claimLaunchesForDispatch(db, [274], 2, () => new Date('2026-11-30T21:03:04Z'));
  assert.deepEqual(outcome.claimed, []);
  assert.deepEqual(outcome.refused, [{ launchId: 274, reason: 'already-sent' }]);
  db.close();
});

test('releasing the claim hands the row back to the operator after a failed trip', () => {
  const db = setup();
  const at = new Date('2026-11-30T17:39:55Z');
  claimLaunchesForDispatch(db, [274], 1, () => at);

  releaseDispatchClaim(db, 274);
  const retry = claimLaunchesForDispatch(db, [274], 1, () => new Date(at.getTime() + 30_000));
  assert.deepEqual(retry.claimed, [274]);
  db.close();
});
