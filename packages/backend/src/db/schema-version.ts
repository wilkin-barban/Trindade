import type Database from 'better-sqlite3';
import {
  foreignKeyViolations,
  observeSchemaShape,
  schemaShapeIssues,
  type ForeignKeyViolation,
} from './schema-shape.js';

/**
 * Schema revision stamped into `PRAGMA user_version` by a fresh installation.
 *
 * Revision history:
 * - 1: the schema as of the 2026-06-17 admin-refactor-loading-rules change, which
 *   dropped `report_products` and `report_quantities` (their data is carried by
 *   `report_items.selected_products` as JSON) and left 14 user tables.
 * - 2: adds `auth_sessions` for refresh-token persistence (token hash, rotation
 *   family, revocation), bringing the schema to 15 user tables.
 * - 3: adds users.security_version and revokes preexisting live sessions.
 * - 4: adds the driver phone column the loading schedules print.
 * - 5: adds `stock_counts`, the daily count of boxes per product.
 * - 6: adds `massa_launches`, the daily launches of massa boxes per product and user.
 * - 7: adds `aero_movements`, the company ERP's movement seats mirrored as a read-only snapshot.
 * - 8: rekeys `aero_movements` by seat and product, because one document carries several line items.
 * - 9: adds `massa_launches.ent_lan`, the ERP seat an imported launch came from, unique when present.
 * - 10: adds `aero_integration_settings` (the erp password, encrypted, one row per owner) and
 *   `aero_bridge_tickets` (one-use tickets the iOS shortcut redeems for the envelope).
 * - 11: adds the salida (baixa) module — `salida_movements`, `salida_movement_items` and `salida_photos` — and
 *   widens the `aero_bridge_tickets.action` CHECK so the shortcut can be armed for `saida`.
 * - 12: widens the `report_photos.mime_type` CHECK to admit `image/heic` and `image/heif`, the formats an iPhone
 *   camera writes. The table is rebuilt because SQLite cannot alter a CHECK in place; it adds no table.
 * - 13: adds `erp_status`, `erp_message`, and `erp_sent_at` to `salida_movements`. The trip to the ERP is its own
 *   state, separate from reconciliation with mirrored seats. The columns are additive and nullable (no rebuild).
 * - 14: adds `result` and `result_at` to `aero_bridge_tickets`. The shortcut POSTs the ERP response
 *   back to the server so large payloads don't exceed URL limits. The columns are additive and nullable (no rebuild).
 *
 * - 19: adds `users.must_change_password` and removes the public guest account.
 * - 20: adds ERP-trust provenance (`aero_movement_snapshots`, `aero_movement_read_attempts`),
 *   ticket/claim attempt ids and vault_version; legacy mirror rows keep snapshot ids NULL.
 * - 21: adds `idempotency_keys`, the stored answer of each critical creation so a client
 *   retry with the same `Idempotency-Key` replays it instead of duplicating the record.
 * - 22: adds the partial UNIQUE index on the active report of a day/shift and
 *   holds a current database to the real shape of `schema.sql` (columns,
 *   foreign keys, indexes and CHECK constraints), not only to table names.
 *   It first normalizes the known legacy drift production carried at 21 —
 *   seven plain indexes `schema.sql` never declares and the dispatch table
 *   revision 16 created without its `user_id` foreign key — and refuses any
 *   look-alike index or orphan dispatch row instead of dropping or deleting.
 * - 23: adds `aero_dispatch_units`, the durable per-body ERP dispatch state
 *   that blocks resending a launch/item whose trip may already have recorded
 *   in the ERP (timeout/uncertainty) until a later mirror read reconciles it
 *   or verifies it absent.
 * - 24: adds `user_notifications`, the per-user notification mailbox the
 *   backend derives from dispatch units and account state (MVP, Vía 1), with
 *   a UNIQUE `source_key` so regenerating a notice never duplicates it. Backfilled from redeemed tickets and live claims.
 * - 25: adds `aero_movement_skipped_seats`, the identity and rejection
 *   reason of every ERP seat the mirror parser discards, per snapshot. With
 *   it, the absence proof is refined: a discarded seat only blocks the
 *   `verified_absent` verdict of units it could actually be (same side and,
 *   where legible, same product/quantity/operator); an illegible discard
 *   still blocks its whole side, and pre-25 snapshots keep blocking by
 *   count, exactly as before.
 * - 26: no new tables. Expires orphaned `armed` dispatch units whose bridge
 *   ticket never redeemed (they wrote nothing in the ERP and would otherwise
 *   block their launch forever), and repairs reconciled ENT_LAN assignments
 *   that pointed at seats first seen before the launch existed, reassigning
 *   chronologically and leaving a real duplicate seat unassigned.
 * - 29: no new tables. Rebuilds `aero_movement_snapshots` and
 *   `aero_dispatch_units` with a nullable `user_id`, so the ERP mirror
 *   provenance and the durable dispatch units survive their author being
 *   deleted (the deletion nulls the author instead of being blocked by it).
 * - 30: no new tables. Rebuilds `reports`, `massa_launches` and
 *   `salida_movements` with a nullable `user_id` plus a
 *   `user_name_snapshot` column, so the operational history survives the
 *   definitive deletion of a deactivated worker: the row keeps its
 *   amounts, dates and reconciliation state, and its authorship becomes
 *   the snapshot of the worker's display name.
 * - 28: adds `aero_service_tokens`, the machine credential of the stock-balance
 *   ingest: one row per service token, holding only its SHA-256 hash, its single
 *   scope and its revocation.
 * - 27: adds the ERP stock-balance mirror — `aero_stock_snapshots` (one reading
 *   of the ERP's balances, with provenance and the hash of its raw payload),
 *   `aero_stock_balances` (one balance per product: EST_QUA, EST_OUT and the
 *   saldo the server derives as their difference) and `aero_stock_lots` (the
 *   product's production lots as that reading carried them). The movements
 *   mirror never held the balance; this is the table the stock screen's ERP
 *   figure reads from now on.
 *
 * Databases created before versioning carry `user_version = 0` and are reported as
 * `unversioned`; nothing about them is assumed, and no startup path rewrites them.
 */
