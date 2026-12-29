/**
 * The workers the Share screen may hand credentials to.
 *
 * The temporary password itself is issued by the server when the account is created or reset; nothing
 * here invents, stores or patches a secret. What remains pure -- and testable without a React tree --
 * is who may receive one.
 */

/** The subset of `GET /api/admin/users` this module needs. `listUsers` returns the role and the activity. */
export interface ShareCandidate {
  id: number;
  display_name: string;
  username?: string;
  role_name?: string;
  is_active?: number;
  must_change_password?: boolean;
}

const WORKER_ROLE = 'Trabalhador';

/**
 * Active workers only.
 *
 * An administrator is not a candidate because this screen grants worker access, and handing over an admin
 * password would be a quiet privilege grant. An inactive one is not either: the account cannot sign in, so
 * a temporary password for it is not something to send. A record without a role or without an activity
 * flag is not trusted.
 */
export function activeWorkerCandidates(users: readonly ShareCandidate[]): ShareCandidate[] {
  return users.filter(
    (user) => user.role_name === WORKER_ROLE && user.is_active === 1,
  );
}
