import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';

/**
 * Persistent refresh-token sessions.
 *
 * Only the SHA-256 hash of a refresh token is ever stored. A leaked database read, a
 * stolen backup, or a log line must not hand anyone a usable credential, and hashing
 * keeps lookup an indexed equality check instead of a table scan. The digest is a plain
 * hash rather than a password KDF on purpose: a 256-bit random token has no guessable
 * structure, so there is nothing for a deliberately slow hash to slow down.
 *
 * Every refresh rotates the token and revokes its predecessor within one family
 * (`family_id`). That is what makes reuse detection possible, and it is why the two ways
 * a token can be dead are kept apart:
 *
 * - **Rotated away** (`replaced_by` set): the client that consumed it already holds its
 *   successor, so whoever presents it is not that client. The token leaked, and the
 *   whole family is revoked — unless the rotation is recent enough that a lost response is
 *   the more likely explanation, in which case only the caller is turned away.
 * - **Explicitly revoked** (logout, password change): the session simply ended. A client
 *   retrying after a logout must not be treated as an attacker, so the family is left
 *   alone.
 */

const TOKEN_BYTES = 32;

export type RotateSessionResult =
  /**
   * `rotated` carries the authority read inside the transaction that inserted the successor
   * session, so the caller can sign the new access token from that state rather than from a
   * later query or from the previous token's claims.
   */
  | { outcome: 'rotated'; userId: number; username: string; role: string; securityVersion: number; mustChangePassword: boolean; refreshToken: string }
  | { outcome: 'unknown' }
  | { outcome: 'expired' }
  | { outcome: 'reused' }
  /**
   * The token was rotated moments ago: a retry whose response was lost, or two documents of the same browser
   * refreshing at once. The family stays alive, and the caller is re-authenticated from the session's own
   * authority -- refusing it with 401 is what signed a browser out in the middle of a screen, because the
   * losing request of a double refresh looked exactly like a stolen token.
   */
  | { outcome: 'reused-within-grace'; userId: number; username: string; role: string; securityVersion: number; mustChangePassword: boolean }
  | { outcome: 'revoked' }
  | { outcome: 'inactive-user' };

/**
 * How long after a rotation the previous token may still be a retry rather than a leak: a lost
 * response and a replay are the same event at the same instant, and only age separates them.
 * Short enough to be useless to an attacker, long enough to cover a mobile round trip.
 *
 * The accepted cost, stated rather than implied: inside the window a replayed token is refused
 * but its family is NOT revoked, so a theft replayed within those seconds is neither exploitable
 * — the caller still gets a 401 — nor treated as theft. The route logs that case at warn level,
 * and any replay older than the window is revoked exactly as before.
 */
const ROTATION_RETRY_GRACE_SECONDS = 60;

type SessionRow = {
  id: number;
  user_id: number;
  family_id: string;
  revoked_at: string | null;
  replaced_by: string | null;
  is_expired: number;
  is_recently_rotated: number;
};

/** Stable digest of a refresh token. The only form that is ever persisted. */
export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function newRefreshToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

/**
 * SQLite datetime modifier. Date arithmetic stays in the database so a session lifetime
 * is computed by the same clock that later compares against it, which also keeps the
 * stored format identical to the schema's other `datetime('now')` columns.
 */
function dayModifier(days: number): string {
  return `${days < 0 ? '-' : '+'}${Math.abs(days)} days`;
}

/** Same idea as `dayModifier`, for windows shorter than a day. */
function secondModifier(seconds: number): string {
  return `${seconds < 0 ? '-' : '+'}${Math.abs(seconds)} seconds`;
}

function insertSession(
  db: Database.Database,
  userId: number,
  familyId: string,
  tokenHash: string,
  ttlDays: number,
  ipAddress: string | null,
): void {
  db.prepare(
    `INSERT INTO auth_sessions (user_id, token_hash, family_id, expires_at, ip_address)
     VALUES (?, ?, ?, datetime('now', ?), ?)`,
  ).run(userId, tokenHash, familyId, dayModifier(ttlDays), ipAddress);
}

function revokeFamily(db: Database.Database, familyId: string): number {
  return db
    .prepare("UPDATE auth_sessions SET revoked_at = datetime('now') WHERE family_id = ? AND revoked_at IS NULL")
    .run(familyId).changes;
}

