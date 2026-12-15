export type SharePlatform = 'android' | 'ios' | 'both';

export interface ShareReleaseInfo {
  version: string;
  apkUrl: string;
  apkName?: string;
  webUrl: string;
}

export interface ShareCredentials {
  enabled: boolean;
  displayName?: string;
  username?: string;
  password?: string;
}

export interface ShareMessageParams {
  platform: SharePlatform;
  release: ShareReleaseInfo;
  credentials?: ShareCredentials;
  locale?: 'pt' | 'es';
}

export { formatPhoneMask, toWhatsAppNumber } from './phone';

/** The role a worker created from the share screen gets, and nothing else. */
export const QUICK_WORKER_ROLE_ID = 2;

/**
 * The login a display name suggests: lower-case, no accents, words glued together.
 *
 * It is a suggestion, not a rule — the admin can type over it — so it stays deliberately simple and strips
 * anything a login cannot carry instead of trying to transliterate it. The words are glued rather than joined
 * with a dot because the name often arrives from an ERP seat written in capitals (`JOAO H`), and a person
 * told their login is `joao.h` types a dot the phone keypad hides behind a second screen.
 */
export function deriveUsername(displayName: string): string {
  return String(displayName ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

export function buildShareMessage(params: ShareMessageParams): string {
  const { platform, release, credentials, locale = 'pt' } = params;
  const isEs = locale === 'es';

  const parts: string[] = [];

  const title = isEs ? '🥐 *Acceso a Trindade Massas*' : '🥐 *Acesso ao Trindade Massas*';
  parts.push(title);

  if (credentials?.displayName?.trim()) {
    const greeting = isEs
      ? `Hola, *${credentials.displayName.trim()}*! A continuación tienes tus accesos al sistema:`
      : `Olá, *${credentials.displayName.trim()}*! Seguem os seus acessos ao sistema:`;
    parts.push(greeting);
  } else {
    const intro = isEs
      ? 'A continuación tienes los accesos oficiales al sistema:'
      : 'Seguem os acessos oficiais ao sistema:';
    parts.push(intro);
  }

  if (platform === 'android' || platform === 'both') {
    const androidTitle = isEs ? '📱 *Aplicación Android:*' : '📱 *Aplicativo Android:*';
    const androidAction = isEs
      ? `Descarga e instala el APK oficial (${release.version}):`
      : `Baixe e instale o APK oficial (${release.version}):`;
    parts.push(`${androidTitle}\n${androidAction}\n${release.apkUrl}`);
  }

  if (platform === 'ios' || platform === 'both') {
    const webTitle = isEs
      ? '🌐 *Acceso Web (iPhone / Navegador):*'
      : '🌐 *Acesso Web (iPhone e Navegador):*';
    const webAction = isEs ? 'Ingresa por el enlace oficial:' : 'Acesse pelo link oficial:';
    parts.push(`${webTitle}\n${webAction}\n${release.webUrl}`);
  }

  if (credentials?.enabled && credentials.username?.trim()) {
    const credTitle = isEs ? '🔐 *Tus Credenciales:*' : '🔐 *Suas Credenciais:*';
    const userLabel = isEs ? 'Usuario' : 'Usuário';
    const passLabel = isEs ? 'Contraseña' : 'Senha';
    // Sin la temporal que devolvió el servidor no hay bloque de credenciales: prometer una clave antes de
    // crear o restablecer entregaría una contraseña que la cuenta no tiene.
    const passValue = credentials.password?.trim();
    if (passValue) {
      // The only password this message may carry is the temporary one the server just issued, and it
      // dies at the first sign-in: the line says so before the worker can treat it as their own.
      const mustChange = isEs
        ? 'Deberás cambiar esta contraseña temporal al entrar.'
        : 'Você deverá trocar esta senha temporária ao entrar.';
      parts.push(`${credTitle}\n${userLabel}: *${credentials.username.trim()}*\n${passLabel}: *${passValue}*\n${mustChange}`);
    }
  }

  const footer = isEs
    ? 'Cualquier duda o soporte, consulta a la administración.'
    : 'Qualquer dúvida ou suporte, procure a administração.';
  parts.push(footer);

  return parts.join('\n\n');
}
