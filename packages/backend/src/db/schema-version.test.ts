import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { openDatabase } from './index.js';
import {
  BASELINE_TABLES,
  REVISION_ELEVEN_TABLES,
  REVISION_FIFTEEN_TABLES,
  REVISION_SEVENTEEN_TABLES,
  REVISION_TWENTY_TABLES,
  REVISION_TWENTY_ONE_TABLES,
  REVISION_TWENTY_THREE_TABLES,
  REVISION_TWENTY_FOUR_TABLES,
  REVISION_TWENTY_FIVE_TABLES,
  REVISION_TWENTY_SEVEN_TABLES,
  REVISION_TWENTY_EIGHT_TABLES,
  REVISION_SIXTEEN_TABLES,
  REVISION_FIVE_TABLES,
  REVISION_SIX_TABLES,
  REVISION_SEVEN_TABLES,
  REVISION_TEN_TABLES,
  REVISION_TWO_TABLES,
  SCHEMA_TABLES,
  SCHEMA_VERSION,
  classifySchema,
  formatReport,
  observeSchema,
  readSchemaReport,
  requiredTablesFor,
  stampSchemaVersion,
} from './schema-version.js';

const schema = readFileSync(join(import.meta.dirname, 'schema.sql'), 'utf8');
const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

const observation = (overrides: Partial<Parameters<typeof classifySchema>[0]> = {}) => ({
  version: SCHEMA_VERSION,
  integrity: 'ok',
  tables: [...SCHEMA_TABLES],
  ...overrides,
});