function revokeRow(db: Database.Database, id: number): void {
  db.prepare("UPDATE auth_sessions SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL").run(id);
}

/**
 * Start a session family for a user and return the raw refresh token. The caller hands
 * it to the client and must never persist or log it.
 *
 * `ttlDays` is not validated here; configuration owns that. A `ttlDays` of 0 produces an
 * already-expired session, which is how the expiry path is exercised.
 */
export function issueSession(
  db: Database.Database,
  userId: number,
  ttlDays: number,
  ipAddress: string | null = null,
): string {
  const token = newRefreshToken();
  insertSession(db, userId, randomUUID(), hashRefreshToken(token), ttlDays, ipAddress);
  return token;
}

/**
 * Exchange a refresh token for a new one, rotating within its family.
 *
 * The lookup, the reuse decision, the expiry decision, and the replacement all happen in
 * one transaction. A crash or a concurrent refresh therefore cannot leave a token both
 * revoked and un-replaced, which is the state that would either lock a legitimate client
 * out or leave a leaked token usable.
 */
export function rotateSession(
  db: Database.Database,
  token: string,
  ttlDays: number,
  ipAddress: string | null = null,
): RotateSessionResult {
  const tokenHash = hashRefreshToken(token);

  const rotate = db.transaction((): RotateSessionResult => {
    const row = db
      .prepare(
        `SELECT id, user_id, family_id, revoked_at, replaced_by,
                (expires_at <= datetime('now')) AS is_expired,
                (replaced_by IS NOT NULL AND revoked_at > datetime('now', ?)) AS is_recently_rotated
         FROM auth_sessions
         WHERE token_hash = ?`,
      )
      .get(secondModifier(-ROTATION_RETRY_GRACE_SECONDS), tokenHash) as SessionRow | undefined;

    if (!row) return { outcome: 'unknown' };

    // Dead because it was rotated away: its successor already exists, so whoever presents this one
    // is normally not the client that consumed it. But a response that never arrived, or a
    // double-submitted refresh, produces this same state, and only age separates a retry from a
    // replay. Inside the window the caller re-authenticates and every other device keeps working.
    if (row.revoked_at !== null && row.replaced_by !== null) {
      if (row.is_recently_rotated) {
        // The retry gets an access token and no new refresh token: the successor is the live session, and the
        // caller keeps whatever cookie the winning request already stored.
        const retried = db.prepare(`SELECT u.is_active, u.username, u.security_version, u.must_change_password, r.name AS role
          FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`).get(row.user_id) as
          | { is_active: number; username: string; security_version: number; role: string; must_change_password: number }
          | undefined;
        if (!retried || retried.is_active !== 1 || retried.security_version <= 0) {
          revokeFamily(db, row.family_id);
          return { outcome: 'inactive-user' };
        }
        return {
          outcome: 'reused-within-grace',
          userId: row.user_id,
          username: retried.username,
          role: retried.role,
          securityVersion: retried.security_version,
          mustChangePassword: retried.must_change_password === 1,
        };
      }
      revokeFamily(db, row.family_id);
      return { outcome: 'reused' };
    }

    // Dead because the session ended normally. Nothing suspicious, so the family stands.
    if (row.revoked_at !== null) return { outcome: 'revoked' };

    if (row.is_expired) {
      revokeRow(db, row.id);
      return { outcome: 'expired' };
    }

    const user = db.prepare(`SELECT u.is_active, u.username, u.security_version, u.must_change_password, r.name AS role
      FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`).get(row.user_id) as
      | { is_active: number; username: string; security_version: number; role: string; must_change_password: number }
      | undefined;
    if (!user || user.is_active !== 1 || !Number.isSafeInteger(user.security_version) || user.security_version <= 0) {
      revokeFamily(db, row.family_id);
      return { outcome: 'inactive-user' };
    }

    const refreshToken = newRefreshToken();
    const nextHash = hashRefreshToken(refreshToken);
    insertSession(db, row.user_id, row.family_id, nextHash, ttlDays, ipAddress);
    db.prepare(
      `UPDATE auth_sessions
       SET revoked_at = datetime('now'), replaced_by = ?, last_used_at = datetime('now')
       WHERE id = ?`,
    ).run(nextHash, row.id);

    return { outcome: 'rotated', userId: row.user_id, username: user.username,
      role: user.role, securityVersion: user.security_version, mustChangePassword: user.must_change_password === 1, refreshToken };
  });

  // `immediate` takes the write lock before the lookup rather than upgrading mid-transaction:
  // the authority captured for the new token is then the authority at the moment of the write,
  // not a reading another writer could have moved past between the SELECT and the INSERT.
  return rotate.immediate();
}

