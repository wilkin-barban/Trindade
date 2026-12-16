/**
 * Pure client module for Aero32 company WebService integration.
 *
 * Keeps device-local settings, request envelopes, payload builders, and the iOS Scriptable trigger separate
 * from React and UI layers.
 */

import { clearAeroAutoRead } from './aero-auto-read';
import { repairErpText } from './aero-text';
import { aeroTestVerdictFromToken, type AeroTestVerdict } from './aero-test';
import { api } from '../api/client';
import { userScopedStorage } from './user-storage';

export const AERO_SETTINGS_STORAGE_KEY = 'trindade.aero.integration.v1';
export const AERO_PENDING_SYNC_STORAGE_KEY = 'trindade.aero.pending-sync.v1';

export const AERO_TEST_TIMEOUT_MS = 8000;

/**
 * The entry series the ERP expects, and the only one it will ever get.
 *
 * `APL` is burnt into the Delphi binary of `base.apk`, so a series is not a decision the operator makes --
 * it is a fact about the company's system. Keeping it here, out of the settings, is what lets the panel ask
 * for three things instead of five.
 */
export const AERO_ENTRY_SERIES = 'APL';

/**
 * The series a stock exit carries, and the only one the ERP will ever get.
 *
 * `PED_SER` is `APL` in the Delphi binary of `base.apk` for the same reason as the entry series: it is a fact
 * about the company's system, not a decision the operator makes at the counter.
 */
export const AERO_EXIT_SERIES = 'APL';

/** Launches never travel per box: the factory counts boxes, the ERP receives units. */
export const AERO_QUANTITY_UNIT = 'UN';

/**
 * Default Tax Situation Code (Código de Situação Tributária - CST).
 *
 * Trigger ENTRADADET_BIU_SPED_VERIFICA in Firebird ERP requires a non-empty CST
 * ('EXC_CST Favor informar a CST do Item'). For manufactured food products, '000'
 * (Tributada integralmente) is the standard default.
 */
export const AERO_DEFAULT_CST = '000';

/**
 * The user code an entry carries when nobody captured the real one.
 *
 * `ENT_USU` is the ERP's numeric operator id, and the only place it can be read is `/usuarios/`, which the
 * browser cannot reach from an HTTPS page: Safari refuses the plain-HTTP target before a packet leaves.
 * So over production the code is unknown by design, and refusing to launch because of it would leave the
 * factory without stock sync on every phone. The entry goes as code 1 and the audit log records the fact.
 */
export const AERO_FALLBACK_USER_CODE = 1;

/**
 * What this page knows about the integration, and it is no longer the password.
 *
 * `wsUrl` and `username` are cached here so a phone draws the panel before the server answers, `hasPassword`
 * is what the vault answered, and the rest are local preferences. The secret never appears in this shape:
 * a baggage with a `password` field is a baggage every component can accidentally render, log or persist.
 */
export interface AeroSettings {
  wsUrl: string;
  username: string;
  /** What `GET /integration/aero/settings` said about the vault of this owner. */
  hasPassword: boolean;
  syncEnabled: boolean;
  lastSyncAt: string | null;
}

/** The plant's own address: a fresh phone only has to type who is launching. */
export const AERO_DEFAULT_WS_URL = 'http://192.168.25.250:1453/api';

export const DEFAULT_AERO_SETTINGS: AeroSettings = {
  wsUrl: AERO_DEFAULT_WS_URL,
  username: '',
  hasPassword: false,
  syncEnabled: false,
  lastSyncAt: null,
};

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * The key an older build used to keep the ERP password in the tab's `sessionStorage`.
 *
 * It is dead weight now: the vault keeps the secret encrypted on the server and the page never receives it
 * back. The key survives only so the purge below, the logout and the 401 handler can delete whatever a phone
 * still has written there -- never so anything can read it.
 */
export const AERO_SESSION_PASSWORD_KEY = 'trindade.aero.session.v1';

function browserSessionStorage(): StorageLike | null {
  return typeof sessionStorage === 'undefined' ? null : sessionStorage;
}

/**
 * Deletes the legacy secret from this tab, and never reads it.
 *
 * Called on every load, on logout, on the 401 handler and when the configuration is cleared (S14). A phone
 * that upgraded keeps no trace of the value it used to hold, and a storage that refuses to be written -- a
 * private window, a locked profile -- is not an error here: there is nothing to protect if nothing is stored.
 */
export function purgeLegacyAeroPassword(store?: StorageLike | null): void {
  const target = store ?? browserSessionStorage();
  if (!target) return;
  try {
    target.removeItem(AERO_SESSION_PASSWORD_KEY);
  } catch {
    /* a store that cannot be written cannot be holding the secret either */
  }
}

/**
 * The name the session lifecycles already call.
 *
 * Logout and the 401 handler were written against the old session password and are outside this change's
 * surface; keeping the name pointing at the purge is what makes S14 hold there without touching them.
 */
export function clearAeroSessionPassword(store?: StorageLike | null): void {
  purgeLegacyAeroPassword(store);
}

/**
 * Whether this signed-in operator may use the company integration.
 *
 * Both roles may: Android already gives a worker the settings screen and the launch controls, and the web's
 * vault is per user, so a worker saves their own credentials without seeing the administrator's. The address
 * remains an owner-only field (`aeroSettingsEditable`), which is a different question from access.
 */
export function isAeroAllowed(
  user: { username?: string | null; role?: string | null } | null | undefined,
): boolean {
  return Boolean(user && (user.role === 'Administrador' || user.role === 'Trabalhador'));
}

/**
 * Loads the local half of the integration: where the plant is, who launches and how this phone behaves.
 *
 * The secret is not part of it and cannot be: `hasPassword` starts false and only the vault read raises it.
 * A legacy `password` key found in the payload is dropped on the way through, and the old `sessionStorage`
 * entry is deleted without ever being read. A legacy `shortcutName` is not migrated either: it is simply not
 * part of the shape any more, because the script's name is fixed by the URL scheme that addresses it.
 */
export function loadAeroSettings(
  storage?: Pick<Storage, 'getItem'> | StorageLike | null,
): AeroSettings {
  purgeLegacyAeroPassword();
  const target = storage ?? userScopedStorage(typeof localStorage !== 'undefined' ? localStorage : null);
  if (!target) return { ...DEFAULT_AERO_SETTINGS };

  try {
    const raw = target.getItem(AERO_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AERO_SETTINGS };

    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_AERO_SETTINGS };
    }

    // A phone that used the old version carries the password in the payload. It is removed here, once, and
    // it is not adopted: the session opens without a password and asks for it, which is the whole point.
    if (Object.hasOwn(parsed, 'password')) {
      const { password: _legacy, ...rest } = parsed;
      if ('setItem' in target && typeof target.setItem === 'function') {
        target.setItem(AERO_SETTINGS_STORAGE_KEY, JSON.stringify(rest));
      }
    }

    return {
      wsUrl: typeof parsed.wsUrl === 'string' ? parsed.wsUrl : DEFAULT_AERO_SETTINGS.wsUrl,
      username: typeof parsed.username === 'string' ? parsed.username : DEFAULT_AERO_SETTINGS.username,
      // Never read from the payload: the vault is the only authority on whether a password exists.
      hasPassword: false,
      syncEnabled:
        typeof parsed.syncEnabled === 'boolean' ? parsed.syncEnabled : DEFAULT_AERO_SETTINGS.syncEnabled,
      lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : null,
    };
  } catch {
    return { ...DEFAULT_AERO_SETTINGS };
  }
}

