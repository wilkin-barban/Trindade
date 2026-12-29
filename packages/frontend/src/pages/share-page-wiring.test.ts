import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

/**
 * The wiring of the Share screen for an existing worker, read as source.
 *
 * The behaviour that matters cannot be observed without a browser and a server: a reset that only runs from
 * its own button, a message that cannot leave before the server issued the temporary, a QR that never carries
 * credentials. This file holds the page to the order of its own statements.
 */
const page = readFileSync(new URL('../pages/ShareAppPage.tsx', import.meta.url), 'utf8');

function locale(name: 'es' | 'pt-BR'): Record<string, string> {
  const raw = readFileSync(new URL(`../i18n/locales/${name}.json`, import.meta.url), 'utf8');
  return (JSON.parse(raw) as { share: Record<string, string> }).share;
}

function block(start: string, end: string): string {
  const from = page.indexOf(start);
  assert.ok(from >= 0, `missing block: ${start}`);
  const to = page.indexOf(end, from);
  assert.ok(to > from, `missing end of block: ${end}`);
  return page.slice(from, to);
}

describe('the notices the page asks for exist where it looks for them', () => {
  it('finds every `share.` key the page renders in the share dictionary', () => {
    // Tres de estas claves vivían bajo `moduleHelp.share`, así que la pantalla imprimía la clave cruda en lugar
    // de la frase. El test las busca donde la página las pide.
    const asked = [...page.matchAll(/t\('(share\.[a-zA-Z0-9_.]+)'/g)].map((match) => match[1].slice('share.'.length));
    assert.ok(asked.length > 0);
    for (const dictionary of [locale('es'), locale('pt-BR')]) {
      for (const key of new Set(asked)) {
        assert.ok(typeof dictionary[key] === 'string' || typeof dictionary[`${key}_one`] === 'string', `missing share.${key} in the dictionary`);
      }
    }
  });
});

describe('the refusals of the internal channel have a phrase of their own', () => {
  it('names each new code with a key that exists in both languages', () => {
    // El servidor dejó de leer `releases/latest`: ahora rechaza nombrando el canal interno, y la oración que
    // acompaña a cada código sigue en inglés. Sin la entrada en el mapa, ese inglés es lo que se lee.
    const expected: Record<string, string> = {
      APK_CHANNEL_UNREACHABLE: 'apkPrepareChannelUnreachable',
      APK_CHANNEL_INCOMPLETE: 'apkPrepareChannelIncomplete',
      APK_BUILD_DISAGREES: 'apkPrepareBuildDisagrees',
      APK_TARGET_BUSY: 'apkPrepareTargetBusy',
      APK_PREPARE_BUSY: 'apkPrepareBusy',
    };

    for (const [code, key] of Object.entries(expected)) {
      assert.ok(page.includes(`${code}: {`), `${code} must have a sentence in APK_PREPARE_ERRORS`);
      assert.ok(page.includes(`key: 'share.${key}'`), `${code} must point at share.${key}`);
      for (const name of ['es', 'pt-BR'] as const) {
        assert.equal(typeof locale(name)[key], 'string', `missing share.${key} in ${name}`);
      }
    }
  });
});

describe('the Share screen and the server-issued temporary password', () => {
  it('starts with no temporary at all, so no client-invented password can be previewed or sent', () => {
    assert.equal(page.includes('123456789'), false, 'the invalid default must not survive anywhere');
    assert.ok(page.includes('const [temporary, setTemporary] = useState<IssuedTemporary | null>(null);'));
    assert.equal(page.includes('generateTemporaryPassword'), false, 'the browser generates nothing');
    assert.equal(page.includes('patchWorkerPassword'), false, 'no silent PATCH of a chosen password');
    assert.equal(page.includes('needsPasswordSave'), false);
  });

  it('offers active workers only and never the raw list', () => {
    assert.ok(page.includes('activeWorkerCandidates(users)'));
    assert.ok(page.includes('candidates.map('), 'the select must render the filtered list');
    assert.equal(/users\.map\(\(u\)/.test(page), false, 'the unfiltered list must not reach the select');
  });

  it('preloads no password when an existing worker is picked', () => {
    const select = block('const handleSelectUser', 'const currentLocale');
    assert.equal(select.includes('setPassword'), false);
    assert.ok(select.includes('invalidateTemporary()'), 'picking another worker retires the temporary');
  });

  it('resets only from the reset button, with no body, and keeps what the server returns', () => {
    assert.ok(page.includes('data-testid="share-reset-password-btn"'));
    const reset = block('const handleResetPassword', 'const handleOpenWhatsApp');
    assert.ok(reset.includes('`/admin/users/${selectedUserId}/reset-password`'));
    assert.equal(/reset-password`,\s*\{/.test(reset), false, 'the reset takes no body');
    assert.ok(reset.includes('reset.temporary_password'));
    const open = block('const handleOpenWhatsApp', 'const formatMegabytes');
    assert.equal(open.includes('reset-password'), false, 'sending never resets');
    assert.equal(open.includes('/admin/users'), false, 'sending never creates');
    const apk = block('const handlePrepareApk', '\n  return (');
    assert.equal(apk.includes('reset-password'), false, 'preparing never resets');
    assert.equal(apk.includes('handleCreateWorker'), false, 'preparing never creates');
  });

  it('binds the temporary to the recipient and invalidates it on every relevant change', () => {
    assert.ok(page.includes('const validTemporary'));
    assert.ok(page.includes('temporary.mode === credentialMode'));
    assert.ok(page.includes('temporary.userId === Number(selectedUserId)'));
    // Name, username, mode, worker and the credentials toggle all retire it.
    assert.ok((page.match(/invalidateTemporary\(\)/g) ?? []).length >= 6);
    const message = block('const message = useMemo', 'const candidates');
    assert.ok(message.includes('enabled: validTemporary !== null'),
      'no credentials block is promised before the server issues the temporary');
    assert.ok(message.includes('password: validTemporary?.password'));
  });

  it('keeps WhatsApp disabled until the temporary exists, and explains itself instead of returning in silence', () => {
    assert.ok(page.includes('disabled={creating || resetting || !waLink || !credentialsReady}'));
    const open = block('const handleOpenWhatsApp', 'const formatMegabytes');
    assert.match(open, /if \(!credentialsReady\) \{\n\s*setFeedback\(/);
    assert.match(open, /if \(!waLink\) \{\n\s*setFeedback\(/);
  });

  it('draws the QR from the download link alone, never from the conversation', () => {
    const qr = block('El QR es solo el código de descarga', 'Creates the worker when');
    assert.ok(
      qr.includes("const qrTarget = platform === 'android' ? release.apkUrl : release.webUrl;"),
      'the QR destination is the APK or the web link, always',
    );
    assert.equal(qr.includes('waLink'), false, 'the conversation carries the message, and maybe the password');
    for (const credential of ['validTemporary', 'credentialsReady', 'temporary', 'quickLogin', 'includeCredentials']) {
      assert.equal(qr.includes(credential), false, `the QR cannot wait for ${credential}`);
    }
    assert.ok(qr.includes('[platform, release, reloadToken]'));
    assert.equal(page.includes('share-qr-pending'), false);
    assert.equal(page.includes('share.qrWithPhone'), false);
  });

  it('closes the existing mode when the list came from the fallback', () => {
    assert.ok(
      /setUsers\(res\.users\);\s*\n\s*setUsersError\(true\);/.test(page),
      'the role-less fallback must raise the error the existing mode shows',
    );
    const open = block('const handleOpenWhatsApp', 'const formatMegabytes');
    assert.ok(
      open.includes("if (usersError && credentialMode === 'existing' && includeCredentials)"),
      'opening must refuse only the existing-credentials flow while the worker list is unavailable',
    );
  });
});

describe('the notices and the removed copy action', () => {
  it('routes the action notices through MessageDialog and leaves none of the old inline blocks', () => {
    assert.ok(
      page.includes("import { MessageDialog } from '../components/ui/message-dialog';"),
      'the module must use the same dialog as Massas, Salida and Estoque',
    );
    assert.ok(page.includes('testId="share-message"'));

    for (const gone of [
      'passwordNotice',
      'createError',
      'downloadedNotice',
      'share-password-notice',
      'share-quick-error',
      'share.copyMessage',
      'share.createOnSend',
    ]) {
      assert.equal(page.includes(gone), false, `${gone} must not survive as a loose notice or a removed action`);
    }
  });

  it('deletes the copy action and the client-password phrases from both dictionaries', () => {
    for (const name of ['es', 'pt-BR'] as const) {
      const strings = locale(name);
      for (const gone of ['copyMessage', 'copied', 'qrPendingPassword', 'openWaAttach', 'qrWithPhone', 'createOnSend', 'quickPasswordHint', 'passwordPolicyError', 'passwordEdgeSpaces']) {
        assert.equal(gone in strings, false, `${name} kept share.${gone} with no reader left`);
      }
    }
  });
});