export const SCHEMA_VERSION = 30;

/**
 * The tables a database created by revision 1 must contain: the baseline the
 * versioning scheme was introduced with. A table added by a later revision is
 * deliberately NOT part of it — see `requiredTablesFor` for why that distinction
 * decides whether a migration is reachable at all.
 */
export const BASELINE_TABLES = [
  'audit_logs',
  'drivers',
  'loading_schedules',
  'report_categories',
  'report_items',
  'report_photos',
  'report_tasks',
  'report_templates',
  'report_temperatures',
  'reports',
  'roles',
  'settings',
  'users',
  'vehicles',
] as const;

/** Tables introduced by revision 2: refresh-token session persistence. */
export const REVISION_TWO_TABLES = ['auth_sessions'] as const;

/** Tables introduced by revision 5: the daily count of boxes per product. */
export const REVISION_FIVE_TABLES = ['stock_counts'] as const;

/** Tables introduced by revision 6: the daily launches of massas per product and user. */
export const REVISION_SIX_TABLES = ['massa_launches'] as const;

/** Tables introduced by revision 7: the company ERP's movement seats, mirrored for the plant. */
export const REVISION_SEVEN_TABLES = ['aero_movements'] as const;

/**
 * Tables introduced by revision 10: the encrypted ERP vault (one row per owner) and the one-use
 * bridge tickets the iOS shortcut redeems for the envelope. Only the SHA-256 of a ticket lives in
 * the table, so reading it does not let anyone redeem one.
 */
export const REVISION_TEN_TABLES = ['aero_bridge_tickets', 'aero_integration_settings'] as const;

/**
 * The inventory as it stood before revision 10: revisions 3, 4, 8 and 9 widened existing tables
 * and added none, so revisions 7, 8 and 9 are all required to contain exactly this.
 */
/**
 * Tables introduced by revision 11: the movement, its items and its optional photos.
 *
 * They are additive: no existing table changes shape except `aero_bridge_tickets`, whose
 * `action` CHECK has to admit `saida` for the shortcut that writes the exit.
 */
export const REVISION_ELEVEN_TABLES = [
  'salida_movements',
  'salida_movement_items',
  'salida_photos',
] as const;

const TABLES_THROUGH_REVISION_NINE: readonly string[] = [
  ...BASELINE_TABLES,
  ...REVISION_TWO_TABLES,
  ...REVISION_FIVE_TABLES,
  ...REVISION_SIX_TABLES,
  ...REVISION_SEVEN_TABLES,
].sort();

/** The inventory as it stood before revision 11: revisions 8 and 9 widened tables, 10 added two. */
const TABLES_THROUGH_REVISION_TEN: readonly string[] = [
  ...TABLES_THROUGH_REVISION_NINE,
  ...REVISION_TEN_TABLES,
].sort();

