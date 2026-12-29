import type Database from 'better-sqlite3';
import { stampSchemaVersion } from './schema-version.js';

/**
 * Revision 20 → 21: idempotencia de servidor para las creaciones críticas.
 *
 * Crea `idempotency_keys`: una fila por intención ya creada, con la clave del
 * cliente, el hash del payload y la respuesta de éxito guardada. La unicidad
 * `(user_id, action, idempotency_key)` es la que impide duplicar el registro
 * operativo cuando el mismo reintento llega dos veces; `expires_at` acota la
 * retención (7 días, limpieza en `idempotency.service.ts`).
 *
 * Es aditiva: crea una tabla vacía y no toca ninguna fila existente. Re-entrar
 * es un no-op (`IF NOT EXISTS` en tabla e índice).
 */
export function migrateIdempotencyKeys(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS idempotency_keys (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id         INTEGER NOT NULL REFERENCES users(id),
      action          TEXT    NOT NULL,
      idempotency_key TEXT    NOT NULL,
      payload_hash    TEXT    NOT NULL,
      response_status INTEGER NOT NULL,
      response_body   TEXT    NOT NULL,
      created_at      TEXT    NOT NULL,
      expires_at      TEXT    NOT NULL,
      UNIQUE(user_id, action, idempotency_key)
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS idx_idempotency_keys_expires ON idempotency_keys(expires_at)');
    stampSchemaVersion(db, 21);
  }).immediate();
}
