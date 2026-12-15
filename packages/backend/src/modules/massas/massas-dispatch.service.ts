import type Database from 'better-sqlite3';

/**
 * Claim de despacho de Masas atado a un attempt del servidor.
 *
 * Todo-o-nada: si una fila no puede reclamarse, ninguna queda reclamada. Renovar un
 * claim vigente exige presentar el attempt anterior y ser su titular o Administrador;
 * ser dueño de la fila no basta para secuestrar ni liberar el viaje de otro titular.
 */
export const DISPATCH_TTL_MS = 10 * 60 * 1000;

export type DispatchRefusalReason = 'already-sent' | 'in-flight' | 'not-found';
export interface DispatchRefusal { launchId: number; reason: DispatchRefusalReason }
export interface DispatchOutcome {
  claimed: number[];
  renewed: number[];
  refused: DispatchRefusal[];
  attemptId: string;
  expiresAt: string;
}
export type Clock = () => Date;

export interface ClaimLaunchesOptions {
  attemptId: string;
  previousAttemptId?: string | null;
  isAdmin?: boolean;
  clock?: Clock;
}

export function claimLaunchesForDispatch(
  db: Database.Database,
  launchIds: readonly number[],
  userId: number,
  options: ClaimLaunchesOptions,
): DispatchOutcome {
  const unique = [...new Set(launchIds)];
  const clock = options.clock ?? (() => new Date());
  const now = clock();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + DISPATCH_TTL_MS).toISOString();
  if (unique.length === 0) {
    return { claimed: [], renewed: [], refused: [], attemptId: options.attemptId, expiresAt };
  }

  return db.transaction((): DispatchOutcome => {
    const refused: DispatchRefusal[] = [];
    const renewed: number[] = [];
    for (const launchId of unique) {
      const row = db.prepare('SELECT ent_lan FROM massa_launches WHERE id = ?').get(launchId) as
        | { ent_lan: number | null }
        | undefined;
      if (!row) {
        refused.push({ launchId, reason: 'not-found' });
        continue;
      }
      if (row.ent_lan !== null) {
        refused.push({ launchId, reason: 'already-sent' });
        continue;
      }
      const current = db.prepare(
        'SELECT user_id, attempt_id, expires_at FROM massa_launch_dispatches WHERE launch_id = ?',
      ).get(launchId) as { user_id: number; attempt_id: string | null; expires_at: string } | undefined;
      if (current && current.expires_at > nowIso) {
        const canRenew =
          options.previousAttemptId !== undefined &&
          options.previousAttemptId !== null &&
          current.attempt_id === options.previousAttemptId &&
          (current.user_id === userId || options.isAdmin === true);
        if (!canRenew) refused.push({ launchId, reason: 'in-flight' });
        else renewed.push(launchId);
      }
    }
    if (refused.length > 0) {
      return { claimed: [], renewed: [], refused, attemptId: options.attemptId, expiresAt };
    }

    const upsert = db.prepare(
      `INSERT INTO massa_launch_dispatches (launch_id, user_id, claimed_at, expires_at, attempt_id)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(launch_id) DO UPDATE SET user_id = excluded.user_id,
                                            claimed_at = excluded.claimed_at,
                                            expires_at = excluded.expires_at,
                                            attempt_id = excluded.attempt_id`,
    );
    for (const launchId of unique) upsert.run(launchId, userId, nowIso, expiresAt, options.attemptId);
    return { claimed: unique, renewed, refused: [], attemptId: options.attemptId, expiresAt };
  }).immediate();
}

export interface ReleaseDispatchOptions {
  userId: number;
  isAdmin?: boolean;
  attemptId: string;
}

/** Libera sólo si attempt coincide y quien pide es titular del claim o Administrador. */
export function releaseDispatchClaim(
  db: Database.Database,
  launchId: number,
  options: ReleaseDispatchOptions,
): boolean {
  const result = options.isAdmin
    ? db.prepare('DELETE FROM massa_launch_dispatches WHERE launch_id = ? AND attempt_id = ?').run(launchId, options.attemptId)
    : db.prepare(
        'DELETE FROM massa_launch_dispatches WHERE launch_id = ? AND attempt_id = ? AND user_id = ?',
      ).run(launchId, options.attemptId, options.userId);
  return result.changes === 1;
}

export function purgeExpiredDispatchClaims(db: Database.Database, clock: Clock = () => new Date()): number {
  return db.prepare('DELETE FROM massa_launch_dispatches WHERE expires_at <= ?').run(clock().toISOString()).changes;
}
