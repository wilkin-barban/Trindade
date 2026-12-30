import type Database from 'better-sqlite3';
import { stampSchemaVersion } from './schema-version.js';

/**
 * Revision 26 → 27 cutover: the ERP's stock balances, mirrored as snapshots.
 *
 * The movements mirror (`aero_movements`) knows the day's seats but not the balance: the ERP keeps
 * the balance in SALDOESTOQUE as EST_QUA − EST_OUT, and until now nothing in Trindade held it, so the
 * stock screen compared the physical count against the day's net movement instead of against the
 * book balance. These three tables hold a balance reading the way the movements mirror holds a
 * day's seats: a snapshot header (when the ERP was read, where the reading came from, the hash of
 * the raw payload it was derived from) and its rows — one balance per product, and the product's
 * production lots when the reading carries them.
 *
 * Creating tables rewrites nothing, so the step is safe against the live database, and the tables
 * are created and the revision stamped inside one immediate transaction.
 */
export function migrateStockBalances(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS aero_stock_snapshots (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      source       TEXT NOT NULL CHECK (source IN ('seed_capture', 'in_situ_agent')),
      raw_hash     TEXT,
      captured_at  TEXT NOT NULL,
      synced_at    TEXT NOT NULL,
      balance_rows INTEGER NOT NULL DEFAULT 0,
      lot_rows     INTEGER NOT NULL DEFAULT 0
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS aero_stock_balances (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      snapshot_id  INTEGER NOT NULL REFERENCES aero_stock_snapshots(id) ON DELETE CASCADE,
      product_code TEXT NOT NULL,
      product_name TEXT NOT NULL,
      unit         TEXT,
      est_qua      REAL,
      est_out      REAL,
      saldo        REAL NOT NULL,
      avg_cost     REAL,
      valued_total REAL,
      UNIQUE(snapshot_id, product_code)
    )`);
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_aero_stock_balances_snapshot ON aero_stock_balances(snapshot_id)`,
    );
    db.exec(`CREATE TABLE IF NOT EXISTS aero_stock_lots (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      snapshot_id  INTEGER NOT NULL REFERENCES aero_stock_snapshots(id) ON DELETE CASCADE,
      product_code TEXT NOT NULL,
      lot_code     TEXT NOT NULL,
      lot_type     TEXT,
      quantity     REAL,
      balance      REAL,
      made_on      TEXT,
      expires_on   TEXT
    )`);
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_aero_stock_lots_snapshot_product ON aero_stock_lots(snapshot_id, product_code)`,
    );
    stampSchemaVersion(db, 27);
  }).immediate();
}
