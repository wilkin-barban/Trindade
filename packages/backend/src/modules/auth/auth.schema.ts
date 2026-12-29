import { z } from 'zod';
import { WEAK_PASSWORDS } from './weak-passwords.js';

/**
 * Auth request schemas.
 *
 * These live here rather than inline in the route handlers because the contract
 * generator imports them. An inline schema is invisible outside its route file, which is
 * exactly why auth was the one module with no machine-readable request description while
 * admin, loading and reports already had their own `*.schema.ts`.
 */

export const loginSchema = z.object({
  username: z.string().min(1, 'Username is required'),
  password: z.string().min(1, 'Password is required'),
});

export type LoginBody = z.infer<typeof loginSchema>;

const passwordSegmenter = new Intl.Segmenter('und', { granularity: 'grapheme' });

const weakPasswords = new Set(WEAK_PASSWORDS);

/**
 * The single rule for every password the system accepts or sets.
 *
 * Graphemes count visible characters, so a combining accent or an emoji sequence is one
 * character rather than several UTF-16 units. The byte bound is measured on the original
 * input: bcrypt silently truncates at 72 bytes, and refusing the input is the only way to
 * avoid storing a shorter credential than the operator typed. Input is never trimmed or
 * normalized, so a passphrase keeps exactly the characters it was given, and the weak list
 * is compared case-insensitively against the whole value rather than against its parts.
 *
 * Exported because the admin module provisions the same kind of credential.
 */
export const passwordPolicy = z
  .string()
  .min(15, 'Password must be at least 15 visible graphemes')
  .max(72, 'Password must not exceed 72 bytes')
  .refine(
    (val) => val.length < 15 || val.length > 72 || Array.from(passwordSegmenter.segment(val)).length >= 15,
    'Password must be at least 15 visible graphemes',
  )
  .refine(
    (val) => val.length > 72 || Buffer.byteLength(val, 'utf8') <= 72,
    'Password must not exceed 72 bytes',
  )
  .refine(
    (val) => !weakPasswords.has(val.toLowerCase()),
    'Password is too common; choose another passphrase',
  )
  .describe('At least 15 Unicode graphemes (Intl.Segmenter), at most 72 original UTF-8 bytes; input unchanged.');

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: passwordPolicy,
});

export type ChangePasswordBody = z.infer<typeof changePasswordSchema>;

/**
 * Reautenticación de Administrador (Fase 3): la contraseña de cuenta actual,
 * nada más. La respuesta no lleva tokens nuevos: solo confirma, en el momento,
 * que quien pide el cambio de credencial ERP es el Administrador de la sesión.
 */
export const reauthSchema = z
  .object({
    password: z.string().min(1, 'Password is required').max(256),
  })
  .strict();

export type ReauthBody = z.infer<typeof reauthSchema>;

export const ReauthResponseSchema = z
  .object({
    ok: z.literal(true),
    role: z.string(),
  })
  .strict();

export const updateProfileSchema = z
  .object({
    display_name: z.string().min(1, 'Display name is required').optional(),
  })
  .strict();

export type UpdateProfileBody = z.infer<typeof updateProfileSchema>;

export const refreshSessionSchema = z.object({
  /**
   * Optional on purpose: the browser presents its session in the refresh cookie and posts no body, while the
   * native app, which has no cookie jar, keeps sending the token here. A request that carries neither is
   * refused by the route with the same 401 an expired token gets.
   */
  refreshToken: z.string().min(1, 'Refresh token is required').optional(),
});

export type RefreshSessionBody = z.infer<typeof refreshSessionSchema>;

/**
 * Logout carries the refresh token of the session being ended, and only that.
 *
 * `refreshToken` is optional on purpose: the web client posts with an Authorization
 * header and no body at all, and that request must keep succeeding. The object is not
 * strict either, so an unexpected extra field cannot turn a logout into an error. A
 * present-but-invalid `refreshToken` does fail, because silently not revoking a session
 * is worse than telling the client its payload was wrong.
 */
export const logoutSchema = z.object({
  refreshToken: z.string().min(1).optional(),
});

export type LogoutBody = z.infer<typeof logoutSchema>;

export const setupSchema = z
  .object({
    username: z.string().trim().min(1),
    displayName: z.string().trim().min(1),
    password: passwordPolicy,
  })
  .strict();

export type SetupBody = z.infer<typeof setupSchema>;

export const registerSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(1, 'Username is required')
      .max(50, 'Username must not exceed 50 characters'),
    display_name: z
      .string()
      .trim()
      .min(1, 'Display name is required')
      .max(100, 'Display name must not exceed 100 characters'),
    password: passwordPolicy,
  })
  .strict();

export type RegisterBody = z.infer<typeof registerSchema>;

// ---- Response Schemas ----
//
// Response shapes are schemas rather than TypeScript interfaces so the contract generator
// can read them and so tests can validate what a route actually returns. An interface can
// describe a response the code never produces and nothing would notice, which is the drift
// a machine-readable contract exists to prevent. They are `.strict()`, so a route returning
// an undocumented field fails a test instead of drifting past the document.
//
// `SuccessResponseSchema` lives in `contracts/common.schema.ts` because loading returns it
// too.

export const AuthUserSchema = z
  .object({
    id: z.number().int(),
    username: z.string(),
    role: z.string(),
    must_change_password: z.boolean(),
  })
  .strict();

export const AuthProfileSchema = z
  .object({
    id: z.number().int(),
    username: z.string(),
    display_name: z.string(),
    role: z.string(),
    must_change_password: z.boolean(),
  })
  .strict();

export const LoginResponseSchema = z
  .object({
    token: z.string(),
    /** Present for native clients, which keep the session in the body; the web receives it as a cookie. */
    refreshToken: z.string().optional(),
    expiresIn: z.number().int().positive(),
    user: AuthUserSchema,
  })
  .strict();

export const RefreshResponseSchema = z
  .object({
    token: z.string(),
    /** Rotated session token for native clients; the web receives the rotated cookie instead. */
    refreshToken: z.string().optional(),
    expiresIn: z.number().int().positive(),
    must_change_password: z.boolean(),
  })
  .strict();

export const ProfileResponseSchema = z.object({ user: AuthProfileSchema }).strict();

export const SetupStatusResponseSchema = z.object({ setupRequired: z.boolean() }).strict();

export const SetupResponseSchema = z
  .object({
    success: z.literal(true),
    userId: z.number().int(),
  })
  .strict();

export const RegisterResponseSchema = z
  .object({
    message: z.string(),
  })
  .strict();

export type RegisterResponse = z.infer<typeof RegisterResponseSchema>;

export const REGISTER_NEUTRAL_MESSAGE =
  'Solicitação de cadastro recebida. Se o acesso for aprovado pelo administrador, a conta será ativada. Entre em contato com a administração se não conseguir acessar.';