/**
 * Persists the non-secret half of the integration.
 *
 * `hasPassword` is deliberately not written: it is the vault's answer, and a cached copy would let a phone
 * show «configurado» for a vault somebody deleted from another device. `sessionStorage` is not touched at all.
 */
export function saveAeroSettings(
  settings: AeroSettings,
  storage?: Pick<Storage, 'setItem'> | StorageLike | null,
): AeroSettings {
  const persisted = {
    wsUrl: settings.wsUrl,
    username: settings.username,
    syncEnabled: settings.syncEnabled,
    lastSyncAt: settings.lastSyncAt,
  };

  const target = storage ?? userScopedStorage(typeof localStorage !== 'undefined' ? localStorage : null);
  if (target) {
    try {
      target.setItem(AERO_SETTINGS_STORAGE_KEY, JSON.stringify(persisted));
    } catch {
      // A profile that refuses the write keeps the settings in memory for this visit; nothing secret is lost,
      // because nothing secret is stored.
    }
  }
  return settings;
}

/**
 * Removes the local settings, the legacy secret and the auto-read mark.
 *
 * The vault itself is not touched: it belongs to the server and only `DELETE /settings` removes it (I7).
 */
export function clearAeroSettings(
  storage?: Pick<Storage, 'removeItem'> | StorageLike | null,
  session?: StorageLike | null,
): void {
  purgeLegacyAeroPassword(session);
  const target = storage ?? userScopedStorage(typeof localStorage !== 'undefined' ? localStorage : null);
  if (target) {
    try {
      target.removeItem(AERO_SETTINGS_STORAGE_KEY);
    } catch {
      /* same refusal as the save: nothing to clear means nothing to protect */
    }
  }
  // Clearing the integration closes the session it configured, so the mark a launch left behind goes
  // with it: a read armed for this setup must not fire under the next one.
  clearAeroAutoRead(target);
}

/**
 * What is missing before an action can reach the ERP, if anything.
 *
 * `setup` is an address or a user nobody filled in; `password` is a configured integration whose vault holds
 * no password yet. The two are different sentences on screen: sending the operator to retype a URL that is
 * already saved gives up the configuration for lost, and saying only «no configurado» hides the one thing the
 * person has to do.
 */
export type AeroMissingSetupField = 'url' | 'username' | 'password';

/** The exact field that still blocks the ERP trip, so the sentence can name the work left to do. */
export function aeroMissingSetupField(
  settings: Pick<AeroSettings, 'wsUrl' | 'username' | 'hasPassword'> | null | undefined,
): AeroMissingSetupField | null {
  if (!settings || !normalizeAeroWsUrl(settings.wsUrl ?? '')) return 'url';
  if (!settings.username || !settings.username.trim()) return 'username';
  if (!settings.hasPassword) return 'password';
  return null;
}

export function aeroMissingSetup(
  settings: Pick<AeroSettings, 'wsUrl' | 'username' | 'hasPassword'> | null | undefined,
): 'setup' | 'password' | null {
  const missing = aeroMissingSetupField(settings);
  if (!missing) return null;
  return missing === 'password' ? 'password' : 'setup';
}

/**
 * Indicates whether the vault and the local settings can reach the ERP.
 *
 * Deliberately three facts: where the ERP is, who it is and whether the server keeps its password. Nothing the
 * ERP reveals gates the switch -- the identity travels as the username in uppercase, which is what `ENT_USU`
 * carries in the Delphi binary -- and nothing secret has to exist on this device.
 */
export function aeroSettingsReady(settings: AeroSettings): boolean {
  return aeroMissingSetup(settings) === null;
}

/**
 * Validates and normalizes a WebService base URL:
 * - Trims whitespace
 * - Requires http:// or https:// with a valid host
 * - Collapses trailing slashes
 * - Appends /api when the URL carries no path
 */
export function normalizeAeroWsUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) {
      return null;
    }
    let pathname = parsed.pathname.replace(/\/+$/, '');
    if (!pathname || pathname === '') {
      pathname = '/api';
    }
    return `${parsed.origin}${pathname}`;
  } catch {
    return null;
  }
}

/**
 * Joins a WebService base URL and an endpoint path with exactly one slash,
 * preserving any trailing slash in the path.
 */
export function aeroEndpoint(wsUrl: string, path: string): string {
  const cleanBase = wsUrl.replace(/\/+$/, '');
  const cleanPath = path.replace(/^\/+/, '');
  return `${cleanBase}/${cleanPath}`;
}

/**
 * The destination an operator may read: scheme, host, port and path only.
 *
 * Credentials, query strings and fragments never belong in a dialog. The bridge may return this same
 * label for the endpoint it actually called; the page uses it when it only knows the configured base.
 */
export function aeroSafeEndpointLabel(rawUrl: string | null | undefined, endpoint?: string): string | null {
  const raw = endpoint ? aeroEndpoint(rawUrl ?? '', endpoint) : (rawUrl ?? '');
  if (!raw.trim()) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/**
 * Detects browser-level network blockers before spending a request:
 * - mixed_content: HTTPS page calling plain HTTP WebService
 * - insecure_target: protocol other than HTTP/HTTPS
 */
export function aeroConnectionBlocker(args: {
  pageProtocol: string;
  wsUrl: string;
}): 'mixed_content' | 'insecure_target' | null {
  const pageProto = args.pageProtocol.toLowerCase().replace(/:$/, '');
  let targetProto: string | null = null;
  try {
    targetProto = new URL(args.wsUrl).protocol.replace(/:$/, '');
  } catch {
    const match = args.wsUrl.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
    targetProto = match ? match[1].toLowerCase() : null;
  }

  if (targetProto !== 'http' && targetProto !== 'https') {
    return 'insecure_target';
  }

  if (pageProto === 'https' && targetProto === 'http') {
    return 'mixed_content';
  }

  return null;
}

/**
 * Interprets the company WebService response from /usuarios/ authentication test.
 * Never throws regardless of response format.
 */
export function readAeroTestResult(
  body: unknown,
): { ok: true; userCode: number; userName: string | null } | { ok: false; message: string } {
  if (typeof body !== 'object' || body === null) {
    return { ok: false, message: 'Invalid response body' };
  }

  const record = body as Record<string, unknown>;

  if ('success' in record && record.success === false) {
    const msg =
      typeof record.message === 'string' && record.message.trim()
        ? record.message.trim()
        : 'Authentication failed';
    return { ok: false, message: msg };
  }

  if (record.success === true) {
    if ('data' in record && typeof record.data === 'object' && record.data !== null) {
      const data = record.data as Record<string, unknown>;
      const rawCode = data.CODIGO;
      const userCode =
        typeof rawCode === 'number' && Number.isInteger(rawCode) && rawCode > 0
          ? rawCode
          : AERO_FALLBACK_USER_CODE;
      // El ERP puede confirmar las credenciales sin decir de quién son. Inventar un nombre ahí es un falso
      // positivo que además atribuye la conexión a una persona concreta, así que la ausencia viaja como null
      // y la pantalla dice lo que sí sabe: que el WebService aceptó las credenciales.
      const userName =
        typeof data.NOME === 'string' && data.NOME.trim()
          ? data.NOME.trim()
          : typeof record.message === 'string' && record.message.trim()
            ? record.message.trim()
            : null;
      return { ok: true, userCode, userName };
    }
    const userName =
      typeof record.message === 'string' && record.message.trim() ? record.message.trim() : null;
    return { ok: true, userCode: AERO_FALLBACK_USER_CODE, userName };
  }

  return { ok: false, message: 'Missing success indicator in response' };
}

/**
 * Certified ERP payload shapes, kept as documentation/fixtures only.
 *
 * Fase 2: the web never sends these as authority. It declares launch/item ids and the server
 * builds the bodies from local rows; a page that rebuilt a payload here would be inventing
 * product, quantity, operator or date the server must not trust.
 */
export interface AeroEntryPayload {
  PRO_COD: string;
  PRO_DES: string;
  PRO_QTD: number;
  PRO_CST: string;
  ENT_DTA: string;
  ENT_USU: number | string;
  ENT_SER: string;
  ENT_DTANOT: string;
  ENT_DTMOVI: string;
  ENT_OBS: string;
  LOTES: unknown[];
}

/**
 * Scales units for Aero32 / Firebird ERP stock entry.
 * Firebird ERP expects the integer value scaled by 100 (e.g. 90 units = 9000, 15 units = 1500),
 * otherwise it records as 0.90 or 0.15 in the database.
 */
export function formatAeroQuantity(quantity: number | null | undefined): number {
  if (typeof quantity !== 'number' || !Number.isFinite(quantity)) {
    return 0;
  }
  return Math.round(quantity * 100);
}

/**
 * Renders a date as the `YYYY-MM-DD` the ERP reads, in one place.
 *
 * A `Date` is formatted in UTC by `toISOString`, which is what the launch already sends; a string is kept as
 * written, trimmed to the date part so an ISO timestamp never leaks its time into the payload.
 */
function aeroDateOnly(value: Date | string): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).trim().slice(0, 10);
}

