import type Database from 'better-sqlite3';
import { stampSchemaVersion } from './schema-version.js';

/**
 * Revisión 24 → 25: identidad de los asientos ERP descartados del espejo.
 *
 * Hasta la 24 un snapshot solo guardaba cuántos asientos descartó el
 * parser (`skipped_count`), y cualquier descartado del lado bloqueaba la
 * prueba de ausencia de todas las unidades inciertas de ese lado: el
 * 21/12/2026 las unidades de los lanzamientos #615/#616 quedaron
 * `uncertain` todo el día porque cada lectura de entradas descartaba un
 * asiento de otro producto y operador (el patrón PRO_DES vacío) y ninguna
 * lectura podía probar que no era el asiento buscado.
 *
 * Esta tabla guarda, por snapshot, la identidad legible de cada descartado
 * y el motivo exacto del rechazo. Con ella la regla de ausencia se refina
 * sin debilitarse: un descartado solo bloquea a las unidades con las que
 * podría coincidir (ver `skippedSeatCouldMatchUnit`); un descartado sin
 * producto o cantidad legibles bloquea todo su lado, y los snapshots
 * anteriores a esta revisión —sin filas aquí— siguen bloqueando con el
 * conteo, como antes. Migración puramente aditiva: tabla e índice nuevos,
 * ninguna fila existente se toca y ningún estado de unidad cambia aquí;
 * las unidades bloqueadas se resuelven solas en la próxima lectura que
 * las verifique.
 */
export const SKIPPED_SEATS_DDL = `CREATE TABLE IF NOT EXISTS aero_movement_skipped_seats (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_id   INTEGER NOT NULL REFERENCES aero_movement_snapshots(id) ON DELETE CASCADE,
  side          TEXT CHECK (side IN ('E','S')),
  reason        TEXT NOT NULL,
  ent_lan       INTEGER,
  product_code  TEXT,
  product_desc  TEXT,
  quantity      REAL,
  entry_date    TEXT,
  operator_name TEXT,
  movement_type TEXT,
  created_at    TEXT NOT NULL
)`;

export function migrateSkippedSeats(db: Database.Database): void {
  db.transaction(() => {
    db.exec(SKIPPED_SEATS_DDL);
    db.exec(
      'CREATE INDEX IF NOT EXISTS idx_aero_movement_skipped_seats_snapshot ' +
        'ON aero_movement_skipped_seats(snapshot_id)',
    );
    stampSchemaVersion(db, 25);
  }).immediate();
}
