import type Database from 'better-sqlite3';
import { stampSchemaVersion } from './schema-version.js';

/**
 * Revision 23 → 24: el buzón de avisos por usuario (notificaciones MVP, Vía 1).
 *
 * Una fila por aviso ya generado: el backend deriva los eventos de
 * `aero_dispatch_units` y del estado de credencial/contraseña, y el buzón
 * guarda el desenlace con su estado leído para que un aviso leído en la web
 * no resucite en el teléfono. `source_key` es UNIQUE a propósito: es la
 * clave determinista de deduplicación del barrido que genera los avisos
 * (intento+tipo, asiento sobrante, usuario+día), así que regenerar nunca
 * duplica. Migración puramente aditiva: tabla e índices nuevos, ninguna
 * fila existente se toca.
 */
export const USER_NOTIFICATIONS_DDL = `CREATE TABLE IF NOT EXISTS user_notifications (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  type         TEXT    NOT NULL,
  severity     TEXT    NOT NULL CHECK(severity IN ('alert','silent','center')),
  title        TEXT    NOT NULL,
  body         TEXT    NOT NULL,
  payload_json TEXT,
  source_key   TEXT    NOT NULL UNIQUE,
  created_at   TEXT    NOT NULL,
  read_at      TEXT
)`;

export function migrateNotifications(db: Database.Database): void {
  db.transaction(() => {
    db.exec(USER_NOTIFICATIONS_DDL);
    db.exec(
      'CREATE INDEX IF NOT EXISTS idx_user_notifications_user_id_id ' +
        'ON user_notifications(user_id, id)',
    );
    db.exec(
      'CREATE INDEX IF NOT EXISTS idx_user_notifications_user_read ' +
        'ON user_notifications(user_id, read_at)',
    );
    stampSchemaVersion(db, 24);
  }).immediate();
}
