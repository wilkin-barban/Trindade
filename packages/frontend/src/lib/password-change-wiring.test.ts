import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

/**
 * The forced password change, wired end to end, read as source.
 *
 * The flag arrives on the user, the guards route on it, the change screen lives outside the shell,
 * and a refusal from any other screen lands there too. The read-only account that used to explain
 * its refusals with a notice is gone: its files, its dictionary block and its client handling.
 */
const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
const client = readFileSync(new URL('../api/client.ts', import.meta.url), 'utf8');
const auth = readFileSync(new URL('../contexts/AuthContext.tsx', import.meta.url), 'utf8');

describe('the forced password change wiring', () => {
  it('maps must_change_password onto the user in login and /auth/me', () => {
    assert.ok(auth.includes('mustChangePassword: boolean'));
    assert.ok(auth.includes('must_change_password'));
    assert.ok(auth.includes('mapApiUser'));
  });

  it('routes /change-password outside the shell and guards on the flag', () => {
    assert.ok(app.includes('path="/change-password"'));
    assert.ok(app.includes('<ChangePasswordPage />'));
    const protectedRoute = app.slice(app.indexOf('function ProtectedRoute'), app.indexOf('function PublicRoute'));
    assert.ok(protectedRoute.includes('user.mustChangePassword'));
    assert.ok(protectedRoute.includes('to="/change-password"'));
    const publicRoute = app.slice(app.indexOf('function PublicRoute'), app.indexOf('function SetupGate'));
    assert.ok(publicRoute.includes("user.mustChangePassword ? '/change-password' : '/dashboard'"));
  });

  it('sends a password-change-required refusal to the change screen from the client', () => {
    assert.ok(client.includes("'auth.password_change_required'"));
    assert.ok(client.includes('handlePasswordChangeRequiredRedirect'));
    assert.ok(client.includes("appUrl('/change-password')"));
  });

  it('leaves no trace of the removed read-only account', () => {
    for (const gone of [
      '../lib/guest-readonly.ts',
      '../components/ui/guest-readonly-notice.tsx',
    ]) {
      assert.equal(existsSync(new URL(gone, import.meta.url)), false, `${gone} must be deleted`);
    }
    for (const [name, source] of [['App', app], ['client', client], ['AuthContext', auth]] as const) {
      assert.equal(/guest/i.test(source), false, `${name} still mentions the removed account`);
    }
    for (const locale of ['pt-BR', 'es'] as const) {
      const dictionary = JSON.parse(
        readFileSync(new URL(`../i18n/locales/${locale}.json`, import.meta.url), 'utf8'),
      ) as Record<string, unknown>;
      assert.equal('guest' in dictionary, false, `${locale} kept the guest dictionary block`);
    }
  });
});
