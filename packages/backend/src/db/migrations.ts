import type Database from 'better-sqlite3';
import { migrateAuthSessions } from './auth-sessions-migration.js';
import { migrateDriverPhone } from './driver-phone-migration.js';
import { migrateStockCounts } from './stock-migration.js';
import { migrateLegacyReportTemperatures } from './report-temperatures-migration.js';
import { migrateSecurityVersion } from './security-version-migration.js';
import { migrateMassaLaunches } from './massa-launches-migration.js';
import { migrateAeroMovements } from './aero-movements-migration.js';
import { migrateAeroMovementSeats } from './aero-movement-seats-migration.js';
import { migrateAeroVault } from './aero-vault-migration.js';
import { migrateMassaLaunchSeats } from './massa-launches-seat-migration.js';
import { migrateSalida } from './salida-migration.js';
import { migratePasswordChangeAndGuestRemoval } from './password-change-guest-removal-migration.js';
import { applyAeroTrustMigration } from './aero-trust-migration.js';
import { migrateIdempotencyKeys } from './idempotency-migration.js';
import { migrateDispatchUnits } from './dispatch-units-migration.js';
import { migrateNotifications } from './notifications-migration.js';
import { migrateSkippedSeats } from './skipped-seats-migration.js';
import { migrateDispatchAudit } from './dispatch-audit-migration.js';
import { migrateStockBalances } from './stock-balances-migration.js';
import { migrateServiceTokens } from './service-tokens-migration.js';
import { migrateAeroUserReferences } from './aero-user-reference-migration.js';
import { migrateUserHistorySnapshots } from './user-history-snapshot-migration.js';
import {
  DuplicateActiveReportsError,
  SchemaShapeMigrationError,
  duplicateActiveReports,
  legacyDriftIssues,
  migrateReportUniqueAndShape,
} from './report-unique-shape-migration.js';
import { SCHEMA_VERSION, readSchemaReport, stampSchemaVersion, type SchemaReport } from './schema-version.js';

export type MigrateResult =
  | { outcome: 'already-current'; report: SchemaReport }
  | { outcome: 'migrated'; from: number; to: number; rebuiltTemperatures: boolean; report: SchemaReport }
  | { outcome: 'refused'; reason: string; report: SchemaReport };

/**
 * The `report_photos.mime_type` CHECK this build writes, kept in one place so the DDL a migrated database stores and
 * the DDL a fresh installation gets from `schema.sql` cannot drift apart.
 */
const REPORT_PHOTO_MIME_CHECK =
  "CHECK(mime_type IN ('image/jpeg','image/png','image/webp','image/heic','image/heif'))";

/**
 * Revision 11 → 12: widen `report_photos.mime_type` for the two formats an iPhone camera writes.
 *
 * SQLite cannot alter a CHECK in place, so the table is rebuilt the same way revision 11 rebuilt
 * `aero_bridge_tickets`: create the final shape under a temporary name, copy every row with its own id, count the
 * copy against the original, and only then drop the original. The count is compared inside the same immediate
 * transaction, so an interrupted migration leaves the old table untouched instead of losing a photo link. Dropping
 * a table drops its indexes, so `idx_report_photos_report_id` is recreated; the `public_token` UNIQUE constraint and
 * the AUTOINCREMENT sequence come back with the table and its rows.
 *
 * Re-entering the step is a no-op: the stored DDL is the flag, so a database whose table already admits `image/heic`
 * (a fresh installation, or one interrupted after this step) is left exactly as it is.
 *
 * Returns whether the table was rebuilt.
 */
export function widenReportPhotoMimeCheck(db: Database.Database): boolean {
  const stored = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'report_photos'")
    .get() as { sql: string } | undefined;
  if (!stored || stored.sql.includes("'image/heic'")) return false;

  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      const before = (db.prepare('SELECT COUNT(*) AS n FROM report_photos').get() as { n: number }).n;

      db.exec(`CREATE TABLE report_photos_revision12 (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        report_id    INTEGER NOT NULL REFERENCES reports(id),
        file_path    TEXT    NOT NULL,
        file_size    INTEGER NOT NULL,
        mime_type    TEXT    NOT NULL ${REPORT_PHOTO_MIME_CHECK},
        public_token TEXT    UNIQUE,
        created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
      )`);

      db.exec(`INSERT INTO report_photos_revision12
        (id, report_id, file_path, file_size, mime_type, public_token, created_at)
        SELECT id, report_id, file_path, file_size, mime_type, public_token, created_at
        FROM report_photos`);

      const after = (db.prepare('SELECT COUNT(*) AS n FROM report_photos_revision12').get() as { n: number }).n;
      if (after !== before) {
        throw new Error(`report_photos rebuild copied ${after} of ${before} rows; refusing to drop the original`);
      }

      db.exec('DROP TABLE report_photos');
      db.exec('ALTER TABLE report_photos_revision12 RENAME TO report_photos');
      db.exec('CREATE INDEX IF NOT EXISTS idx_report_photos_report_id ON report_photos(report_id)');
    }).immediate();
  } finally {
    db.pragma('foreign_keys = ON');
  }
  return true;
}

