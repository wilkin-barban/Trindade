import type Database from 'better-sqlite3';
import { stampSchemaVersion } from './schema-version.js';

/**
 * Revisión 27 → 28: `reports.user_id`, `massa_launches.user_id` y
 * `salida_movements.user_id` pasan a nullable y las tres tablas ganan
 * `user_name_snapshot TEXT` (nullable).
 *
 * Es la pieza que hace posible la exclusión definitiva de un trabajador
 * desactivado (decisión de Wilkin del 30/12/2026): la historia operativa se
 * conserva intacta — importes, fechas y estado de conciliación no cambian —
 * y lo único que cambia es la autoría, que pasa a ser la instantánea del
 * nombre (`user_name_snapshot = display_name`, `user_id = NULL`). Las
 * presentaciones leen el nombre con
 * `COALESCE(u.display_name, <tabla>.user_name_snapshot)`.
 *
 * SQLite no puede quitar un NOT NULL ni se fía de un ALTER para esto, así
 * que las tres tablas se reconstruyen con el patrón de la revisión 27:
 * llaves foráneas apagadas, tabla nueva con la forma final exacta de
 * `schema.sql`, copia con conteo verificado, drop, rename e índices
 * recreados. La copia lleva `user_name_snapshot = NULL`: ninguna fila
 * anterior a esta revisión tiene instantánea, porque su autor todavía
 * existe cuando la migración corre.
 *
 * Reentrar es un no-op por tabla: si `user_id` ya es nullable y la columna
 * snapshot ya existe (instalación nueva o paso interrumpido tras la
 * rebuild de esa tabla) la tabla se deja como está.
 */

export const REPORTS_REVISION28_DDL = `CREATE TABLE reports_revision28 (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER REFERENCES users(id),
  turno           TEXT    NOT NULL CHECK(turno IN ('tarde','noite')),
  report_date     TEXT    NOT NULL,
  notes           TEXT,
  is_editable     INTEGER NOT NULL DEFAULT 1,
  is_active       INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT    NOT NULL DEFAULT (datetime('now')),
  user_name_snapshot TEXT
)`;

export const MASSA_LAUNCHES_REVISION28_DDL = `CREATE TABLE massa_launches_revision28 (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  launch_date     TEXT NOT NULL,
  product_code    TEXT NOT NULL,
  boxes           INTEGER NOT NULL,
  user_id         INTEGER REFERENCES users(id),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  ent_lan         INTEGER DEFAULT NULL,
  user_name_snapshot TEXT
)`;

export const SALIDA_MOVEMENTS_REVISION28_DDL = `CREATE TABLE salida_movements_revision28 (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  movement_date TEXT    NOT NULL,
  user_id       INTEGER REFERENCES users(id),
  created_at    TEXT    NOT NULL,
  erp_status    TEXT NULL,
  erp_message   TEXT NULL,
  erp_sent_at   TEXT NULL,
  user_name_snapshot TEXT
)`;

const REPORTS_COLUMNS = [
  'id', 'user_id', 'turno', 'report_date', 'notes', 'is_editable', 'is_active',
  'created_at', 'updated_at',
] as const;

const MASSA_LAUNCHES_COLUMNS = [
  'id', 'launch_date', 'product_code', 'boxes', 'user_id', 'created_at',
  'updated_at', 'ent_lan',
] as const;

const SALIDA_MOVEMENTS_COLUMNS = [
  'id', 'movement_date', 'user_id', 'created_at', 'erp_status', 'erp_message',
  'erp_sent_at',
] as const;

function tableInfo(db: Database.Database, table: string): Array<{ name: string; notnull: number }> {
  return db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; notnull: number }>;
}

function needsRebuild(db: Database.Database, table: string): boolean {
  const columns = tableInfo(db, table);
  const userId = columns.find((candidate) => candidate.name === 'user_id');
  const hasSnapshot = columns.some((candidate) => candidate.name === 'user_name_snapshot');
  return userId === undefined || userId.notnull === 1 || !hasSnapshot;
}

function rebuildWithSnapshot(
  db: Database.Database,
  table: string,
  revisionTable: string,
  ddl: string,
  columns: readonly string[],
  indexes: readonly string[],
): boolean {
  if (!needsRebuild(db, table)) return false;

  const hasSnapshot = tableInfo(db, table).some((candidate) => candidate.name === 'user_name_snapshot');

  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      const before = (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

      db.exec(ddl);
      const targetColumns = [...columns, 'user_name_snapshot'];
      const selectColumns = [...columns, hasSnapshot ? 'user_name_snapshot' : 'NULL'];
      db.exec(
        `INSERT INTO ${revisionTable} (${targetColumns.join(', ')}) SELECT ${selectColumns.join(', ')} FROM ${table}`,
      );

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

export function migrateUserHistorySnapshots(db: Database.Database): void {
  rebuildWithSnapshot(
    db,
    'reports',
    'reports_revision28',
    REPORTS_REVISION28_DDL,
    REPORTS_COLUMNS,
    [
      'CREATE INDEX IF NOT EXISTS idx_reports_date ON reports(report_date)',
      'CREATE INDEX IF NOT EXISTS idx_reports_user ON reports(user_id)',
      'CREATE INDEX IF NOT EXISTS idx_reports_turno ON reports(turno)',
      'CREATE UNIQUE INDEX IF NOT EXISTS uq_reports_active_date_turno ON reports(report_date, turno) WHERE is_active = 1',
    ],
  );
  rebuildWithSnapshot(
    db,
    'massa_launches',
    'massa_launches_revision28',
    MASSA_LAUNCHES_REVISION28_DDL,
    MASSA_LAUNCHES_COLUMNS,
    [
      'CREATE INDEX IF NOT EXISTS idx_massa_launches_date ON massa_launches(launch_date)',
      'CREATE UNIQUE INDEX IF NOT EXISTS uq_massa_launches_ent_lan ON massa_launches(ent_lan) WHERE ent_lan IS NOT NULL',
    ],
  );
  rebuildWithSnapshot(
    db,
    'salida_movements',
    'salida_movements_revision28',
    SALIDA_MOVEMENTS_REVISION28_DDL,
    SALIDA_MOVEMENTS_COLUMNS,
    ['CREATE INDEX IF NOT EXISTS idx_salida_movements_date ON salida_movements(movement_date)'],
  );
  stampSchemaVersion(db, 28);
}
