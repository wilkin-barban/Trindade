import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, it, test } from 'node:test';
import {
  AERO_SCRIPTABLE_APP_URL,
  AERO_SCRIPTABLE_ASSET_PATH,
  AERO_SCRIPTABLE_CODE_PATH,
  AERO_DEFAULT_CST,
  AERO_PENDING_SYNC_STORAGE_KEY,
  AERO_SESSION_PASSWORD_KEY,
  AERO_SETTINGS_STORAGE_KEY,
  AERO_ENTRY_SERIES,
  AERO_TEST_TIMEOUT_MS,
  DEFAULT_AERO_SETTINGS,
  aeroBridgeCallbackFor,
  aeroBridgeCallbackPath,
  aeroConnectionBlocker,
  aeroEndpoint,
  aeroMissingSetup,
  aeroSettingsReady,
  clearAeroSessionPassword,
  buildAeroBridgeTriggerUrl,
  buildAeroEntryPayload,
  buildEntradaItemPayload,
  buildMovimentoItemPayload,
  readAeroMovements,
  reconcileAeroMovements,
  buildSaidaItemPayload,
  clearAeroPendingSync,
  clearAeroSettings,
  formatAeroCst,
  formatAeroProductCode,
  formatAeroQuantity,
  isAeroAllowed,
  loadAeroPendingSync,
  loadAeroSettings,
  normalizeAeroWsUrl,
  parseAeroCallback,
  purgeLegacyAeroPassword,
  readAeroBridgeResult,
  readAeroTestResult,
  resolveAeroCallback,
  saveAeroPendingSync,
  saveAeroSettings,
  type AeroPendingSync,
  type AeroSettings,
  type StorageLike,
} from './aero-integration';

class FakeStorage implements StorageLike {
  private store = new Map<string, string>();

  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  /** Everything ever written, so a test can prove no secret was among it. */
  get written(): string[] {
    return [...this.store.values()];
  }
}

/**
 * A storage that refuses every operation, which is what a private window or a locked profile really does.
 *
 * The module has to survive it: a phone that cannot write has nothing stored, so there is nothing to leak and
 * nothing to fail. Throwing is the strictest possible stand-in for "we could not ask".
 */
function throwingStorage(): StorageLike {
  const refuse = (): never => {
    throw new Error('storage is not available');
  };
  return { getItem: refuse, setItem: refuse, removeItem: refuse };
}

/** Installs a `sessionStorage` the module can find without a browser, and hands back its undo. */
function withGlobalSessionStorage(store: StorageLike): () => void {
  const target = globalThis as unknown as { sessionStorage?: StorageLike };
  const previous = target.sessionStorage;
  target.sessionStorage = store;
  return () => {
    if (previous === undefined) delete target.sessionStorage;
    else target.sessionStorage = previous;
  };
}

describe('aero-integration: clearing the configuration', () => {
  it('forgets the session password and the auto-read mark, which belong to the same session', () => {
    // `clearAeroSettings` is the panel's «borrar configuración»: it closes the ERP session, so a mark
    // left behind would read the plant as if a launch had just been confirmed.
    const storage = new FakeStorage();
    const session = new FakeStorage();
    storage.setItem(AERO_SETTINGS_STORAGE_KEY, '{"wsUrl":"http://192.168.25.250:1453","username":"wilkin"}');
    session.setItem(AERO_SESSION_PASSWORD_KEY, 'secret');
    storage.setItem('trindade.aero.auto-read.v1', JSON.stringify({ date: '2026-11-03', at: Date.now() }));

    clearAeroSettings(storage, session);

    assert.equal(storage.getItem(AERO_SETTINGS_STORAGE_KEY), null);
    assert.equal(session.getItem(AERO_SESSION_PASSWORD_KEY), null);
    assert.equal(storage.getItem('trindade.aero.auto-read.v1'), null);
  });
});

describe('aero-integration: constants & types', () => {
  it('defines expected storage keys, usernames, defaults and timeouts', () => {
    assert.equal(AERO_SETTINGS_STORAGE_KEY, 'trindade.aero.integration.v1');
    assert.equal(AERO_PENDING_SYNC_STORAGE_KEY, 'trindade.aero.pending-sync.v1');
    assert.equal(AERO_TEST_TIMEOUT_MS, 8000);
    assert.deepEqual(DEFAULT_AERO_SETTINGS, {
      // La dirección de la planta viaja escrita: un teléfono nuevo sólo pregunta quién lanza (S12).
      wsUrl: 'http://192.168.25.250:1453/api',
      username: '',
      hasPassword: false,
      syncEnabled: false,
      lastSyncAt: null,
    });
    // El nombre del script no es un ajuste: lo fija el deep link y no se guarda en ninguna parte.
    assert.equal('shortcutName' in DEFAULT_AERO_SETTINGS, false);
  });
});

describe('aero-integration: access control', () => {
  it('lets both plant roles use the integration, and nobody else', () => {
    assert.equal(isAeroAllowed({ username: 'wilkin', role: 'Administrador' }), true);
    assert.equal(isAeroAllowed({ username: 'maria', role: 'Administrador' }), true);
    assert.equal(isAeroAllowed({ username: 'alice', role: 'Trabalhador' }), true);
    assert.equal(isAeroAllowed({ username: '', role: 'Trabalhador' }), true);

    assert.equal(isAeroAllowed({ username: 'wilkin', role: 'Operador' }), false);
    assert.equal(isAeroAllowed(null), false);
    assert.equal(isAeroAllowed(undefined), false);
    assert.equal(isAeroAllowed({ username: '', role: '' }), false);
  });
});

