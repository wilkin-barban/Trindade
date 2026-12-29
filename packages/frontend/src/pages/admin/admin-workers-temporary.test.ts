import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

/**
 * The workers tab, read as source.
 *
 * Creating and resetting accounts now end in a server-issued temporary password shown once; what is
 * asserted here is that no password is chosen in this form, that resetting another account asks first,
 * that one's own password lives in Profile (reachable by administrators too), and that the table
 * badges accounts still holding a temporary.
 */
const page = readFileSync(new URL('./AdminDashboard.tsx', import.meta.url), 'utf8');

describe('admin workers and the server-issued temporary password', () => {
  it('has no client password field in the worker form', () => {
    assert.equal(page.includes('workerPassword'), false);
    assert.equal(page.includes('admin.workers.form.password'), false);
    assert.ok(page.includes('admin.workers.temporaryOnCreate'));
  });

  it('creates without a password and shows the returned temporary once', () => {
    const create = page.slice(page.indexOf('async function handleCreateWorker'), page.indexOf('async function confirmResetPassword'));
    assert.ok(create.includes("api.post<TemporaryPasswordResponse>('/admin/users'"));
    assert.equal(/password\s*:/.test(create.split("'/admin/users'")[1]?.split('});')[0] ?? ''), false,
      'the create payload carries no password');
    assert.ok(create.includes('created.temporary_password'));
    assert.ok(page.includes('testId="admin-temporary-password"'));
    assert.ok(page.includes('admin.workers.temporaryBody'));
  });

  it('editing another account offers a confirmed reset instead of a password field', () => {
    assert.ok(page.includes('data-testid="admin-workers-reset-password"'));
    assert.ok(page.includes('data-testid="admin-reset-password-confirm"'));
    const reset = page.slice(page.indexOf('async function confirmResetPassword'), page.indexOf('async function handleProfileSubmit'));
    assert.ok(reset.includes('`/admin/users/${resetConfirm.id}/reset-password`'));
    assert.ok(reset.includes('reset.temporary_password'));
    // The reset button only exists while editing somebody else.
    assert.ok(page.includes('editingId && !isEditingOwnUser'));
  });

  it('editing oneself points at Profile, and administrators can reach that tab', () => {
    assert.ok(page.includes('admin.workers.ownPasswordInProfile'));
    assert.equal(page.includes("tab.key !== 'profile'"), false, 'profile is no longer hidden from administrators');
  });

  it('badges accounts whose temporary password is still in force', () => {
    assert.ok(page.includes('must_change_password'));
    assert.ok(page.includes('admin-worker-must-change-'));
    assert.ok(page.includes('admin.workers.mustChangePassword'));
  });

  it('a profile password change signs out to the login, because the server revoked the sessions', () => {
    const profile = page.slice(page.indexOf('async function handleProfileSubmit'), page.indexOf('async function handleAddTimeSlot'));
    assert.ok(profile.includes("api.post('/auth/change-password'"));
    assert.ok(profile.includes('markPasswordChangedNotice()'));
    assert.ok(profile.includes('logout()'));
    assert.ok(profile.includes('auth.passwordMustDiffer'));
  });
});