/**
 * Revision 12 → 13: the separate ERP trip verdict for salida movements.
 *
 * Adds `erp_status`, `erp_message`, and `erp_sent_at` to `salida_movements`.
 * The columns are additive and nullable: existing rows stay untouched with null values,
 * and SQLite alters the table in place without rebuild.
 *
 * Re-entering the step is a no-op: PRAGMA table_info guards each ADD COLUMN.
 */
export function migrateSalidaErpStatus(db: Database.Database): void {
  db.transaction(() => {
    const columns = (db.prepare('PRAGMA table_info(salida_movements)').all() as { name: string }[]).map(
      (row) => row.name,
    );
    if (!columns.includes('erp_status')) {
      db.exec('ALTER TABLE salida_movements ADD COLUMN erp_status TEXT NULL');
    }
    if (!columns.includes('erp_message')) {
      db.exec('ALTER TABLE salida_movements ADD COLUMN erp_message TEXT NULL');
    }
    if (!columns.includes('erp_sent_at')) {
      db.exec('ALTER TABLE salida_movements ADD COLUMN erp_sent_at TEXT NULL');
    }
    stampSchemaVersion(db, 13);
  }).immediate();
}

/**
 * Revision 14 → 15: el ack «Já na tablet» pasa a vivir en el servidor.
 *
 * Hasta ahora el ack era estado del dispositivo: `SharedPreferences` en Android y `localStorage` en la web. Nadie
 * lo veía desde el otro cliente, así que un operario podía marcar una fila en su teléfono y la web seguía
 * mostrándola pendiente. La tabla guarda la palabra de la persona -- quién dijo que el lanzamiento ya está en la
 * tablet y cuándo -- y la clave foránea con `ON DELETE CASCADE` evita que un ack sobreviva al lanzamiento que
 * describía.
 *
 * Es aditiva: crea una tabla y no toca ninguna fila existente.
 */
export function migrateMassasTabletAcks(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS massa_tablet_acks (
      launch_id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      acked_at TEXT NOT NULL,
      FOREIGN KEY (launch_id) REFERENCES massa_launches(id) ON DELETE CASCADE
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS idx_massa_tablet_acks_user ON massa_tablet_acks(user_id)');
    stampSchemaVersion(db, 15);
  }).immediate();
}

/**
 * Revision 15 → 16: el despacho de un lanzamiento al ERP se reclama una vez.
 *
 * Hasta acá, dos cuentas autorizadas -- el operario y un Administrador -- podían enviar la misma fila y el ERP
 * recibía dos asientos: el 2026-11-30 el lanzamiento 274 entró dos veces, una desde el teléfono de su dueño y
 * otra desde la web de un Administrador, con 200 las dos. La escritura la hace el cliente contra Aero32, así que
 * el servidor no puede impedir que el ERP reciba una petición: lo que sí puede es no acuñar el ticket que la
 * habilita. La tabla guarda el reclamo con vencimiento -- un envío que nunca vuelve no bloquea la fila para
 * siempre -- y la clave foránea con CASCADE no deja reclamos huérfanos.
 *
 * Es aditiva: crea una tabla y no toca ninguna fila existente.
 */
export function migrateMassaLaunchDispatches(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS massa_launch_dispatches (
      launch_id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      claimed_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      FOREIGN KEY (launch_id) REFERENCES massa_launches(id) ON DELETE CASCADE
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS idx_massa_launch_dispatches_expires ON massa_launch_dispatches(expires_at)');
    stampSchemaVersion(db, 16);
  }).immediate();
}