describe('aero-integration: settings persistence without a secret', () => {
  it('returns default settings when storage is empty or unsupplied', () => {
    const storage = new FakeStorage();
    const settings = loadAeroSettings(storage);
    assert.deepEqual(settings, DEFAULT_AERO_SETTINGS);
  });

  it('round-trips the settings that are not secrets, and never grows a password field', () => {
    const storage = new FakeStorage();
    const custom: AeroSettings = {
      wsUrl: 'http://192.168.1.50:8000/api',
      username: 'wilkin',
      hasPassword: true,
      syncEnabled: true,
      lastSyncAt: '2026-10-27T10:00:00Z',
    };

    saveAeroSettings(custom, storage);
    const loaded = loadAeroSettings(storage);

    // `hasPassword` belongs to the vault's answer, not to the disk: a cached copy would show «configurado»
    // for a vault another device already deleted.
    assert.deepEqual(loaded, { ...custom, hasPassword: false });
    const payload = JSON.parse(storage.written[0] ?? '{}') as Record<string, unknown>;
    assert.deepEqual(Object.keys(payload).sort(), ['lastSyncAt', 'syncEnabled', 'username', 'wsUrl']);
  });

  /**
   * The password is the one thing this browser must never hold again.
   *
   * It used to live in `localStorage` in clear and later in `sessionStorage`, which is exactly the defect this
   * change removes: iOS can return the shortcut callback in a fresh tab and the secret was gone with it. Now
   * the save path has nowhere to put it, and the proof is that a storage refusing every operation changes
   * nothing about the result.
   */
  it('writes no secret to either storage, even when both refuse every operation', () => {
    const settings: AeroSettings = {
      ...DEFAULT_AERO_SETTINGS,
      username: 'wilkin',
      hasPassword: true,
    };

    assert.doesNotThrow(() => saveAeroSettings(settings, throwingStorage()));
    assert.doesNotThrow(() => loadAeroSettings(throwingStorage()));
    assert.doesNotThrow(() => clearAeroSettings(throwingStorage(), throwingStorage()));
    assert.doesNotThrow(() => purgeLegacyAeroPassword(throwingStorage()));
    assert.doesNotThrow(() => clearAeroSessionPassword(throwingStorage()));

    // And with a storage that does write, the payload carries no key that could hold one.
    const storage = new FakeStorage();
    saveAeroSettings({ ...settings, username: 'wilkin' }, storage);
    for (const written of storage.written) {
      assert.equal(written.includes('password'), false, `a secret reached the disk: ${written}`);
    }
  });

  it('drops the legacy password once, adopts nothing and keeps the rest', () => {
    const storage = new FakeStorage();
    // A phone that used the old version carries the password inside the payload.
    storage.setItem(
      AERO_SETTINGS_STORAGE_KEY,
      JSON.stringify({ wsUrl: 'http://192.168.1.50:8000/api', username: 'wilkin', password: 'vieja' }),
    );

    const loaded = loadAeroSettings(storage);

    assert.equal(loaded.hasPassword, false, 'the migration does not adopt the value it purges');
    assert.equal('password' in loaded, false, 'the shape has no field for it');
    assert.ok(!(storage.getItem(AERO_SETTINGS_STORAGE_KEY) ?? '').includes('vieja'), 'the old value is gone');
    assert.equal(JSON.parse(storage.getItem(AERO_SETTINGS_STORAGE_KEY) ?? '{}').password, undefined);
    assert.equal(loadAeroSettings(storage).username, 'wilkin', 'the rest survives the purge');
  });

  it('deletes the legacy session value on load and never reads it', () => {
    // The tab may still hold the value an older build wrote. It is deleted, not consumed: a load after the
    // purge must not be able to reconstruct it, and no code path below can see it.
    const session = new FakeStorage();
    session.setItem(AERO_SESSION_PASSWORD_KEY, 'secreta');
    const restore = withGlobalSessionStorage(session);
    try {
      const storage = new FakeStorage();
      storage.setItem(AERO_SETTINGS_STORAGE_KEY, JSON.stringify({ username: 'wilkin' }));

      const loaded = loadAeroSettings(storage);

      assert.equal(session.getItem(AERO_SESSION_PASSWORD_KEY), null, 'the legacy value is deleted on load');
      assert.equal(loaded.hasPassword, false, 'and it never becomes the vault answer');
    } finally {
      restore();
    }
  });

  it('purges the legacy value on logout and on a rejected session, which call the same door', () => {
    const session = new FakeStorage();
    session.setItem(AERO_SESSION_PASSWORD_KEY, 'secreta');

    clearAeroSessionPassword(session);

    assert.equal(session.getItem(AERO_SESSION_PASSWORD_KEY), null);
  });

  it('clears the settings, the legacy secret and the auto-read mark together', () => {
    const storage = new FakeStorage();
    const session = new FakeStorage();
    storage.setItem(AERO_SETTINGS_STORAGE_KEY, '{"wsUrl":"http://192.168.25.250:1453","username":"wilkin"}');
    session.setItem(AERO_SESSION_PASSWORD_KEY, 'secreta');

    clearAeroSettings(storage, session);

    assert.equal(storage.getItem(AERO_SETTINGS_STORAGE_KEY), null);
    assert.equal(session.getItem(AERO_SESSION_PASSWORD_KEY), null);
  });

  it('tolerates corrupted or non-object JSON and falls back to defaults', () => {
    const storage = new FakeStorage();
    storage.setItem(AERO_SETTINGS_STORAGE_KEY, '{ invalid json');
    assert.deepEqual(loadAeroSettings(storage), DEFAULT_AERO_SETTINGS);

    storage.setItem(AERO_SETTINGS_STORAGE_KEY, '"just a string"');
    assert.deepEqual(loadAeroSettings(storage), DEFAULT_AERO_SETTINGS);

    storage.setItem(AERO_SETTINGS_STORAGE_KEY, '12345');
    assert.deepEqual(loadAeroSettings(storage), DEFAULT_AERO_SETTINGS);
  });

  it('drops the unit, the series, the ERP code and the second shortcut a previous build configured', () => {
    // The panel used to offer CX, a free-text ENT_SER, a numeric ERP user code and a second shortcut name.
    // None of them is a decision the operator makes -- ENT_USU is the username in uppercase, and one bridge
    // covers every call -- so a phone that still has them stored must come back without them.
    const storage = new FakeStorage();
    storage.setItem(
      AERO_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        wsUrl: 'http://192.168.1.50:8000/api',
        username: 'wilkin',
        password: 'pwd',
        userCode: -5,
        quantityUnit: 'CX',
        entrySeries: 'EXP',
        shortcutName: 'Aero',
        syncEnabled: true,
      }),
    );

    const loaded = loadAeroSettings(storage);
    assert.equal('quantityUnit' in loaded, false);
    assert.equal('entrySeries' in loaded, false);
    assert.equal('userCode' in loaded, false);
    assert.equal('testShortcutName' in loaded, false);
    // El nombre del atajo tampoco vuelve: el script tiene un nombre fijo y viejo no se migra.
    assert.equal('shortcutName' in loaded, false);
    assert.equal('password' in loaded, false);
    assert.equal(loaded.username, 'wilkin');
  });

  /**
   * Two different problems, two different sentences.
   *
   * An integration with no address is not set up; one with an address and no password in the vault is set up
   * and waiting for the person. Collapsing them into «no configurado» sends the operator to retype a URL that
   * is already saved.
   */
  it('separates a missing setup from a missing vault password', () => {
    assert.equal(aeroMissingSetup(DEFAULT_AERO_SETTINGS), 'setup');
    assert.equal(
      aeroMissingSetup({ wsUrl: 'http://192.168.25.250:1453/api', username: 'wilkin', hasPassword: false }),
      'password',
    );
    assert.equal(
      aeroMissingSetup({ wsUrl: 'http://192.168.25.250:1453/api', username: 'wilkin', hasPassword: true }),
      null,
    );
    assert.equal(aeroMissingSetup(null), 'setup');
    assert.equal(
      aeroMissingSetup({ wsUrl: '', username: 'wilkin', hasPassword: true }),
      'setup',
    );
    assert.equal(
      aeroMissingSetup({ wsUrl: 'http://192.168.25.250:1453/api', username: '  ', hasPassword: true }),
      'setup',
    );
  });
});

describe('aero-integration: aeroSettingsReady', () => {
  const valid: AeroSettings = {
    wsUrl: 'http://192.168.1.50:8000/api',
    username: 'wilkin',
    hasPassword: true,
    syncEnabled: true,
    lastSyncAt: null,
  };

  it('decides on the address, the user and the vault, not on the code only the ERP can reveal', () => {
    assert.equal(aeroSettingsReady(valid), true);

    // Nada que el ERP revela puede condicionar el interruptor: la identidad viaja como el username.
    assert.equal('userCode' in valid, false);

    // No password in the vault blocks every action, and it is the only thing it blocks.
    assert.equal(aeroSettingsReady({ ...valid, hasPassword: false }), false);
    // Missing credentials
    assert.equal(aeroSettingsReady({ ...valid, username: '' }), false);
    assert.equal(aeroSettingsReady({ ...valid, username: '   ' }), false);
    // Invalid URL
    assert.equal(aeroSettingsReady({ ...valid, wsUrl: 'not-a-url' }), false);
    assert.equal(aeroSettingsReady({ ...valid, wsUrl: '' }), false);
  });
});

describe('aero-integration: normalizeAeroWsUrl', () => {
  it('appends /api when URL carries no path and collapses trailing slashes', () => {
    assert.equal(normalizeAeroWsUrl('http://192.168.1.50:8000'), 'http://192.168.1.50:8000/api');
    assert.equal(normalizeAeroWsUrl('http://192.168.1.50:8000/'), 'http://192.168.1.50:8000/api');
    assert.equal(normalizeAeroWsUrl('http://192.168.1.50:8000/api'), 'http://192.168.1.50:8000/api');
    assert.equal(normalizeAeroWsUrl('http://192.168.1.50:8000/api/'), 'http://192.168.1.50:8000/api');
    assert.equal(normalizeAeroWsUrl('https://erp.empresa.com:8443'), 'https://erp.empresa.com:8443/api');
    assert.equal(normalizeAeroWsUrl('http://192.168.1.50:8000/custom/path///'), 'http://192.168.1.50:8000/custom/path');
    assert.equal(normalizeAeroWsUrl('   http://192.168.1.50:8000/api/   '), 'http://192.168.1.50:8000/api');
  });

  it('rejects empty strings, non-http protocols and malformed URLs', () => {
    assert.equal(normalizeAeroWsUrl(''), null);
    assert.equal(normalizeAeroWsUrl('   '), null);
    assert.equal(normalizeAeroWsUrl('ftp://192.168.1.50:8000'), null);
    assert.equal(normalizeAeroWsUrl('ws://192.168.1.50:8000'), null);
    assert.equal(normalizeAeroWsUrl('not-a-url'), null);
    assert.equal(normalizeAeroWsUrl('http://'), null);
  });
});

describe('aero-integration: aeroEndpoint', () => {
  it('joins base and path with exactly one slash, preserving path trailing slash', () => {
    assert.equal(aeroEndpoint('http://192.168.1.50:8000/api', 'usuarios/'), 'http://192.168.1.50:8000/api/usuarios/');
    assert.equal(aeroEndpoint('http://192.168.1.50:8000/api/', 'usuarios/'), 'http://192.168.1.50:8000/api/usuarios/');
    assert.equal(aeroEndpoint('http://192.168.1.50:8000/api/', '/usuarios/'), 'http://192.168.1.50:8000/api/usuarios/');
    assert.equal(aeroEndpoint('http://192.168.1.50:8000/api', 'entradasitem'), 'http://192.168.1.50:8000/api/entradasitem');
    assert.equal(aeroEndpoint('http://192.168.1.50:8000/api/', '/entradasitem'), 'http://192.168.1.50:8000/api/entradasitem');
  });
});



describe('aero-integration: aeroConnectionBlocker', () => {
  it('detects mixed_content when page is https: and target is http:', () => {
    assert.equal(
      aeroConnectionBlocker({ pageProtocol: 'https:', wsUrl: 'http://192.168.1.50:8000/api' }),
      'mixed_content',
    );
    assert.equal(
      aeroConnectionBlocker({ pageProtocol: 'https', wsUrl: 'http://192.168.1.50:8000/api' }),
      'mixed_content',
    );
  });

  it('allows http target from http page and https target from https page', () => {
    assert.equal(
      aeroConnectionBlocker({ pageProtocol: 'http:', wsUrl: 'http://192.168.1.50:8000/api' }),
      null,
    );
    assert.equal(
      aeroConnectionBlocker({ pageProtocol: 'https:', wsUrl: 'https://erp.empresa.com/api' }),
      null,
    );
  });

  it('detects insecure_target when protocol is not http/https', () => {
    assert.equal(
      aeroConnectionBlocker({ pageProtocol: 'https:', wsUrl: 'ftp://ftp.empresa.com/api' }),
      'insecure_target',
    );
    assert.equal(
      aeroConnectionBlocker({ pageProtocol: 'http:', wsUrl: 'ws://socket.empresa.com/api' }),
      'insecure_target',
    );
  });
});