/**
 * The user tables the approved schema defines. Kept in code because the read-only
 * status report needs an expectation to compare against; the test suite ties this
 * list to the tables `schema.sql` actually creates.
 */
/** Revision 15 añade la palabra del operario sobre la tablet, que antes vivía sólo en cada dispositivo. */
export const REVISION_FIFTEEN_TABLES = ['massa_tablet_acks'] as const;

/** Revision 16 reclama el despacho de un lanzamiento al ERP para que no salga dos veces. */
export const REVISION_SIXTEEN_TABLES = ['massa_launch_dispatches'] as const;

/** Revision 17 reclama el reenvío de una baja al ERP, por la misma razón y con el mismo vencimiento. */
export const REVISION_SEVENTEEN_TABLES = ['salida_movement_dispatches'] as const;

/**
 * Revision 18 retira `massa_tablet_acks`: era una conciliación manual y la planta la rechazó. El inventario de la
 * build ya no la exige, y una base 17 sigue pidiéndola hasta que se migre.
 */
/** Revision 20 añade snapshots de procedencia y read-attempts Android del espejo ERP. */
export const REVISION_TWENTY_TABLES = ['aero_movement_read_attempts', 'aero_movement_snapshots'] as const;

/** Revision 21 añade las claves de idempotencia de las creaciones críticas (Fase 3). */
export const REVISION_TWENTY_ONE_TABLES = ['idempotency_keys'] as const;

/** Revision 23 añade las unidades durables de despacho ERP anti-duplicado. */
export const REVISION_TWENTY_THREE_TABLES = ['aero_dispatch_units'] as const;

/** Revision 24 añade el buzón de avisos por usuario (notificaciones MVP). */
export const REVISION_TWENTY_FOUR_TABLES = ['user_notifications'] as const;

/** Revision 25 añade la identidad de los asientos descartados del espejo ERP. */
export const REVISION_TWENTY_FIVE_TABLES = ['aero_movement_skipped_seats'] as const;

const TABLES_THROUGH_REVISION_NINETEEN: readonly string[] = [
  ...TABLES_THROUGH_REVISION_TEN,
  ...REVISION_ELEVEN_TABLES,
  ...REVISION_SIXTEEN_TABLES,
  ...REVISION_SEVENTEEN_TABLES,
].sort();

const TABLES_THROUGH_REVISION_TWENTY: readonly string[] = [
  ...TABLES_THROUGH_REVISION_NINETEEN,
  ...REVISION_TWENTY_TABLES,
].sort();

const TABLES_THROUGH_REVISION_TWENTY_TWO: readonly string[] = [
  ...TABLES_THROUGH_REVISION_TWENTY,
  ...REVISION_TWENTY_ONE_TABLES,
].sort();

const TABLES_THROUGH_REVISION_TWENTY_THREE: readonly string[] = [
  ...TABLES_THROUGH_REVISION_TWENTY_TWO,
  ...REVISION_TWENTY_THREE_TABLES,
].sort();

const TABLES_THROUGH_REVISION_TWENTY_FOUR: readonly string[] = [
  ...TABLES_THROUGH_REVISION_TWENTY_THREE,
  ...REVISION_TWENTY_FOUR_TABLES,
].sort();

/** Revision 27 añade el espejo de saldos de estoque del ERP: la lectura, sus saldos y sus lotes. */
export const REVISION_TWENTY_SEVEN_TABLES = [
  'aero_stock_balances',
  'aero_stock_lots',
  'aero_stock_snapshots',
] as const;

const TABLES_THROUGH_REVISION_TWENTY_SIX: readonly string[] = [
  ...TABLES_THROUGH_REVISION_TWENTY_FOUR,
  ...REVISION_TWENTY_FIVE_TABLES,
].sort();

/** Revision 28 añade los tokens de servicio de la ingesta de saldos. */
export const REVISION_TWENTY_EIGHT_TABLES = ['aero_service_tokens'] as const;

const TABLES_THROUGH_REVISION_TWENTY_SEVEN: readonly string[] = [
  ...TABLES_THROUGH_REVISION_TWENTY_SIX,
  ...REVISION_TWENTY_SEVEN_TABLES,
].sort();

export const SCHEMA_TABLES: readonly string[] = [
  ...TABLES_THROUGH_REVISION_TWENTY_SEVEN,
  ...REVISION_TWENTY_EIGHT_TABLES,
].sort();