/**
 * Formats CST item code for Aero32 / Firebird ERP. Defaults to '000' (Tributada integralmente).
 */
export function formatAeroCst(cst: string | null | undefined): string {
  return cst && cst.trim() ? cst.trim() : AERO_DEFAULT_CST;
}

/**
 * Resolves the operator identity (numeric code or username string) an entry carries.
 * Matches base.apk which passes txtUsuario.Text directly into ENT_USU.
 */
export function aeroUserCode(userCode: string | number | null | undefined): number | string {
  if (typeof userCode === 'number' && Number.isInteger(userCode) && userCode > 0) {
    return userCode;
  }
  if (typeof userCode === 'string') {
    const trimmed = userCode.trim();
    if (trimmed) {
      const parsed = Number.parseInt(trimmed, 10);
      if (Number.isInteger(parsed) && String(parsed) === trimmed && parsed > 0) {
        return parsed;
      }
      return trimmed.toUpperCase();
    }
  }
  return AERO_FALLBACK_USER_CODE;
}

/**
 * Formats a product code to 6 characters with leading zeros, matching Aero32 ERP format.
 * The Delphi client in base.apk explicitly applies StringOfChar('0', 6 - Length(PRO_COD)) + PRO_COD
 * so Firebird triggers can resolve the item in the PRODUTO table.
 */
export function formatAeroProductCode(code: string | number | null | undefined): string {
  const clean = String(code ?? '').trim();
  if (!clean) return '';
  return clean.length < 6 ? clean.padStart(6, '0') : clean;
}

/**
 * Which controls of the integration screen a given operator may actually edit.
 *
 * The split is deliberate: the address decides where every launch of the shift goes, so it stays with the
 * account that owns the integration. Fase 3: changing the ERP credential is an administrator action with
 * reauth (`current_password` in the vault PUT); a worker may use the integration and test it, but the
 * credential fields are read-only for them and the stored secret is never shown to anyone.
 */
export function aeroSettingsEditable(
  user: { username: string; role?: string } | null | undefined,
): { wsUrl: boolean; credentials: boolean } {
  const username = String(user?.username ?? '').trim().toLowerCase();
  return {
    // Host de planta fijado: nadie lo mueve desde la pantalla.
    wsUrl: false,
    // Cada trabajador configura su propio usuario/senha Aero32.
    credentials: Boolean(username) && (user?.role === 'Administrador' || user?.role === 'Trabalhador'),
  };
}

/** The account allowed to move the plant address. Nothing else about him is special here. */
export const AERO_WS_URL_OWNER = 'wilkin';

/**
 * The origin sentence the ERP keeps for an entry launched here.
 *
 * The company's tablet writes its own seats and this app writes its own; when one box is doubted, the only
 * field both sides share is the observation. Naming the launches makes the pair findable from Delphi without
 * touching the certified shortcut: the envelope travels the body it is given.
 */
export function trindadeObservation(launchIds?: readonly number[]): string {
  const ids = (launchIds ?? []).filter((id) => Number.isInteger(id) && id > 0);
  if (ids.length === 0) return 'Lancamento de massas via Trindade';
  return `Trindade ${ids.map((id) => `#${id}`).join(', ')}`;
}

/**
 * Constructs the exact JSON payload expected by POST /entradasitem in Aero32 ERP.
 * Property order matches docs/registro-integracion-aero-webservice.md §2.3.
 */
export function buildEntradaItemPayload(args: {
  productCode: string;
  productName: string;
  quantity: number;
  entryDate: Date | string;
  /** The ERP operator id or username; anything unusable falls back to {@link AERO_FALLBACK_USER_CODE}. */
  userCode?: string | number | null;
  /** Only for a caller that must quote a series: the ERP entry always carries {@link AERO_ENTRY_SERIES}. */
  entrySeries?: string;
  observation?: string | null;
  /** The local launches this entry came from; they become the origin sentence when no observation is given. */
  launchIds?: readonly number[];
  /** Tax situation code (CST). Defaults to {@link AERO_DEFAULT_CST} ('000'). */
  productCst?: string | null;
}): AeroEntryPayload {
  const dateStr = aeroDateOnly(args.entryDate);
  const obs =
    args.observation && args.observation.trim()
      ? args.observation.trim()
      : trindadeObservation(args.launchIds);

  return {
    PRO_COD: formatAeroProductCode(args.productCode),
    PRO_DES: args.productName,
    PRO_QTD: formatAeroQuantity(args.quantity),
    PRO_CST: formatAeroCst(args.productCst),
    ENT_DTA: dateStr,
    ENT_USU: aeroUserCode(args.userCode),
    ENT_SER: args.entrySeries ?? AERO_ENTRY_SERIES,
    ENT_DTANOT: dateStr,
    ENT_DTMOVI: dateStr,
    ENT_OBS: obs,
    LOTES: [],
  };
}

/**
 * Adapts the day's box count into the units the ERP records.
 *
 * There is no per-box launch to choose from: five boxes of ten units are fifty units on the company's stock,
 * and the series is the one the binary already expects.
 */
export function buildAeroEntryPayload(args: {
  productCode: string;
  productName: string;
  boxes: number;
  unitsPerBox: number;
  date: string;
  userCode?: string | number | null;
  observation?: string;
  productCst?: string | null;
}): AeroEntryPayload {
  return buildEntradaItemPayload({
    productCode: args.productCode,
    productName: args.productName,
    quantity: args.boxes * args.unitsPerBox,
    entryDate: args.date,
    userCode: args.userCode,
    observation: args.observation,
    productCst: args.productCst,
  });
}

export interface AeroSaidaPayload {
  PRO_COD: string;
  PRO_DES: string;
  PRO_QTD: number;
  PED_DTA: string;
  PED_USU: number | string;
  PED_SER: string;
  PED_DTANOT: string;
  PED_OBS: string;
  LOTES: unknown[];
}

/**
 * Constructs the exact JSON payload expected by POST /saidasitem in Aero32 ERP.
 *
 * Property order matches docs/registro-integracion-aero-webservice.md §2.4, which was recovered from
 * `libso.so` and confirmed against the Delphi client. A stock exit is not a mirror of the entry: the header
 * fields carry `PED_*` prefixes, there is no `PED_DTMOVI`, and the item carries no `PRO_CST`, because the
 * Firebird trigger that demands the CST hangs off the entry detail table and not off the order.
 */
