import type Database from 'better-sqlite3';

/**
 * Claim de Salida atado a attempt e items.
 *
 * El siguiente viaje de un movimiento con más de ocho items renueva el mismo claim
 * presentando previousAttemptId, siendo titular o Administrador, y con itemIds
 * disjuntos de los ya reclamados. No es idempotencia general de Fase 3: es sólo la
 * compatibilidad necesaria para no duplicar items entre viajes parciales.
 */
export const SALIDA_DISPATCH_TTL_MS = 10 * 60 * 1000;
export type SalidaDispatchClock = () => Date;

export type SalidaDispatchClaim =
  | {
      claimed: true;
      movementId: number;
      claimedAt: string;
      expiresAt: string;
      attemptId: string;
      renewed: boolean;
      claimedItemIds: number[];
    }
  | { claimed: false; movementId: number; reason: 'in-flight' | 'not-found' | 'items-overlap' };

export interface ClaimSalidaOptions {
  attemptId: string;
  itemIds: readonly number[];
  previousAttemptId?: string | null;
  isAdmin?: boolean;
  clock?: SalidaDispatchClock;
}

function parseItemIds(raw: string | null): number[] {
  try {
    const parsed = JSON.parse(raw ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter((id): id is number => Number.isInteger(id) && id > 0) : [];
  } catch {
    return [];
  }
}

export function claimSalidaMovement(
  db: Database.Database,
  movementId: number,
  userId: number,
  options: ClaimSalidaOptions,
): SalidaDispatchClaim {
  const clock = options.clock ?? (() => new Date());
  const now = clock();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + SALIDA_DISPATCH_TTL_MS).toISOString();
  const itemIds = [...new Set(options.itemIds)];

  return db.transaction((): SalidaDispatchClaim => {
    const exists = db.prepare('SELECT 1 AS ok FROM salida_movements WHERE id = ?').get(movementId);
    if (!exists) return { claimed: false, movementId, reason: 'not-found' };

    const current = db.prepare(
      'SELECT user_id, attempt_id, item_ids, expires_at FROM salida_movement_dispatches WHERE movement_id = ?',
    ).get(movementId) as
      | { user_id: number; attempt_id: string | null; item_ids: string | null; expires_at: string }
      | undefined;

    let renewed = false;
    let claimedItemIds = itemIds;
    if (current && current.expires_at > nowIso) {
      const canRenew =
        options.previousAttemptId !== undefined &&
        options.previousAttemptId !== null &&
        current.attempt_id === options.previousAttemptId &&
        (current.user_id === userId || options.isAdmin === true);
      if (!canRenew) return { claimed: false, movementId, reason: 'in-flight' };
      const previousItems = parseItemIds(current.item_ids);
      if (itemIds.some((id) => previousItems.includes(id))) {
        return { claimed: false, movementId, reason: 'items-overlap' };
      }
      renewed = true;
      claimedItemIds = [...previousItems, ...itemIds];
    }

    db.prepare(
      `INSERT INTO salida_movement_dispatches (movement_id, user_id, claimed_at, expires_at, attempt_id, item_ids)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(movement_id) DO UPDATE SET user_id = excluded.user_id,
                                               claimed_at = excluded.claimed_at,
                                               expires_at = excluded.expires_at,
                                               attempt_id = excluded.attempt_id,
                                               item_ids = excluded.item_ids`,
    ).run(movementId, userId, nowIso, expiresAt, options.attemptId, JSON.stringify(claimedItemIds));

    return {
      claimed: true,
      movementId,
      claimedAt: nowIso,
      expiresAt,
      attemptId: options.attemptId,
      renewed,
      claimedItemIds,
    };
  }).immediate();
}

export interface ReleaseSalidaOptions {
  userId: number;
  isAdmin?: boolean;
  attemptId: string;
}

/** Libera sólo titular del claim o Administrador, con el attempt vigente exacto. */
export function releaseSalidaMovement(
  db: Database.Database,
  movementId: number,
  options: ReleaseSalidaOptions,
): boolean {
  const result = options.isAdmin
    ? db.prepare('DELETE FROM salida_movement_dispatches WHERE movement_id = ? AND attempt_id = ?').run(movementId, options.attemptId)
    : db.prepare(
        'DELETE FROM salida_movement_dispatches WHERE movement_id = ? AND attempt_id = ? AND user_id = ?',
      ).run(movementId, options.attemptId, options.userId);
  return result.changes === 1;
}