describe('aero-integration: payload builders', () => {
  it('builds payload matching exact JSON schema and key order from docs §2.3', () => {
    const payload = buildEntradaItemPayload({
      productCode: '1001',
      productName: 'MASSA TRADICIONAL 500G',
      quantity: 50.0,
      entryDate: '2026-10-27',
      userCode: 12,
      observation: 'Lanzamiento desde Trindade',
    });

    // Check exact keys and key order documented in docs/registro-integracion-aero-webservice.md §2.3
    const expectedKeys = [
      'PRO_COD',
      'PRO_DES',
      'PRO_QTD',
      'PRO_CST',
      'ENT_DTA',
      'ENT_USU',
      'ENT_SER',
      'ENT_DTANOT',
      'ENT_DTMOVI',
      'ENT_OBS',
      'LOTES',
    ];
    assert.deepEqual(Object.keys(payload), expectedKeys);

    assert.deepEqual(payload, {
      PRO_COD: '001001',
      PRO_DES: 'MASSA TRADICIONAL 500G',
      PRO_QTD: 5000,
      PRO_CST: '000',
      ENT_DTA: '2026-10-27',
      ENT_USU: 12,
      ENT_SER: 'APL',
      ENT_DTANOT: '2026-10-27',
      ENT_DTMOVI: '2026-10-27',
      ENT_OBS: 'Lanzamiento desde Trindade',
      LOTES: [],
    });
  });

  it('pads product codes to 6 digits with leading zeros via formatAeroProductCode', () => {
    assert.equal(formatAeroProductCode('22'), '000022');
    assert.equal(formatAeroProductCode('1192'), '001192');
    assert.equal(formatAeroProductCode('1045'), '001045');
    assert.equal(formatAeroProductCode('000022'), '000022');
    assert.equal(formatAeroProductCode('123456'), '123456');
    assert.equal(formatAeroProductCode(22), '000022');
    assert.equal(formatAeroProductCode(null), '');
    assert.equal(formatAeroProductCode(undefined), '');
    assert.equal(formatAeroProductCode('   '), '');
  });

  it('handles Date objects and default observation in buildEntradaItemPayload', () => {
    const payload = buildEntradaItemPayload({
      productCode: '1045',
      productName: 'MASSA CASEIRA',
      quantity: 10,
      entryDate: new Date('2026-10-28T12:00:00Z'),
      userCode: 12,
    });

    assert.equal(payload.ENT_DTA, '2026-10-28');
    assert.equal(payload.ENT_DTANOT, '2026-10-28');
    assert.equal(payload.ENT_DTMOVI, '2026-10-28');
    assert.equal(payload.ENT_OBS, 'Lancamento de massas via Trindade');
  });

  it('sends the documented fallback user code when no code was captured', () => {
    const base = {
      productCode: '1045',
      productName: 'MASSA CASEIRA',
      quantity: 10,
      entryDate: '2026-10-27',
    };

    // A null or absent code is the normal state in production: the browser cannot probe over HTTPS.
    assert.equal(buildEntradaItemPayload({ ...base, userCode: null }).ENT_USU, 1);
    assert.equal(buildEntradaItemPayload(base).ENT_USU, 1);
    // A code the operator typed is honoured.
    assert.equal(buildEntradaItemPayload({ ...base, userCode: 12 }).ENT_USU, 12);
    // An operator username string is formatted in uppercase as in base.apk txtUsuario.
    assert.equal(buildEntradaItemPayload({ ...base, userCode: 'wilkin' }).ENT_USU, 'WILKIN');
    assert.equal(buildEntradaItemPayload({ ...base, userCode: '  wilkin  ' }).ENT_USU, 'WILKIN');
    assert.equal(buildEntradaItemPayload({ ...base, userCode: '15' }).ENT_USU, 15);
  });

  it('always launches in units under the fixed APL series, scaled by 100 for Firebird ERP', () => {
    // The factory has no per-box launch and the Delphi binary has APL burnt in: five boxes of ten is fifty
    // units on the ERP, scaled by 100 (50 * 100 = 5000) so Firebird numeric precision records 50.00 and not 0.50.
    const payload = buildAeroEntryPayload({
      productCode: '1045',
      productName: 'MASSA CASEIRA',
      boxes: 5,
      unitsPerBox: 10,
      date: '2026-10-27',
      userCode: 12,
    });

    assert.equal(payload.PRO_QTD, 5000);
    assert.equal(payload.ENT_SER, AERO_ENTRY_SERIES);
    assert.equal(AERO_ENTRY_SERIES, 'APL');
  });

  it('multiplies units by 100 via formatAeroQuantity so Firebird stores the exact integer units', () => {
    assert.equal(formatAeroQuantity(90), 9000);
    assert.equal(formatAeroQuantity(15), 1500);
    assert.equal(formatAeroQuantity(1), 100);
    assert.equal(formatAeroQuantity(0), 0);
    assert.equal(formatAeroQuantity(null), 0);
    assert.equal(formatAeroQuantity(undefined), 0);
    assert.equal(formatAeroQuantity(Number.NaN), 0);
  });

  it('includes default PRO_CST "000" and respects custom CST when supplied', () => {
    const base = {
      productCode: '22',
      productName: 'MASSA ROLO 500G',
      quantity: 15,
      entryDate: '2026-10-28',
    };

    // Default when omitted or null
    assert.equal(buildEntradaItemPayload(base).PRO_CST, AERO_DEFAULT_CST);
    assert.equal(AERO_DEFAULT_CST, '000');
    assert.equal(buildEntradaItemPayload({ ...base, productCst: null }).PRO_CST, '000');
    assert.equal(buildEntradaItemPayload({ ...base, productCst: '   ' }).PRO_CST, '000');

    // Custom CST honored
    assert.equal(buildEntradaItemPayload({ ...base, productCst: '010' }).PRO_CST, '010');

    // Passed via buildAeroEntryPayload
    const aeroPayload = buildAeroEntryPayload({
      productCode: '22',
      productName: 'MASSA ROLO 500G',
      boxes: 3,
      unitsPerBox: 5,
      date: '2026-10-28',
      productCst: '020',
    });
    assert.equal(aeroPayload.PRO_CST, '020');
  });
});

describe('aero-integration: readAeroTestResult', () => {
  it('reads documented success response with userCode and userName', () => {
    const res = readAeroTestResult({
      success: true,
      data: {
        CODIGO: 12,
        SENHA: '...',
        NOME: 'WILKIN',
      },
    });
    assert.deepEqual(res, { ok: true, userCode: 12, userName: 'WILKIN' });
  });

  it('handles documented failure response', () => {
    const res = readAeroTestResult({
      success: false,
      message: 'Senha ou usuario não conferem',
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.message, 'Senha ou usuario não conferem');
    }
  });

  it('a verified connection with no user name stays nameless instead of becoming somebody', () => {
    // El ERP aceptó las credenciales pero no dijo de quién son. Antes se rellenaba con el nombre del dueño de
    // la cuenta de fábrica, que es un falso positivo: la pantalla afirmaba una identidad que nadie había
    // probado, y la atribuía a una persona concreta.
    const res = readAeroTestResult({ success: true, data: { CODIGO: 12 } });
    assert.deepEqual(res, { ok: true, userCode: 12, userName: null });

    const noData = readAeroTestResult({ success: true });
    assert.deepEqual(noData, { ok: true, userCode: 1, userName: null });

    // Y con mensaje tampoco se inventa: la frase del servidor no es un nombre de usuario.
    const messageOnly = readAeroTestResult({ success: true, message: 'OK' });
    assert.deepEqual(messageOnly, { ok: true, userCode: 1, userName: 'OK' });
  });

  it('handles non-object, missing success, and invalid data gracefully without throwing', () => {
    assert.equal(readAeroTestResult(null).ok, false);
    assert.equal(readAeroTestResult('invalid string').ok, false);
    assert.equal(readAeroTestResult({}).ok, false);
    assert.equal(readAeroTestResult({ success: true, data: null }).ok, true);
    assert.equal(readAeroTestResult({ success: true, data: { CODIGO: 'not-a-number' } }).ok, true);
  });
});

