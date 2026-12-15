import type { AeroBridgeActionName } from './aero.vault.schema.js';

/**
 * Destinos fijados del puente Scriptable.
 *
 * En producción no hay origen ni WebService configurables: el ticket sólo puede volver a
 * Trindade y el sobre sólo puede llamar al ERP de planta. Fuera de producción el origen
 * debe declararse con PUBLIC_APP_URL/APP_URL y un WebService distinto exige declarar su
 * valor exacto en AERO_DEV_WS_URL; ninguna de esas dos vías existe con NODE_ENV=production.
 */
export const PRODUCTION_PUBLIC_ORIGIN = 'https://trindademasas.duckdns.org';
export const PLANT_WS_URL = 'http://192.168.25.250:1453/api';

export type AeroBridgeEnvironment = Record<string, string | undefined>;

export function isProductionEnvironment(env: AeroBridgeEnvironment = process.env): boolean {
  return env.NODE_ENV === 'production';
}

/**
 * Origen público exacto, o null si la configuración intenta moverlo en producción.
 *
 * Un PUBLIC_APP_URL distinto en producción no se ignora en silencio: devolver null hace
 * que la ruta rechace antes de reclamar filas o acuñar el ticket, con un error accionable.
 */
export function resolvePinnedPublicOrigin(env: AeroBridgeEnvironment = process.env): string | null {
  if (isProductionEnvironment(env)) {
    const configured = env.PUBLIC_APP_URL || env.APP_URL;
    if (configured !== undefined && configured.trim() !== '') {
      try {
        const parsed = new URL(configured.trim());
        if (parsed.origin !== PRODUCTION_PUBLIC_ORIGIN || parsed.pathname.replace(/\/+$/, '') !== '' || parsed.search || parsed.hash || parsed.username || parsed.password) {
          return null;
        }
      } catch {
        return null;
      }
    }
    return PRODUCTION_PUBLIC_ORIGIN;
  }

  const configured = env.PUBLIC_APP_URL || env.APP_URL || `http://localhost:${env.PORT || '3000'}`;
  try {
    const parsed = new URL(configured.trim());
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function normalizeExactWsUrl(value: string): string | null {
  try {
    const parsed = new URL(value.trim());
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    const pathname = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${pathname}`;
  } catch {
    return null;
  }
}

/**
 * Normaliza ws_url sólo si es el ERP de planta (o el valor dev exacto declarado).
 * Se aceptan barras finales; no omitir /api, cambiar host/puerto, query ni credenciales.
 */
export function normalizePinnedWsUrl(
  value: string,
  env: AeroBridgeEnvironment = process.env,
): string | null {
  const normalized = normalizeExactWsUrl(value);
  if (normalized === PLANT_WS_URL) return PLANT_WS_URL;
  if (!isProductionEnvironment(env) && env.AERO_DEV_WS_URL) {
    const dev = normalizeExactWsUrl(env.AERO_DEV_WS_URL);
    if (dev !== null && normalized === dev) return dev;
  }
  return null;
}

const CALLBACK_PATHS = new Set([
  '/massas-launch',
  '/massas-history',
  '/salida',
  '/salida-history',
  '/reports',
  '/estoque',
  '/admin',
]);

function callbackPathAllowed(pathname: string): boolean {
  return CALLBACK_PATHS.has(pathname) || /^\/reports\/\d+(?:\/edit)?$/.test(pathname);
}

const ATTEMPT_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * Callback absoluto construido por el servidor desde una ruta de la lista blanca.
 * La query también es lista blanca. aero_attempt va antes de aero_data para no romper
 * el retorno inline de un Scriptable viejo que concatena el resultado al final.
 */
export function resolvePinnedBridgeCallbackUrl(
  action: AeroBridgeActionName,
  callbackPath: string | null,
  publicOrigin: string,
  attemptId: string,
): string | null {
  let base: URL;
  try {
    base = new URL(publicOrigin);
  } catch {
    return null;
  }
  if (base.origin !== publicOrigin) return null;

  const raw = callbackPath ?? '/massas-launch';
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || raw.includes('#')) return null;

  let target: URL;
  try {
    target = new URL(raw, base);
  } catch {
    return null;
  }
  if (target.origin !== base.origin || target.username || target.password || target.hash) return null;
  if (!callbackPathAllowed(target.pathname)) return null;

  const seen = new Set<string>();
  for (const [key, value] of target.searchParams.entries()) {
    if (seen.has(key)) return null;
    seen.add(key);
    if (key === 'date') {
      if (!validDate(value)) return null;
    } else if (key === 'tab') {
      if (value !== 'integration') return null;
    } else if (key === 'saida_attempt' || key === 'movimentos_attempt') {
      if (!ATTEMPT_PATTERN.test(value)) return null;
    } else if (key === 'aero_attempt') {
      if (value !== attemptId) return null;
    } else if (key === 'aero_action') {
      if (value !== action) return null;
    } else if (key === 'aero_data') {
      if (value !== '') return null;
    } else {
      return null;
    }
  }

  target.searchParams.delete('aero_action');
  target.searchParams.delete('aero_data');
  target.searchParams.delete('aero_attempt');
  target.searchParams.set('aero_attempt', attemptId);
  target.searchParams.set('aero_action', action);
  target.searchParams.set('aero_data', '');
  return target.toString();
}

/** Valida un callback ya guardado antes de quemar el ticket al canjearlo. */
export function isPinnedBridgeCallbackUrl(
  action: AeroBridgeActionName,
  callbackUrl: string,
  publicOrigin: string,
  attemptId: string | null,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(callbackUrl);
  } catch {
    return false;
  }
  if (parsed.origin !== publicOrigin) return false;
  const attempt = attemptId ?? parsed.searchParams.get('aero_attempt') ?? 'legacy-attempt';
  const rebuilt = resolvePinnedBridgeCallbackUrl(
    action,
    `${parsed.pathname}${parsed.search}`,
    publicOrigin,
    attempt,
  );
  return rebuilt === callbackUrl;
}
