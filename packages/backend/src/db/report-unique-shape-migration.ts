import type Database from 'better-sqlite3';
import { foreignKeyViolations, observeSchemaShape, schemaShapeIssues } from './schema-shape.js';
import { stampSchemaVersion } from './schema-version.js';

/**
 * Revision 21 → 22 (Fase 4, 11A): one active report per day/shift, enforced by
 * the database, and a current database held to the real shape of schema.sql.
 *
 * The application already refused a second active report for the same
 * day/shift, but only by reading before inserting: two writers could both
 * pass the read. The partial UNIQUE index closes that race while inactive
 * history may still repeat the slot.
 *
 * Duplicates that already exist are never deleted or deactivated here. The
 * migration refuses and names the duplicated slots; choosing which report is
 * the real one is a plant decision, not a migration's.
 *
 * Known legacy drift is normalized first, and only that drift. Production
 * reached revision 21 carrying seven plain indexes schema.sql never declares
 * (verified read-only against the approved phase-4 backup snapshot: every one
 * is a non-unique, non-partial index on the columns named below) and a
 * `massa_launch_dispatches` table created by revision 16 without the
 * `user_id REFERENCES users(id)` foreign key schema.sql declares. Those exact
 * indexes are dropped and that exact table is rebuilt with both foreign keys,
 * preserving every row. Anything that merely shares a name with the known
 * drift — a UNIQUE or partial index, other columns, another table — is not
 * dropped blind: the migration refuses and names it, as it refuses orphan
 * dispatch rows instead of deleting them. Every other shape difference keeps
 * refusing through the full validation below.
 */

export type DuplicateActiveReport = {
  reportDate: string;
  turno: string;
  count: number;
  ids: number[];
};

export class DuplicateActiveReportsError extends Error {
  constructor(readonly duplicates: DuplicateActiveReport[]) {
    super(
      'active reports already duplicate a day/shift: ' +
        duplicates
          .map((duplicate) => `${duplicate.reportDate}/${duplicate.turno} ids ${duplicate.ids.join(',')}`)
          .join('; ') +
        '; resolve them by hand, the migration deletes nothing',
    );
    this.name = 'DuplicateActiveReportsError';
  }
}

export class SchemaShapeMigrationError extends Error {
  constructor(readonly issues: string[]) {
    super(`schema shape differs from schema.sql: ${issues.join('; ')}`);
    this.name = 'SchemaShapeMigrationError';
  }
}

/**
 * The seven legacy indexes production carries that schema.sql does not
 * declare, with the exact definition each one must have to be dropped.
 * Columns carry their sort direction, as `PRAGMA index_xinfo` reports it.
 */
const LEGACY_INDEXES: ReadonlyArray<{ name: string; table: string; columns: string[] }> = [
  { name: 'idx_drivers_created_by_user_id', table: 'drivers', columns: ['created_by_user_id'] },
  { name: 'idx_report_tasks_created_by_user_id', table: 'report_tasks', columns: ['created_by_user_id'] },
  { name: 'idx_reports_active', table: 'reports', columns: ['is_active'] },
  { name: 'idx_reports_history', table: 'reports', columns: ['report_date', 'user_id', 'created_at DESC'] },
  { name: 'idx_schedules_active', table: 'loading_schedules', columns: ['is_active'] },
  {
    name: 'idx_schedules_history',
    table: 'loading_schedules',
    columns: ['schedule_date', 'user_id', 'created_at DESC'],
  },
  { name: 'idx_schedules_user', table: 'loading_schedules', columns: ['user_id'] },
];

const DISPATCH_TABLE = 'massa_launch_dispatches';
const DISPATCH_EXPIRES_INDEX = 'idx_massa_launch_dispatches_expires';

/** Columns of the dispatch table at revision 21, with type, nullability and key. */
const DISPATCH_COLUMNS: ReadonlyArray<{
  name: string;
  type: string;
  notNull: boolean;
  primaryKey: number;
}> = [
  { name: 'launch_id', type: 'INTEGER', notNull: false, primaryKey: 1 },
  { name: 'user_id', type: 'INTEGER', notNull: true, primaryKey: 0 },
  { name: 'claimed_at', type: 'TEXT', notNull: true, primaryKey: 0 },
  { name: 'expires_at', type: 'TEXT', notNull: true, primaryKey: 0 },
  { name: 'attempt_id', type: 'TEXT', notNull: false, primaryKey: 0 },
];

/** Foreign keys schema.sql declares for the dispatch table. */
const DISPATCH_FOREIGN_KEYS = [
  { table: 'massa_launches', from: 'launch_id', to: 'id', onUpdate: 'NO ACTION', onDelete: 'CASCADE' },
  { table: 'users', from: 'user_id', to: 'id', onUpdate: 'NO ACTION', onDelete: 'NO ACTION' },
];