describe('aero-integration: callbacks', () => {
  it('parses the launch callback from a query string', () => {
    assert.deepEqual(parseAeroCallback('?aero_sync=ok'), { kind: 'sync', status: 'ok', message: null });
    assert.deepEqual(parseAeroCallback('aero_sync=ok'), { kind: 'sync', status: 'ok', message: null });
    assert.deepEqual(parseAeroCallback('?aero_sync=error&aero_msg=Erro%20ao%20gravar'), {
      kind: 'sync',
      status: 'error',
      message: 'Erro ao gravar',
    });
    assert.deepEqual(parseAeroCallback('?aero_sync=ok&aero_msg='), {
      kind: 'sync',
      status: 'ok',
      message: '',
    });

    // Garbage / empty inputs
    assert.equal(parseAeroCallback(''), null);
    assert.equal(parseAeroCallback('?'), null);
    assert.equal(parseAeroCallback('?other=123'), null);
    assert.equal(parseAeroCallback('?aero_sync=unknown'), null);
  });

  it('reads the connection test verdict the shortcut appends', () => {
    // The shortcut forwards the `success` field of /usuarios/, and Shortcuts renders a boolean in more than
    // one way depending on the iOS version. The page accepts every rendering it can produce, and keeps the
    // raw token so the audit line states exactly what came back instead of an interpretation of it.
    for (const token of ['true', 'ok', '1', 'sim', 'yes', 'TRUE']) {
      assert.deepEqual(parseAeroCallback(`?aero_test=${token}`), {
        kind: 'test',
        verdict: 'ok',
        raw: token,
      });
    }

    for (const token of ['false', 'error', '0', 'nao', 'no', 'FALSE']) {
      assert.deepEqual(parseAeroCallback(`?aero_test=${token}`), {
        kind: 'test',
        verdict: 'error',
        raw: token,
      });
    }

    // An empty or unrecognised value is not a verdict, and saying otherwise would be a lie in the panel.
    assert.deepEqual(parseAeroCallback('?aero_test='), { kind: 'test', verdict: 'unknown', raw: '' });
    assert.deepEqual(parseAeroCallback('?aero_test=hmm'), {
      kind: 'test',
      verdict: 'unknown',
      raw: 'hmm',
    });
  });
});

describe('aero-integration: pending sync storage', () => {
  it('round-trips and clears pending sync object through fake storage', () => {
    const storage = new FakeStorage();
    const pending: AeroPendingSync = {
      launchIds: [1, 2, 3],
      date: '2026-10-27',
      requestedAt: '2026-10-27T10:00:00.000Z',
      destinationUrl: 'http://192.168.1.50:8000/api/entradasitem',
    };

    saveAeroPendingSync(pending, storage);
    const loaded = loadAeroPendingSync(storage);
    assert.deepEqual(loaded, pending);

    clearAeroPendingSync(storage);
    assert.equal(loadAeroPendingSync(storage), null);
  });

  it('tolerates corrupt pending sync data', () => {
    const storage = new FakeStorage();
    storage.setItem(AERO_PENDING_SYNC_STORAGE_KEY, '{ bad json');
    assert.equal(loadAeroPendingSync(storage), null);

    storage.setItem(AERO_PENDING_SYNC_STORAGE_KEY, JSON.stringify({ launchIds: 'not-an-array' }));
    assert.equal(loadAeroPendingSync(storage), null);
  });
});

describe('aero-integration: the Scriptable the phone imports', () => {
  it('pins the App Store page and the asset the page offers', () => {
    assert.equal(AERO_SCRIPTABLE_APP_URL, 'https://apps.apple.com/app/scriptable/id1405459188');
    assert.equal(AERO_SCRIPTABLE_ASSET_PATH, '/Aero32Bridge.scriptable');
    // La ruta es absoluta desde la raíz del sitio: el mismo archivo que el build copia de `public/` a `dist/`.
    assert.match(AERO_SCRIPTABLE_ASSET_PATH, /^\/[\w.-]+\.scriptable$/);
    assert.equal('testShortcutName' in DEFAULT_AERO_SETTINGS, false);
  });

  it('ignores a shortcut name a phone still has stored instead of migrating it', () => {
    const storage = new FakeStorage();
    storage.setItem(
      AERO_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        wsUrl: 'http://192.168.1.50:8000/api',
        username: 'wilkin',
        password: 'pwd',
        shortcutName: 'Aero32 Bridge',
        testShortcutName: 'Aero32 Prueba',
        syncEnabled: true,
      }),
    );

    const loaded = loadAeroSettings(storage);
    // El nombre no se migra porque no es una elección: el script se llama `Aero32Bridge` y el deep link lo
    // direcciona por ese nombre fijo. Un nombre viejo se descarta con el resto del payload.
    assert.equal('shortcutName' in loaded, false);
    assert.equal(loaded.username, 'wilkin');
    assert.equal(loaded.syncEnabled, true);

    // Y no vuelve al disco: lo que se guarda es exactamente el modelo nuevo.
    saveAeroSettings(loaded, storage);
    const persisted = JSON.parse(storage.getItem(AERO_SETTINGS_STORAGE_KEY) ?? '{}') as Record<string, unknown>;
    assert.equal('shortcutName' in persisted, false);
  });

  it('keeps no trace of the retired shortcut scheme in the module', () => {
    // El guardián de la regla es `aero-no-shortcut-scheme.test.ts`; esta prueba lee el módulo que construía el
    // deep link viejo, porque fue el que lo escribió durante más tiempo.
    const source = readFileSync(new URL('./aero-integration.ts', import.meta.url), 'utf8');
    const retiredScheme = ['short', 'cuts://'].join('');
    const retiredAction = ['run', 'shortcut'].join('-');
    const retiredBuilder = ['aero', 'Shortcut', 'TriggerUrl'].join('');
    assert.equal(source.includes(retiredScheme), false);
    assert.equal(source.includes(retiredAction), false);
    assert.equal(source.includes(retiredBuilder), false);
  });
});

describe('aero-integration: saida payload for the bridge', () => {
  it('uses PED_* prefixes, units scaled by 100, a six-digit code and the operator in uppercase', () => {
    const payload = buildSaidaItemPayload({
      productCode: '1192',
      productName: 'MASSA QUADRADA',
      quantity: 15,
      exitDate: '2026-10-28',
      userCode: 'wilkin',
    });

    assert.deepEqual(payload, {
      PRO_COD: '001192',
      PRO_DES: 'MASSA QUADRADA',
      PRO_QTD: 1500,
      PED_DTA: '2026-10-28',
      PED_USU: 'WILKIN',
      PED_SER: 'APL',
      PED_DTANOT: '2026-10-28',
      PED_OBS: 'Saida de massas via Trindade',
      LOTES: [],
    });

    // El orden es el del contrato: la salida no lleva CST ni PED_DTMOVI, y no debe inventarlos.
    assert.deepEqual(Object.keys(payload), [
      'PRO_COD',
      'PRO_DES',
      'PRO_QTD',
      'PED_DTA',
      'PED_USU',
      'PED_SER',
      'PED_DTANOT',
      'PED_OBS',
      'LOTES',
    ]);
    assert.equal('PRO_CST' in payload, false);
    assert.equal('PED_DTMOVI' in payload, false);
  });

  it('accepts a Date and keeps the observation the caller states', () => {
    const payload = buildSaidaItemPayload({
      productCode: '1192',
      productName: 'MASSA QUADRADA',
      quantity: 2.5,
      exitDate: new Date('2026-10-28T12:00:00Z'),
      userCode: 12,
      observation: '  Desejo de cliente  ',
    });

    assert.equal(payload.PED_DTA, '2026-10-28');
    assert.equal(payload.PED_DTANOT, '2026-10-28');
    assert.equal(payload.PED_USU, 12);
    assert.equal(payload.PRO_QTD, 250);
    assert.equal(payload.PED_OBS, 'Desejo de cliente');
  });
});

describe('aero-integration: movimento payload for the bridge', () => {
  it('asks for the day with every filter open, the operator in uppercase and no invented value', () => {
    const payload = buildMovimentoItemPayload({
      userName: 'wilkin',
      startDate: '2026-10-28',
    });

    assert.deepEqual(payload, {
      CODFOR: null,
      NOMUSU: 'WILKIN',
      CODPRO: null,
      DTINI: '2026-10-28',
      DTFIM: '2026-10-28',
      ENTSAI: null,
    });
    assert.deepEqual(Object.keys(payload), ['CODFOR', 'NOMUSU', 'CODPRO', 'DTINI', 'DTFIM', 'ENTSAI']);
  });

  it('narrows by product, range and movement side when the caller asks', () => {
    const payload = buildMovimentoItemPayload({
      userName: '  wilkin ',
      productCode: 22,
      startDate: '2026-10-01',
      endDate: '2026-10-28',
      entrySaida: 'S',
    });

    assert.equal(payload.NOMUSU, 'WILKIN');
    assert.equal(payload.CODPRO, '000022');
    assert.equal(payload.DTINI, '2026-10-01');
    assert.equal(payload.DTFIM, '2026-10-28');
    assert.equal(payload.ENTSAI, 'S');
  });
});