/**
 * The tables a database stamped at `version` is required to contain.
 *
 * This is deliberately NOT `SCHEMA_TABLES`. A table introduced by a later revision is
 * absent from an earlier database by design, and that absence is exactly what the
 * migration repairs. Requiring it would classify every earlier database
 * `incompatible`, and because the migrate command refuses that verdict without ever
 * opening the file for writing, the migration that adds the table could never run.
 *
 * An unversioned database is required to satisfy only the baseline, because nothing
 * further is known about it.
 */
export function requiredTablesFor(version: number): readonly string[] {
  // Revisions 11, 12, 13 and 14 carry the same table inventory: revision 12 widened a CHECK on `report_photos`,
  // revision 13 added nullable columns to `salida_movements`, and revision 14 added nullable columns to
  // `aero_bridge_tickets`. Requiring anything more of revision 11, 12 or 13 would classify them `incompatible`,
  // and the migrate command refuses that verdict without opening the file for writing.
  // Revisions 11 through 14 share the inventory that revisions 12, 13 and 14 only widened with columns.
  // Revision 15 adds `massa_tablet_acks`: asking a 14 database for it would classify it `incompatible`, and the
  // migrate command refuses that verdict without opening the file, so the migration could never run.
  // Revision 16 adds `massa_launch_dispatches`; a 15 database that is asked for it would be classified
  // `incompatible` and the migration could never run.
  // Revision 17 adds `salida_movement_dispatches`; a 16 database that is asked for it would be classified
  // `incompatible` and the migration could never run.
  // Revision 18 drops `massa_tablet_acks`; a 17 database still carries it, so its inventory keeps asking for it.
  // Revision 26 adds no table (it expires orphaned armed units and repairs
  // ENT_LAN traceability in place): 25 and 26 share the inventory.
  // Revision 30 adds no table either (it rebuilds the three history tables
  // with a nullable user_id and a name snapshot column): 28, 29 and 30
  // share the inventory.
  // Revision 29 adds no table either (it rebuilds two tables with a nullable
  // user_id): 28 and 29 share the inventory.
  if (version >= 28) return SCHEMA_TABLES;
  // Revision 28 adds aero_service_tokens; asking a 27 database for it would
  // classify it incompatible and block the migration that creates it.
  if (version >= 27) return TABLES_THROUGH_REVISION_TWENTY_SEVEN;
  // Revision 27 adds the stock-balance mirror; asking a 25/26 database for
  // its tables would classify it incompatible and block the migration that
  // creates them. Revisions 25 and 26 share the inventory.
  if (version >= 25) return TABLES_THROUGH_REVISION_TWENTY_SIX;
  // Revision 25 adds aero_movement_skipped_seats; asking a 24 database for  // it would classify it incompatible and block the migration that creates it.
  if (version >= 24) return TABLES_THROUGH_REVISION_TWENTY_FOUR;
  // Revision 24 adds user_notifications; asking a 23 database for it would
  // classify it incompatible and block the migration that creates it.
  if (version >= 23) return TABLES_THROUGH_REVISION_TWENTY_THREE;
  // Revision 22 adds an index, not a table: 21 and 22 share the inventory.
  // Revision 23 adds aero_dispatch_units; asking a 22 database for it would
  // classify it incompatible and block the migration that creates it.
  if (version >= 21) return TABLES_THROUGH_REVISION_TWENTY_TWO;
  // Revision 20 predates idempotency keys; asking it for the table would classify it
  // `incompatible` and block the very migration that creates it.
  if (version >= 20) return TABLES_THROUGH_REVISION_TWENTY;
  if (version >= 18) return TABLES_THROUGH_REVISION_NINETEEN; // 18/19 predate provenance tables; asking for them would block migration 20.
  if (version >= 17) return [...TABLES_THROUGH_REVISION_NINETEEN, ...REVISION_FIFTEEN_TABLES].sort();
  if (version >= 16)
    return [
      ...TABLES_THROUGH_REVISION_TEN,
      ...REVISION_ELEVEN_TABLES,
      ...REVISION_FIFTEEN_TABLES,
      ...REVISION_SIXTEEN_TABLES,
    ].sort();
  if (version >= 15) return [...TABLES_THROUGH_REVISION_TEN, ...REVISION_ELEVEN_TABLES, ...REVISION_FIFTEEN_TABLES].sort();
  if (version >= 11) return [...TABLES_THROUGH_REVISION_TEN, ...REVISION_ELEVEN_TABLES].sort();
  // A revision 10 database predates the salida module. Asking it for the three tables would classify it
  // `incompatible`, and the migrate command refuses that verdict without opening the file for writing, so the
  // very migration that adds them could never run.
  if (version >= 10) return TABLES_THROUGH_REVISION_TEN;
  // A revision 9 database predates the ERP vault. Asking it for `aero_integration_settings` or
  // `aero_bridge_tickets` would classify it `incompatible`, and the migrate command refuses that
  // verdict without ever opening the file for writing, so the very migration that adds the two
  // tables could never run. Revision 9 is therefore held to the inventory it actually has.
  if (version >= 9) return TABLES_THROUGH_REVISION_NINE;
  // Revisions 7 and 8 are held to the same inventory, because revisions 8 and 9 widened existing
  // tables and added none: the two branches differ in intent, not in list.
  if (version >= 7) return TABLES_THROUGH_REVISION_NINE;
  if (version >= 6) {
    return [...BASELINE_TABLES, ...REVISION_TWO_TABLES, ...REVISION_FIVE_TABLES, ...REVISION_SIX_TABLES].sort();
  }
  if (version >= 5) return [...BASELINE_TABLES, ...REVISION_TWO_TABLES, ...REVISION_FIVE_TABLES].sort();
  // A database stamped below 5 is asked only for what its own revision introduced: asking it for
  // `stock_counts` would call it incompatible and would refuse the very migration that gives it one.
  if (version >= 2) return [...BASELINE_TABLES, ...REVISION_TWO_TABLES].sort();
  return BASELINE_TABLES;
}