export function buildSaidaItemPayload(args: {
  productCode: string;
  productName: string;
  quantity: number;
  exitDate: Date | string;
  /** The ERP operator id or username; anything unusable falls back to {@link AERO_FALLBACK_USER_CODE}. */
  userCode?: string | number | null;
  /** Only for a caller that must quote a series: the ERP exit always carries {@link AERO_EXIT_SERIES}. */
  exitSeries?: string;
  observation?: string | null;
}): AeroSaidaPayload {
  const dateStr = aeroDateOnly(args.exitDate);
  const obs =
    args.observation && args.observation.trim()
      ? args.observation.trim()
      : 'Saida de massas via Trindade';

  return {
    PRO_COD: formatAeroProductCode(args.productCode),
    PRO_DES: args.productName,
    PRO_QTD: formatAeroQuantity(args.quantity),
    PED_DTA: dateStr,
    PED_USU: aeroUserCode(args.userCode),
    PED_SER: args.exitSeries ?? AERO_EXIT_SERIES,
    PED_DTANOT: dateStr,
    PED_OBS: obs,
    LOTES: [],
  };
}

export interface AeroMovimentoPayload {
  CODFOR: null;
  /** The operator to filter by, or `null` to ask the plant for everybody's movements. */
  NOMUSU: string | null;
  CODPRO: string | null;
  DTINI: string;
  DTFIM: string;
  ENTSAI: 'E' | 'S' | null;
}

/**
 * Constructs the exact JSON payload expected by POST /movimentoitem in Aero32 ERP.
 *
 * Property order matches docs/registro-integracion-aero-webservice.md §2.5. The query is the ERP's own answer
 * to "what did this operator actually record?", so the filters it leaves open it leaves explicitly null rather
 * than absent: `CODFOR` is always null, `CODPRO` is null when every product is asked for, and `ENTSAI` is null
 * when both sides of the movement are wanted.
 */
export function buildMovimentoItemPayload(args: {
  /** An operator name, or `null`/`'all'`/blank to ask for the whole plant. */
  userName: string | null | undefined;
  startDate: Date | string;
  endDate?: Date | string | null;
  productCode?: string | number | null;
  entrySaida?: 'E' | 'S' | null;
}): AeroMovimentoPayload {
  const start = aeroDateOnly(args.startDate);
  const code = args.productCode === undefined || args.productCode === null ? '' : String(args.productCode).trim();

  return {
    CODFOR: null,
    NOMUSU: aeroMovementUserName(args.userName),
    CODPRO: code ? formatAeroProductCode(code) : null,
    DTINI: start,
    DTFIM: args.endDate === undefined || args.endDate === null ? start : aeroDateOnly(args.endDate),
    ENTSAI: args.entrySaida ?? null,
  };
}

/**
 * Resolves the operator filter for a movements query.
 *
 * The ERP asks in uppercase and answers every operator when the filter is null. A caller that wants the
 * whole plant may say so with `null`, with `'all'`, or by leaving the field blank; anything else is one
 * operator's name.
 */
function aeroMovementUserName(userName: string | null | undefined): string | null {
  const name = String(userName ?? '').trim();
  if (!name || name.toLowerCase() === 'all') return null;
  return name.toUpperCase();
}

/**
 * One movement seat as the company ERP answered it, already read into the names this side uses.
 *
 * `entLan` is `ENT_LAN`, the seat's own identifier in Firebird, and it is the key everything reconciles on:
 * it is unique per day and Trindade never invents one.
 */
export interface AeroErpMovementItem {
  entLan: number;
  /** The ERP's six-digit code, kept as the company wrote it. */
  productCode: string;
  productDesc: string;
  /** In units, human: the ERP answers `PRO_QTD` already unscaled. */
  quantity: number;
  /** The day the factory did it, `YYYY-MM-DD` in São Paulo. */
  entryDate: string;
  /** `ENT_USU`, uppercase, as the ERP records the operator. */
  operatorName: string;
  movementType: 'E' | 'S';
  /**
   * The account the backend attributes this seat to, or `null` when the name on it belongs to nobody here.
   *
   * Absent on a seat read straight from the ERP in the browser, where no resolution is possible; the stored
   * snapshot always carries it. A missing or null owner is "unknown", and unknown is not a worker's seat.
   */
  ownerUserId?: number | null;
  /**
   * Why the seat has no owner, when it has none: `inactive` means the login exists and was deactivated,
   * `missing` means nobody here has ever answered to that name.
   *
   * Absent on a seat read straight from the ERP, where there is no resolution to make.
   */
  ownerStatus?: SeatOwnerStatus;
}

/** What the mirror says about the person on a seat. */
export type SeatOwnerStatus = 'active' | 'inactive' | 'missing';

/**
 * What came back from the movements query: the seats, or the reason there are none.
 *
 * `skipped` counts seats the ERP sent that this module could not describe. They are dropped instead of
 * throwing, because one odd seat must not hide the rest of the day; the page shows the count so a factory
 * with a serial printing something new notices.
 */
export type AeroMovementsReadResult =
  | { status: 'ok'; movements: AeroErpMovementItem[]; skipped: number }
  | {
      status: 'error';
      message: string | null;
      /** Stable bridge/ERP code when the answer carried one; absent on a legacy answer. */
      code?: string;
      httpStatus?: number;
      /** Which side of the day failed, when the bridge could tell (`E` entries or `S` exits). */
      side?: 'E' | 'S';
      endpoint?: string;
      /** Safe, truncated non-JSON detail. Never credentials or headers. */
      detail?: string;
    };

function aeroMovementText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function aeroMovementDate(value: unknown): string | null {
  const text = aeroMovementText(value);
  if (!text) return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(text);
  return match ? match[1] : null;
}

/**
 * Reads one seat, or refuses it.
 *
 * Strict on purpose: the seat is the company's record, and a shape this module half-understands is worse
 * than an absent one -- a seat with a made-up quantity reconciles against the wrong launch.
 */
function readAeroMovementSeat(raw: unknown): AeroErpMovementItem | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;

  const rawLan = record.ENT_LAN;
  const entLan = typeof rawLan === 'number' ? rawLan : Number(rawLan);
  const rawQtd = record.PRO_QTD;
  const quantity = typeof rawQtd === 'number' ? rawQtd : parseFloat(String(rawQtd));
  const productCode = aeroMovementText(record.PRO_COD);
  const rawDesc = aeroMovementText(record.PRO_DES);
  const productDesc = rawDesc ? repairErpText(rawDesc) : null;
  const entryDate = aeroMovementDate(record.ENT_DTA);
  const rawOperator = aeroMovementText(record.ENT_USU);
  const operatorName = rawOperator ? repairErpText(rawOperator) : null;
  const movementType = record.ENTSAI;

  if (!Number.isInteger(entLan) || entLan <= 0) return null;
  if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity < 0) return null;
  if (!productCode || !productDesc || !entryDate || !operatorName) return null;
  if (movementType !== 'E' && movementType !== 'S') return null;

  return {
    entLan,
    productCode,
    productDesc,
    quantity,
    entryDate,
    operatorName: operatorName.toUpperCase(),
    movementType,
  };
}

/**
 * Reads the ERP's answer to `POST /movimentoitem`.
 *
 * The answer is `{ success, data: [seats] }` and `success` is what decides: a body that fails is an error
 * even when it carries seats, exactly like the stock writes. A `data` that is not a list is an error too,
 * but a list whose seats are partly unreadable is still the day -- those seats are counted in `skipped`.
 */