type IndexRow = { name: string; tbl_name: string; sql: string | null };

function tableExists(db: Database.Database, table: string): boolean {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined
  );
}

function indexColumns(db: Database.Database, indexName: string): string[] {
  const rows = db.prepare(`PRAGMA index_xinfo("${indexName.replaceAll('"', '""')}")`).all() as Array<{
    seqno: number;
    name: string | null;
    desc: number;
    key: number;
  }>;
  return rows
    .filter((row) => row.key === 1)
    .sort((a, b) => a.seqno - b.seqno)
    .map((row) => `${row.name ?? '(expression)'}${row.desc ? ' DESC' : ''}`);
}

function indexFlags(
  db: Database.Database,
  table: string,
  indexName: string,
): { unique: boolean; origin: string; partial: boolean } | undefined {
  const rows = db.prepare(`PRAGMA index_list("${table.replaceAll('"', '""')}")`).all() as Array<{
    name: string;
    unique: number;
    origin: string;
    partial: number;
  }>;
  const row = rows.find((candidate) => candidate.name === indexName);
  return row ? { unique: row.unique === 1, origin: row.origin, partial: row.partial === 1 } : undefined;
}

function dispatchForeignKeys(db: Database.Database): typeof DISPATCH_FOREIGN_KEYS {
  const rows = db.prepare(`PRAGMA foreign_key_list(${DISPATCH_TABLE})`).all() as Array<{
    table: string;
    from: string;
    to: string | null;
    on_update: string;
    on_delete: string;
  }>;
  return rows
    .map((row) => ({
      table: row.table,
      from: row.from,
      to: row.to as string,
      onUpdate: row.on_update.toUpperCase(),
      onDelete: row.on_delete.toUpperCase(),
    }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

const sortedDispatchForeignKeys = [...DISPATCH_FOREIGN_KEYS].sort((a, b) =>
  JSON.stringify(a).localeCompare(JSON.stringify(b)),
);

function dispatchNeedsRebuild(db: Database.Database): boolean {
  return JSON.stringify(dispatchForeignKeys(db)) !== JSON.stringify(sortedDispatchForeignKeys);
}

/**
 * Reasons the known-drift normalization must refuse, checked before any step
 * writes so a refusal leaves the database exactly as it was, whatever
 * revision it is coming from. An empty list means the drift present is
 * exactly the known one and may be normalized at revision 22.
 *
 * A dispatch table without `attempt_id` is a database below revision 20: the
 * column arrives in that step, so its full shape is only judged inside the
 * 21 → 22 step itself. Orphans are judged whenever the table and both parent
 * tables exist, because no earlier step repairs them either.
 */
export function legacyDriftIssues(db: Database.Database): string[] {
  const issues: string[] = [];

  for (const legacy of LEGACY_INDEXES) {
    const row = db
      .prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND name = ?")
      .get(legacy.name) as IndexRow | undefined;
    if (!row) continue;
    const flags = indexFlags(db, row.tbl_name, legacy.name);
    const columns = indexColumns(db, legacy.name);
    const known =
      row.tbl_name === legacy.table &&
      flags !== undefined &&
      !flags.unique &&
      !flags.partial &&
      flags.origin === 'c' &&
      JSON.stringify(columns) === JSON.stringify(legacy.columns);
    if (!known) {
      issues.push(
        `legacy index ${legacy.name} on ${row.tbl_name} does not match the known non-unique ` +
          `definition on ${legacy.table}(${legacy.columns.join(', ')}); refusing to drop it blind`,
      );
    }
  }

  if (!tableExists(db, DISPATCH_TABLE)) return issues;
  const columns = (db.prepare(`PRAGMA table_info(${DISPATCH_TABLE})`).all() as Array<{ name: string }>).map(
    (column) => column.name,
  );
  if (!columns.includes('launch_id') || !columns.includes('user_id')) return issues;

  if (tableExists(db, 'massa_launches')) {
    const orphans = db
      .prepare(
        `SELECT d.launch_id AS id FROM ${DISPATCH_TABLE} d
           LEFT JOIN massa_launches l ON l.id = d.launch_id
          WHERE l.id IS NULL ORDER BY d.launch_id`,
      )
      .all() as Array<{ id: number }>;
    if (orphans.length > 0) {
      issues.push(
        `${DISPATCH_TABLE} rows reference missing massa_launches launch_id ` +
          `${orphans.map((orphan) => orphan.id).join(',')}; refusing to delete them`,
      );
    }
  }
  if (tableExists(db, 'users')) {
    const orphans = db
      .prepare(
        `SELECT d.launch_id AS launchId, d.user_id AS userId FROM ${DISPATCH_TABLE} d
           LEFT JOIN users u ON u.id = d.user_id
          WHERE u.id IS NULL ORDER BY d.launch_id`,
      )
      .all() as Array<{ launchId: number; userId: number }>;
    if (orphans.length > 0) {
      issues.push(
        `${DISPATCH_TABLE} rows reference missing users ` +
          orphans.map((orphan) => `launch_id ${orphan.launchId}/user_id ${orphan.userId}`).join(', ') +
          '; refusing to delete them',
      );
    }
  }

  // Rebuilding drops the table, and with it every index and trigger on it.
  // Only the expires index schema.sql declares may ride along; anything else
  // is drift this step does not know and must keep refusing, not erase.
  if (columns.includes('attempt_id') && dispatchNeedsRebuild(db)) {
    const indexes = db
      .prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ?")
      .all(DISPATCH_TABLE) as IndexRow[];
    for (const index of indexes) {
      const flags = indexFlags(db, DISPATCH_TABLE, index.name);
      const knownExpires =
        index.name === DISPATCH_EXPIRES_INDEX &&
        flags !== undefined &&
        !flags.unique &&
        !flags.partial &&
        flags.origin === 'c' &&
        JSON.stringify(indexColumns(db, index.name)) === JSON.stringify(['expires_at']);
      if (!knownExpires) {
        issues.push(
          `unexpected index ${index.name} on ${DISPATCH_TABLE}; refusing to drop it with the rebuild`,
        );
      }
    }
    const triggers = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?")
      .all(DISPATCH_TABLE) as Array<{ name: string }>;
    for (const trigger of triggers) {
      issues.push(`unexpected trigger ${trigger.name} on ${DISPATCH_TABLE}; refusing to drop it with the rebuild`);
    }
  }

  return issues;
}

/**
 * Rebuild the dispatch table with both foreign keys schema.sql declares,
 * preserving every row including `attempt_id`. No table references this one,
 * so the rebuild runs with foreign keys enforced: the copy itself proves
 * every launch and user exists. The row count is compared before the
 * original is dropped, inside the migration transaction.
 */
function rebuildDispatchTable(db: Database.Database): void {
  const columns = (
    db.prepare(`PRAGMA table_info(${DISPATCH_TABLE})`).all() as Array<{
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }>
  ).map((column) => ({
    name: column.name,
    type: (column.type ?? '').toUpperCase(),
    notNull: column.notnull === 1,
    defaultValue: column.dflt_value,
    primaryKey: column.pk,
  }));
  const expected = DISPATCH_COLUMNS.map((column) => ({
    name: column.name,
    type: column.type,
    notNull: column.notNull,
    defaultValue: null,
    primaryKey: column.primaryKey,
  }));
  const byName = (list: typeof columns) => [...list].sort((a, b) => a.name.localeCompare(b.name));
  if (JSON.stringify(byName(columns)) !== JSON.stringify(byName(expected))) {
    throw new SchemaShapeMigrationError([
      `columns of ${DISPATCH_TABLE} differ from the known revision 21 shape ` +
        `(expected ${JSON.stringify(expected)}, found ${JSON.stringify(columns)}); refusing to rebuild it blind`,
    ]);
  }

  const before = (db.prepare(`SELECT COUNT(*) AS n FROM ${DISPATCH_TABLE}`).get() as { n: number }).n;

  db.exec(`CREATE TABLE massa_launch_dispatches_revision22 (
    launch_id  INTEGER PRIMARY KEY REFERENCES massa_launches(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id),
    claimed_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    attempt_id TEXT
  )`);
  db.exec(
    `INSERT INTO massa_launch_dispatches_revision22 (launch_id, user_id, claimed_at, expires_at, attempt_id)
     SELECT launch_id, user_id, claimed_at, expires_at, attempt_id FROM ${DISPATCH_TABLE}`,
  );

  const after = (
    db.prepare('SELECT COUNT(*) AS n FROM massa_launch_dispatches_revision22').get() as { n: number }
  ).n;
  if (after !== before) {
    throw new SchemaShapeMigrationError([
      `${DISPATCH_TABLE} rebuild copied ${after} of ${before} rows; refusing to drop the original`,
    ]);
  }

  db.exec(`DROP TABLE ${DISPATCH_TABLE}`);
  db.exec(`ALTER TABLE massa_launch_dispatches_revision22 RENAME TO ${DISPATCH_TABLE}`);
  db.exec(`CREATE INDEX ${DISPATCH_EXPIRES_INDEX} ON ${DISPATCH_TABLE}(expires_at)`);
}

/** Drop the known legacy indexes and rebuild the dispatch table, in place. */
function normalizeLegacyDrift(db: Database.Database): void {
  const issues = legacyDriftIssues(db);
  if (issues.length > 0) throw new SchemaShapeMigrationError(issues);

  for (const legacy of LEGACY_INDEXES) {
    db.exec(`DROP INDEX IF EXISTS "${legacy.name}"`);
  }
  if (tableExists(db, DISPATCH_TABLE) && dispatchNeedsRebuild(db)) {
    rebuildDispatchTable(db);
  }
}

export function duplicateActiveReports(db: Database.Database): DuplicateActiveReport[] {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'reports'")
    .all() as Array<{ name: string }>;
  if (tables.length === 0) return [];
  const columns = (db.prepare('PRAGMA table_info(reports)').all() as Array<{ name: string }>).map(
    (column) => column.name,
  );
  if (!['id', 'report_date', 'turno', 'is_active'].every((column) => columns.includes(column))) return [];

  const rows = db
    .prepare(
      `SELECT report_date, turno, COUNT(*) AS count, GROUP_CONCAT(id) AS ids
         FROM reports
        WHERE is_active = 1
        GROUP BY report_date, turno
       HAVING COUNT(*) > 1
        ORDER BY report_date, turno`,
    )
    .all() as Array<{ report_date: string; turno: string; count: number; ids: string }>;
  return rows.map((row) => ({
    reportDate: row.report_date,
    turno: row.turno,
    count: row.count,
    ids: row.ids.split(',').map(Number),
  }));
}

export function migrateReportUniqueAndShape(db: Database.Database): void {
  db.transaction(() => {
    const duplicates = duplicateActiveReports(db);
    if (duplicates.length > 0) throw new DuplicateActiveReportsError(duplicates);

    normalizeLegacyDrift(db);

    db.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS uq_reports_active_date_turno ' +
        'ON reports(report_date, turno) WHERE is_active = 1',
    );

    const fkViolations = foreignKeyViolations(db);
    if (fkViolations.length > 0) {
      throw new SchemaShapeMigrationError(
        fkViolations.map(
          (violation) => `foreign key violation ${violation.table} row ${violation.rowid ?? '?'} -> ${violation.parent}`,
        ),
      );
    }
    // Revision 27 rebuilds `aero_movement_snapshots` and
    // `aero_dispatch_units` with a nullable `user_id`. A database passing
    // through this gate still carries the revision-20/23 NOT NULL shape of
    // those two columns, and only that: the observed shape is normalized
    // for exactly that nullability (on a copy), in either direction — a
    // database may carry the NOT NULL shape the old migrations wrote or,
    // if it was created from a newer `schema.sql`, the nullable one — and
    // every other attribute of both columns and tables is still compared
    // exactly. Revision 27 normalizes the real shape before
    // the post-migration report holds the database to `schema.sql` again.
    const observedAtRevision22 = structuredClone(observeSchemaShape(db));
    for (const tableName of ['aero_movement_snapshots', 'aero_dispatch_units']) {
      const table = observedAtRevision22.tables.find((candidate) => candidate.name === tableName);
      const column = table?.columns.find((candidate) => candidate.name === 'user_id');
      if (column) column.notNull = false;
    }
    // Revision 28 rebuilds `reports`, `massa_launches` and
    // `salida_movements` with a nullable `user_id` and a new
    // `user_name_snapshot` column. A database passing through this gate
    // still carries the NOT NULL shape without the snapshot column, and
    // only that: the observed shape is normalized for exactly that
    // nullability and that one missing column (on the copy), in either
    // direction — a database may carry the NOT NULL shape the old
    // migrations wrote or, if it was created from a newer `schema.sql`,
    // the nullable one with the snapshot already present — and every
    // other attribute of those columns and tables is still compared
    // exactly. Revision 28 normalizes the real shape before the
    // post-migration report holds the database to `schema.sql` again.
    for (const tableName of ['reports', 'massa_launches', 'salida_movements']) {
      const table = observedAtRevision22.tables.find((candidate) => candidate.name === tableName);
      if (!table) continue;
      const column = table.columns.find((candidate) => candidate.name === 'user_id');
      if (column) column.notNull = false;
      if (!table.columns.some((candidate) => candidate.name === 'user_name_snapshot')) {
        table.columns.push({
          name: 'user_name_snapshot',
          type: 'TEXT',
          notNull: false,
          defaultValue: null,
          primaryKey: 0,
        });
      }
    }
    const issues = schemaShapeIssues(observedAtRevision22);
    if (issues.length > 0) throw new SchemaShapeMigrationError(issues);

    stampSchemaVersion(db, 22);
  }).immediate();
}