export type SchemaObservation = {
  version: number;
  integrity: string;
  tables: string[];
  /** Shape drift against `schema.sql`; only judged at the supported revision. */
  shapeIssues?: string[];
  foreignKeyViolations?: ForeignKeyViolation[];
};

export type SchemaVerdict =
  /** Revision matches and every expected table is present. */
  | 'current'
  /** No revision stamp: created before schema versioning. */
  | 'unversioned'
  /** Stamped with an older revision, so a migration is pending. */
  | 'outdated'
  /** Integrity failed or expected tables are missing. */
  | 'incompatible'
  /** Stamped with a newer revision than this build supports: never downgrade it. */
  | 'newer';

export type SchemaReport = {
  version: number;
  expectedVersion: number;
  integrity: string;
  tables: string[];
  missingTables: string[];
  unexpectedTables: string[];
  shapeIssues: string[];
  foreignKeyViolations: ForeignKeyViolation[];
  verdict: SchemaVerdict;
  summary: string;
};

/**
 * Classify one observation against the supported revision.
 *
 * Precedence is deliberate: a failed integrity check is reported before anything
 * else, then a database stamped with a newer revision (it was written by a build
 * this one knows nothing about, so missing tables would be misleading), then
 * missing tables, then the revision comparison.
 *
 * Missing tables are judged against the tables the database's OWN revision requires
 * (`requiredTablesFor`), not against everything the current build understands. A
 * revision 1 database legitimately lacks `auth_sessions`, and treating that as missing
 * would refuse the migration that adds it. Unexpected tables are still judged against
 * the full current inventory, because a table this build does not know cannot be
 * something an older revision was supposed to have.
 */
export function classifySchema(
  observation: SchemaObservation,
  expectedVersion: number = SCHEMA_VERSION,
): SchemaReport {
  const tables = [...observation.tables].sort();
  const required = requiredTablesFor(observation.version);
  const missingTables = required.filter((table) => !tables.includes(table));
  const unexpectedTables = tables.filter((table) => !SCHEMA_TABLES.includes(table));
  const shapeIssues = observation.shapeIssues ?? [];
  const fkViolations = observation.foreignKeyViolations ?? [];

  let verdict: SchemaVerdict;
  if (observation.integrity !== 'ok') verdict = 'incompatible';
  else if (observation.version > expectedVersion) verdict = 'newer';
  else if (missingTables.length > 0) verdict = 'incompatible';
  else if (fkViolations.length > 0) verdict = 'incompatible';
  // Shape is judged only at the supported revision: an older database is
  // missing later columns and indexes by design, and that absence is exactly
  // what the migration repairs.
  else if (observation.version === expectedVersion && shapeIssues.length > 0) verdict = 'incompatible';
  else if (observation.version === 0) verdict = 'unversioned';
  else if (observation.version < expectedVersion) verdict = 'outdated';
  else verdict = 'current';

  return {
    version: observation.version,
    expectedVersion,
    integrity: observation.integrity,
    tables,
    missingTables,
    unexpectedTables,
    shapeIssues,
    foreignKeyViolations: fkViolations,
    verdict,
    summary: summarize(
      verdict,
      observation.version,
      expectedVersion,
      missingTables,
      tables,
      unexpectedTables,
      shapeIssues,
      fkViolations,
    ),
  };
}

