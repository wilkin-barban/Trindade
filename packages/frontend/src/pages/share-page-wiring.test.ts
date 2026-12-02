import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

/**
 * The wiring of the Share screen for an existing worker, read as source.
 *
 * The behaviour that matters cannot be observed without a browser and a server: a popup opened before the await,
 * a PATCH that runs before the message leaves, a QR that waits. The pure decisions live in `share-credentials.ts`
 * and are tested there; this file holds the page to the order of its own statements.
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
        assert.equal(typeof dictionary[key], 'string', `missing share.${key} in the dictionary`);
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

describe('the Share screen and the existing worker password', () => {
  it('starts with no password at all, so the retired default cannot come back', () => {
    assert.equal(page.includes('123456789'), false, 'the invalid default must not survive anywhere');
    assert.ok(page.includes("const [password, setPassword] = useState<string>('');"));
  });

  it('offers active workers only and never the raw list', () => {
    assert.ok(page.includes('activeWorkerCandidates(users)'));
    assert.ok(page.includes('candidates.map('), 'the select must render the filtered list');
    assert.equal(/users\.map\(\(u\)/.test(page), false, 'the unfiltered list must not reach the select');
  });

  it('saves the password only on the WhatsApp path, and prepares the APK without touching accounts', () => {
    const open = block('const handleOpenWhatsApp = async () => {', 'const handlePrepareApk = async () => {');
    const apk = block('const handlePrepareApk = async () => {', '\n  return (');

    assert.ok(open.includes('await ensurePasswordSaved()'), 'opening must save before it continues');
    assert.match(
      open,
      /if \(!\(await ensurePasswordSaved\(\)\)\) return;|if \(!saved\) \{/,
      'opening must abort when the save fails',
    );
    // Preparar el APK no crea cuentas ni reescribe contraseñas: es una acción de administración del binario.
    assert.equal(apk.includes('ensurePasswordSaved'), false, 'preparing must not save a password');
    assert.equal(apk.includes('checkWorkerCreatedBeforeAction'), false, 'preparing must not create a worker');

    // La clave se guarda con el trabajador elegido, y en el modo existente puede venir de la cuenta que ya
    // existe: el guardado recibe el id y la contraseña como parámetros.
    assert.ok(page.includes('patchWorkerPassword(api, workerId, workerPassword)'));
    assert.ok(page.includes('ensurePasswordSaved(String(existing.id), quickPassword'));
  });

  it('opens the window in the gesture, before the await, and closes it when the save fails', () => {
    const open = block('const handleOpenWhatsApp = async () => {', 'const handlePrepareApk = async () => {');
    const popupAt = open.indexOf("window.open('', '_blank')");
    const awaitAt = open.indexOf('await ensurePasswordSaved()');

    assert.ok(popupAt >= 0, 'the blank window must be opened synchronously');
    assert.ok(awaitAt > popupAt, 'the window must exist before the request starts');
    assert.ok(open.includes('popup?.close()'), 'a failed save must not leave a window open');
    assert.ok(open.includes('popup.location.href = waLink'), 'the chat is navigated to only after the save');
    assert.equal(open.includes("window.open(waLink, '_blank', 'noopener,noreferrer')"), true,
      'without a handle, the fallback still opens the chat');
  });

  it('draws the QR from the destination alone, with no credential in the way', () => {
    // El QR es el código de descarga: no espera a que exista un operario ni a que la clave esté guardada.
    // El bloque arranca en el comentario del efecto, para que un guard que volviera quede adentro de la lectura.
    const qr = block('El QR, sin credenciales', 'const handleCreateWorker');
    assert.ok(
      qr.includes("const qrTarget = waLink || (platform === 'android' ? release.apkUrl : release.webUrl);"),
      'the QR destination is the chat when there is a number and the download link when there is not',
    );
    for (const credential of ['passwordPending', 'passwordUnusable', 'createdUsername', 'quickLogin', 'includeCredentials']) {
      assert.equal(qr.includes(credential), false, `the QR cannot wait for ${credential}`);
    }
    assert.ok(
      qr.includes('[waLink, platform, release, reloadToken]'),
      'only the destination decides when the QR is redrawn',
    );
    assert.equal(page.includes('share-qr-pending'), false, 'the pending-password box must be gone');
  });

  it('never patches in the create mode or without credentials, because the decision owns that rule', () => {
    assert.ok(page.includes('needsPasswordSave({'));
    assert.equal(
      /credentialMode === 'existing'[\s\S]{0,80}api\.patch/.test(page),
      false,
      'the page must not call the API directly',
    );
  });
});

describe('the guards the approved change added', () => {
  // La firma recibe el trabajador y la contraseña: el modo existente puede guardar la de una cuenta que ya
  // existe, elegida en ese momento.
  const ensure = block('const ensurePasswordSaved = async (', 'const rawDialDigits');

  it('rejects edge spaces before the round trip, so message and account hold the same string', () => {
    const spacesAt = ensure.indexOf('passwordHasEdgeSpaces(workerPassword)');
    const patchAt = ensure.indexOf('patchWorkerPassword(');

    assert.ok(spacesAt >= 0, 'edge spaces must be refused');
    assert.ok(patchAt > spacesAt, 'no PATCH can happen before the edge-space check');
  });

  it('checks the policy before the round trip, and the server remains the authority', () => {
    const policyAt = ensure.indexOf('passwordIssue(workerPassword)');
    const patchAt = ensure.indexOf('patchWorkerPassword(');

    assert.ok(policyAt >= 0, 'the policy must be checked locally first');
    assert.ok(patchAt > policyAt, 'no PATCH can happen before the local policy check');
    assert.ok(ensure.includes("setFeedback({ tone: 'error'"), 'a refused policy must be explained');
  });

  it('does not let two clicks fire two PATCHes', () => {
    assert.ok(ensure.includes('savingRef.current'), 'a ref is what two clicks in the same tick can see');
    assert.ok(ensure.indexOf('if (savingRef.current) return false;') < ensure.indexOf('patchWorkerPassword('));
    assert.ok(ensure.includes('savingRef.current = false;'), 'the guard must be released on failure too');
  });

  it('closes the existing mode when the list came from the fallback', () => {
    assert.ok(
      /setUsers\(res\.users\);\s*\n\s*setUsersError\(true\);/.test(page),
      'the role-less fallback must raise the error the existing mode shows',
    );
    const open = block('const handleOpenWhatsApp = async () => {', 'const handlePrepareApk = async () => {');
    assert.ok(
      open.includes("if (usersError && credentialMode === 'existing' && includeCredentials)"),
      'opening must refuse only the existing-credentials flow while the worker list is unavailable',
    );
  });
});

describe('the change that removed the credential gate from the QR and the loose notices', () => {
  it('disables WhatsApp without a number and explains itself instead of returning in silence', () => {
    assert.ok(page.includes('disabled={creating || !waLink}'), 'sin número el botón se deshabilita, como en Android');

    const open = block('const handleOpenWhatsApp = async () => {', 'const handlePrepareApk = async () => {');
    assert.equal(
      /if \(!waLink\) return;/.test(open),
      false,
      'a mute return leaves the administrator with a window that never opens and no sentence',
    );
    assert.match(
      open,
      /if \(!waLink\) \{\n\s*setFeedback\(/,
      'reaching the handler without a link has to open the dialog',
    );
  });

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
    ]) {
      assert.equal(page.includes(gone), false, `${gone} must not survive as a loose notice or a removed action`);
    }
  });

  it('deletes the copy action from both dictionaries', () => {
    for (const name of ['es', 'pt-BR'] as const) {
      const strings = locale(name);
      for (const gone of ['copyMessage', 'copied', 'qrPendingPassword', 'openWaAttach']) {
        assert.equal(gone in strings, false, `${name} kept share.${gone} with no reader left`);
      }
    }
  });
});
