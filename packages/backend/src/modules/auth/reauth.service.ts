import bcrypt from 'bcryptjs';
import type Database from 'better-sqlite3';

/**
 * Reautenticación con la contraseña de cuenta actual (Fase 3, 9A).
 *
 * La sesión prueba quién entró; la contraseña actual prueba que sigue siendo
 * esa persona frente a la pantalla cuando se toca una credencial sensible
 * (cofre ERP web, credencial local de Android). No emite tokens ni extiende la
 * sesión: solo responde sí/no, y cada cambio sensible la vuelve a exigir en su
 * propio cuerpo (`current_password`), así un `reauth` suelto no deja una
 * ventana abierta que otra petición pueda aprovechar.
 */
export async function verifyCurrentPassword(
  db: Database.Database,
  userId: number,
  password: unknown,
): Promise<boolean> {
  if (typeof password !== 'string' || password === '' || password.length > 256) return false;
  const user = db
    .prepare('SELECT password_hash, is_active FROM users WHERE id = ?')
    .get(userId) as { password_hash: string; is_active: number } | undefined;
  if (!user || user.is_active !== 1) return false;
  try {
    return await bcrypt.compare(password, user.password_hash);
  } catch {
    return false;
  }
}

export const REAUTH_ERROR_CODES = {
  ADMIN_REQUIRED: 'auth.admin_required',
  INVALID_PASSWORD: 'auth.reauth_failed',
} as const;

/**
 * Freno a la adivinación con token robado: 10 fallos en 15 minutos por cuenta
 * bloquean la reautenticación (429) hasta que la ventana pasa. Los aciertos no
 * cuentan y limpian el historial, así el uso legítimo repetido (guardar el
 * cofre varias veces) nunca se frena a sí mismo. En proceso, como el admission
 * limiter de login: un reinicio limpia la ventana, no la credencial.
 */
const REAUTH_FAILURE_LIMIT = 10;
const REAUTH_WINDOW_MS = 15 * 60_000;
const reauthFailures = new Map<number, number[]>();

function recentFailures(userId: number, now: number): number[] {
  const list = (reauthFailures.get(userId) ?? []).filter((at) => at > now - REAUTH_WINDOW_MS);
  if (list.length === 0) reauthFailures.delete(userId);
  else reauthFailures.set(userId, list);
  return list;
}

export type ReauthOutcome =
  | { ok: true }
  | { ok: false; status: 401 | 403 | 429; code: string; message: string; retryAfterSeconds?: number };

/**
 * La puerta de un cambio de credencial ERP propia: cualquier rol autenticado
 * confirma su contraseña de cuenta actual. Cada trabajador tiene su propio
 * usuario/senha Aero32; el Administrador no la conoce ni la coloca. La usan
 * `POST /api/auth/reauth` (Android) y el cofre web (`PUT`/`DELETE /settings`).
 */
export async function verifyOwnReauth(
  db: Database.Database,
  user: { sub: number; role: string },
  password: unknown,
): Promise<ReauthOutcome> {
  const now = Date.now();
  const failures = recentFailures(user.sub, now);
  if (failures.length >= REAUTH_FAILURE_LIMIT) {
    return {
      ok: false,
      status: 429,
      code: REAUTH_ERROR_CODES.INVALID_PASSWORD,
      message: 'Muitas tentativas de confirmação. Aguarde alguns minutos e tente de novo.',
      retryAfterSeconds: Math.max(1, Math.ceil((failures[0] + REAUTH_WINDOW_MS - now) / 1000)),
    };
  }
  const valid = await verifyCurrentPassword(db, user.sub, password);
  if (!valid) {
    failures.push(now);
    reauthFailures.set(user.sub, failures);
    return {
      ok: false,
      status: 401,
      code: REAUTH_ERROR_CODES.INVALID_PASSWORD,
      message: 'Senha da conta incorreta. Confirme sua senha atual para continuar.',
    };
  }
  reauthFailures.delete(user.sub);
  return { ok: true };
}

/** Solo para acciones sobre la credencial de otra cuenta (reset admin sin ver el valor). */
export async function verifyAdminReauth(
  db: Database.Database,
  user: { sub: number; role: string },
  password: unknown,
): Promise<ReauthOutcome> {
  if (user.role !== 'Administrador') {
    return {
      ok: false,
      status: 403,
      code: REAUTH_ERROR_CODES.ADMIN_REQUIRED,
      message: 'Somente um administrador pode redefinir a credencial do ERP de outra conta.',
    };
  }
  return verifyOwnReauth(db, user, password);
}
