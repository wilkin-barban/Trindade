import type Database from 'better-sqlite3';

/**
 * Revisión 20 — confianza ERP/Scriptable (Fase 2), aditiva.
 *
 * Agrega attempt/vault_version/metadata a tickets, attempt a claims, items reclamados a
 * Salida, snapshots de procedencia del espejo y read-attempts Android. Las filas legacy
 * del espejo quedan con first/last_snapshot_id NULL: no se inventa procedencia.
 */
function columnExists(db: Database.Database, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some((row) => row.name === column);
}

function addColumn(db: Database.Database, table: string, column: string, definition: string): void {
  if (!columnExists(db, table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

export function applyAeroTrustMigration(db: Database.Database): void {
  db.transaction(() => {
    addColumn(db, 'aero_integration_settings', 'vault_version', 'INTEGER NOT NULL DEFAULT 1 CHECK (vault_version >= 1)');

    addColumn(db, 'aero_bridge_tickets', 'attempt_id', 'TEXT');
    addColumn(db, 'aero_bridge_tickets', 'vault_version', 'INTEGER');
    addColumn(db, 'aero_bridge_tickets', 'movement_date', 'TEXT');
    addColumn(db, 'aero_bridge_tickets', 'movement_sides', 'TEXT');
    addColumn(db, 'aero_bridge_tickets', 'launch_groups', 'TEXT');
    addColumn(db, 'aero_bridge_tickets', 'movement_id', 'INTEGER');
    addColumn(db, 'aero_bridge_tickets', 'item_ids', 'TEXT');
    db.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS uq_aero_bridge_tickets_attempt ON aero_bridge_tickets(attempt_id) WHERE attempt_id IS NOT NULL',
    );

    addColumn(db, 'massa_launch_dispatches', 'attempt_id', 'TEXT');
    addColumn(db, 'salida_movement_dispatches', 'attempt_id', 'TEXT');
    addColumn(db, 'salida_movement_dispatches', 'item_ids', "TEXT NOT NULL DEFAULT '[]'");

    db.exec(`
      CREATE TABLE IF NOT EXISTS aero_movement_snapshots (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        source_kind   TEXT NOT NULL CHECK (source_kind IN ('bridge_ticket','android_read_attempt')),
        attempt_id    TEXT NOT NULL UNIQUE,
        user_id       INTEGER NOT NULL REFERENCES users(id),
        ticket_id     INTEGER REFERENCES aero_bridge_tickets(id) ON DELETE SET NULL,
        movement_date TEXT NOT NULL,
        sides         TEXT NOT NULL,
        saved_count   INTEGER NOT NULL,
        skipped_count INTEGER NOT NULL,
        raw_hash      TEXT,
        created_at    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_aero_movement_snapshots_date ON aero_movement_snapshots(movement_date);

      CREATE TABLE IF NOT EXISTS aero_movement_read_attempts (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        attempt_id    TEXT NOT NULL UNIQUE,
        user_id       INTEGER NOT NULL REFERENCES users(id),
        movement_date TEXT NOT NULL,
        sides         TEXT NOT NULL,
        expires_at    TEXT NOT NULL,
        used_at       TEXT,
        snapshot_id   INTEGER REFERENCES aero_movement_snapshots(id) ON DELETE SET NULL,
        raw_hash      TEXT,
        created_at    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_aero_movement_read_attempts_expires ON aero_movement_read_attempts(expires_at);
    `);

    addColumn(db, 'aero_movements', 'first_snapshot_id', 'INTEGER REFERENCES aero_movement_snapshots(id) ON DELETE SET NULL');
    addColumn(db, 'aero_movements', 'last_snapshot_id', 'INTEGER REFERENCES aero_movement_snapshots(id) ON DELETE SET NULL');
    db.exec('CREATE INDEX IF NOT EXISTS idx_aero_movements_last_snapshot ON aero_movements(last_snapshot_id)');
    db.pragma('user_version = 20');
  }).immediate();
}
