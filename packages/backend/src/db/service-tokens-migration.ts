import type Database from 'better-sqlite3';
import { stampSchemaVersion } from './schema-version.js';

/**
 * Revision 27 → 28 cutover: the machine credential of the stock-balance ingest.
 *
 * The in-situ agent that will read the ERP's balances is not a user: it has no password anyone
 * types and no session anyone renews. It carries one service token, and this table is that token's
 * whole life — its SHA-256 hash (the token itself is never stored), the single scope it may act
 * under, and the revocation that retires it. Creating the table rewrites nothing, so the step is
 * safe against the live database, and the table is created and the revision stamped inside one
 * immediate transaction.
 */
export function migrateServiceTokens(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS aero_service_tokens (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      name         TEXT NOT NULL UNIQUE,
      token_hash   TEXT NOT NULL UNIQUE,
      scope        TEXT NOT NULL,
      created_at   TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at   TEXT
    )`);
    stampSchemaVersion(db, 28);
  }).immediate();
}