/**
 * Revision 16 → 17: claim the re-send of a baixa to the ERP, one holder at a time.
 *
 * Same shape and same TTL as `massa_launch_dispatches`: the claim is what stops two clients —the operator's phone
 * and an administrator's browser— from writing the same exit twice. Additive and empty on arrival, so existing
 * rows and every earlier behaviour stay untouched.
 */
export function migrateSalidaMovementDispatches(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS salida_movement_dispatches (
      movement_id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      claimed_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      FOREIGN KEY (movement_id) REFERENCES salida_movements(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS idx_salida_movement_dispatches_expires ON salida_movement_dispatches(expires_at)');
    stampSchemaVersion(db, 17);
  }).immediate();
}

/**
 * Revision 13 → 14: store bridge ticket results on the server instead of callback URL.
 *
 * Adds `result` and `result_at` to `aero_bridge_tickets`.
 * The columns are additive and nullable: existing rows stay untouched with null values,
 * and SQLite alters the table in place without rebuild.
 *
 * Re-entering the step is a no-op: PRAGMA table_info guards each ADD COLUMN.
 */
export function migrateAeroBridgeTicketResult(db: Database.Database): void {
  db.transaction(() => {
    const columns = (db.prepare('PRAGMA table_info(aero_bridge_tickets)').all() as { name: string }[]).map(
      (row) => row.name,
    );
    if (!columns.includes('result')) {
      db.exec('ALTER TABLE aero_bridge_tickets ADD COLUMN result TEXT NULL');
    }
    if (!columns.includes('result_at')) {
      db.exec('ALTER TABLE aero_bridge_tickets ADD COLUMN result_at TEXT NULL');
    }
    stampSchemaVersion(db, 14);
  }).immediate();
}

/**
 * Bring an existing database up to the supported revision, once, and never at
 * startup. This is the sanctioned write path that the Production Immutability Gate
 * leaves to an explicit operator decision: the caller opens the file read-write only
 * after classifying it read-only, and this function refuses anything it cannot
 * safely migrate.
 *
 * - `current` is a no-op.
 * - `newer` is refused: this build knows nothing about that revision and must never
 *   downgrade it.
 * - `incompatible` (failed integrity or missing tables) is refused without writing.
 * - `unversioned` (revision 0) runs every step in order and ends stamped at the
 *   supported revision.
 * - `outdated` (a lower stamped revision) runs only the steps above its revision.
 *
 * Each step declares the revision it produces, runs only when the observed revision is
 * below it, is idempotent, and stamps its own revision afterwards. Stamping each step
 * separately means a crash between steps resumes from the next pending one instead of
 * re-running already-applied work.
 */
