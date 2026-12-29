import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

/**
 * The sharing screen, read as source.
 *
 * What the browser has to prove — that a worker is created and the message carries their credentials — needs a
 * server; what is asserted here is that the screen offers both modes, that the role cannot be chosen, and that
 * the temporary password only ever comes from the server, after an explicit create or reset.
 */
const page = readFileSync(new URL('./ShareAppPage.tsx', import.meta.url), 'utf8');

describe('share screen quick worker creation', () => {
  it('offers the two exclusive modes, with creation as the default', () => {
    assert.ok(page.includes("useState<'create' | 'existing'>('create')"));
    assert.ok(page.includes('data-testid="share-credential-mode-create"'));
    assert.ok(page.includes('data-testid="share-credential-mode-existing"'));
  });

  it('creates a worker with the fixed role instead of accepting one', () => {
    assert.ok(page.includes("api.post<TemporaryPasswordResponse>('/admin/users'"));
    assert.ok(page.includes('role_id: QUICK_WORKER_ROLE_ID'));
    assert.equal(page.includes('role_id: 1'), false);
    // No select for the role: the only role this screen hands out is the worker's.
    assert.equal(page.includes('roleSelectId'), false);
  });

  it('sends no password on create and keeps the temporary the server returns', () => {
    assert.equal(page.includes('quickWorkerPassword'), false, 'no password is derived from the login');
    const create = page.slice(page.indexOf('const handleCreateWorker'), page.indexOf('const handleResetPassword'));
    assert.equal(/password\s*:/.test(create.split("'/admin/users'")[1]?.split('});')[0] ?? ''), false,
      'the create payload carries no password');
    assert.ok(create.includes('created.temporary_password'), 'the temporary is the one the server issued');
    assert.ok(page.includes('deriveUsername'));
  });

  it('offers a standalone create button, and says the account comes before sending', () => {
    assert.ok(page.includes('data-testid="share-create-worker-btn"'));
    assert.ok(page.includes('data-testid="share-create-before-send"'));
    assert.ok(page.includes('share.createBeforeSend'));
  });

  it('never creates or resets from the WhatsApp send or the APK preparation', () => {
    const open = page.slice(page.indexOf('const handleOpenWhatsApp'), page.indexOf('const formatMegabytes'));
    assert.equal(open.includes('handleCreateWorker'), false, 'sending must not create accounts');
    assert.equal(open.includes('handleResetPassword'), false, 'sending must not reset passwords');
    assert.ok(open.includes('credentialsReady'), 'sending waits for the issued temporary');
    const prepare = page.slice(page.indexOf('const handlePrepareApk'), page.indexOf('\n  return ('));
    assert.equal(prepare.includes('handleCreateWorker'), false, 'preparing must not create accounts');
    assert.equal(prepare.includes('handleResetPassword'), false, 'preparing must not reset passwords');
  });

  it('handles login taken, network error and server rejection with distinct messages', () => {
    assert.ok(page.includes('isNetworkError'));
    assert.ok(page.includes('share.createUserAlreadyExistsReset'));
    assert.ok(page.includes('share.createNetworkError'));
  });
});
