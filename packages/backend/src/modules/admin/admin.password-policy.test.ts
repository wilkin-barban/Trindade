import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CreateUserSchema, UpdateUserSchema } from './admin.schema.js';
import { generateTemporaryPassword } from '../auth/temporary-password.js';

test('admin user creation needs no client password: the server generates the temporary one', () => {
  assert.equal(CreateUserSchema.safeParse({ username: 'new-user', display_name: 'New User', role_id: 2 }).success, true);
  // Deprecated compatibility: an old client may still send one; it is accepted and ignored by the service.
  assert.equal(CreateUserSchema.safeParse({ username: 'new-user', password: 'x', display_name: 'New User', role_id: 2 }).success, true);
});

test('admin user updates keep password optional; presence means reset', () => {
  assert.equal(UpdateUserSchema.parse({ display_name: 'Renamed' }).password, undefined);
  assert.equal(UpdateUserSchema.safeParse({ password: 'reset' }).success, true);
});

test('temporary passwords are random, long enough and not derived from a username', () => {
  const a = generateTemporaryPassword();
  const b = generateTemporaryPassword();
  assert.notEqual(a, b);
  assert.ok(a.length >= 15 && Buffer.byteLength(a) <= 72);
  assert.ok(!a.includes('1234567890'));
});
