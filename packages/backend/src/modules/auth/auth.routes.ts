import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { defaultAuthAdmissionLimiter, type AuthAdmissionLimiter } from './auth.admission-limiter.js';
import { log as auditLog } from '../audit/audit.service.js';
import {
  changePasswordSchema,
  loginSchema,
  logoutSchema,
  reauthSchema,
  refreshSessionSchema,
  registerSchema,
  REGISTER_NEUTRAL_MESSAGE,
  updateProfileSchema,
} from './auth.schema.js';
import {
  defaultRegistrationRateLimiter,
  normalizeDisplayName,
  normalizeUsername,
  type RegistrationRateLimiter,
} from './auth.rate-limiter.js';
import {
  isBootstrapRequired,
  registerWorkerUser,
} from './auth.service.js';
import { verifyOwnReauth } from './reauth.service.js';
import {
  issueSession,
  revokeSession,
  sessionOwnerId,
  revokeUserSessions,
  rotateSession,
} from './auth.sessions.service.js';
import {
  clearRefreshCookie,
  clientKindOf,
  crossSiteRefusal,
  refreshCookieFrom,
  registerRefreshCookieSupport,
  resolveRefreshCookieSecure,
  setRefreshCookie,
  type RefreshCookieSettings,
} from './auth.cookies.js';

/**
 * Access-token lifetime in seconds. Short by design: an access token is stateless and
 * cannot be revoked, so the refresh token carries the session and this short lifetime caps
 * how long a leaked access token stays useful.
 */
// Two hours: a count takes as long as the shelf takes, and a token that expires in the middle of one
// logs an operator out with the boxes half written. The refresh token still bounds the session.
const ACCESS_TOKEN_TTL_SECONDS = 2 * 60 * 60;

const DEFAULT_REFRESH_TOKEN_TTL_DAYS = 30;

export interface AuthRoutesOptions {
  jwtSecret: string;
  /** Refresh-token lifetime in days. Optional because test helpers register without it. */
  refreshTokenTtlDays?: number;
  /**
   * Resolves whether the database has the session table, called on the paths that need it.
   * Defaults to a positive answer so test helpers that register without it exercise the normal
   * path; `server.ts` passes `createSessionStoreCheck`, which cannot answer "absent" for a table
   * that has since appeared.
   */
  sessionStoreAvailable?: () => boolean;
  /** Rate limiter and admission controller for public worker registration. */
  rateLimiter?: RegistrationRateLimiter;
  authAdmissionLimiter?: AuthAdmissionLimiter;
  /**
   * Whether the refresh cookie must carry `Secure`. Defaults to the deployment's own answer: HTTPS app URL,
   * or a production run, with `AUTH_COOKIE_INSECURE=true` as the only opt-out for a plain-HTTP install.
   */
  cookieSecure?: boolean;
  /**
   * Origins a browser may legitimately call the API from. Only used to recognise a same-origin session
   * request: an `Origin` that is neither this host nor one of these is a cross-site refresh and is refused.
   */
  allowedOrigins?: readonly string[];
}

interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  display_name: string;
  is_active: number;
  role: string;
  security_version: number;
  must_change_password?: number;
}

