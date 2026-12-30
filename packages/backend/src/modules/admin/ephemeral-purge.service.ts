import type Database from 'better-sqlite3';
import { purgeExpiredDispatchClaims } from '../massas/massas-dispatch.service.js';
import { purgeExpiredSalidaDispatchClaims } from '../salida/salida-dispatch.service.js';

/**
 * Purga periódica de los datos efímeros por usuario (recomendación 4 del
 * frente de exclusión de trabajadores).
 *
 * Sin esta purga, las filas efímeras de un trabajador sin historia solo se
 * limpiaban al excluirlo; con ella caducan solas:
 * - notificaciones leídas hace más de 30 días, o sin leer de más de 90 días;
 * - claims vencidos de despacho de massas y de salida (los mismos criterios
 *   de `purgeExpiredDispatchClaims` / `purgeExpiredSalidaDispatchClaims`);
 * - intentos de lectura del espejo ERP vencidos hace más de 7 días.
 *
 * Las claves de idempotencia ya tienen su propia purga
 * (`purgeExpiredIdempotencyKeys`) y no se duplican aquí. Una tabla ausente
 * (base aún sin migrar) es un no-op, como en el resto de limpiezas de
 * arranque: arrancar nunca migra. Devuelve los conteos borrados por grupo.
 */
export interface EphemeralPurgeCounts {
  notifications: number;
  massa_dispatch_claims: number;
  salida_dispatch_claims: number;
  aero_read_attempts: number;
  total: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
export const NOTIFICATION_READ_RETENTION_DAYS = 30;
export const NOTIFICATION_UNREAD_RETENTION_DAYS = 90;
export const READ_ATTEMPT_RETENTION_DAYS = 7;

function tableExists(db: Database.Database, name: string): boolean {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

export function purgeEphemeralUserData(db: Database.Database, now: Date = new Date()): EphemeralPurgeCounts {
  const readCutoff = new Date(now.getTime() - NOTIFICATION_READ_RETENTION_DAYS * DAY_MS).toISOString();
  const unreadCutoff = new Date(now.getTime() - NOTIFICATION_UNREAD_RETENTION_DAYS * DAY_MS).toISOString();
  const readAttemptCutoff = new Date(now.getTime() - READ_ATTEMPT_RETENTION_DAYS * DAY_MS).toISOString();

  const notifications = tableExists(db, 'user_notifications')
    ? db
        .prepare(
          `DELETE FROM user_notifications
            WHERE (read_at IS NOT NULL AND read_at <= ?)
               OR (read_at IS NULL AND created_at <= ?)`,
        )
        .run(readCutoff, unreadCutoff).changes
    : 0;

  const massa_dispatch_claims = tableExists(db, 'massa_launch_dispatches')
    ? purgeExpiredDispatchClaims(db, () => now)
    : 0;
  const salida_dispatch_claims = tableExists(db, 'salida_movement_dispatches')
    ? purgeExpiredSalidaDispatchClaims(db, () => now)
    : 0;

  const aero_read_attempts = tableExists(db, 'aero_movement_read_attempts')
    ? db.prepare('DELETE FROM aero_movement_read_attempts WHERE expires_at <= ?').run(readAttemptCutoff).changes
    : 0;

  return {
    notifications,
    massa_dispatch_claims,
    salida_dispatch_claims,
    aero_read_attempts,
    total: notifications + massa_dispatch_claims + salida_dispatch_claims + aero_read_attempts,
  };
}