export function salidaDispatchClaimActive(
  db: Database.Database,
  movementId: number,
  clock: SalidaDispatchClock = () => new Date(),
): boolean {
  const row = db.prepare('SELECT expires_at FROM salida_movement_dispatches WHERE movement_id = ?').get(movementId) as
    | { expires_at: string }
    | undefined;
  return Boolean(row && row.expires_at > clock().toISOString());
}

export type SalidaErpResultVerdictCheck =
  | { ok: true }
  | { ok: false; reason: 'attempt-mismatch' | 'sent-not-covered' | 'regression' };

const ERP_STATUS_RANK = { failed: 0, partial: 1, sent: 2 } as const;

/**
 * Si un veredicto puede registrarse contra el claim vigente, sin escribir nada.
 *
 * Reglas de verdad del viaje, en orden:
 * - El `attemptId` debe ser el del claim actual de este movimiento y quien registra debe
 *   ser su titular o Administrador. Un claim liberado o reemplazado por un attempt más
 *   nuevo ya no prueba este viaje: se rechaza. Un claim vencido pero todavía vigente
 *   (nadie lo reemplazó ni lo liberó) sí se acepta: el TTL gobierna la exclusividad para
 *   reclamar de nuevo, no la verdad de un viaje que vuelve tarde el mismo día de planta
 *   (la fecha la sigue exigiendo la ruta).
 * - El veredicto no retrocede: `sent` es terminal y `partial` no vuelve a `failed`
 *   porque un viaje posterior falle; lo ya aceptado por el ERP no se des-acepta.
 * - `sent` exige cobertura: los items reclamados en esta cadena deben ser todos los del
 *   movimiento, salvo que el veredicto anterior ya fuera `partial`/`sent` (completar lo
 *   que faltaba tras un parcial, o reintentar lo verificado ausente tras un enviado,
 *   reclama solo el subconjunto pendiente). Sin eso, reclamar un item no puede declarar
 *   enviada la baja entera.
 *
 * Lo que esto no prueba: que el ERP haya aceptado. Las credenciales ERP son locales y el
 * titular del claim sigue pudiendo afirmar un desenlace falso de su propio viaje; el
 * espejo conciliado sigue siendo la confirmación. Esto cierra fabricar sin plan.
 */
export function checkSalidaErpResultVerdict(
  db: Database.Database,
  movementId: number,
  input: {
    attemptId: string;
    userId: number;
    isAdmin?: boolean;
    status: 'sent' | 'partial' | 'failed';
  },
): SalidaErpResultVerdictCheck {
  const claim = db.prepare(
    'SELECT user_id, attempt_id, item_ids FROM salida_movement_dispatches WHERE movement_id = ?',
  ).get(movementId) as
    | { user_id: number; attempt_id: string | null; item_ids: string | null }
    | undefined;
  if (
    !claim ||
    claim.attempt_id !== input.attemptId ||
    (claim.user_id !== input.userId && input.isAdmin !== true)
  ) {
    return { ok: false, reason: 'attempt-mismatch' };
  }

  const movement = db.prepare('SELECT erp_status FROM salida_movements WHERE id = ?').get(movementId) as
    | { erp_status: 'sent' | 'partial' | 'failed' | null }
    | undefined;
  const previous = movement?.erp_status ?? null;
  if (previous !== null && ERP_STATUS_RANK[input.status] < ERP_STATUS_RANK[previous]) {
    return { ok: false, reason: 'regression' };
  }

  if (input.status === 'sent' && previous !== 'partial' && previous !== 'sent') {
    const itemIds = (db.prepare('SELECT id FROM salida_movement_items WHERE movement_id = ?').all(movementId) as
      { id: number }[]).map((row) => row.id);
    const claimed = new Set(parseItemIds(claim.item_ids));
    if (!itemIds.every((id) => claimed.has(id))) {
      return { ok: false, reason: 'sent-not-covered' };
    }
  }

  return { ok: true };
}
