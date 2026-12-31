import { PRODUCTION_PUBLIC_ORIGIN } from '../integration/aero.bridge-security.js';

/**
 * Origen público de Trindade, resuelto en cada consulta.
 *
 * Production has one outside address and PUBLIC_APP_URL is only a way to declare it, never to silently move
 * the APK or the web link to another host. Development and tests derive the origin of the running server so a
 * local share screen does not advertise the production domain.
 */
export type PublicAppUrlEnvironment = Record<string, string | undefined>;

function normalizedConfiguredOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    if (parsed.pathname.replace(/\/+$/, '') !== '') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function resolvePublicAppOrigin(env: PublicAppUrlEnvironment = process.env): string {
  const configured = normalizedConfiguredOrigin(env.PUBLIC_APP_URL || env.APP_URL || '');
  if (configured) return configured;
  if (env.NODE_ENV === 'production') return PRODUCTION_PUBLIC_ORIGIN;
  return `http://localhost:${env.PORT || '3000'}`;
}

export function trindadeApkDownloadUrl(env: PublicAppUrlEnvironment = process.env): string {
  return `${resolvePublicAppOrigin(env)}/api/app/download-apk`;
}
