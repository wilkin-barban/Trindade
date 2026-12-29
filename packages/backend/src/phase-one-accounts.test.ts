import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import bcrypt from 'bcryptjs';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildTestApp, type TestFixtures } from './test-helper.js';
import { migrateDatabase } from './db/migrations.js';

/**
 * Phase 1 account remediation: no guest, server-generated temporary passwords with mandatory
 * change, and a refresh cookie that never leaks into JSON.
 */
describe('phase 1 accounts', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>['app'];
  let db: Awaited<ReturnType<typeof buildTestApp>>['db'];
  let fixtures: TestFixtures;
  let adminToken: string;

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  before(async () => {
    const built = await buildTestApp();
    app = built.app;
    db = built.db;
    fixtures = built.fixtures;
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: fixtures.admin });
    assert.equal(login.statusCode, 200, login.body);
    adminToken = JSON.parse(login.body).token;
    assert.equal(JSON.parse(login.body).user.must_change_password, false);
  });

  after(async () => {
    await app.close();
    db.close();
  });

  it('has no guest account and invitado/invitado does not sign in', async () => {
    assert.equal(db.prepare("SELECT COUNT(*) FROM users WHERE username = 'invitado'").pluck().get(), 0);
    const login = await app.inject({
      method: 'POST', url: '/api/auth/login', payload: { username: 'invitado', password: 'invitado' },
    });
    assert.equal(login.statusCode, 401, login.body);
    const create = await app.inject({
      method: 'POST', url: '/api/admin/users', headers: auth(adminToken),
      payload: { username: 'invitado', display_name: 'Invitado', role_id: 2 },
    });
    assert.equal(create.statusCode, 400, create.body);
  });

  it('creates a worker with a server temporary password and forces the change', async () => {
    const created = await app.inject({
      method: 'POST', url: '/api/admin/users', headers: auth(adminToken),
      payload: { username: 'fase1worker', password: 'fase1worker1234', display_name: 'Fase Uno', role_id: 2 },
    });
    assert.equal(created.statusCode, 201, created.body);
    const body = JSON.parse(created.body);
    assert.equal(body.user.must_change_password, true);
    assert.ok(typeof body.temporary_password === 'string' && body.temporary_password.length >= 15);
    assert.notEqual(body.temporary_password, 'fase1worker1234');

    const deterministic = await app.inject({
      method: 'POST', url: '/api/auth/login', payload: { username: 'fase1worker', password: 'fase1worker1234' },
    });
    assert.equal(deterministic.statusCode, 401);

    const login = await app.inject({
      method: 'POST', url: '/api/auth/login', payload: { username: 'fase1worker', password: body.temporary_password },
    });
    assert.equal(login.statusCode, 200, login.body);
    const session = JSON.parse(login.body);
    assert.equal(session.user.must_change_password, true);

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: auth(session.token) });
    assert.equal(me.statusCode, 200, me.body);
    assert.equal(JSON.parse(me.body).user.must_change_password, true);

    const blocked = await app.inject({ method: 'GET', url: '/api/dashboard/summary', headers: auth(session.token) });
    assert.equal(blocked.statusCode, 403, blocked.body);
    assert.equal(JSON.parse(blocked.body).code, 'auth.password_change_required');

    const patchProfile = await app.inject({
      method: 'PATCH', url: '/api/auth/profile', headers: auth(session.token), payload: { display_name: 'Nope' },
    });
    assert.equal(patchProfile.statusCode, 403, patchProfile.body);

    const same = await app.inject({
      method: 'POST', url: '/api/auth/change-password', headers: auth(session.token),
      payload: { currentPassword: body.temporary_password, newPassword: body.temporary_password },
    });
    assert.equal(same.statusCode, 400, same.body);

    const changed = await app.inject({
      method: 'POST', url: '/api/auth/change-password', headers: auth(session.token),
      payload: { currentPassword: body.temporary_password, newPassword: 'clave-propia-fase1-2026' },
    });
    assert.equal(changed.statusCode, 200, changed.body);

    const relogin = await app.inject({
      method: 'POST', url: '/api/auth/login', payload: { username: 'fase1worker', password: 'clave-propia-fase1-2026' },
    });
    assert.equal(relogin.statusCode, 200, relogin.body);
    assert.equal(JSON.parse(relogin.body).user.must_change_password, false);
    const summary = await app.inject({
      method: 'GET', url: '/api/dashboard/summary', headers: auth(JSON.parse(relogin.body).token),
    });
    assert.equal(summary.statusCode, 200, summary.body);
  });

  it('resets another user to a new temporary password and refuses self-reset', async () => {
    const reset = await app.inject({
      method: 'POST', url: `/api/admin/users/${fixtures.worker.id}/reset-password`, headers: auth(adminToken),
    });
    assert.equal(reset.statusCode, 200, reset.body);
    const body = JSON.parse(reset.body);
    assert.equal(body.user.must_change_password, true);
    assert.ok(body.temporary_password);

    const login = await app.inject({
      method: 'POST', url: '/api/auth/login',
      payload: { username: fixtures.worker.username, password: body.temporary_password },
    });
    assert.equal(login.statusCode, 200, login.body);
    assert.equal(JSON.parse(login.body).user.must_change_password, true);

    const self = await app.inject({
      method: 'POST', url: `/api/admin/users/${fixtures.admin.id}/reset-password`, headers: auth(adminToken),
    });
    assert.equal(self.statusCode, 400, self.body);
  });

  it('never returns the refresh token in JSON when the cookie is presented without the web header', async () => {
    const webLogin = await app.inject({
      method: 'POST', url: '/api/auth/login', payload: fixtures.admin, headers: { 'x-trindade-client': 'web' },
    });
    assert.equal(webLogin.statusCode, 200, webLogin.body);
    const setCookie = webLogin.headers['set-cookie'];
    const cookieLine = (Array.isArray(setCookie) ? setCookie : [setCookie]).find((l) => String(l).startsWith('trindade_refresh='));
    assert.ok(cookieLine);
    const cookie = String(cookieLine).split(';')[0];

    const refreshed = await app.inject({
      method: 'POST', url: '/api/auth/refresh', headers: { cookie },
    });
    assert.equal(refreshed.statusCode, 200, refreshed.body);
    assert.equal(JSON.parse(refreshed.body).refreshToken, undefined);
    assert.equal(JSON.parse(refreshed.body).must_change_password, false);
    assert.ok(refreshed.headers['set-cookie'], 'rotated cookie is re-set');

    const loginWithCookie = await app.inject({
      method: 'POST', url: '/api/auth/login', payload: fixtures.admin, headers: { cookie },
    });
    assert.equal(loginWithCookie.statusCode, 200, loginWithCookie.body);
    assert.equal(JSON.parse(loginWithCookie.body).refreshToken, undefined);

    const native = await app.inject({ method: 'POST', url: '/api/auth/login', payload: fixtures.admin });
    assert.equal(typeof JSON.parse(native.body).refreshToken, 'string', 'body-only native keeps JSON refresh');
  });

  it('migration 19 deletes the guest, keeps nullable history and marks deterministic passwords', () => {
    const schema = readFileSync(join(import.meta.dirname, 'db/schema.sql'), 'utf8');
    const seed = readFileSync(join(import.meta.dirname, 'db/seed.sql'), 'utf8');
    const legacy = new Database(':memory:');
    legacy.exec(schema);
    legacy.exec(seed);
    // Revision 18 shape: no must_change_password yet.
    legacy.exec('ALTER TABLE users DROP COLUMN must_change_password');
    const insert = legacy.prepare(
      'INSERT INTO users (username, password_hash, display_name, role_id, is_active) VALUES (?, ?, ?, ?, 1)',
    );
    const guestId = Number(insert.run('invitado', bcrypt.hashSync('invitado', 4), 'Invitado', 1).lastInsertRowid);
    insert.run('pedro', bcrypt.hashSync('pedro1234567890', 4), 'Pedro', 2);
    insert.run('maria', bcrypt.hashSync('clave-propia-de-maria-2026', 4), 'Maria', 2);
    legacy.prepare("INSERT INTO audit_logs (user_id, action, entity_type) VALUES (?, 'login', 'auth')").run(guestId);
    legacy.pragma('user_version = 18');

    const result = migrateDatabase(legacy);
    assert.equal(result.outcome, 'migrated');
    assert.equal(legacy.pragma('user_version', { simple: true }), 26); // pasos posteriores corren encima de la 19
    assert.equal(legacy.prepare("SELECT COUNT(*) FROM users WHERE username = 'invitado'").pluck().get(), 0);
    assert.equal(legacy.prepare('SELECT user_id FROM audit_logs').pluck().get(), null);
    const flags = legacy.prepare('SELECT username, must_change_password FROM users ORDER BY username').all();
    assert.deepEqual(flags, [
      { username: 'maria', must_change_password: 0 },
      { username: 'pedro', must_change_password: 1 },
    ]);
    legacy.close();
  });
});