export function migrateDatabase(db: Database.Database): MigrateResult {
  const before = readSchemaReport(db);

  if (before.verdict === 'newer') {
    return {
      outcome: 'refused',
      reason: `revision ${before.version} is newer than this build supports (${SCHEMA_VERSION}); never downgrade`,
      report: before,
    };
  }
  if (before.verdict === 'incompatible') {
    return { outcome: 'refused', reason: before.summary, report: before };
  }
  if (before.verdict === 'current') {
    return { outcome: 'already-current', report: before };
  }

  // Revision 22 cannot create its UNIQUE index over duplicated active
  // reports, and it must never choose one to delete. Refuse before any step
  // writes, whatever revision the database is coming from.
  const duplicates = duplicateActiveReports(db);
  if (duplicates.length > 0) {
    return {
      outcome: 'refused',
      reason: new DuplicateActiveReportsError(duplicates).message,
      report: before,
    };
  }

  // Revision 22 normalizes only the known legacy drift (seven plain indexes
  // schema.sql never declares and the dispatch table revision 16 created
  // without its user foreign key). A look-alike index or an orphan dispatch
  // row refuses here, before any step writes, instead of being dropped or
  // deleted at revision 22 after earlier steps already ran.
  if (before.version < 22) {
    const driftIssues = legacyDriftIssues(db);
    if (driftIssues.length > 0) {
      return {
        outcome: 'refused',
        reason: new SchemaShapeMigrationError(driftIssues).message,
        report: before,
      };
    }
  }

  let rebuiltTemperatures = false;

  // Steps are ordered oldest-first. `apply` is only invoked when `before.version`
  // is below the revision the step produces, so a revision 1 database skips the
  // legacy rebuild entirely and runs only the additive 1 → 2 step.
  const steps: ReadonlyArray<{ to: number; apply: () => void }> = [
    {
      to: 1,
      apply: () => {
        rebuiltTemperatures = migrateLegacyReportTemperatures(db);
        stampSchemaVersion(db, 1);
      },
    },
    {
      to: 2,
      apply: () => {
        migrateAuthSessions(db);
        stampSchemaVersion(db, 2);
      },
    },
    { to: 3, apply: () => migrateSecurityVersion(db) },
    { to: 4, apply: () => migrateDriverPhone(db) },
    { to: 5, apply: () => migrateStockCounts(db) },
    { to: 6, apply: () => migrateMassaLaunches(db) },
    { to: 7, apply: () => migrateAeroMovements(db) },
    { to: 8, apply: () => migrateAeroMovementSeats(db) },
    { to: 9, apply: () => migrateMassaLaunchSeats(db) },
    { to: 10, apply: () => migrateAeroVault(db) },
    { to: 11, apply: () => migrateSalida(db) },
    {
      to: 12,
      apply: () => {
        widenReportPhotoMimeCheck(db);
        stampSchemaVersion(db, 12);
      },
    },
    {
      to: 13,
      apply: () => {
        migrateSalidaErpStatus(db);
      },
    },
    {
      to: 14,
      apply: () => {
        migrateAeroBridgeTicketResult(db);
      },
    },
    { to: 15, apply: () => migrateMassasTabletAcks(db) },
    { to: 16, apply: () => migrateMassaLaunchDispatches(db) },
    { to: 17, apply: () => migrateSalidaMovementDispatches(db) },
    { to: 18, apply: () => migrateDropMassasTabletAcks(db) },
    { to: 19, apply: () => migratePasswordChangeAndGuestRemoval(db) },
    { to: 20, apply: () => applyAeroTrustMigration(db) },
    { to: 21, apply: () => migrateIdempotencyKeys(db) },
    { to: 22, apply: () => migrateReportUniqueAndShape(db) },
    { to: 23, apply: () => migrateDispatchUnits(db) },
    { to: 24, apply: () => migrateNotifications(db) },
    { to: 25, apply: () => migrateSkippedSeats(db) },
    { to: 26, apply: () => migrateDispatchAudit(db) },
    { to: 27, apply: () => migrateStockBalances(db) },
    { to: 28, apply: () => migrateServiceTokens(db) },
    { to: 29, apply: () => migrateAeroUserReferences(db) },
    { to: 30, apply: () => migrateUserHistorySnapshots(db) },
  ];

  try {
    for (const step of steps) {
      if (before.version < step.to) {
        step.apply();
      }
    }
  } catch (error) {
    if (error instanceof DuplicateActiveReportsError || error instanceof SchemaShapeMigrationError) {
      return { outcome: 'refused', reason: error.message, report: readSchemaReport(db) };
    }
    throw error;
  }

  // Guard the step list against drifting from the revision this build claims to support:
  // bumping SCHEMA_VERSION without extending the list would otherwise leave every
  // migrated database stamped below what the build advertises, and the post-migration
  // report would then be refused on every run. This compares declared constants only,
  // so it cannot fire because of database state.
  const highestStep = steps.length > 0 ? steps[steps.length - 1].to : 0;
  if (highestStep !== SCHEMA_VERSION) {
    throw new Error(
      `migration steps reach revision ${highestStep} but this build supports ${SCHEMA_VERSION}: ` +
        'the stepwise list and SCHEMA_VERSION must be updated together',
    );
  }

  const after = readSchemaReport(db);
  if (after.verdict !== 'current') {
    return { outcome: 'refused', reason: `migration produced ${after.verdict}: ${after.summary}`, report: after };
  }
  return { outcome: 'migrated', from: before.version, to: SCHEMA_VERSION, rebuiltTemperatures, report: after };
}

/**
 * Revision 17 → 18: retire the operator's word about the tablet.
 *
 * The acknowledgement was a manual reconciliation: it never asked the ERP anything, and the plant rejected it. The
 * table held no row when this shipped, so the drop loses nothing; the step stays idempotent for a database that
 * somehow still carries it.
 */
export function migrateDropMassasTabletAcks(db: Database.Database): void {
  db.transaction(() => {
    db.exec('DROP INDEX IF EXISTS idx_massa_tablet_acks_user');
    db.exec('DROP TABLE IF EXISTS massa_tablet_acks');
    stampSchemaVersion(db, 18);
  }).immediate();
}
