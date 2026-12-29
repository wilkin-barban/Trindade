import type Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import { stampSchemaVersion } from './schema-version.js';

const LEGACY_GUEST_USERNAME = 'invitado';
const PASSWORD_SEQUENCE = '1234567890123456789012345678901234567890';

function legacyQuickPassword(username: string): string {
  const base = username.trim().toLowerCase().slice(0, 15);
  return base.length >= 15 ? base : base + PASSWORD_SEQUENCE.slice(0, 15 - base.length);
}

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}

/**
 * Revision 18 -> 19: mandatory password change for temporary credentials and removal of the public guest.
 *
 * Existing accounts keep working (flag 0), except accounts still using the old deterministic
 * quick-worker password: those are marked for mandatory change so Phase 1 actually closes the
 * predictable-credential hole instead of only fixing future accounts.
 *
 * The guest row is deleted without relying on foreign-key cascades (the migrate CLI does not enable
 * foreign_keys). Nullable attribution is nulled; business rows owned by the guest abort the migration
 * with rollback rather than deleting or reassigning production history silently.
 */
export function migratePasswordChangeAndGuestRemoval(db: Database.Database): void {
  const columns = (db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map((r) => r.name);
  db.transaction(() => {
    if (!columns.includes('must_change_password')) {
      db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1))');
    }

    const users = db.prepare('SELECT id, username, password_hash FROM users').all() as { id: number; username: string; password_hash: string }[];
    const mark = db.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?');
    for (const user of users) {
      if (user.username === LEGACY_GUEST_USERNAME) continue;
      try {
        if (bcrypt.compareSync(legacyQuickPassword(user.username), user.password_hash)) mark.run(user.id);
      } catch {
        // A malformed legacy hash is not evidence of the predictable password; leave the account alone.
      }
    }

    const guest = db.prepare('SELECT id FROM users WHERE username = ?').get(LEGACY_GUEST_USERNAME) as { id: number } | undefined;
    if (guest) {
      const blockers: Array<[string, string]> = [
        ['reports', 'user_id'],
        ['massa_launches', 'user_id'],
        ['salida_movements', 'user_id'],
        ['massa_launch_dispatches', 'user_id'],
        ['salida_movement_dispatches', 'user_id'],
      ];
      for (const [table, column] of blockers) {
        if (!tableExists(db, table)) continue;
        const count = (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).get(guest.id) as { n: number }).n;
        if (count > 0) throw new Error(`guest removal refused: ${table} has ${count} row(s) owned by the guest account`);
      }
      const nullables: Array<[string, string]> = [
        ['audit_logs', 'user_id'],
        ['loading_schedules', 'user_id'],
        ['report_tasks', 'created_by_user_id'],
        ['drivers', 'created_by_user_id'],
        ['stock_counts', 'user_id'],
      ];
      for (const [table, column] of nullables) {
        if (tableExists(db, table)) db.prepare(`UPDATE ${table} SET ${column} = NULL WHERE ${column} = ?`).run(guest.id);
      }
      for (const table of ['auth_sessions', 'aero_integration_settings', 'aero_bridge_tickets']) {
        if (tableExists(db, table)) db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(guest.id);
      }
      db.prepare('DELETE FROM users WHERE id = ?').run(guest.id);
    }
    stampSchemaVersion(db, 19);
  }).immediate();
}
