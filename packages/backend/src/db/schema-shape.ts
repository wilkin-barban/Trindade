import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';

/**
 * Semantic shape of the current schema (Fase 4, 11A).
 *
 * A table name is not a shape: a database stamped at the current revision can
 * still be missing a column, carry a column of the wrong type, lose an index
 * or a foreign key, and every name-only check would call it `current`. This
 * module reads the real shape -- columns, foreign keys, indexes and CHECK
 * constraints -- and compares it against the shape `schema.sql` creates for a
 * fresh installation, so fresh and migrated databases are held to one truth.
 *
 * Column order is deliberately not compared: additive migrations append
 * columns at the end, so a migrated table legitimately orders them
 * differently from a fresh one. Everything that changes what the database
 * accepts or enforces is compared.
 */

export type ColumnShape = {
  name: string;
  type: string;
  notNull: boolean;
  defaultValue: string | null;
  primaryKey: number;
};

export type ForeignKeyShape = {
  table: string;
  from: string;
  to: string | null;
  onUpdate: string;
  onDelete: string;
};

export type IndexShape = {
  name: string;
  table: string;
  unique: boolean;
  origin: string;
  partial: boolean;
  columns: string[];
  /** Normalized partial-index predicate, when the index has one. */
  predicate: string | null;
};

export type TableShape = {
  name: string;
  columns: ColumnShape[];
  foreignKeys: ForeignKeyShape[];
  checks: string[];
};

export type SchemaShape = {
  tables: TableShape[];
  indexes: IndexShape[];
};

export type ForeignKeyViolation = {
  table: string;
  rowid: number | null;
  parent: string;
  foreignKeyId: number;
};

function normalizeSql(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/["`[\]]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([(),=<>!+-])\s*/g, '$1')
    .trim()
    .toLowerCase();
}

/** Every CHECK(...) constraint in a CREATE TABLE statement, normalized. */
function extractChecks(sql: string | null): string[] {
  if (!sql) return [];
  const checks: string[] = [];
  const pattern = /\bcheck\s*\(/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(sql)) !== null) {
    let depth = 1;
    let index = pattern.lastIndex;
    let quote: string | null = null;
    while (index < sql.length && depth > 0) {
      const char = sql[index]!;
      if (quote) {
        if (char === quote) {
          if (sql[index + 1] === quote) index += 1;
          else quote = null;
        }
      } else if (char === "'" || char === '"') quote = char;
      else if (char === '(') depth += 1;
      else if (char === ')') depth -= 1;
      index += 1;
    }
    if (depth === 0) checks.push(normalizeSql(sql.slice(match.index, index)));
  }
  return checks.sort();
}

function indexPredicate(sql: string | null): string | null {
  if (!sql) return null;
  const where = /\bwhere\b([\s\S]*)$/i.exec(sql);
  return where ? normalizeSql(where[1]!) : null;
}