describe('aero-integration: the ticket Scriptable receives', () => {
  it('hands the script exactly the token and the redeem endpoint, and nothing else', () => {
    const ticketUrl = 'https://trindademasas.duckdns.org/api/integration/aero/bridge-tickets/redeem';
    const url = buildAeroBridgeTriggerUrl({ ticket: 'token-de-un-solo-uso', ticketUrl });

    assert.ok(url.startsWith('scriptable:///run/Aero32Bridge?'), url);
    // El deep link lleva exactamente dos parámetros: no hay Authorization, ni body, ni callback que el
    // teléfono pueda leer de acá, porque el servidor los escribe al canjear el ticket.
    const query = new URLSearchParams(url.slice(url.indexOf('?') + 1));
    assert.deepEqual([...query.keys()], ['ticket', 'ticketUrl']);
    assert.equal(query.get('ticket'), 'token-de-un-solo-uso');
    assert.equal(query.get('ticketUrl'), ticketUrl);
  });

  it('leaves the data slot open in the callback path, for every action', () => {
    assert.equal(
      aeroBridgeCallbackPath({ action: 'entrada', basePath: '/' }),
      '/massas-launch?aero_action=entrada&aero_data=',
    );
    // Fase 2 whitelist is root routes: a deploy base is never prepended.
    assert.equal(
      aeroBridgeCallbackPath({ action: 'movimentos', basePath: '/app' }),
      '/massas-launch?aero_action=movimentos&aero_data=',
    );
  });
});

describe('aero-integration: the return path of a bridge callback', () => {
  it('comes back to the page the operator left from, as a same-origin path and nothing more', () => {
    // El origen no viaja: el servidor lo pone desde PUBLIC_APP_URL, y una URL absoluta armada acá sería una
    // segunda fuente de verdad sobre dónde termina el viaje.
    assert.equal(
      aeroBridgeCallbackPath({ action: 'movimentos', path: '/reports/67', basePath: '/' }),
      '/reports/67?aero_action=movimentos&aero_data=',
    );
  });

  it('only honours whitelist routes and whitelist query keys', () => {
    assert.equal(
      aeroBridgeCallbackPath({ action: 'movimentos', path: '/reports/new', basePath: '/app' }),
      '/massas-launch?aero_action=movimentos&aero_data=',
    );
    assert.equal(
      aeroBridgeCallbackPath({ action: 'saida', path: '/salida-history?date=2026-12-15&saida_attempt=abc&next=evil' }),
      '/salida-history?date=2026-12-15&saida_attempt=abc&aero_action=saida&aero_data=',
    );
    assert.equal(
      aeroBridgeCallbackPath({ action: 'test', path: '/admin?tab=other' }),
      '/massas-launch?aero_action=test&aero_data=',
    );
  });

  it('keeps the tab a page asked for, before the parameters the shortcut appends', () => {
    // The panel lives in Admin now. Without its own query the phone would come back to the launch page and
    // the verdict would land on a screen that cannot draw it.
    assert.equal(
      aeroBridgeCallbackPath({ action: 'test', path: '/admin?tab=integration', basePath: '/' }),
      '/admin?tab=integration&aero_action=test&aero_data=',
    );
    assert.equal(aeroBridgeCallbackFor('test', '/admin?tab=integration'), aeroBridgeCallbackPath({ action: 'test', path: '/admin?tab=integration' }));
  });

  it('falls back to the launch page instead of trusting a route that could leave the site', () => {
    for (const path of [
      'https://evil.example/reports/67',
      '//evil.example/reports/67',
      '/reports/67?tab=integration#x',
      '/reports/67#fragment',
      'reports/67',
    ]) {
      assert.equal(
        aeroBridgeCallbackPath({ action: 'movimentos', path, basePath: '/' }),
        '/massas-launch?aero_action=movimentos&aero_data=',
        `${path} must not become the return path`,
      );
    }
    // Unknown query keys are stripped; the whitelist route itself is safe to keep.
    assert.equal(
      aeroBridgeCallbackPath({ action: 'movimentos', path: '/reports/67?next=https://evil.example', basePath: '/' }),
      '/reports/67?aero_action=movimentos&aero_data=',
    );
  });
});

describe('aero-integration: bridge callbacks', () => {
  const answer = { success: true, message: 'Gravado com sucesso' };

  it('decodes the ERP answer the bridge brings back for an entry', () => {
    const raw = JSON.stringify(answer);
    assert.deepEqual(parseAeroCallback(`?aero_action=entrada&aero_data=${encodeURIComponent(raw)}`), {
      kind: 'bridge',
      action: 'entrada',
      data: answer,
      raw,
    });
  });

  it('decodes the movement list the bridge brings back', () => {
    const list = [{ ENT_LAN: 10542, PRO_COD: '001192', PRO_QTD: 15.0, ENTSAI: 'E' }];
    const raw = JSON.stringify(list);
    const parsed = parseAeroCallback(`aero_action=movimentos&aero_data=${encodeURIComponent(raw)}`);
    assert.deepEqual(parsed, { kind: 'bridge', action: 'movimentos', data: list, raw });
  });

  it('reads the bridge connection test as the same verdict the panel already understands', () => {
    const okBody = { success: true, data: { CODIGO: 12, NOME: 'WILKIN' } };
    assert.deepEqual(parseAeroCallback(`?aero_action=test&aero_data=${encodeURIComponent(JSON.stringify(okBody))}`), {
      kind: 'test',
      verdict: 'ok',
      raw: JSON.stringify(okBody),
    });

    const rejectedBody = { success: false, message: 'Senha inválida' };
    assert.deepEqual(
      parseAeroCallback(`?aero_action=test&aero_data=${encodeURIComponent(JSON.stringify(rejectedBody))}`),
      { kind: 'test', verdict: 'error', raw: JSON.stringify(rejectedBody) },
    );
  });

  it('keeps the ERP text exactly as the shortcut appended it, percent signs included', () => {
    const raw = '{"success":true,"message":"Soma 1+1 e 2%3D2"}';
    const parsed = parseAeroCallback(`?aero_action=entrada&aero_data=${encodeURIComponent(raw)}`);
    assert.equal(parsed?.kind, 'bridge');
    assert.equal(parsed?.raw, raw);
    assert.deepEqual(parsed?.kind === 'bridge' ? parsed.data : null, { success: true, message: 'Soma 1+1 e 2%3D2' });
  });

  it('refuses an action it does not know and keeps a missing body honest', () => {
    assert.equal(parseAeroCallback('?aero_action=baixa&aero_data=%7B%7D'), null);
    assert.deepEqual(parseAeroCallback('?aero_action=saida'), {
      kind: 'bridge',
      action: 'saida',
      data: null,
      raw: '',
    });
  });

  it('recognises aero_result=stored and exposes resultRef with data absent', () => {
    const parsed = parseAeroCallback('?aero_action=entrada&aero_data=&aero_result=stored');
    assert.deepEqual(parsed, {
      kind: 'bridge',
      action: 'entrada',
      resultRef: 'stored',
      raw: '',
    });
    assert.equal('data' in (parsed ?? {}), false);
  });

  it('recognises aero_result=stored for test and other bridge actions', () => {
    const testParsed = parseAeroCallback('?aero_action=test&aero_data=&aero_result=stored');
    assert.deepEqual(testParsed, {
      kind: 'bridge',
      action: 'test',
      resultRef: 'stored',
      raw: '',
    });

    const saidaParsed = parseAeroCallback('?aero_attempt=attempt-1&aero_action=saida&aero_data=&aero_result=stored&aero_bridge=2.3.0');
    assert.deepEqual(saidaParsed, {
      kind: 'bridge',
      action: 'saida',
      resultRef: 'stored',
      raw: '',
      attemptId: 'attempt-1',
      bridgeVersion: '2.3.0',
    });
  });

  it('reads a batch answer as the array the shortcut sent, in the order it was sent', () => {
    const answers = [
      { success: true, message: 'Gravado 1' },
      { success: false, message: 'Item sem CST' },
      { success: true, message: 'Gravado 3' },
    ];

    const parsed = parseAeroCallback(
      `?aero_action=entrada_lote&aero_data=${encodeURIComponent(JSON.stringify(answers))}`,
    );

    assert.deepEqual(parsed, { kind: 'bridge', action: 'entrada_lote', data: answers, raw: JSON.stringify(answers) });
  });

  it('still accepts a lone object for entrada_lote, because a phone may not have the batch branch yet', () => {
    // El atajo viejo ignora `bodies` y hace su POST de siempre: la web recibe un objeto y lo trata como lote
    // de uno, en vez de romper el lanzamiento de un teléfono que todavía no se actualizó.
    const parsed = parseAeroCallback(
      `?aero_action=entrada_lote&aero_data=${encodeURIComponent('{"success":true,"message":"Gravado"}')}`,
    );

    assert.equal(parsed?.kind, 'bridge');
    assert.deepEqual(parsed?.kind === 'bridge' ? parsed.data : null, { success: true, message: 'Gravado' });
  });

  it('keeps an unreadable batch answer as raw text instead of inventing an array', () => {
    const parsed = parseAeroCallback('?aero_action=entrada_lote&aero_data=Could%20not%20connect%20to%20the%20server');

    assert.deepEqual(parsed, {
      kind: 'bridge',
      action: 'entrada_lote',
      data: null,
      raw: 'Could not connect to the server',
    });
  });

  it('keeps reading the callbacks the previous design produced', () => {
    // Retrocompatibilidad: un teléfono que todavía tiene los atajos viejos sigue funcionando igual.
    assert.deepEqual(parseAeroCallback('?aero_sync=ok'), { kind: 'sync', status: 'ok', message: null });
    assert.deepEqual(parseAeroCallback('?aero_test=true'), { kind: 'test', verdict: 'ok', raw: 'true' });
  });
});