describe('schema revision', () => {
  const roots: string[] = [];
  const fixtureRoot = () => {
    const root = mkdtempSync(join(tmpdir(), 'trindade-schema-version-'));
    roots.push(root);
    return root;
  };

  afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

  it('a fresh installation is stamped with the supported revision', () => {
    const databasePath = join(fixtureRoot(), 'fresh.db');
    const db = openDatabase(databasePath);
    assert.equal(db.pragma('user_version', { simple: true }), SCHEMA_VERSION);
    const report = readSchemaReport(db);
    assert.equal(report.verdict, 'current');
    assert.deepEqual(report.missingTables, []);
    assert.deepEqual(report.unexpectedTables, []);
    assert.ok(
      observeSchema(db).tables.includes('auth_sessions'),
      'a fresh installation must contain the table revision 2 introduces',
    );
    db.close();
  });

  // The migrate command refuses an `incompatible` database without ever opening it for
  // writing, so a table added by a later revision must NOT be required of an earlier one:
  // requiring `auth_sessions` of a revision 1 database would make the migration that adds
  // it unreachable.
  it('requires of a database only the tables its own revision defines', () => {
    const revisionOne = classifySchema({ version: 1, integrity: 'ok', tables: [...BASELINE_TABLES] });
    assert.deepEqual(revisionOne.missingTables, []);
    assert.equal(revisionOne.verdict, 'outdated');

    const revisionTwo = classifySchema({ version: 2, integrity: 'ok', tables: [...SCHEMA_TABLES] });
    assert.deepEqual(revisionTwo.missingTables, []);
    assert.equal(revisionTwo.verdict, 'outdated');

    // A table missing from the revision the database actually claims is still a failure.
    const damaged = classifySchema({
      version: 2,
      integrity: 'ok',
      tables: [...SCHEMA_TABLES].filter((table) => table !== 'auth_sessions'),
    });
    assert.deepEqual(damaged.missingTables, ['auth_sessions']);
    assert.equal(damaged.verdict, 'incompatible');

    // An unversioned database is held only to the baseline, since nothing more is known.
    const unversioned = classifySchema({ version: 0, integrity: 'ok', tables: [...BASELINE_TABLES] });
    assert.deepEqual(unversioned.missingTables, []);
    assert.equal(unversioned.verdict, 'unversioned');

    // The per-revision inventories must add up to the full current inventory.
    assert.deepEqual([...requiredTablesFor(SCHEMA_VERSION)].sort(), [...SCHEMA_TABLES].sort());
    assert.deepEqual([...requiredTablesFor(1)].sort(), [...BASELINE_TABLES].sort());
    assert.deepEqual(
      [...SCHEMA_TABLES].sort(),
      [
        ...BASELINE_TABLES,
        ...REVISION_TWO_TABLES,
        ...REVISION_FIVE_TABLES,
        ...REVISION_SIX_TABLES,
        ...REVISION_SEVEN_TABLES,
        ...REVISION_TEN_TABLES,
        ...REVISION_ELEVEN_TABLES,
        ...REVISION_SIXTEEN_TABLES,
        ...REVISION_SEVENTEEN_TABLES,
        ...REVISION_TWENTY_TABLES,
        ...REVISION_TWENTY_ONE_TABLES,
        ...REVISION_TWENTY_THREE_TABLES,
        ...REVISION_TWENTY_FOUR_TABLES,
        ...REVISION_TWENTY_FIVE_TABLES,
        ...REVISION_TWENTY_SEVEN_TABLES,
        ...REVISION_TWENTY_EIGHT_TABLES,
      ].sort(),
    );
  });

  // Revision 12 widened one CHECK on `report_photos` and added no table, so a revision-11 database is held to the
  // same inventory the supported build declares. Requiring anything more would classify it `incompatible` and make
  // the very step that widens it unreachable.
  it('keeps the revision-11 inventory for revisions 12 to 14, which add no table', () => {
    assert.ok(SCHEMA_VERSION >= 15, `revision 15 is no longer supported (build is at ${SCHEMA_VERSION})`);
    // Revisiones 12, 13 y 14 sólo ensancharon columnas: su inventario es el mismo que el de la 11.
    for (const revision of [11, 12, 13, 14]) {
      assert.deepEqual([...requiredTablesFor(revision)].sort(), [...requiredTablesFor(11)].sort());
    }
    // La 15 sí agrega una tabla: ya no puede exigírsele a una base de la 14 sin declararla incompatible.
    assert.deepEqual(
      [...requiredTablesFor(15)].sort(),
      [...requiredTablesFor(11), 'massa_tablet_acks'].sort(),
    );
    assert.deepEqual([...SCHEMA_TABLES].sort(), [...requiredTablesFor(SCHEMA_VERSION)].sort());
    assert.equal(requiredTablesFor(19).includes('aero_movement_snapshots'), false);
    assert.equal(requiredTablesFor(20).includes('aero_movement_snapshots'), true);
    // La 21 agrega `idempotency_keys`: a una base 20 no se le puede exigir sin bloquear su migración.
    assert.equal(requiredTablesFor(20).includes('idempotency_keys'), false);
    assert.equal(requiredTablesFor(21).includes('idempotency_keys'), true);
    // La 23 agrega `aero_dispatch_units`: a una base 22 no se le puede exigir.
    assert.equal(requiredTablesFor(22).includes('aero_dispatch_units'), false);
    assert.equal(requiredTablesFor(23).includes('aero_dispatch_units'), true);
    // La 24 agrega `user_notifications`: a una base 23 no se le puede exigir.
    assert.equal(requiredTablesFor(23).includes('user_notifications'), false);
    assert.equal(requiredTablesFor(24).includes('user_notifications'), true);
    assert.equal(requiredTablesFor(24).includes('aero_movement_skipped_seats'), false);
    assert.equal(requiredTablesFor(25).includes('aero_movement_skipped_seats'), true);
    // La 27 agrega el espejo de saldos de estoque: a una base 26 no se le puede exigir.
    assert.equal(requiredTablesFor(26).includes('aero_stock_balances'), false);
    assert.equal(requiredTablesFor(27).includes('aero_stock_balances'), true);
    // La 28 agrega `aero_service_tokens`: a una base 27 no se le puede exigir.
    assert.equal(requiredTablesFor(27).includes('aero_service_tokens'), false);
    assert.equal(requiredTablesFor(28).includes('aero_service_tokens'), true);
  });

  it('schema.sql creates exactly the tables the report expects', () => {
    const db = new Database(':memory:');
    db.exec(schema);
    const observed = observeSchema(db).tables;
    assert.deepEqual(observed, [...SCHEMA_TABLES].sort());
    db.close();
  });

  // The Production Immutability Gate depends on this: startup must not write to an
  // existing database, so an unversioned one stays unversioned until an explicitly
  // approved adoption runs.
  it('opening an existing unversioned database writes nothing', () => {
    const databasePath = join(fixtureRoot(), 'legacy.db');
    const seed = new Database(databasePath);
    seed.exec(schema);
    seed.exec(readFileSync(join(import.meta.dirname, 'seed.sql'), 'utf8'));
    seed.close();

    const before = digest(databasePath);
    assert.throws(() => openDatabase(databasePath), /Database startup refused: unversioned/);
    const existing = new Database(databasePath, { readonly: true });
    const report = readSchemaReport(existing);
    existing.close();

    assert.equal(report.verdict, 'unversioned');
    assert.deepEqual(report.missingTables, []);
    assert.equal(digest(databasePath), before, 'startup modified an existing database');
  });

  it('refuses outdated and newer existing databases without changing their bytes', () => {
    for (const version of [2, SCHEMA_VERSION + 1]) {
      const path = join(fixtureRoot(), `revision-${version}.db`);
      const build = openDatabase(path);
      if (version === 2) build.exec('ALTER TABLE users DROP COLUMN security_version');
      build.pragma(`user_version = ${version}`);
      build.close();
      const before = digest(path);
      assert.throws(() => openDatabase(path), new RegExp(version === 2 ? 'outdated' : 'newer'));
      assert.equal(digest(path), before);
    }
  });

  it('classifies every revision state without touching a database', () => {
    assert.equal(classifySchema(observation()).verdict, 'current');
    assert.equal(classifySchema(observation({ version: 0 })).verdict, 'unversioned');
    // Stated against the constant rather than against a literal, so the pair stays a pair the next
    // time the supported revision moves: one below it is pending, one above it is never downgraded.
    // La revisión anterior se juzga con **su** inventario: desde la 18 la build ya no exige la tabla del ack de la
    // tablet, y una base 17 que no la tuviera sería inconsistente, no pendiente.
    assert.equal(
      classifySchema({
        version: SCHEMA_VERSION - 1,
        integrity: 'ok',
        tables: [...requiredTablesFor(SCHEMA_VERSION - 1)],
      }).verdict,
      'outdated',
    );
    assert.equal(classifySchema(observation({ version: SCHEMA_VERSION + 1 })).verdict, 'newer');
    assert.equal(
      classifySchema(observation({ tables: SCHEMA_TABLES.filter((t) => t !== 'reports') })).verdict,
      'incompatible',
    );
    assert.equal(classifySchema(observation({ integrity: 'database disk image is malformed' })).verdict, 'incompatible');
  });

  it('reports missing and unexpected tables explicitly', () => {
    const incomplete = classifySchema(
      observation({ tables: [...SCHEMA_TABLES.filter((t) => t !== 'reports'), 'scratch_notes'] }),
    );
    assert.deepEqual(incomplete.missingTables, ['reports']);
    assert.deepEqual(incomplete.unexpectedTables, ['scratch_notes']);
    assert.match(incomplete.summary, /missing tables: reports/);

    // An extra table is reported but does not change the verdict: it cannot break
    // the application, unlike a missing one.
    const extra = classifySchema(observation({ tables: [...SCHEMA_TABLES, 'scratch_notes'] }));
    assert.equal(extra.verdict, 'current');
    assert.deepEqual(extra.unexpectedTables, ['scratch_notes']);
    assert.match(extra.summary, /unexpected tables: scratch_notes/);
  });

  it('renders a report as the lines the status command prints', () => {
    assert.deepEqual(formatReport('/tmp/fresh.db', classifySchema(observation())), [
      'database: /tmp/fresh.db',
      'integrity: ok',
      `schema revision: ${SCHEMA_VERSION} (this build supports ${SCHEMA_VERSION})`,
      `tables: ${SCHEMA_TABLES.length} observed, 0 missing, 0 unexpected`,
      `verdict: current — revision ${SCHEMA_VERSION}; ${SCHEMA_TABLES.length} tables present`,
    ]);

    const missing = formatReport(
      '/tmp/broken.db',
      classifySchema(observation({ tables: SCHEMA_TABLES.filter((table) => table !== 'reports') })),
    );
    assert.equal(missing[3], `tables: ${SCHEMA_TABLES.length - 1} observed, 1 missing, 0 unexpected`);
    assert.equal(missing[4], 'missing tables: reports');
    assert.match(missing[5], /^verdict: incompatible — missing tables: reports$/);
  });

  it('stamps a revision only when asked to', () => {
    const db = new Database(':memory:');
    db.exec(schema);
    assert.equal(db.pragma('user_version', { simple: true }), 0);
    stampSchemaVersion(db);
    assert.equal(db.pragma('user_version', { simple: true }), SCHEMA_VERSION);
    assert.equal(readSchemaReport(db).verdict, 'current');
    db.close();
  });
});