const quoteIdent = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Read the semantic shape of every user table and index. Performs no writes. */
export function observeSchemaShape(db: Database.Database): SchemaShape {
  const tableRows = db
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all() as Array<{ name: string; sql: string | null }>;

  const tables = tableRows.map((row) => {
    const columns = (
      db.prepare(`PRAGMA table_xinfo(${quoteIdent(row.name)})`).all() as Array<{
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
        pk: number;
        hidden: number;
      }>
    )
      .filter((column) => column.hidden === 0)
      .map((column) => ({
        name: column.name,
        type: (column.type ?? '').toUpperCase(),
        notNull: column.notnull === 1,
        defaultValue: column.dflt_value === null ? null : normalizeSql(String(column.dflt_value)),
        primaryKey: column.pk,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const foreignKeys = (
      db.prepare(`PRAGMA foreign_key_list(${quoteIdent(row.name)})`).all() as Array<{
        table: string;
        from: string;
        to: string | null;
        on_update: string;
        on_delete: string;
      }>
    )
      .map((fk) => ({
        table: fk.table,
        from: fk.from,
        to: fk.to,
        onUpdate: fk.on_update.toUpperCase(),
        onDelete: fk.on_delete.toUpperCase(),
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

    return { name: row.name, columns, foreignKeys, checks: extractChecks(row.sql) };
  });

  const indexes: IndexShape[] = [];
  for (const table of tables) {
    const indexRows = db.prepare(`PRAGMA index_list(${quoteIdent(table.name)})`).all() as Array<{
      name: string;
      unique: number;
      origin: string;
      partial: number;
    }>;
    for (const index of indexRows) {
      const columns = (
        db.prepare(`PRAGMA index_xinfo(${quoteIdent(index.name)})`).all() as Array<{
          seqno: number;
          name: string | null;
          desc: number;
          coll: string;
          key: number;
        }>
      )
        .filter((column) => column.key === 1)
        .sort((a, b) => a.seqno - b.seqno)
        .map((column) => `${column.name ?? '(expression)'}${column.desc ? ' DESC' : ''}`);
      const sqlRow = db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
        .get(index.name) as { sql: string | null } | undefined;
      indexes.push({
        name: index.name,
        table: table.name,
        unique: index.unique === 1,
        origin: index.origin,
        partial: index.partial === 1,
        columns,
        predicate: indexPredicate(sqlRow?.sql ?? null),
      });
    }
  }
  indexes.sort((a, b) => a.name.localeCompare(b.name));

  return { tables, indexes };
}

let expectedShape: SchemaShape | null = null;

/**
 * The shape a fresh installation gets, read from the same `schema.sql` the
 * installer executes. Cached: the file cannot change under a running build.
 */
export function expectedSchemaShape(): SchemaShape {
  if (expectedShape) return expectedShape;
  const schema = readFileSync(join(import.meta.dirname, 'schema.sql'), 'utf8');
  const db = new Database(':memory:');
  try {
    db.exec(schema);
    expectedShape = observeSchemaShape(db);
  } finally {
    db.close();
  }
  return expectedShape;
}

/**
 * Differences between the observed shape and the expected one, as sentences
 * an operator can act on. Missing or altered expected objects are issues;
 * extra tables are reported by the caller as unexpected, not as shape drift,
 * because a table this build does not know may belong to a newer build.
 * Extra columns and indexes on known tables are drift: nothing in this build
 * writes them, so they are named here.
 */
export function schemaShapeIssues(
  observed: SchemaShape,
  expected: SchemaShape = expectedSchemaShape(),
): string[] {
  const issues: string[] = [];
  const observedTables = new Map(observed.tables.map((table) => [table.name, table]));

  for (const expectedTable of expected.tables) {
    const table = observedTables.get(expectedTable.name);
    if (!table) continue; // A missing table is reported as such, not as shape drift.

    const observedColumns = new Map(table.columns.map((column) => [column.name, column]));
    for (const expectedColumn of expectedTable.columns) {
      const column = observedColumns.get(expectedColumn.name);
      if (!column) {
        issues.push(`missing column ${expectedTable.name}.${expectedColumn.name}`);
        continue;
      }
      if (JSON.stringify(column) !== JSON.stringify(expectedColumn)) {
        issues.push(
          `column ${expectedTable.name}.${expectedColumn.name} differs ` +
            `(expected ${JSON.stringify(expectedColumn)}, found ${JSON.stringify(column)})`,
        );
      }
    }
    for (const column of table.columns) {
      if (!expectedTable.columns.some((expectedColumn) => expectedColumn.name === column.name)) {
        issues.push(`unexpected column ${expectedTable.name}.${column.name}`);
      }
    }

    if (JSON.stringify(table.foreignKeys) !== JSON.stringify(expectedTable.foreignKeys)) {
      issues.push(
        `foreign keys of ${expectedTable.name} differ ` +
          `(expected ${JSON.stringify(expectedTable.foreignKeys)}, found ${JSON.stringify(table.foreignKeys)})`,
      );
    }
    if (JSON.stringify(table.checks) !== JSON.stringify(expectedTable.checks)) {
      issues.push(
        `check constraints of ${expectedTable.name} differ ` +
          `(expected ${expectedTable.checks.join('; ') || 'none'}, found ${table.checks.join('; ') || 'none'})`,
      );
    }
  }

  // Autoindexes backing a UNIQUE/PK constraint are named by SQLite and the
  // numbering depends on creation order, so a migrated database can carry the
  // same constraint under a different autoindex name. Those are compared by
  // shape; indexes this build creates by name are compared by name.
  const indexKey = (index: IndexShape) =>
    index.origin === 'c'
      ? `named:${index.name}`
      : `auto:${index.table}:${index.origin}:${index.unique}:${index.columns.join(',')}`;
  const observedIndexes = new Map(observed.indexes.map((index) => [indexKey(index), index]));
  for (const expectedIndex of expected.indexes) {
    // A missing table is reported as such by the caller; its indexes are not
    // separate shape drift (a database mid-migration legitimately lacks both).
    if (!observedTables.has(expectedIndex.table)) continue;
    const index = observedIndexes.get(indexKey(expectedIndex));
    if (!index) {
      issues.push(`missing index ${expectedIndex.name} on ${expectedIndex.table}`);
      continue;
    }
    const comparable = (candidate: IndexShape) => ({ ...candidate, name: candidate.origin === 'c' ? candidate.name : '(autoindex)' });
    if (JSON.stringify(comparable(index)) !== JSON.stringify(comparable(expectedIndex))) {
      issues.push(
        `index ${expectedIndex.name} differs ` +
          `(expected ${JSON.stringify(expectedIndex)}, found ${JSON.stringify(index)})`,
      );
    }
  }
  for (const index of observed.indexes) {
    if (index.origin === 'c' && !expected.indexes.some((expectedIndex) => expectedIndex.name === index.name)) {
      issues.push(`unexpected index ${index.name} on ${index.table}`);
    }
  }

  return issues.sort();
}

/** Rows that violate a foreign key, whatever the schema shape says. */
export function foreignKeyViolations(db: Database.Database): ForeignKeyViolation[] {
  return (
    db.prepare('PRAGMA foreign_key_check').all() as Array<{
      table: string;
      rowid: number | null;
      parent: string;
      fkid: number;
    }>
  ).map((row) => ({
    table: row.table,
    rowid: row.rowid,
    parent: row.parent,
    foreignKeyId: row.fkid,
  }));
}