export function readAeroMovements(data: unknown): AeroMovementsReadResult {
  if (typeof data === 'string') {
    const detail = data.trim().slice(0, 240);
    return detail
      ? { status: 'error', message: null, code: 'movements_unreadable', detail }
      : { status: 'error', message: null };
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { status: 'error', message: null };
  }
  const record = data as Record<string, unknown>;
  const message = aeroBridgeMessage(record);
  const structured = {
    ...(typeof record.code === 'string' && record.code.trim() ? { code: record.code.trim() } : {}),
    ...(typeof record.httpStatus === 'number' && Number.isInteger(record.httpStatus)
      ? { httpStatus: record.httpStatus }
      : {}),
    ...(record.side === 'E' || record.side === 'S' ? { side: record.side as 'E' | 'S' } : {}),
    ...(typeof record.endpoint === 'string' && aeroSafeEndpointLabel(record.endpoint)
      ? { endpoint: aeroSafeEndpointLabel(record.endpoint)! }
      : {}),
    ...(typeof record.detail === 'string' && record.detail.trim()
      ? { detail: record.detail.trim().slice(0, 240) }
      : {}),
  };

  if (record.success !== true) {
    return { status: 'error', message, ...structured };
  }
  if (!Array.isArray(record.data)) {
    return { status: 'error', message, ...structured };
  }

  // Un viaje que pidió los dos lados del día puede devolver dos listas: se leen como una sola, en el orden
  // en que llegaron. El puente ya las une; esto cubre un guion intermedio que todavía no lo hace, y una lista
  // plana sigue entrando sin cambios.
  const rows: unknown[] = [];
  for (const row of record.data) {
    if (Array.isArray(row)) rows.push(...row);
    else rows.push(row);
  }

  const movements: AeroErpMovementItem[] = [];
  // The bridge sums the unreadable seats of both sides at the top level; dropping that number made a
  // partial read look complete.
  let skipped =
    typeof record.skipped === 'number' && Number.isInteger(record.skipped) && record.skipped > 0
      ? record.skipped
      : 0;
  for (const raw of rows) {
    const seat = readAeroMovementSeat(raw);
    if (seat) movements.push(seat);
    else skipped += 1;
  }

  return { status: 'ok', movements, skipped };
}

/** The parts of a Trindade launch the mirror compares, so the page can pass its own rows. */
export interface AeroLocalLaunchLike {
  id: number;
  launch_date: string;
  product_code: string;
  /** The launch in units: the ERP records units, and boxes are only how the operator counted them. */
  units: number;
  /**
   * Who made the launch here. The mirror compares it against the seat's operator, because two operators can
   * record the same boxes on the same day and one of them may never have opened Trindade.
   */
  username: string;
  display_name?: string | null;
  user_id?: number | null;
  /** The ERP seat this launch was imported from, when it came from one. */
  ent_lan?: number | null;
}

export interface AeroMovementReconciliation {
  /** `ENT_LAN` of the seats Trindade also has. */
  reconciled: number[];
  /** Local launches already present in the ERP. */
  matchedLaunchIds: number[];
  /** Local launches the ERP did not report, so the page can offer to resend them. */
  unmatchedLaunchIds: number[];
}

/**
 * Compares the ERP seats against the local launches of the day.
 *
 * Two sides describe the same boxes with different padding and different rounding, so the code is compared
 * without its leading zeros (`001192` is `1192` here) and the quantity to three decimals. Each local launch
 * reconciles at most one seat: two identical seats mean the operator launched twice, and consuming the
 * launches in order is what keeps a duplicate from being reported as reconciled twice over.
 *
 * The operator is part of the identity of a launch, not a detail: Jefferson can record fifteen units of rolo on
 * the Delphi tablet and Wilkin the same fifteen in Trindade, and matching only on date, code and quantity
 * marked Jefferson as reconciled while Wilkin's own seat looked like it never came from the app. A seat whose
 * operator is unknown reconciles with nothing, because that would be a guess dressed as a confirmation.
 *
 * A stock exit is never reconciled: Trindade records entries only, and a seat on the other side has nothing
 * here to answer for it.
 */
export function reconcileAeroMovements(
  movements: readonly AeroErpMovementItem[],
  launches: readonly AeroLocalLaunchLike[],
): AeroMovementReconciliation {
  const reconciled: number[] = [];
  const matchedLaunchIds: number[] = [];
  const consumed = new Set<number>();

  // First pass: a launch imported from a seat is the same row of the company's book, so it pairs whatever
  // the operator names say. The name was never enough -- the tablet writes VICTOR where Trindade has
  // wilkin -- and refusing that pair left the seat importable forever.
  const bySeat = new Map<number, number>();
  for (const launch of launches) {
    if (launch.ent_lan !== null && launch.ent_lan !== undefined) bySeat.set(launch.ent_lan, launch.id);
  }
  for (const movement of movements) {
    if (movement.movementType !== 'E') continue;
    const id = bySeat.get(movement.entLan);
    if (id === undefined || consumed.has(id)) continue;
    consumed.add(id);
    reconciled.push(movement.entLan);
    matchedLaunchIds.push(id);
  }

  // Second pass: what the plant typed here has no seat, so it still pairs on day, product, units and name.
  const aliases = new Map<string, Set<string>>();
  const identity = (launch: AeroLocalLaunchLike) =>
    launch.user_id != null
      ? `id:${launch.user_id}`
      : `user:${aeroOperatorKey(launch.username)}:${aeroOperatorKey(launch.display_name)}`;
  const compact = (name: string | null | undefined) => aeroOperatorKey(name).replace(/\s+/g, '');
  for (const launch of launches) {
    for (const name of [launch.username, launch.display_name]) {
      const key = compact(name);
      if (!key) continue;
      const owners = aliases.get(key) ?? new Set<string>();
      owners.add(identity(launch));
      aliases.set(key, owners);
    }
  }

  const takenSeats = new Set(reconciled);
  for (const movement of movements) {
    if (movement.movementType !== 'E') continue;
    if (takenSeats.has(movement.entLan)) continue;
    const operator = compact(movement.operatorName);
    if (!operator) continue;
    const key = aeroMovementKey(movement.entryDate, movement.productCode, movement.quantity);
    // El asiento puede venir firmado con el nombre con el que la empresa conoce al operario, que no siempre es
    // el de Trindade: el 2026-12-01 los cuatro asientos de Gustavo llegaron como «GUSTAVO H» mientras la cuenta
    // se llamaba «Gustavo», y sus lanzamientos quedaron pendientes al lado de sus propios asientos. Se acepta un
    // alias sólo cuando el nombre empieza igual y hay UN solo operario posible para esa fecha, producto y
    // unidades: la ambigüedad no concilia nada.
    const exact = aliases.get(operator);
    let owner: string | null = exact && exact.size === 1 ? [...exact][0] : null;
    if (!owner) {
      // La empresa guarda el nombre con su criterio («GUSTAVO H») y Trindade con el de la cuenta («Gustavo»).
      // Se acepta el prefijo compartido sólo si queda **un único** lanzamiento candidato para esa fecha,
      // producto y unidades: con dos candidatos, adivinar es peor que dejar la fila pendiente.
      // Los mismos 500 kg se lanzan tres veces en un turno, así que exigir «un único candidato» dejaba el día
      // entero sin conciliar: tres asientos de 500 encontraban tres lanzamientos y se descartaban los tres. El
      // emparejamiento es uno a uno: cada asiento consume el lanzamiento más viejo que siga libre. Lo que no se
      // adivina es el operario: si el prefijo apunta a dos cuentas distintas, la fila queda pendiente.
      const candidates = launches
        .filter((item) => {
          if (consumed.has(item.id)) return false;
          if (aeroMovementKey(item.launch_date, item.product_code, item.units) !== key) return false;
          return [item.username, item.display_name].some((name) => {
            const candidate = compact(name);
            return candidate.length > 0 && (operator.startsWith(candidate) || candidate.startsWith(operator));
          });
        })
        .sort((a, b) => a.id - b.id);
      const candidateOwners = new Set(candidates.map((item) => identity(item)));
      if (candidateOwners.size === 1) owner = identity(candidates[0]);
    }
    if (!owner) continue;
    const launch = launches.find((item) => !consumed.has(item.id) && identity(item) === owner &&
      aeroMovementKey(item.launch_date, item.product_code, item.units) === key &&
      [item.username, item.display_name].some((name) => {
        const candidate = compact(name);
        return candidate === operator || operator.startsWith(candidate) || candidate.startsWith(operator);
      }));
    if (!launch) continue;
    consumed.add(launch.id);
    takenSeats.add(movement.entLan);
    reconciled.push(movement.entLan);
    matchedLaunchIds.push(launch.id);
  }

  const matched = new Set(matchedLaunchIds);
  return {
    reconciled,
    matchedLaunchIds,
    unmatchedLaunchIds: launches.filter((launch) => !matched.has(launch.id)).map((launch) => launch.id),
  };
}