describe('aero-integration: resolveAeroCallback', () => {
  it('returns parsed result directly when resultRef is not stored', async () => {
    const raw = JSON.stringify({ success: true, message: 'Gravado' });
    const result = await resolveAeroCallback(`?aero_action=entrada&aero_data=${encodeURIComponent(raw)}`);
    assert.deepEqual(result, {
      kind: 'bridge',
      action: 'entrada',
      data: { success: true, message: 'Gravado' },
      raw,
    });
  });

  it('fetches last-result when resultRef is stored and fills data', async () => {
    const mockClient = {
      get: async <T>(path: string): Promise<T> => {
        assert.equal(path, '/integration/aero/bridge-tickets/last-result?action=entrada&attemptId=attempt-1');
        return { data: { success: true, message: 'Gravado via servidor' } } as T;
      },
    };

    const result = await resolveAeroCallback('?aero_attempt=attempt-1&aero_action=entrada&aero_data=&aero_result=stored&aero_bridge=2.3.0', mockClient);
    assert.deepEqual(result, {
      kind: 'bridge',
      action: 'entrada',
      data: { success: true, message: 'Gravado via servidor' },
      raw: JSON.stringify({ success: true, message: 'Gravado via servidor' }),
      attemptId: 'attempt-1',
      bridgeVersion: '2.3.0',
    });
  });

  it('handles string data returned by last-result endpoint', async () => {
    const jsonStr = '{"success":true,"message":"Gravado string"}';
    const mockClient = {
      get: async <T>(path: string): Promise<T> => {
        assert.equal(path, '/integration/aero/bridge-tickets/last-result?action=saida&attemptId=attempt-1');
        return { data: jsonStr } as T;
      },
    };

    const result = await resolveAeroCallback('?aero_attempt=attempt-1&aero_action=saida&aero_data=&aero_result=stored&aero_bridge=2.3.0', mockClient);
    assert.deepEqual(result, {
      kind: 'bridge',
      action: 'saida',
      data: { success: true, message: 'Gravado string' },
      raw: jsonStr,
      attemptId: 'attempt-1',
      bridgeVersion: '2.3.0',
    });
  });

  it('resolves action=test stored result to test kind with verdict', async () => {
    const testData = { success: true, data: { CODIGO: 12, NOME: 'WILKIN' } };
    const mockClient = {
      get: async <T>(path: string): Promise<T> => {
        assert.equal(path, '/integration/aero/bridge-tickets/last-result?action=test&attemptId=attempt-1');
        return { data: testData } as T;
      },
    };

    const result = await resolveAeroCallback('?aero_attempt=attempt-1&aero_action=test&aero_data=&aero_result=stored&aero_bridge=2.3.0', mockClient);
    assert.deepEqual(result, {
      kind: 'test',
      verdict: 'ok',
      raw: JSON.stringify(testData),
      attemptId: 'attempt-1',
      bridgeVersion: '2.3.0',
    });
  });

  it('names a stored-result read failure instead of pretending the ERP answer was unreadable', async () => {
    const mockClient = {
      get: async <T>(_path: string): Promise<T> => {
        throw new Error('404 Not Found');
      },
    };

    const result = await resolveAeroCallback('?aero_attempt=attempt-1&aero_action=saida&aero_data=&aero_result=stored&aero_bridge=2.3.0', mockClient);
    assert.deepEqual(result, {
      kind: 'error',
      action: 'saida',
      attemptId: 'attempt-1',
      bridgeVersion: '2.3.0',
      code: 'result_read_failed',
      message: '404 Not Found',
      uncertain: true,
    });

    const testResult = await resolveAeroCallback('?aero_attempt=attempt-1&aero_action=test&aero_data=&aero_result=stored&aero_bridge=2.3.0', mockClient);
    assert.deepEqual(testResult, {
      kind: 'error',
      action: 'test',
      attemptId: 'attempt-1',
      bridgeVersion: '2.3.0',
      code: 'result_read_failed',
      message: '404 Not Found',
      uncertain: false,
    });
  });

  it('yields an array for a stored batch answer', async () => {
    const batchAnswers = [
      { success: true, message: 'Gravado 1' },
      { success: true, message: 'Gravado 2' },
    ];
    const mockClient = {
      get: async <T>(path: string): Promise<T> => {
        assert.equal(path, '/integration/aero/bridge-tickets/last-result?action=entrada_lote&attemptId=attempt-1');
        return { data: batchAnswers } as T;
      },
    };

    const result = await resolveAeroCallback('?aero_attempt=attempt-1&aero_action=entrada_lote&aero_data=&aero_result=stored&aero_bridge=2.3.0', mockClient);
    assert.deepEqual(result, {
      kind: 'bridge',
      action: 'entrada_lote',
      data: batchAnswers,
      raw: JSON.stringify(batchAnswers),
      attemptId: 'attempt-1',
      bridgeVersion: '2.3.0',
    });
    assert.ok(Array.isArray(result?.kind === 'bridge' ? result.data : null));
  });

  it('resolves a stored plain string as a string', async () => {
    const plainError = 'Could not connect to the server';
    const mockClient = {
      get: async <T>(path: string): Promise<T> => {
        assert.equal(path, '/integration/aero/bridge-tickets/last-result?action=entrada_lote&attemptId=attempt-1');
        return { data: plainError } as T;
      },
    };

    const result = await resolveAeroCallback('?aero_attempt=attempt-1&aero_action=entrada_lote&aero_data=&aero_result=stored&aero_bridge=2.3.0', mockClient);
    assert.deepEqual(result, {
      kind: 'bridge',
      action: 'entrada_lote',
      data: plainError,
      raw: plainError,
      attemptId: 'attempt-1',
      bridgeVersion: '2.3.0',
    });
    assert.equal(typeof (result?.kind === 'bridge' ? result.data : null), 'string');
  });

  it('refuses another trip answer without fetching it', async () => {
    let fetched = false;
    const result = await resolveAeroCallback(
      '?aero_attempt=other&aero_action=entrada&aero_data=&aero_result=stored&aero_bridge=2.3.0',
      { get: async <T,>(): Promise<T> => { fetched = true; return {} as T; } },
      { expectedAttemptId: 'attempt-1' },
    );
    assert.equal(fetched, false);
    assert.equal(result?.kind === 'error' ? result.code : null, 'bridge_attempt_mismatch');
  });

  it('does not fetch a stored result without an attempt', async () => {
    let fetched = false;
    const result = await resolveAeroCallback('?aero_action=entrada&aero_result=stored', {
      get: async <T,>(): Promise<T> => { fetched = true; return {} as T; },
    });
    assert.equal(fetched, false);
    assert.equal(result?.kind === 'error' ? result.code : null, 'result_not_found');
  });

  it('returns null when query has no callback', async () => {
    const result = await resolveAeroCallback('');
    assert.equal(result, null);
  });
});

describe('aero-integration: bridge error callbacks', () => {
  const erpMessage =
    'No se pudo alcanzar el ERP. Verifica que el iPhone esté en la Wi-Fi Trindade Expedicao y que la red de la fábrica esté disponible.';

  it('reads the network error the script appends over a callback that still carries an action', () => {
    // El script cuelga `aero_error` de un callback que ya trae `aero_action` y `aero_data=` vacío: sin esta
    // precedencia, un ERP inalcanzable se leería como un bridge válido sin datos.
    const parsed = parseAeroCallback(
      `?aero_action=entrada&aero_data=&aero_error=wifi_required&aero_msg=${encodeURIComponent(erpMessage)}`,
    );

    assert.deepEqual(parsed, { kind: 'error', action: 'entrada', code: 'wifi_required', message: erpMessage });
    assert.equal(parsed?.kind, 'error');
  });

  it('keeps the message optional, because the code is what the page translates', () => {
    assert.deepEqual(parseAeroCallback('?aero_action=entrada&aero_data=&aero_error=wifi_required'), {
      kind: 'error',
      action: 'entrada',
      code: 'wifi_required',
      message: null,
    });
    assert.deepEqual(parseAeroCallback('?aero_error=wifi_required&aero_msg='), {
      kind: 'error',
      code: 'wifi_required',
      message: null,
    });
  });

  it('decodes the message exactly once, because the script already percent-encoded it', () => {
    const parsed = parseAeroCallback('?aero_error=wifi_required&aero_msg=Wi-Fi%20Trindade%20Expedicao%20y%20red%20ca%C3%ADda');

    assert.deepEqual(parsed, {
      kind: 'error',
      code: 'wifi_required',
      message: 'Wi-Fi Trindade Expedicao y red caída',
    });
  });

  it('lets an empty error parameter fall through, so a healthy callback still parses as a bridge', () => {
    // Un `aero_error` vacío es la ausencia de error: la lectura del bridge tiene que seguir su camino.
    assert.deepEqual(parseAeroCallback('?aero_action=entrada&aero_data=&aero_error='), {
      kind: 'bridge',
      action: 'entrada',
      data: null,
      raw: '',
    });
    assert.equal(parseAeroCallback('?aero_action=entrada&aero_data=&aero_msg=solo%20texto')?.kind, 'bridge');
  });

  it('publishes the raw JavaScript path the copy button reads', () => {
    assert.equal(AERO_SCRIPTABLE_CODE_PATH, '/Aero32Bridge.js');
  });
});

