import type Database from 'better-sqlite3';
import { stampSchemaVersion } from './schema-version.js';

/**
 * Revisión 26 → 27: `aero_movement_snapshots.user_id` y
 * `aero_dispatch_units.user_id` pasan a nullable.
 *
 * Ambas filas son procedencia del espejo ERP y del anti-duplicado: tienen que
 * sobrevivir a la exclusión de su autor (la exclusión las deja con
 * `user_id = NULL`, como ya hace con `audit_logs` o `stock_counts`), y con
 * `NOT NULL REFERENCES users(id)` sin CASCADE cualquier trabajador con una
 * lectura o una unidad quedaba imposible de excluir. SQLite no puede quitar
 * un NOT NULL en sitio, así que las dos tablas se reconstruyen con el patrón
 * de las rebuilds existentes: llaves foráneas apagadas, tabla nueva con la
 * forma final exacta de `schema.sql`, copia con conteo verificado, drop,
 * rename e índices recreados. Ninguna fila se toca fuera de la copia.
 *
 * Reentrar es un no-op: si `user_id` ya es nullable (instalación nueva o paso
 * interrumpido tras la rebuild) la tabla se deja como está.
 */
export const MOVEMENT_SNAPSHOTS_REVISION27_DDL = `CREATE TABLE aero_movement_snapshots_revision27 (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  source_kind   TEXT NOT NULL CHECK (source_kind IN ('bridge_ticket','android_read_attempt')),
  attempt_id    TEXT NOT NULL UNIQUE,
  user_id       INTEGER REFERENCES users(id),
  ticket_id     INTEGER REFERENCES aero_bridge_tickets(id) ON DELETE SET NULL,
  movement_date TEXT NOT NULL,
  sides         TEXT NOT NULL,
  saved_count   INTEGER NOT NULL,
  skipped_count INTEGER NOT NULL,
  raw_hash      TEXT,
  created_at    TEXT NOT NULL
)`;

export const DISPATCH_UNITS_REVISION27_DDL = `CREATE TABLE aero_dispatch_units_revision27 (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id           TEXT    NOT NULL,
  unit_index           INTEGER NOT NULL,
  kind                 TEXT    NOT NULL CHECK(kind IN ('massas','salida')),
  source               TEXT    NOT NULL CHECK(source IN ('bridge_ticket','android_claim','backfill')),
  user_id              INTEGER REFERENCES users(id),
  movement_date        TEXT    NOT NULL,
  side                 TEXT    NOT NULL CHECK(side IN ('E','S')),
  launch_ids           TEXT    NOT NULL DEFAULT '[]',
  movement_id          INTEGER REFERENCES salida_movements(id) ON DELETE CASCADE,
  item_ids             TEXT    NOT NULL DEFAULT '[]',
  product_code         TEXT    NOT NULL,
  quantity             REAL    NOT NULL,
  operator_names       TEXT    NOT NULL DEFAULT '[]',
  status               TEXT    NOT NULL CHECK(status IN ('armed','uncertain','confirmed','failed','reconciled','verified_absent')),
  armed_at             TEXT    NOT NULL,
  uncertain_since      TEXT,
  resolved_at          TEXT,
  resolved_snapshot_id INTEGER REFERENCES aero_movement_snapshots(id) ON DELETE SET NULL,
  resolved_ent_lan     INTEGER,
  read_attempt_id      TEXT,
  created_at           TEXT    NOT NULL,
  updated_at           TEXT    NOT NULL,
  UNIQUE(attempt_id, unit_index)
)`;

const SNAPSHOT_COLUMNS = [
  'id', 'source_kind', 'attempt_id', 'user_id', 'ticket_id', 'movement_date',
  'sides', 'saved_count', 'skipped_count', 'raw_hash', 'created_at',
] as const;

const DISPATCH_UNIT_COLUMNS = [
  'id', 'attempt_id', 'unit_index', 'kind', 'source', 'user_id', 'movement_date',
  'side', 'launch_ids', 'movement_id', 'item_ids', 'product_code', 'quantity',
  'operator_names', 'status', 'armed_at', 'uncertain_since', 'resolved_at',
  'resolved_snapshot_id', 'resolved_ent_lan', 'read_attempt_id', 'created_at', 'updated_at',
] as const;

function userIdIsNotNull(db: Database.Database, table: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; notnull: number }>;
  const column = columns.find((candidate) => candidate.name === 'user_id');
  return column !== undefined && column.notnull === 1;
}

function rebuildWithNullableUserId(
  db: Database.Database,
  table: string,
  revisionTable: string,
  ddl: string,
  columns: readonly string[],
  indexes: readonly string[],
): boolean {
  if (!userIdIsNotNull(db, table)) return false;

  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      const before = (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

      db.exec(ddl);
      const columnList = columns.join(', ');
      db.exec(`INSERT INTO ${revisionTable} (${columnList}) SELECT ${columnList} FROM ${table}`);

      const after = (db.prepare(`SELECT COUNT(*) AS n FROM ${revisionTable}`).get() as { n: number }).n;
      if (after !== before) {
        throw new Error(`${table} rebuild copied ${after} of ${before} rows; refusing to drop the original`);
      }

      db.exec(`DROP TABLE ${table}`);
      db.exec(`ALTER TABLE ${revisionTable} RENAME TO ${table}`);
      for (const index of indexes) db.exec(index);
    }).immediate();
  } finally {
    db.pragma('foreign_keys = ON');
  }
  return true;
}

export function migrateAeroUserReferences(db: Database.Database): void {
  rebuildWithNullableUserId(
    db,
    'aero_movement_snapshots',
    'aero_movement_snapshots_revision27',
    MOVEMENT_SNAPSHOTS_REVISION27_DDL,
    SNAPSHOT_COLUMNS,
    ['CREATE INDEX IF NOT EXISTS idx_aero_movement_snapshots_date ON aero_movement_snapshots(movement_date)'],
  );
  rebuildWithNullableUserId(
    db,
    'aero_dispatch_units',
    'aero_dispatch_units_revision27',
    DISPATCH_UNITS_REVISION27_DDL,
    DISPATCH_UNIT_COLUMNS,
    [
      'CREATE INDEX IF NOT EXISTS idx_aero_dispatch_units_status_date_side ON aero_dispatch_units(status, movement_date, side)',
      'CREATE INDEX IF NOT EXISTS idx_aero_dispatch_units_movement ON aero_dispatch_units(movement_id)',
      'CREATE INDEX IF NOT EXISTS idx_aero_dispatch_units_attempt ON aero_dispatch_units(attempt_id)',
    ],
  );
  stampSchemaVersion(db, 27);
}