/** The same physical boxes, written as one comparable key on both sides. */
function aeroMovementKey(date: string, code: string, quantity: number): string {
  const digits = String(code).trim().replace(/^0+/, '') || '0';
  return `${aeroDateOnly(date)}|${digits}|${Math.round(quantity * 1000) / 1000}`;
}

/**
 * The operator as both sides write it: the ERP sends `ENT_USU` in capitals, the app stores the username as
 * the person typed it at login. Padding and case are noise; a different name is not.
 */
function aeroOperatorKey(value: string | null | undefined): string {
  return (value ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
}


/**
 * What the bridge can be asked to do, one word each.
 *
 * The word travels in the callback query string and in the ticket the server issues, so it is also the name
 * the page uses to decide what a returning phone means. `saida` survives because a callback may still carry
 * it; the vault only issues the other four.
 */
export type AeroBridgeAction = 'entrada' | 'entrada_lote' | 'saida' | 'movimentos' | 'test';

/**
 * The deep link that runs the bridge, handing it the two keys the ticket flow needs.
 *
 * The dictionary is exactly `{ ticket, ticketUrl }`: the token lives 120 s, burns on the first redemption and
 * carries no credential of its own. Everything the phone used to read out of an envelope built here -- the
 * address, the headers, the body, the callback -- is now the server's answer to that one POST, so nothing
 * about the factory can be read from this page's memory or from the script's arguments.
 */
export const AERO_SCRIPTABLE_NAME = 'Aero32Bridge';

/**
 * The App Store page of Scriptable, the app that runs the bridge on the phone.
 *
 * It is Scriptable and not Atajos because the bridge is a file the phone imports once, not twenty-three
 * actions somebody builds by hand. The web only offers the door; the app is Apple's.
 */
export const AERO_SCRIPTABLE_APP_URL = 'https://apps.apple.com/app/scriptable/id1405459188';

/**
 * The importable script, served from this app's own `public/` so the build copies it to `dist/`.
 *
 * A root-relative path, not an absolute URL: the same page can be served under whatever `VITE_APP_BASE` the
 * deployment chose, and the asset travels with it.
 */
export const AERO_SCRIPTABLE_ASSET_PATH = '/Aero32Bridge.scriptable';

/**
 * The same bridge as raw JavaScript, which is what the copy button puts on the clipboard.
 *
 * Scriptable's editor only accepts code: the `.scriptable` above is JSON, and pasting it produced
 * `SyntaxError: Unexpected token ':'`. Both files are generated from one source, so this is the same script.
 */
export const AERO_SCRIPTABLE_CODE_PATH = '/Aero32Bridge.js';

/**
 * The deep link that hands the ticket to Scriptable.
 *
 * The name is fixed because the URL scheme addresses the script by it: a script the operator renamed stops
 * being reachable. Both parameters are encoded, not interpolated, because the ticket is base64url and the
 * ticket URL carries its own `?` and `&`.
 */
export function buildAeroBridgeTriggerUrl(args: { ticket: string; ticketUrl: string }): string {
  const query = `ticket=${encodeURIComponent(args.ticket)}&ticketUrl=${encodeURIComponent(args.ticketUrl)}`;
  return `scriptable:///run/${AERO_SCRIPTABLE_NAME}?${query}`;
}

/**
 * The base path the app is served under: no origin, no trailing slash.
 *
 * The absolute URL of the callback belongs to the server, which validates the path against `PUBLIC_APP_URL` and
 * builds the rest. This side only says which route and which action, which is the part a page can know.
 */
function aeroBasePath(raw: string | undefined): string {
  const value = (raw ?? '/').trim().replace(/\/+$/, '');
  if (!value || value === '/') return '';
  return value.startsWith('/') ? value : `/${value}`;
}

/**
 * The callback the shortcut opens, as a path with its query and nothing else.
 *
 * Same origin by construction: there is no host here to be wrong about. A route this app cannot come back to
 * falls to the launch page, exactly as it did when the URL was absolute, and the two parameters the ERP answer
 * is appended to are always the last thing in the string.
 */
export function aeroBridgeCallbackPath(args: {
  action: AeroBridgeAction;
  /** Router route to come back to, such as `/reports/67`. Only whitelist routes are honoured. */
  path?: string;
  /** Legacy deploy base; the backend whitelist is root routes, so a base is never prepended. */
  basePath?: string;
}): string {
  void args.basePath;
  const route = aeroInternalRoute(args.path);
  const target = route ? route.path : '/massas-launch';
  // Only whitelist query keys survive (date/tab/saida_attempt/movimentos_attempt). The server
  // appends aero_attempt/aero_action/aero_data itself, in that order; sending them from here
  // with a guessed attempt would be refused, so they are stripped, not forwarded.
  const own = route?.query ? `${route.query}&` : '';
  return `${target}?${own}aero_action=${args.action}&aero_data=`;
}

const AERO_CALLBACK_PATHS = new Set([
  '/massas-launch',
  '/massas-history',
  '/salida',
  '/salida-history',
  '/reports',
  '/estoque',
  '/admin',
]);

/**
 * A route this app can come back to, or nothing.
 *
 * The return URL travels through the iPhone and comes back as whatever the shortcut was handed, so it is
 * the one part of the callback a page chooses. Accepting an absolute URL or a protocol-relative path would
 * let a crafted link end the sync on another site; anything that is not a plain same-origin route is
 * dropped and the operator comes back to the launch page instead.
 */
function aeroInternalRoute(path: string | undefined): { path: string; query: string } | null {
  if (!path) return null;
  const [route, query = ''] = path.split('?', 2);
  if (!AERO_CALLBACK_PATHS.has(route) && !/^\/reports\/\d+(?:\/edit)?$/.test(route)) return null;
  if (!query) return { path: route, query: '' };
  const params = new URLSearchParams(query);
  const kept = new URLSearchParams();
  const seen = new Set<string>();
  for (const [key, value] of params.entries()) {
    if (seen.has(key)) return null;
    seen.add(key);
    if (key === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    } else if (key === 'tab') {
      if (value !== 'integration') return null;
    } else if (key === 'saida_attempt' || key === 'movimentos_attempt') {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) return null;
    } else {
      // aero_action/aero_data/aero_attempt/aero_bridge and anything else: the server owns
      // those keys, so a caller-supplied copy is dropped instead of forwarded.
      continue;
    }
    kept.set(key, value);
  }
  return { path: route, query: kept.toString() };
}