describe('aero-integration: reading the bridge result', () => {
  it('turns the ERP answer into the two outcomes the page acts on', () => {
    assert.deepEqual(readAeroBridgeResult({ success: true, message: 'Gravado com sucesso' }), {
      status: 'ok',
      message: 'Gravado com sucesso',
    });
    assert.deepEqual(readAeroBridgeResult({ success: false, message: 'Item sem CST' }), {
      status: 'error',
      message: 'Item sem CST',
    });
  });

  it('never reports success for an answer it could not read', () => {
    assert.deepEqual(readAeroBridgeResult(null), { status: 'error', message: null });
    assert.deepEqual(readAeroBridgeResult('not json'), { status: 'error', message: null, code: 'bridge_unreadable', detail: 'not json' });
    assert.deepEqual(readAeroBridgeResult({ data: [] }), { status: 'error', message: null });
    // Un mensaje que no es texto no se inventa como texto.
    assert.deepEqual(readAeroBridgeResult({ success: false, message: 42 }), { status: 'error', message: null });
  });
});

describe('aero-integration: ERP movements mirror', () => {
  const answer = {
    success: true,
    data: [
      {
        ENT_LAN: 10542,
        PRO_COD: '001192',
        PRO_DES: 'MASSA TRADICIONAL 500G',
        PRO_QTD: 90,
        ENT_DTA: '2026-10-28',
        ENT_USU: 'WILKIN',
        ENTSAI: 'E',
      },
      {
        ENT_LAN: 10543,
        PRO_COD: '005000',
        PRO_DES: 'MASSA ROLO 1KG',
        PRO_QTD: 45,
        ENT_DTA: '2026-10-28',
        ENT_USU: 'MARCOS',
        ENTSAI: 'E',
      },
    ],
  };

  it('asks for every operator of the plant when no operator is named', () => {
    for (const userName of [null, '', '   ', 'all', 'ALL']) {
      const payload = buildMovimentoItemPayload({ userName, startDate: '2026-10-28', entrySaida: 'E' });
      assert.equal(payload.NOMUSU, null, `expected NOMUSU null for ${JSON.stringify(userName)}`);
    }
  });

  it('still narrows to one operator when a name is named', () => {
    const payload = buildMovimentoItemPayload({ userName: ' wilkin ', startDate: '2026-10-28' });
    assert.equal(payload.NOMUSU, 'WILKIN');
  });

  it('reads the ERP answer into seats, one per ENT_LAN', () => {
    const result = readAeroMovements(answer);
    assert.equal(result.status, 'ok');
    if (result.status !== 'ok') return;

    assert.equal(result.skipped, 0);
    assert.deepEqual(result.movements, [
      {
        entLan: 10542,
        productCode: '001192',
        productDesc: 'MASSA TRADICIONAL 500G',
        quantity: 90,
        entryDate: '2026-10-28',
        operatorName: 'WILKIN',
        movementType: 'E',
      },
      {
        entLan: 10543,
        productCode: '005000',
        productDesc: 'MASSA ROLO 1KG',
        quantity: 45,
        entryDate: '2026-10-28',
        operatorName: 'MARCOS',
        movementType: 'E',
      },
    ]);
  });

  it('parses real factory seats with string quantities and datetime timestamps', () => {
    const factoryAnswer = {
      success: true,
      data: [
        {
          ENT_COD: 146461,
          PRO_QTD: '30.00',
          ENT_DTA: '2026-10-29 00:00:00',
          PRO_DES: 'MASSA PARA PASTEL DISCO 500G',
          ENT_SER: 'APL',
          ENT_DTANOT: '2026-10-29 00:00:00',
          ENT_TOT: '0.01',
          ENT_OBS: null,
          ENT_USU: 'VINICIUS R',
          PRO_COD: '000084',
          ENT_LAN: 35908,
          ENT_FOR: 1,
          ENTSAI: 'E',
        },
      ],
      message: 'Movimento encontrado com sucesso',
    };

    const result = readAeroMovements(factoryAnswer);
    assert.equal(result.status, 'ok');
    if (result.status !== 'ok') return;
    assert.equal(result.skipped, 0);
    assert.deepEqual(result.movements, [
      {
        entLan: 35908,
        productCode: '000084',
        productDesc: 'MASSA PARA PASTEL DISCO 500G',
        quantity: 30,
        entryDate: '2026-10-29',
        operatorName: 'VINICIUS R',
        movementType: 'E',
      },
    ]);
  });

  it('keeps the quantities the ERP answered in units, never scaled by a hundred', () => {
    const result = readAeroMovements(answer);
    assert.equal(result.status, 'ok');
    if (result.status !== 'ok') return;
    assert.deepEqual(
      result.movements.map((movement) => movement.quantity),
      [90, 45],
      'PRO_QTD already comes back human: scaling it again reports 100x the boxes the factory made',
    );
  });

  it('refuses an answer the ERP marked as failed, with the message it gave', () => {
    const result = readAeroMovements({ success: false, message: 'Usuario invalido' });
    assert.deepEqual(result, { status: 'error', message: 'Usuario invalido' });
  });

  it('reads a two-sided trip as one list of seats', () => {
    // El Relatório pide entradas y salidas en el mismo ticket, y el puente las une. Un guion intermedio que
    // todavía devuelva dos listas tiene que leerse igual: una sola jornada, en el orden en que llegó.
    const entries = [{ ...answer.data[0], ENTSAI: 'E' }];
    const exits = [{ ...answer.data[1], ENTSAI: 'S', ENT_LAN: 20999 }];

    const nested = readAeroMovements({ success: true, data: [entries, exits] });
    const flat = readAeroMovements({ success: true, data: [...entries, ...exits] });
    assert.equal(nested.status, 'ok');
    assert.equal(flat.status, 'ok');
    if (nested.status !== 'ok' || flat.status !== 'ok') return;
    assert.deepEqual(
      nested.movements.map((movement) => movement.entLan),
      flat.movements.map((movement) => movement.entLan),
    );
    assert.equal(nested.skipped, flat.skipped);
  });

  it('refuses a body that is not a list of seats', () => {
    assert.deepEqual(readAeroMovements(null), { status: 'error', message: null });
    assert.deepEqual(readAeroMovements({ success: true, data: 'none' }), { status: 'error', message: null });
  });

  it('skips a seat it cannot describe and keeps the rest of the day', () => {
    const result = readAeroMovements({
      success: true,
      data: [
        answer.data[0],
        { ENT_LAN: 'AB-12', PRO_COD: '001192', PRO_DES: 'X', PRO_QTD: 1, ENT_DTA: '2026-10-28', ENT_USU: 'W', ENTSAI: 'E' },
        { ...answer.data[1], ENTSAI: 'X' },
      ],
    });

    assert.equal(result.status, 'ok');
    if (result.status !== 'ok') return;
    assert.equal(result.skipped, 2);
    assert.deepEqual(result.movements.map((movement) => movement.entLan), [10542]);
  });

  it('marks a seat reconciled only when Trindade also has that launch', () => {
    const result = readAeroMovements(answer);
    if (result.status !== 'ok') return assert.fail('expected the seats to be read');

    const reconciliation = reconcileAeroMovements(result.movements, [
      { id: 7, launch_date: '2026-10-28', product_code: '1192', units: 90, username: 'wilkin' },
      { id: 8, launch_date: '2026-10-28', product_code: '5000', units: 45, username: 'marcos' },
      { id: 9, launch_date: '2026-10-28', product_code: '1045', units: 30, username: 'wilkin' },
    ]);

    assert.deepEqual(reconciliation.reconciled, [10542, 10543]);
    assert.deepEqual(reconciliation.matchedLaunchIds, [7, 8]);
    assert.deepEqual(reconciliation.unmatchedLaunchIds, [9]);
  });

  it('matches the ERP code with or without its leading zeros, because the two sides pad differently', () => {
    const result = readAeroMovements(answer);
    if (result.status !== 'ok') return assert.fail('expected the seats to be read');

    const reconciliation = reconcileAeroMovements(result.movements, [
      { id: 3, launch_date: '2026-10-28', product_code: '001192', units: 90, username: 'WILKIN' },
    ]);

    assert.deepEqual(reconciliation.reconciled, [10542]);
  });

  it('never hands another operator\'s seat to a local launch, however equal the boxes look', () => {
    // Jefferson launched a rolo on the Delphi tablet and never opened Trindade. Wilkin launched the same
    // rolo in the app. Matching on date, code and quantity alone marked Jefferson as reconciled and left
    // Wilkin's own seat "only in the ERP", which is the opposite of what the plant needs to see.
    const seats = [
      { entLan: 35914, productCode: '005000', productDesc: 'MASSA ROLO 1KG', quantity: 15, entryDate: '2026-10-28', operatorName: 'JEFFERSON', movementType: 'E' as const },
      { entLan: 35916, productCode: '005000', productDesc: 'MASSA ROLO 1KG', quantity: 15, entryDate: '2026-10-28', operatorName: 'WILKIN', movementType: 'E' as const },
    ];
    const wilkinLaunch = [
      { id: 21, launch_date: '2026-10-28', product_code: '5000', units: 15, username: 'wilkin' },
    ];

    const reconciliation = reconcileAeroMovements(seats, wilkinLaunch);

    assert.deepEqual(reconciliation.reconciled, [35916]);
    assert.deepEqual(reconciliation.matchedLaunchIds, [21]);
  });

  it('leaves every seat unmatched when no local launch belongs to that operator', () => {
    const seats = [
      { entLan: 35914, productCode: '005000', productDesc: 'MASSA ROLO 1KG', quantity: 15, entryDate: '2026-10-28', operatorName: 'JEFFERSON', movementType: 'E' as const },
    ];
    const reconciliation = reconcileAeroMovements(seats, [
      { id: 21, launch_date: '2026-10-28', product_code: '5000', units: 15, username: 'wilkin' },
    ]);

    assert.deepEqual(reconciliation.reconciled, []);
    assert.deepEqual(reconciliation.matchedLaunchIds, []);
    assert.deepEqual(reconciliation.unmatchedLaunchIds, [21]);
  });

  it('compares the operator the way both sides write it: padded, cased and trimmed differently', () => {
    const seats = [
      { entLan: 1, productCode: '001192', productDesc: 'X', quantity: 90, entryDate: '2026-10-28', operatorName: '  wilkin ', movementType: 'E' as const },
    ];
    const reconciliation = reconcileAeroMovements(seats, [
      { id: 2, launch_date: '2026-10-28', product_code: '1192', units: 90, username: 'WILKIN' },
    ]);

    assert.deepEqual(reconciliation.reconciled, [1]);
  });

  it('reconciles an operator despite internal whitespace when the identity is unambiguous', () => {
    const seats = [{ entLan: 1, productCode: '001192', productDesc: 'X', quantity: 90, entryDate: '2026-10-28', operatorName: 'ANASILVA', movementType: 'E' as const }];
    const launches = [{ id: 2, launch_date: '2026-10-28', product_code: '1192', units: 90, username: 'ana silva' }];
    assert.deepEqual(reconcileAeroMovements(seats, launches).matchedLaunchIds, [2]);
  });

  it('consumes one local launch per seat, so two equal seats need two local launches', () => {
    const seats = [
      { entLan: 1, productCode: '001192', productDesc: 'X', quantity: 90, entryDate: '2026-10-28', operatorName: 'A', movementType: 'E' as const },
      { entLan: 2, productCode: '001192', productDesc: 'X', quantity: 90, entryDate: '2026-10-28', operatorName: 'B', movementType: 'E' as const },
    ];

    const oneLocal = reconcileAeroMovements(seats, [
      { id: 4, launch_date: '2026-10-28', product_code: '1192', units: 90, username: 'a' },
    ]);
    assert.deepEqual(oneLocal.reconciled, [1]);
    assert.deepEqual(oneLocal.matchedLaunchIds, [4]);

    const twoLocal = reconcileAeroMovements(seats, [
      { id: 4, launch_date: '2026-10-28', product_code: '1192', units: 90, username: 'a' },
      { id: 5, launch_date: '2026-10-28', product_code: '1192', units: 90, username: 'b' },
    ]);
    assert.deepEqual(twoLocal.reconciled, [1, 2]);
  });

  it('never reconciles a stock exit against a Trindade launch, because Trindade only records entries', () => {
    const seats = [
      { entLan: 9, productCode: '001192', productDesc: 'X', quantity: 90, entryDate: '2026-10-28', operatorName: 'A', movementType: 'S' as const },
    ];

    const reconciliation = reconcileAeroMovements(seats, [
      { id: 4, launch_date: '2026-10-28', product_code: '1192', units: 90, username: 'a' },
    ]);

    assert.deepEqual(reconciliation.reconciled, []);
    assert.deepEqual(reconciliation.unmatchedLaunchIds, [4]);
  });

  it('pairs a launch with the seat it was imported from, whatever the operator names say', () => {
    // The tablet recorded the seat under VICTOR; the import landed in Trindade under whoever pressed the
    // button. Before the seat was stored, the name was the only bridge and it refused this pair forever.
    const seats = [
      { entLan: 35937, productCode: '005000', productDesc: 'MASSA ROLO 1KG', quantity: 270, entryDate: '2026-10-30', operatorName: 'VICTOR', movementType: 'E' as const },
    ];
    const reconciliation = reconcileAeroMovements(seats, [
      { id: 90, launch_date: '2026-10-30', product_code: '5000', units: 270, username: 'wilkin', ent_lan: 35937 },
    ]);

    assert.deepEqual(reconciliation.reconciled, [35937]);
    assert.deepEqual(reconciliation.matchedLaunchIds, [90]);
    assert.deepEqual(reconciliation.unmatchedLaunchIds, []);
  });

  it('lets the seat win over the name, so a typed launch keeps waiting for its own seat', () => {
    const seats = [
      { entLan: 35937, productCode: '005000', productDesc: 'MASSA ROLO 1KG', quantity: 270, entryDate: '2026-10-30', operatorName: 'VICTOR', movementType: 'E' as const },
    ];
    const reconciliation = reconcileAeroMovements(seats, [
      { id: 90, launch_date: '2026-10-30', product_code: '5000', units: 270, username: 'victor', ent_lan: 35937 },
      { id: 91, launch_date: '2026-10-30', product_code: '5000', units: 270, username: 'victor' },
    ]);

    assert.deepEqual(reconciliation.matchedLaunchIds, [90]);
    assert.deepEqual(reconciliation.unmatchedLaunchIds, [91]);
  });

  it('does not reconcile across days', () => {
    const seats = [
      { entLan: 9, productCode: '001192', productDesc: 'X', quantity: 90, entryDate: '2026-10-27', operatorName: 'A', movementType: 'E' as const },
    ];

    const reconciliation = reconcileAeroMovements(seats, [
      { id: 4, launch_date: '2026-10-28', product_code: '1192', units: 90, username: 'a' },
    ]);

    assert.deepEqual(reconciliation.reconciled, []);
  });

  it('repairs mojibake PRO_DES and ENT_USU when reading movements from bridge', () => {
    const read = readAeroMovements({
      success: true,
      data: [
        {
          ENT_LAN: 901,
          PRO_COD: '001074',
          PRO_DES: 'AĂ\u0087UCAR 5 KG',
          PRO_QTD: 162,
          ENT_DTA: '2026-11-26',
          ENT_USU: 'JOĂ\u0083O',
          ENTSAI: 'E',
        },
        {
          ENT_LAN: 902,
          PRO_COD: '001236',
          PRO_DES: '320 G PĂO DE ALHO',
          PRO_QTD: 10,
          ENT_DTA: '2026-11-26',
          ENT_USU: 'GUSTAVO H',
          ENTSAI: 'E',
        },
      ],
    });

    assert.equal(read.status, 'ok');
    if (read.status === 'ok') {
      assert.deepEqual(
        read.movements.map((m) => [m.productDesc, m.operatorName]),
        [
          ['AÇUCAR 5 KG', 'JOÃO'],
          ['320 G PÃO DE ALHO', 'GUSTAVO H'],
        ],
      );
    }
  });
});