/**
 * End one device's session. Other sessions of the same user stay alive, so logging out on
 * a phone does not log the desktop out. Returns true only when a live session was ended.
 *
 * A token that has already been rotated still ends its family. That is not a redundant branch: it
 * is what a logout looks like when the client's access token had expired, so the interceptor
 * refreshed once and then retried the original request body, which still carried the stale refresh
 * token. Revoking only the stale row would change nothing — it was revoked by the rotation — and
 * would leave the successor alive for its full lifetime behind a sign-out the operator believes
 * finished. The family is the right scope because rotation keeps the successor in the same family
 * and other devices live in their own, so this ends exactly the session that asked to end.
 */
/**
 * The account a refresh token belongs to, or null when no session carries it.
 *
 * Logout needs this to end only the session its caller is holding: revoking by token alone would
 * let any authenticated caller sign a different account out with a token it happens to possess.
 */
export function sessionOwnerId(db: Database.Database, token: string): number | null {
  const row = db
    .prepare('SELECT user_id FROM auth_sessions WHERE token_hash = ?')
    .get(hashRefreshToken(token)) as { user_id: number } | undefined;
  return row?.user_id ?? null;
}

export function revokeSession(db: Database.Database, token: string): boolean {
  const hash = hashRefreshToken(token);
  const row = db
    .prepare('SELECT family_id, revoked_at FROM auth_sessions WHERE token_hash = ?')
    .get(hash) as { family_id: string; revoked_at: string | null } | undefined;
  if (!row) return false;
  if (row.revoked_at !== null) return revokeFamily(db, row.family_id) > 0;
  return (
    db
      .prepare("UPDATE auth_sessions SET revoked_at = datetime('now') WHERE token_hash = ? AND revoked_at IS NULL")
      .run(hash).changes > 0
  );
}

/**
 * End every live session of one user, returning how many were ended. Used when the
 * credential itself changes and every existing session must be re-established.
 */
export function revokeUserSessions(db: Database.Database, userId: number): number {
  return db
    .prepare("UPDATE auth_sessions SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL")
    .run(userId).changes;
}

/**
 * Delete sessions that are already dead — revoked, or expired — and whose creation is
 * older than the retention window, returning how many rows were deleted.
 *
 * The name says dead rather than expired on purpose: revocation is the other half of what it
 * deletes, and a name covering only one of them would hide the rest of its job.
 *
 * Age alone never deletes anything: a session that is still live is kept however old it
 * is, so a long-lived session is not silently destroyed by housekeeping. The retention
 * window keeps recently dead rows around briefly instead of erasing the evidence that a
 * session ended.
 */
export function purgeDeadSessions(db: Database.Database, retentionDays: number): number {
  return db
    .prepare(
      `DELETE FROM auth_sessions
       WHERE (revoked_at IS NOT NULL OR expires_at <= datetime('now'))
         AND created_at < datetime('now', ?)`,
    )
    .run(dayModifier(-retentionDays)).changes;
}

/**
 * Whether this database has the session table. Checked against the object the code needs rather
 * than a schema verdict: a future revision could be `outdated` for a reason unrelated to sessions,
 * and gating on the verdict would then refuse requests that work perfectly well.
 */
export function sessionStoreExists(db: Database.Database): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'auth_sessions'").get(),
  );
}

/**
 * A session-table check that cannot go stale in the direction that matters.
 *
 * A table can APPEAR while a process is running — an operator migrating — but it does not
 * disappear underneath a live process. So a positive answer is trusted and a negative one is
 * re-checked. Without that, a server that booted before a migration would keep answering
 * "absent" forever, and a logout on it would report success while a session created by another
 * process stayed live: the one way the skip could be a lie rather than a no-op.
 */
export function createSessionStoreCheck(
  db: Database.Database,
  initiallyAvailable: boolean,
): () => boolean {
  let knownAvailable = initiallyAvailable;
  return () => {
    if (!knownAvailable) knownAvailable = sessionStoreExists(db);
    return knownAvailable;
  };
}