/**
 * The callback the running page has to come back to, for one action.
 *
 * The panel's test, the dialog and every launch build the same path from the page they are on, so the
 * derivation lives here instead of being retyped in three places. It answers with a path: the owner of the
 * absolute URL is the server, which is the only side that knows `PUBLIC_APP_URL`.
 */
export function aeroBridgeCallbackFor(action: AeroBridgeAction, path?: string): string {
  return aeroBridgeCallbackPath({ action, path });
}

/**
 * What the phone brought back, in the shapes this integration produces.
 *
 * `bridge` is the unified one; `test` and `sync` are the two the split design produced and are still read so a
 * phone that has not rebuilt its bridge keeps working for a while.
 */
export interface AeroBridgeErrorDetail {
  action?: AeroBridgeAction;
  attemptId?: string;
  bridgeVersion?: string;
  endpoint?: string;
  httpStatus?: number;
  bodyIndex?: number;
  side?: 'E' | 'S';
  /** A write may have reached the ERP even though no readable answer came back. */
  uncertain?: boolean;
}

export type AeroCallbackResult =
  | {
      kind: 'bridge';
      action: AeroBridgeAction;
      data?: unknown;
      raw: string;
      resultRef?: 'stored';
      attemptId?: string;
      bridgeVersion?: string;
    }
  | {
      kind: 'test';
      verdict: AeroTestVerdict;
      raw: string;
      resultRef?: 'stored';
      attemptId?: string;
      bridgeVersion?: string;
    }
  | { kind: 'sync'; status: 'ok' | 'error'; message: string | null; bridgeVersion?: string }
  | ({ kind: 'error'; code: string; message: string | null } & AeroBridgeErrorDetail);

/** Current Scriptable bridge; absence in a callback means the installed copy predates it. */
export const AERO_BRIDGE_CURRENT_VERSION = '2.3.0';

export function aeroBridgeIsCurrent(callback: { bridgeVersion?: string } | null | undefined): boolean {
  return callback?.bridgeVersion === AERO_BRIDGE_CURRENT_VERSION;
}

/** The words the bridge understands, and the only ones a callback may carry. */
const AERO_BRIDGE_ACTIONS: readonly AeroBridgeAction[] = [
  'entrada',
  'entrada_lote',
  'saida',
  'movimentos',
  'test',
];

function isAeroBridgeAction(value: string): value is AeroBridgeAction {
  return (AERO_BRIDGE_ACTIONS as readonly string[]).includes(value);
}

/**
 * Parses the ERP answer the bridge appended to the callback, keeping the text exactly as it arrived.
 *
 * A body that is not JSON -- a truncated URL, an HTML error page, nothing at all -- becomes `null` instead of
 * throwing: the page still has to say what came back, and the raw text is what the audit line records.
 */
