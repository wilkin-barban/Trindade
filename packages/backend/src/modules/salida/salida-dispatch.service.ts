import type Database from 'better-sqlite3';

/**
 * El reenvío de una baja al ERP se reclama una vez y vence.
 *
 * Por qué existe: la escritura al ERP la hace el cliente —el teléfono o el navegador— contra Aero32, así que el
 * servidor no puede impedir que el ERP reciba una petición. Lo que sí puede es no dejar que dos clientes crean a la
 * vez que les toca escribir. El 2026-12-10 una baja que falló por red quedó sin poder reenviarse y, al abrir el
 * reenvío, dos toques seguidos habrían creado dos documentos de las mismas cajas.
 *
 * Es el mismo reclamo que Masas usa para sus lanzamientos (`massa_launch_dispatches`), con el mismo vencimiento: un
 * envío que nunca vuelve —el teléfono perdió la red, la app se cerró— no puede dejar la fila bloqueada para
 * siempre, y diez minutos es más que el viaje completo del ticket y bastante menos que el turno.
 */
export const SALIDA_DISPATCH_TTL_MS = 10 * 60 * 1000;

/** Source of "now" for the claim, as a parameter so tests move the clock instead of waiting ten minutes. */
export type SalidaDispatchClock = () => Date;

export type SalidaDispatchClaim =
  | { claimed: true; movementId: number; claimedAt: string; expiresAt: string }
  | { claimed: false; movementId: number; reason: 'in-flight' };

/**
 * Reclama el reenvío de un movimiento para esta cuenta.
 *
 * Un reclamo vigente pertenece al viaje que ya está en curso, venga de la cuenta que venga: el segundo cliente no
 * puede saber si el primero llegó al ERP, y suponerlo es cómo se duplica una salida. Vencido el reclamo, el envío
 * vuelve a estar disponible sin que nadie tenga que limpiar nada.
 */
export function claimSalidaMovement(
  db: Database.Database,
  movementId: number,
  userId: number,
  clock: SalidaDispatchClock = () => new Date(),
): SalidaDispatchClaim {
  const now = clock();
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + SALIDA_DISPATCH_TTL_MS).toISOString();

  let granted = false;
  db.transaction(() => {
    const current = db
      .prepare('SELECT expires_at FROM salida_movement_dispatches WHERE movement_id = ?')
      .get(movementId) as { expires_at: string } | undefined;
    if (current && current.expires_at > nowIso) return;

    db.prepare(
      `INSERT INTO salida_movement_dispatches (movement_id, user_id, claimed_at, expires_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(movement_id) DO UPDATE SET user_id = excluded.user_id,
                                             claimed_at = excluded.claimed_at,
                                             expires_at = excluded.expires_at`,
    ).run(movementId, userId, nowIso, expiresIso);
    granted = true;
  }).immediate();

  return granted
    ? { claimed: true, movementId, claimedAt: nowIso, expiresAt: expiresIso }
    : { claimed: false, movementId, reason: 'in-flight' };
}

/**
 * Suelta el reclamo porque ese viaje no escribió nada.
 *
 * Se llama cuando el transporte falló o el operario canceló la espera: el movimiento sigue sin confirmación y el
 * siguiente intento —del mismo operario o del administrador— tiene que poder tomarlo enseguida.
 *
 * Sólo suelta el reclamo de quien lo tiene: una pestaña, un intento viejo o un administrador mirando la misma fila
 * no pueden borrar el reclamo de un viaje ajeno que está en curso. El reclamo vence solo, así que un titular que
 * ya no está no deja la fila bloqueada.
 */
export function releaseSalidaMovement(
  db: Database.Database,
  movementId: number,
  userId: number,
): void {
  db.prepare('DELETE FROM salida_movement_dispatches WHERE movement_id = ? AND user_id = ?').run(
    movementId,
    userId,
  );
}

export interface SalidaDispatchBatch {
  claimed: number[];
  refused: { movementId: number; reason: 'in-flight' }[];
}

/**
 * Reclama varias bajas de una vez, para el lote del puente del administrador.
 *
 * El puente emite un ticket por lote, y ese ticket lo puede pedir cualquier cuenta autorizada: dos pestañas del
 * mismo administrador mandaban la misma baja dos veces. Se reclama lo que se puede y se informa lo que quedó en
 * vuelo; el llamador suelta lo que sí tomó si no va a emitir el ticket, para no bloquear filas diez minutos.
 */
export function claimSalidaMovements(
  db: Database.Database,
  movementIds: readonly number[],
  userId: number,
  clock: SalidaDispatchClock = () => new Date(),
): SalidaDispatchBatch {
  const unique = [...new Set(movementIds)];
  if (unique.length === 0) return { claimed: [], refused: [] };

  const now = clock();
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + SALIDA_DISPATCH_TTL_MS).toISOString();
  const claimed: number[] = [];
  const refused: { movementId: number; reason: 'in-flight' }[] = [];

  db.transaction(() => {
    for (const movementId of unique) {
      const exists = db.prepare('SELECT 1 AS ok FROM salida_movements WHERE id = ?').get(movementId);
      if (!exists) continue; // un id desconocido lo resuelve la guarda de propiedad, no esto

      const current = db
        .prepare('SELECT expires_at FROM salida_movement_dispatches WHERE movement_id = ?')
        .get(movementId) as { expires_at: string } | undefined;
      if (current && current.expires_at > nowIso) {
        refused.push({ movementId, reason: 'in-flight' });
        continue;
      }

      db.prepare(
        `INSERT INTO salida_movement_dispatches (movement_id, user_id, claimed_at, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(movement_id) DO UPDATE SET user_id = excluded.user_id,
                                               claimed_at = excluded.claimed_at,
                                               expires_at = excluded.expires_at`,
      ).run(movementId, userId, nowIso, expiresIso);
      claimed.push(movementId);
    }
  }).immediate();

  return { claimed, refused };
}

/** Whether somebody is holding the claim right now. */
export function salidaDispatchClaimActive(
  db: Database.Database,
  movementId: number,
  clock: SalidaDispatchClock = () => new Date(),
): boolean {
  const row = db
    .prepare('SELECT expires_at FROM salida_movement_dispatches WHERE movement_id = ?')
    .get(movementId) as { expires_at: string } | undefined;
  return Boolean(row && row.expires_at > clock().toISOString());
}