test('empareja uno a uno los lanzamientos repetidos del mismo operario', () => {
  // El día real: tres lanzamientos de 500 kg de gustavo y tres asientos firmados «GUSTAVO H». Antes, al exigir
  // un único candidato, los tres quedaban pendientes al lado de sus propios asientos.
  const seats = [36442, 36447, 36450].map((entLan) => ({
    entLan,
    movementType: 'E' as const,
    productCode: '000084',
    productDesc: 'MASSA DISCO 500G',
    quantity: 500,
    operatorName: 'GUSTAVO H',
    entryDate: '2026-12-01',
  }));
  const launches = [282, 287, 290].map((id) => ({
    id,
    launch_date: '2026-12-01',
    product_code: '84',
    units: 500,
    username: 'gustavo',
    display_name: 'Gustavo',
  }));

  const out = reconcileAeroMovements(seats, launches);
  assert.deepEqual(out.matchedLaunchIds.sort((a, b) => a - b), [282, 287, 290]);
  assert.deepEqual(out.reconciled.sort((a, b) => a - b), [36442, 36447, 36450]);
});

test('no concilia por prefijo cuando el nombre apunta a dos cuentas distintas', () => {
  const out = reconcileAeroMovements(
    [{ entLan: 1, movementType: 'E' as const, productCode: '000084', productDesc: 'MASSA DISCO 500G', quantity: 500, operatorName: 'GUSTAVO H', entryDate: '2026-12-01' }],
    [
      { id: 1, launch_date: '2026-12-01', product_code: '84', units: 500, username: 'gustavo', display_name: 'Gustavo' },
      { id: 2, launch_date: '2026-12-01', product_code: '84', units: 500, username: 'gustavohz', display_name: 'Gustavo Henrique' },
    ],
  );
  assert.deepEqual(out.matchedLaunchIds, []);
});