export async function authRoutes(fastify: FastifyInstance, options: AuthRoutesOptions) {
  const refreshTokenTtlDays = options.refreshTokenTtlDays ?? DEFAULT_REFRESH_TOKEN_TTL_DAYS;
  const sessionStoreAvailable = options.sessionStoreAvailable ?? (() => true);
  const rateLimiter = options.rateLimiter ?? defaultRegistrationRateLimiter;
  const admissionLimiter = options.authAdmissionLimiter ?? defaultAuthAdmissionLimiter;
  const allowedOrigins = options.allowedOrigins ?? [];
  const cookieSettings: RefreshCookieSettings = {
    secure: options.cookieSecure ?? resolveRefreshCookieSecure({
      appUrl: process.env.PUBLIC_APP_URL || process.env.APP_URL,
      nodeEnv: process.env.NODE_ENV,
      allowInsecure: process.env.AUTH_COOKIE_INSECURE,
    }),
    maxAgeSeconds: Math.floor(refreshTokenTtlDays * 24 * 60 * 60),
  };

  // The cookie parser has to exist before the handlers below read `request.cookies`. `server.ts` registers it
  // for the whole API; a test app that mounts only these routes gets it here instead.
  await registerRefreshCookieSupport(fastify);

  function refuseAdmission(reply: FastifyReply, retryAfterSeconds: number) {
    return reply.header('Retry-After', String(retryAfterSeconds)).status(429).send({
      error: 'Too many requests',
    });
  }

  /**
   * Refuse a session request with an operator-facing reason instead of letting the driver error
   * escape: on `/api/auth/refresh`, which is unauthenticated, that error would reach an anonymous
   * caller and name an internal table.
   */
  function refuseWithoutSessionStore(request: FastifyRequest, reply: FastifyReply) {
    request.log.error(
      'auth_sessions is missing: refusing a session request instead of surfacing a driver error',
    );
    return reply.status(503).send({
      error: 'This database has no session store yet. Run db:migrate, then sign in again.',
    });
  }

  fastify.post(
    '/login',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parse = loginSchema.safeParse(request.body);

      if (!parse.success) {
        return reply.status(400).send({
          error: 'Invalid input',
          details: parse.error.flatten(),
        });
      }

      const { username, password } = parse.data;
      const admission = admissionLimiter.login(username);
      if (!admission.allowed) return refuseAdmission(reply, admission.retryAfterSeconds);
      const db = fastify.db;

      if (!sessionStoreAvailable()) return refuseWithoutSessionStore(request, reply);

      const selectByUsername = db.prepare(
        `SELECT u.id, u.username, u.password_hash, u.display_name,
                u.is_active, u.security_version, u.must_change_password, r.name AS role
         FROM users u
         JOIN roles r ON u.role_id = r.id
         WHERE u.username = ?`
      );

      // Resolve the account by the exact spelling the caller typed first. Administrator tooling
      // stores usernames verbatim, so a legacy mixed-case account keeps logging in with its own
      // spelling. Only when no account carries the typed spelling fall back to the normalized
      // (trimmed, lowercase) form that public registration stores. Exact first also prevents
      // account confusion when two accounts exist that differ only by case: a typed spelling that
      // matches one of them resolves to that account and never falls through to its case twin.
      let user = selectByUsername.get(username) as UserRow | undefined;
      if (!user) {
        const normalizedUsername = normalizeUsername(username);
        if (normalizedUsername !== username) {
          user = selectByUsername.get(normalizedUsername) as UserRow | undefined;
        }
      }

      if (!user || !user.is_active) {
        return reply.status(401).send({ error: 'Invalid credentials' });
      }

      if (!admissionLimiter.acquireCompare()) return refuseAdmission(reply, 1);
      let valid: boolean;
      try {
        valid = await bcrypt.compare(password, user.password_hash);
      } finally {
        admissionLimiter.releaseCompare();
      }

      if (!valid) {
        return reply.status(401).send({ error: 'Invalid credentials' });
      }

      // bcrypt yields. Re-read the credential and the authority inside the same write lock
      // that creates the session, so a password replaced, an account deactivated, or a role
      // changed while the comparison was pending cannot survive into the issued token.
      const issued = db.transaction(() => {
        const current = db
          .prepare(
            `SELECT u.id, u.username, u.password_hash, u.is_active, u.security_version, u.must_change_password,
                    r.name AS role
             FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`
          )
          .get(user.id) as UserRow | undefined;
        if (!current || current.is_active !== 1 || current.password_hash !== user.password_hash ||
            !Number.isSafeInteger(current.security_version) || current.security_version <= 0) {
          return null;
        }

        // Session and token are minted from `current`, so both describe the account as it is
        // now rather than as it looked before the comparison yielded.
        const refreshToken = issueSession(db, current.id, refreshTokenTtlDays, request.ip);
        const token = jwt.sign(
          { sub: current.id, username: current.username, role: current.role,
            security_version: current.security_version },
          options.jwtSecret,
          { expiresIn: ACCESS_TOKEN_TTL_SECONDS }
        );
        return { current, refreshToken, token };
      }).immediate();

      if (!issued) {
        return reply.status(401).send({ error: 'Invalid credentials' });
      }

      const { current, refreshToken, token } = issued;

      // The browser gets the session as a cookie it cannot read; the phone gets it in the body, which is the
      // only channel it has. Sending both to the browser would put the token back within reach of any script.
      const webClient = clientKindOf(request) === 'web' || Boolean(refreshCookieFrom(request));
      if (webClient) setRefreshCookie(reply, refreshToken, cookieSettings);

      try {
        auditLog(fastify.db, {
          userId: current.id,
          action: 'login',
          entityType: 'auth',
          ipAddress: request.ip,
        });
      } catch (err) {
        request.log.warn({ err, userId: current.id }, 'Login succeeded but its audit record could not be persisted');
      }

      return reply.send({
        token,
        ...(webClient
          ? {}
          : { refreshToken }),
        expiresIn: ACCESS_TOKEN_TTL_SECONDS,
        user: {
          id: current.id,
          username: current.username,
          role: current.role,
          must_change_password: current.must_change_password === 1,
        },
      });
    }
  );

  // POST /api/auth/refresh — exchange a refresh token for a new session pair.
  //
  // Deliberately unauthenticated: a client refreshes precisely because its access token
  // has expired, so demanding a valid one would make the endpoint unusable.
  fastify.post(
    '/refresh',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parse = refreshSessionSchema.safeParse(request.body ?? {});

      if (!parse.success) {
        return reply.status(400).send({
          error: 'Invalid input',
          details: parse.error.flatten(),
        });
      }

      // Two channels present the session here: the browser's cookie and, for the native app, the body. The
      // cookie is checked first because it is the one a browser sends on its own -- and precisely because a
      // browser sends it on its own, a request it labels as cross-site is refused before the token is used.
      const cookieToken = refreshCookieFrom(request);
      if (cookieToken) {
        const refusal = crossSiteRefusal(request, allowedOrigins);
        if (refusal) {
          request.log.warn('Refused a cross-site refresh authenticated by cookie');
          return reply.status(403).send({ error: refusal.message, code: refusal.code });
        }
      }

      const presentedToken = cookieToken ?? parse.data.refreshToken;
      if (!presentedToken) {
        return reply.status(401).send({ error: 'Invalid or expired session' });
      }

      const admission = admissionLimiter.refresh(presentedToken);
      if (!admission.allowed) return refuseAdmission(reply, admission.retryAfterSeconds);
      if (!sessionStoreAvailable()) return refuseWithoutSessionStore(request, reply);

      const result = rotateSession(fastify.db, presentedToken, refreshTokenTtlDays, request.ip);

      if (result.outcome !== 'rotated') {
        if (result.outcome === 'reused-within-grace') {
          // A retry of a rotation whose response was lost, or two documents of the same browser refreshing at
          // once. The family is left alone and this caller is re-authenticated with an access token: refusing it
          // with 401 is indistinguishable from an expired session on the client, which then signs the operator
          // out in the middle of a screen. No refresh token is returned and the cookie is not touched -- the
          // winning request already stored the live one.
          request.log.warn('Refresh token presented shortly after rotation; re-authenticating the caller');
          const retried = jwt.sign(
            { sub: result.userId, username: result.username, role: result.role,
              security_version: result.securityVersion },
            options.jwtSecret,
            { expiresIn: ACCESS_TOKEN_TTL_SECONDS },
          );
          return reply.send({ token: retried, expiresIn: ACCESS_TOKEN_TTL_SECONDS, must_change_password: result.mustChangePassword });
        }
        // Every failure answers identically so a caller cannot probe whether a token
        // existed, had expired, or had been revoked. The reason is logged, not written to
        // the audit table: this path is unauthenticated, and persisting a row per attempt
        // would let one leaked token amplify into unbounded writes.
        request.log.warn({ outcome: result.outcome }, 'Refresh token rejected');

        return reply.status(401).send({ error: 'Invalid or expired session' });
      }

      // Signed from the authority the rotation captured, not from a second query that could
      // observe a later state than the session it accompanies.
      const token = jwt.sign(
        { sub: result.userId, username: result.username, role: result.role,
          security_version: result.securityVersion },
        options.jwtSecret,
        { expiresIn: ACCESS_TOKEN_TTL_SECONDS }
      );

      // A browser session stays in the browser's cookie: either it presented that cookie, or it declared
      // itself and is migrating out of the body. Re-setting it is also what drops the old cookie value, so the
      // rotated token replaces the one the browser held.
      const cookieSession = Boolean(cookieToken) || clientKindOf(request) === 'web';
      if (cookieSession) {
        setRefreshCookie(reply, result.refreshToken, cookieSettings);
      }

      try {
        auditLog(fastify.db, {
          userId: result.userId,
          action: 'refresh',
          entityType: 'auth',
          ipAddress: request.ip,
        });
      } catch (err) {
        request.log.warn(
          { err, userId: result.userId },
          'Session refreshed but its audit record could not be persisted'
        );
      }

      return reply.send({
        token,
        // The browser's new session token travels in the cookie and nowhere else. The phone, which presents
        // the token in the body, receives the rotated one the same way: it has no other place to keep it.
        ...(cookieSession ? {} : { refreshToken: result.refreshToken }),
        expiresIn: ACCESS_TOKEN_TTL_SECONDS,
        must_change_password: result.mustChangePassword,
      });
    }
  );

  // GET /api/auth/me — returns the current authenticated user
  fastify.get(
    '/me',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const db = fastify.db;
      const { sub } = request.user!;

      const user = db
        .prepare(
          `SELECT u.id, u.username, u.display_name, u.must_change_password, r.name AS role
           FROM users u
           JOIN roles r ON u.role_id = r.id
           WHERE u.id = ?`
        )
        .get(sub) as
        | { id: number; username: string; display_name: string; role: string; must_change_password: number }
        | undefined;

      if (!user) {
        return reply.status(404).send({ error: 'User not found' });
      }

      return reply.send({ user: { ...user, must_change_password: user.must_change_password === 1 } });
    }
  );

  // GET /api/auth/profile — returns only the current authenticated user's profile
  fastify.get(
    '/profile',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const user = fastify.db
        .prepare(
          `SELECT u.id, u.username, u.display_name, u.must_change_password, r.name AS role
           FROM users u
           JOIN roles r ON u.role_id = r.id
           WHERE u.id = ?`
        )
        .get(request.user!.sub) as
        | { id: number; username: string; display_name: string; role: string; must_change_password: number }
        | undefined;

      if (!user) {
        return reply.status(404).send({ error: 'User not found' });
      }

      return reply.send({ user: { ...user, must_change_password: user.must_change_password === 1 } });
    }
  );

  // PATCH /api/auth/profile — updates only the current authenticated user's profile
  fastify.patch(
    '/profile',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parse = updateProfileSchema.safeParse(request.body);
      if (!parse.success) {
        return reply.status(400).send({
          error: 'Invalid input',
          details: parse.error.flatten(),
        });
      }

      const updates: string[] = [];
      const params: unknown[] = [];
      if (parse.data.display_name !== undefined) {
        updates.push('display_name = ?');
        params.push(parse.data.display_name);
      }

      if (updates.length > 0) {
        updates.push("updated_at = datetime('now')");
        params.push(request.user!.sub);
        try {
          fastify.db
            .prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`)
            .run(...params);
        } catch (err: any) {
          throw err;
        }

        auditLog(fastify.db, {
          userId: request.user!.sub,
          action: 'update',
          entityType: 'user',
          entityId: request.user!.sub,
          ipAddress: request.ip,
          details: { profile: true },
        });
      }

      const user = fastify.db
        .prepare(
          `SELECT u.id, u.username, u.display_name, u.must_change_password, r.name AS role
           FROM users u
           JOIN roles r ON u.role_id = r.id
           WHERE u.id = ?`
        )
        .get(request.user!.sub) as
        | { id: number; username: string; display_name: string; role: string; must_change_password: number }
        | undefined;

      if (!user) {
        return reply.status(404).send({ error: 'User not found' });
      }

      return reply.send({ user: { ...user, must_change_password: user.must_change_password === 1 } });
    }
  );

  // POST /api/auth/change-password — change current user's password
  fastify.post(
    '/change-password',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parse = changePasswordSchema.safeParse(request.body);

      if (!parse.success) {
        return reply.status(400).send({
          error: 'Invalid input',
          details: parse.error.flatten(),
        });
      }

      // Guarded for the same reason as login and refresh, and placed before the password UPDATE
      // on purpose: without it the handler would change the credential and only then throw on the
      // missing session table, leaving the password replaced with no session revoked.
      if (!sessionStoreAvailable()) return refuseWithoutSessionStore(request, reply);

      const { currentPassword, newPassword } = parse.data;
      const userId = request.user!.sub;
      const db = fastify.db;

      const user = db
        .prepare('SELECT password_hash, security_version FROM users WHERE id = ?')
        .get(userId) as { password_hash: string; security_version: number } | undefined;

      if (!user) {
        return reply.status(404).send({ error: 'User not found' });
      }

      const valid = await bcrypt.compare(currentPassword, user.password_hash);
      if (!valid) {
        return reply.status(400).send({ error: 'Invalid current password' });
      }
      if (newPassword === currentPassword) {
        return reply.status(400).send({ error: 'New password must differ from the current password', code: 'auth.password_same_as_current' });
      }

      const newHash = bcrypt.hashSync(newPassword, 10);

      // `bcrypt.compare` yields, so another request may already have changed this account by the
      // time it resolves. Every fact the change depends on is therefore re-read inside the same
      // write lock that performs it: the hash that was compared against, the version read before
      // the comparison, the version the caller's own token was minted under, and the active state.
      // The loser of such a race is refused instead of silently overwriting the winner's password.
      const changed = db.transaction(() => {
        const current = db
          .prepare('SELECT password_hash, security_version, is_active FROM users WHERE id = ?')
          .get(userId) as { password_hash: string; security_version: number; is_active: number } | undefined;
        if (
          !current ||
          current.is_active !== 1 ||
          current.password_hash !== user.password_hash ||
          current.security_version !== user.security_version ||
          current.security_version !== request.user!.security_version
        ) {
          return false;
        }

        // The credential and the death of every session minted from it commit together. The version
        // bump alone would leave a live refresh token able to mint a fresh access token under the
        // new credential; the revocation alone would leave the old access token valid. If
        // revocation throws, the transaction rolls back and the old password survives intact.
        db.prepare(
          "UPDATE users SET password_hash = ?, must_change_password = 0, security_version = security_version + 1, updated_at = datetime('now') WHERE id = ?"
        ).run(newHash, userId);
        // Other devices must re-authenticate instead of riding a token minted under the password
        // that was just replaced.
        revokeUserSessions(db, userId);
        return true;
      }).immediate();

      if (!changed) {
        return reply.status(409).send({ error: 'Password or account changed; sign in again' });
      }

      // Audit is best-effort: the credential is replaced and the sessions are revoked, so failing
      // the response over a log write would report the change as unsuccessful and invite a retry
      // with a session that no longer exists.
      try {
        auditLog(fastify.db, {
          userId: userId,
          action: 'update',
          entityType: 'user',
          entityId: userId,
          ipAddress: request.ip,
        });
      } catch (err) {
        request.log.warn({ err, userId }, 'Password changed but its audit record could not be persisted');
      }

      return reply.send({ success: true });
    }
  );

  // POST /api/auth/reauth — contraseña de cuenta actual, cualquier rol.
  // Android lo usa antes de cambiar su propia credencial ERP local; la web manda la
  // contraseña en el propio cuerpo del cambio del cofre. No emite tokens ni
  // extiende la sesión: un sí suelto no deja ventana que otra petición aproveche.
  fastify.post(
    '/reauth',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parse = reauthSchema.safeParse(request.body);
      if (!parse.success) {
        return reply.status(400).send({
          error: 'Informe sua senha atual para confirmar.',
          code: 'auth.reauth_failed',
        });
      }
      const outcome = await verifyOwnReauth(
        fastify.db,
        { sub: request.user!.sub, role: request.user!.role },
        parse.data.password,
      );
      try {
        auditLog(fastify.db, {
          userId: request.user!.sub,
          action: outcome.ok ? 'reauth' : 'reauth_failed',
          entityType: 'user',
          entityId: request.user!.sub,
          ipAddress: request.ip,
        });
      } catch (err) {
        request.log.warn({ err, userId: request.user!.sub }, 'Reauth audit record could not be persisted');
      }
      if (!outcome.ok) {
        if (outcome.retryAfterSeconds) reply.header('Retry-After', String(outcome.retryAfterSeconds));
        return reply.status(outcome.status).send({ error: outcome.message, code: outcome.code });
      }
      return reply.send({ ok: true, role: request.user!.role });
    }
  );

  // POST /api/auth/logout — end this session and record the logout event.
  fastify.post(
    '/logout',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      // A body is optional: the web client sends none at all.
      const parse = logoutSchema.safeParse(request.body ?? {});
      if (!parse.success) {
        return reply.status(400).send({
          error: 'Invalid input',
          details: parse.error.flatten(),
        });
      }

      // Ends only the session this client is holding. Other devices stay logged in, which is why
      // this is not `revokeUserSessions`: logging out on a phone must not end the desktop's session.
      //
      // The browser holds its session in the cookie, so that is the token to end, and a cross-site
      // request that got this far is refused for the same reason a refresh is.
      const cookieToken = refreshCookieFrom(request);
      if (cookieToken) {
        const refusal = crossSiteRefusal(request, allowedOrigins);
        if (refusal) {
          request.log.warn('Refused a cross-site logout authenticated by cookie');
          return reply.status(403).send({ error: refusal.message, code: refusal.code });
        }
      }

      const revokedToken = cookieToken ?? parse.data.refreshToken;
      if (revokedToken) {
        if (sessionStoreAvailable()) {
          // End the session this caller is holding, and no other. A token that belongs to a
          // different account is refused instead of revoked: otherwise any authenticated caller
          // could sign somebody else out with a token it happens to possess.
          if (sessionOwnerId(fastify.db, revokedToken) === request.user!.sub) {
            revokeSession(fastify.db, revokedToken);
          } else {
            request.log.warn('Logout refused session revocation: the presented token belongs to another account');
          }
        } else {
          // Nothing to revoke without the table, so the caller still gets a success: the state it
          // wants already holds. The skip is logged rather than silent, because a client that
          // believes it signed out should not leave an operator with no trace of the opposite.
          request.log.warn('Logout skipped session revocation: this database has no session store');
        }
      }

      auditLog(fastify.db, {
        userId: request.user!.sub,
        action: 'logout',
        entityType: 'auth',
        ipAddress: request.ip,
      });

      // The cookie goes even when it arrived empty, so a browser that declares itself never keeps a stale one.
      if (cookieToken || clientKindOf(request) === 'web') clearRefreshCookie(reply, cookieSettings);

      return reply.send({ success: true });
    }
  );

  // POST /api/auth/register — public worker self-registration pending admin approval
  fastify.post(
    '/register',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parse = registerSchema.safeParse(request.body);
      if (!parse.success) {
        return reply.status(400).send({
          error: 'Invalid input',
          details: parse.error.flatten(),
        });
      }

      const { username, display_name, password } = parse.data;
      const normalizedUsername = normalizeUsername(username);

      // 1. Admission control: bounded global and normalized username rate limits
      // before CPU-intensive work. Never trusts X-Forwarded-For or wildcard trustProxy.
      const rateLimitCheck = rateLimiter.checkAndRecordAttempt(normalizedUsername);
      if (!rateLimitCheck.allowed) {
        reply.header('Retry-After', rateLimitCheck.retryAfterSeconds);
        return reply.status(429).send({
          error: 'Limite de solicitações excedido. Tente novamente mais tarde.',
        });
      }

      // 2. Critical bootstrap invariant: when users table is empty, reject registration
      // without inserting so first-run administrator setup cannot be preempted.
      if (isBootstrapRequired(fastify.db)) {
        return reply.status(409).send({
          error: 'A configuração inicial do administrador é necessária antes de registrar usuários.',
        });
      }

      // 3. Admission control: concurrent hash cap to bound bcrypt CPU load
      if (!rateLimiter.tryAcquireHashSlot()) {
        return reply.status(429).send({
          error: 'Muitas solicitações simultâneas. Tente novamente em instantes.',
        });
      }

      try {
        const passwordHash = await bcrypt.hash(password, 10);
        const result = registerWorkerUser(fastify.db, {
          username: normalizedUsername,
          displayName: normalizeDisplayName(display_name),
          passwordHash,
          ipAddress: request.ip,
          logger: request.log,
        });

        if (result.outcome === 'bootstrap_required') {
          return reply.status(409).send({
            error: 'A configuração inicial do administrador é necessária antes de registrar usuários.',
          });
        }
      } catch (err: any) {
        request.log.error({ err }, 'Unexpected database error during worker registration');
        return reply.status(500).send({
          error: 'Erro interno ao processar a solicitação.',
        });
      } finally {
        rateLimiter.releaseHashSlot();
      }

      // Both newly created accounts and duplicate usernames return the same neutral
      // conditional response without falsely promising creation.
      return reply.status(200).send({
        message: REGISTER_NEUTRAL_MESSAGE,
      });
    }
  );
}
