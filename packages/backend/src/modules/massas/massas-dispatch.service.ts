import type Database from 'better-sqlite3';

/**
 * El despacho de un lanzamiento al ERP se reclama una vez y vence.
 *
 * Por qué existe: la escritura al ERP la hace el cliente -- el teléfono o el navegador -- contra Aero32, así que
 * el servidor no puede impedir que el ERP reciba una petición. Lo que sí puede es no acuñar el ticket que la
 * habilita. El 2026-11-30 el lanzamiento 274 se despachó dos veces: una desde el teléfono de su dueño a las
 * 17:39 y otra desde la web de un Administrador a las 21:03, con `200` las dos. La única defensa era que el
 * segundo cliente hubiera releído el espejo, y dos dispositivos no comparten memoria.
 *
 * El reclamo vence: un envío que nunca vuelve -- el teléfono perdió la red, la app se cerró -- no puede dejar la
 * fila bloqueada para siempre. Diez minutos es más que el viaje completo del ticket (120 s de validez más el
 * tiempo del ERP) y bastante menos que el turno.
 */
export const DISPATCH_TTL_MS = 10 * 60 * 1000;

export interface DispatchClaim {
  launchId: number;
  userId: number;
  claimedAt: string;
  expiresAt: string;
}

export type DispatchRefusal = {
  launchId: number;
  reason: 'already-sent' | 'in-flight';
};

export interface DispatchOutcome {
  claimed: number[];
  refused: DispatchRefusal[];
}

/**
 * Source of "now" for the claim. It is a parameter rather than `Date.now()` so the tests can move the clock
 * without waiting ten minutes, and so a caller that already computed the plant time does not compute it twice.
 */
export type Clock = () => Date;

/**
 * Reclama los lanzamientos indicados y contesta cuáles quedaron fuera.
 *
 * Un lanzamiento con `ent_lan` ya está en el ERP -- ese es el número que le puso la empresa -- y reenviarlo crea
 * un segundo documento. Uno con un reclamo vigente está en viaje por otra cuenta o por otro dispositivo. El
 * resto se reclama en la misma transacción, de modo que dos peticiones simultáneas no pueden ganar las dos.
 */
export function claimLaunchesForDispatch(
  db: Database.Database,
  launchIds: readonly number[],
  userId: number,
  clock: Clock = () => new Date(),
): DispatchOutcome {
  const unique = [...new Set(launchIds)];
  if (unique.length === 0) return { claimed: [], refused: [] };

  const now = clock();
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + DISPATCH_TTL_MS).toISOString();
  const claimed: number[] = [];
  const refused: DispatchRefusal[] = [];

  const claim = db.transaction(() => {
    for (const launchId of unique) {
      const row = db
        .prepare('SELECT ent_lan FROM massa_launches WHERE id = ?')
        .get(launchId) as { ent_lan: number | null } | undefined;
      if (!row) continue; // un id desconocido lo resuelve la guarda de propiedad, no esto
      if (row.ent_lan !== null) {
        refused.push({ launchId, reason: 'already-sent' });
        continue;
      }
      const current = db
        .prepare('SELECT expires_at FROM massa_launch_dispatches WHERE launch_id = ?')
        .get(launchId) as { expires_at: string } | undefined;
      if (current && current.expires_at > nowIso) {
        refused.push({ launchId, reason: 'in-flight' });
        continue;
      }
      db.prepare(
        `INSERT INTO massa_launch_dispatches (launch_id, user_id, claimed_at, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(launch_id) DO UPDATE SET user_id = excluded.user_id,
                                              claimed_at = excluded.claimed_at,
                                              expires_at = excluded.expires_at`,
      ).run(launchId, userId, nowIso, expiresIso);
      claimed.push(launchId);
    }
  });
  claim.immediate();

  return { claimed, refused };
}

/**
 * Libera el reclamo de un lanzamiento.
 *
 * Se llama cuando el cliente informa que el envío no llegó al ERP -- un fallo de red, un rechazo de la empresa --
 * para que el operario pueda reintentar sin esperar el vencimiento. No se llama en el camino feliz: ahí el
 * reclamo queda vigente hasta que la lectura del espejo marca la fila como conciliada, que es lo que impide que
 * otra cuenta la vuelva a enviar en la ventana siguiente.
 */
export function releaseDispatchClaim(db: Database.Database, launchId: number): void {
  db.prepare('DELETE FROM massa_launch_dispatches WHERE launch_id = ?').run(launchId);
}

/** Reclamos vencidos que nadie va a mirar: se limpian en cada reclamo nuevo para que la tabla no crezca. */
export function purgeExpiredDispatchClaims(db: Database.Database, clock: Clock = () => new Date()): number {
  const result = db
    .prepare('DELETE FROM massa_launch_dispatches WHERE expires_at <= ?')
    .run(clock().toISOString());
  return result.changes;
}