function readAeroBridgeData(raw: string): unknown {
  if (!raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Parses query parameters returning from the iOS shortcut callback.
 *
 * Three callbacks share one page: the bridge, which brings the ERP's answer for one action; the connection
 * test, which carries the `success` field of `/usuarios/` the phone read for us, either as the raw verdict it
 * used to pass or as the whole body the bridge now brings; and the legacy sync status. The raw token travels
 * with the verdict so the audit line can show what actually came back.
 *
 * `aero_error` is read before the action on purpose: the script hangs it off a callback that already carries
 * `aero_action` and an empty `aero_data=`, so reading the action first would turn «could not reach the ERP»
 * into a bridge that came back with nothing. An empty `aero_error` is no error and falls through.
 */
export function parseAeroCallback(search: string): AeroCallbackResult | null {
  if (!search) return null;
  const queryString = search.startsWith('?') ? search.slice(1) : search;
  if (!queryString) return null;
  const params = new URLSearchParams(queryString);
  const rawAttempt = params.get('aero_attempt');
  const attemptId =
    rawAttempt !== null && /^[A-Za-z0-9_-]{1,128}$/.test(rawAttempt) ? rawAttempt : undefined;
  const rawBridge = params.get('aero_bridge');
  const bridgeVersion =
    rawBridge !== null && /^\d+\.\d+\.\d+$/.test(rawBridge) ? rawBridge : undefined;
  const identity = {
    ...(attemptId ? { attemptId } : {}),
    ...(bridgeVersion ? { bridgeVersion } : {}),
  };

  const error = params.get('aero_error');
  if (error) {
    // `URLSearchParams` already percent-decoded both values; the script encodes the text once, so decoding
    // again here would eat a legitimate `%` in a Portuguese message.
    const action = params.get('aero_action');
    const endpoint = aeroSafeEndpointLabel(params.get('aero_endpoint'));
    const httpStatus = Number(params.get('aero_http_status'));
    const bodyIndex = Number(params.get('aero_body_index'));
    const side = params.get('aero_side');
    return {
      kind: 'error',
      code: error,
      message: params.get('aero_msg') || null,
      ...(action !== null && isAeroBridgeAction(action) ? { action } : {}),
      ...(endpoint ? { endpoint } : {}),
      ...(Number.isInteger(httpStatus) && httpStatus > 0 ? { httpStatus } : {}),
      ...(Number.isInteger(bodyIndex) && bodyIndex >= 0 && params.has('aero_body_index') ? { bodyIndex } : {}),
      ...(side === 'E' || side === 'S' ? { side } : {}),
      ...(params.get('aero_uncertain') === '1' ? { uncertain: true } : {}),
      ...identity,
    };
  }

  const action = params.get('aero_action');
  if (action !== null && isAeroBridgeAction(action)) {
    const isStored = params.get('aero_result') === 'stored';
    if (isStored) {
      return {
        kind: 'bridge',
        action,
        resultRef: 'stored',
        raw: '',
        ...identity,
      };
    }

    const raw = params.get('aero_data') ?? '';
    const data = readAeroBridgeData(raw);
    if (action === 'test') {
      return { kind: 'test', verdict: readAeroTestResult(data).ok ? 'ok' : 'error', raw, ...identity };
    }
    return { kind: 'bridge', action, data, raw, ...identity };
  }

  const testToken = params.get('aero_test');
  if (testToken !== null) {
    return { kind: 'test', verdict: aeroTestVerdictFromToken(testToken), raw: testToken, ...identity };
  }

  const status = params.get('aero_sync');
  if (status !== 'ok' && status !== 'error') {
    return null;
  }
  return {
    kind: 'sync',
    status,
    message: params.get('aero_msg'),
    ...(bridgeVersion ? { bridgeVersion } : {}),
  };
}

/**
 * Resolves query parameters returning from the iOS shortcut callback.
 *
 * Fase 2: a stored result is read by exact action+attemptId, never as "the last result".
 * The attempt comes from the callback's aero_attempt, validated against the attempt the page
 * saved before leaving when the caller provides it; a mismatch is another trip's answer and
 * is refused instead of applied. A callback without aero_attempt (a bridge copy from before
 * the server stamped it) may still be read with the saved attempt, which is the same exact
 * trip the page armed. Inline answers are returned as parsed; callers validate attemptId
 * against their pending attempt before applying them.
 */
export async function resolveAeroCallback(
  rawOrSearch: string,
  client: { get: <T>(path: string) => Promise<T> } = api,
  options: { expectedAttemptId?: string | null } = {},
): Promise<AeroCallbackResult | null> {
  const parsed = parseAeroCallback(rawOrSearch);
  if (!parsed) return null;

  const expected = options.expectedAttemptId ?? null;
  const callbackAttempt =
    parsed.kind === 'bridge' || parsed.kind === 'test' || parsed.kind === 'error'
      ? parsed.attemptId
      : undefined;
  const action =
    parsed.kind === 'bridge' ? parsed.action : parsed.kind === 'error' ? parsed.action : undefined;
  if (expected && callbackAttempt && callbackAttempt !== expected) {
    return {
      kind: 'error',
      ...(action ? { action } : {}),
      attemptId: callbackAttempt,
      ...('bridgeVersion' in parsed && parsed.bridgeVersion
        ? { bridgeVersion: parsed.bridgeVersion }
        : {}),
      code: 'bridge_attempt_mismatch',
      message: null,
      uncertain: action !== undefined && action !== 'movimentos' && action !== 'test',
    };
  }

  if (parsed.kind !== 'bridge' || parsed.resultRef !== 'stored') {
    return parsed;
  }

  const attemptId = parsed.attemptId ?? expected ?? undefined;
  if (!attemptId) {
    return {
      kind: 'error',
      action: parsed.action,
      ...(parsed.bridgeVersion ? { bridgeVersion: parsed.bridgeVersion } : {}),
      code: 'result_not_found',
      message: null,
      uncertain: parsed.action !== 'movimentos' && parsed.action !== 'test',
    };
  }

  try {
    const res = await client.get<{ data: unknown; attemptId?: unknown; action?: unknown }>(
      `/integration/aero/bridge-tickets/last-result?action=${encodeURIComponent(parsed.action)}&attemptId=${encodeURIComponent(attemptId)}`,
    );
    if (
      (typeof res?.attemptId === 'string' && res.attemptId !== attemptId) ||
      (typeof res?.action === 'string' && res.action !== parsed.action)
    ) {
      return {
        kind: 'error',
        action: parsed.action,
        attemptId,
        ...(parsed.bridgeVersion ? { bridgeVersion: parsed.bridgeVersion } : {}),
        code: 'bridge_attempt_mismatch',
        message: null,
        uncertain: parsed.action !== 'movimentos' && parsed.action !== 'test',
      };
    }
    let data: unknown = res?.data;
    let raw = '';
    if (typeof data === 'string') {
      raw = data;
      const parsedJson = readAeroBridgeData(data);
      if (parsedJson !== null) {
        data = parsedJson;
      }
    } else if (data !== null && data !== undefined) {
      raw = JSON.stringify(data);
    }

    const identity = {
      attemptId,
      ...(parsed.bridgeVersion ? { bridgeVersion: parsed.bridgeVersion } : {}),
    };
    if (parsed.action === 'test') {
      return {
        kind: 'test',
        verdict: readAeroTestResult(data).ok ? 'ok' : 'error',
        raw,
        ...identity,
      };
    }

    return {
      kind: 'bridge',
      action: parsed.action,
      data,
      raw,
      ...identity,
    };
  } catch (error) {
    // The bridge said it stored a result, but Trindade could not read it back. That is not the same
    // fact as an unreadable ERP answer: the write/read may already have happened on the plant LAN.
    const status =
      typeof error === 'object' && error !== null && 'status' in error
        ? Number((error as { status?: unknown }).status)
        : NaN;
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code ?? '')
        : '';
    return {
      kind: 'error',
      action: parsed.action,
      attemptId,
      ...(parsed.bridgeVersion ? { bridgeVersion: parsed.bridgeVersion } : {}),
      code: status === 404 || code === 'AERO_TICKET_RESULT_NOT_FOUND' ? 'result_not_found' : 'result_read_failed',
      message: error instanceof Error ? error.message : null,
      uncertain: parsed.action !== 'movimentos' && parsed.action !== 'test',
    };
  }
}

/**
 * Turns the ERP's answer to a stock write into the two outcomes the launch page acts on.
 *
 * A confirmation is only a confirmation when the ERP said `success: true`: an unreadable body, a missing field
 * or a message that is not text all leave the launch exactly where it was, instead of marking it synced.
 */
export interface AeroBridgeResult {
  status: 'ok' | 'error';
  message: string | null;
  code?: string;
  httpStatus?: number;
  endpoint?: string;
  detail?: string;
  uncertain?: boolean;
}

export function readAeroBridgeResult(data: unknown): AeroBridgeResult {
  if (typeof data === 'string') {
    const detail = data.trim().slice(0, 240);
    return detail
      ? { status: 'error', message: null, code: 'bridge_unreadable', detail }
      : { status: 'error', message: null };
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { status: 'error', message: null };
  }
  const record = data as Record<string, unknown>;
  const structured = {
    ...(typeof record.code === 'string' && record.code.trim() ? { code: record.code.trim() } : {}),
    ...(typeof record.httpStatus === 'number' && Number.isInteger(record.httpStatus)
      ? { httpStatus: record.httpStatus }
      : {}),
    ...(typeof record.endpoint === 'string' && aeroSafeEndpointLabel(record.endpoint)
      ? { endpoint: aeroSafeEndpointLabel(record.endpoint)! }
      : {}),
    ...(typeof record.detail === 'string' && record.detail.trim()
      ? { detail: record.detail.trim().slice(0, 240) }
      : {}),
    ...(record.uncertain === true ? { uncertain: true } : {}),
  };
  if (record.success !== true) {
    return { status: 'error', message: aeroBridgeMessage(record), ...structured };
  }
  return { status: 'ok', message: aeroBridgeMessage(record), ...structured };
}

function aeroBridgeMessage(record: Record<string, unknown>): string | null {
  return typeof record.message === 'string' && record.message.trim() ? record.message.trim() : null;
}

export interface AeroPendingSync {
  launchIds: number[];
  date: string;
  requestedAt: string;
  destinationUrl: string;
}

/**
 * Persists pending synchronization state during iOS shortcut round-trips.
 */
export function saveAeroPendingSync(
  pending: AeroPendingSync,
  storage?: StorageLike | Pick<Storage, 'setItem'> | null,
): void {
  const target = storage ?? userScopedStorage(typeof localStorage !== 'undefined' ? localStorage : null);
  if (target) {
    target.setItem(AERO_PENDING_SYNC_STORAGE_KEY, JSON.stringify(pending));
  }
}

/**
 * Restores pending synchronization state, sanitizing malformed entries.
 */
export function loadAeroPendingSync(
  storage?: StorageLike | Pick<Storage, 'getItem'> | null,
): AeroPendingSync | null {
  const target = storage ?? userScopedStorage(typeof localStorage !== 'undefined' ? localStorage : null);
  if (!target) return null;
  const raw = target.getItem(AERO_PENDING_SYNC_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (
      !Array.isArray(parsed.launchIds) ||
      !parsed.launchIds.every((id: unknown) => typeof id === 'number')
    ) {
      return null;
    }
    if (typeof parsed.date !== 'string' || !parsed.date) return null;
    if (typeof parsed.requestedAt !== 'string' || !parsed.requestedAt) return null;
    if (typeof parsed.destinationUrl !== 'string' || !parsed.destinationUrl) return null;
    return {
      launchIds: parsed.launchIds,
      date: parsed.date,
      requestedAt: parsed.requestedAt,
      destinationUrl: parsed.destinationUrl,
    };
  } catch {
    return null;
  }
}

/**
 * Clears pending synchronization state.
 */
export function clearAeroPendingSync(
  storage?: StorageLike | Pick<Storage, 'removeItem'> | null,
): void {
  const target = storage ?? userScopedStorage(typeof localStorage !== 'undefined' ? localStorage : null);
  if (target) {
    target.removeItem(AERO_PENDING_SYNC_STORAGE_KEY);
  }
}
