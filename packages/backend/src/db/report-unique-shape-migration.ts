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
    const issues = schemaShapeIssues(observeSchemaShape(db));
    if (issues.length > 0) throw new SchemaShapeMigrationError(issues);

    stampSchemaVersion(db, 22);
  }).immediate();
}