function summarize(
  verdict: SchemaVerdict,
  version: number,
  expectedVersion: number,
  missingTables: string[],
  tables: string[],
  unexpectedTables: string[],
  shapeIssues: string[] = [],
  fkViolations: ForeignKeyViolation[] = [],
): string {
  const extra = unexpectedTables.length > 0 ? `; unexpected tables: ${unexpectedTables.join(', ')}` : '';
  switch (verdict) {
    case 'current':
      return `revision ${version}; ${tables.length} tables present${extra}`;
    case 'unversioned':
      return `no revision stamp (created before schema versioning); ${tables.length} tables present${extra}`;
    case 'outdated':
      return `revision ${version} is older than the supported revision ${expectedVersion}; a migration is pending${extra}`;
    case 'newer':
      return `revision ${version} is newer than the supported revision ${expectedVersion}; this build must not touch it${extra}`;
    case 'incompatible':
      if (missingTables.length > 0) return `missing tables: ${missingTables.join(', ')}${extra}`;
      if (fkViolations.length > 0) {
        return `foreign key violations: ${fkViolations
          .map((violation) => `${violation.table} row ${violation.rowid ?? '?'} -> ${violation.parent}`)
          .join(', ')}${extra}`;
      }
      if (shapeIssues.length > 0) return `schema shape differs: ${shapeIssues.join('; ')}${extra}`;
      return 'integrity check failed';
  }
}

/** Read one observation from a database. Performs no writes. */
export function observeSchema(db: Database.Database): SchemaObservation {
  const version = db.pragma('user_version', { simple: true }) as number;
  const integrity = db.pragma('quick_check', { simple: true }) as string;
  const tables = (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .pluck()
      .all() as string[]
  ).sort();
  return { version, integrity, tables, foreignKeyViolations: foreignKeyViolations(db) };
}

/** Classify a database against the supported revision. Performs no writes. */
export function readSchemaReport(
  db: Database.Database,
  expectedVersion: number = SCHEMA_VERSION,
): SchemaReport {
  const observation = observeSchema(db);
  if (observation.version === expectedVersion && observation.integrity === 'ok') {
    observation.shapeIssues = schemaShapeIssues(observeSchemaShape(db));
  }
  return classifySchema(observation, expectedVersion);
}

/** Render one report as the lines the status command prints. */
export function formatReport(databasePath: string, report: SchemaReport): string[] {
  const lines = [
    `database: ${databasePath}`,
    `integrity: ${report.integrity}`,
    `schema revision: ${report.version} (this build supports ${report.expectedVersion})`,
    `tables: ${report.tables.length} observed, ${report.missingTables.length} missing, ${report.unexpectedTables.length} unexpected`,
  ];
  if (report.missingTables.length > 0) lines.push(`missing tables: ${report.missingTables.join(', ')}`);
  if (report.unexpectedTables.length > 0) lines.push(`unexpected tables: ${report.unexpectedTables.join(', ')}`);
  if (report.shapeIssues.length > 0) lines.push(`shape issues: ${report.shapeIssues.join('; ')}`);
  if (report.foreignKeyViolations.length > 0) {
    lines.push(
      `foreign key violations: ${report.foreignKeyViolations
        .map((violation) => `${violation.table} row ${violation.rowid ?? '?'} -> ${violation.parent}`)
        .join(', ')}`,
    );
  }
  lines.push(`verdict: ${report.verdict} — ${report.summary}`);
  return lines;
}

/**
 * Stamp a revision into a database. The fresh-installation path calls this with the
 * supported revision inside its creation transaction; the stepwise migration calls it
 * with each intermediate revision it produces. An existing production database is
 * never stamped, migrated, or otherwise written by startup.
 */
export function stampSchemaVersion(db: Database.Database, version: number = SCHEMA_VERSION): void {
  db.pragma(`user_version = ${version}`);
}
