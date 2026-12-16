import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { foreignKeyViolations, observeSchemaShape } from './db/schema-shape.js';

/**
 * Recovery sets (Fase 4, 11A).
 *
 * A restore never destroys first and verifies later. The order is:
 *   1. verify the set in place (manifest shape, exact asset inventory,
 *      checksums, SQLite integrity and foreign keys);
 *   2. stage the restored database and assets beside their targets and
 *      verify the staged copies;
 *   3. back up the current destination (SQLite-consistent database copy plus
 *      assets) and verify that backup;
 *   4. swap by rename, keeping the originals until the restored target
 *      verifies; any failure rolls the originals back.
 *
 * The pre-restore backup is left beside the database and named in the
 * result, so the destination as it was before the restore stays recoverable.
 */

type Item = { path: string; size: number; sha256: string; inventoriedAt: string };
type Manifest = { setId: string; createdAt: string; sourceDatabase: Item; sourceSidecars: Item[]; snapshot: Item; assets: Item[] };
export type ExecutionResult = { code: number; stdout: string; stderr: string; timedOut: boolean };
type Runner = (file: string, args: readonly string[]) => Promise<ExecutionResult>;

const forbidden = /[;&|`$<>\n\r]/;
const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const item = (path: string, base?: string): Item => ({ path: base ? relative(base, path) || basename(path) : path, size: statSync(path).size, sha256: digest(path), inventoriedAt: new Date().toISOString() });

function canonicalProspective(path: string) {
  let parent = path;
  while (!existsSync(parent)) parent = dirname(parent);
  return resolve(realpathSync(parent), relative(parent, path));
}

function safePath(path: string, roots: string[], label: string) {
  if (!isAbsolute(path) || forbidden.test(path)) throw new Error(`${label} must be an absolute path without shell metacharacters`);
  const canonical = canonicalProspective(path);
  const allowed = roots.map(canonicalProspective).some((root) => canonical === root || canonical.startsWith(`${root}/`));
  if (!allowed) throw new Error(`${label} escapes the allowlisted roots`);
  return canonical;
}

/** A manifest-relative path must stay inside its set: no absolutes, no `..`. */
function safeJoin(base: string, relativePath: string, label: string): string {
  if (
    typeof relativePath !== 'string' ||
    relativePath.length === 0 ||
    isAbsolute(relativePath) ||
    forbidden.test(relativePath) ||
    relativePath.split(/[\\/]/).includes('..')
  ) {
    throw new Error(`${label} escapes the recovery set: ${relativePath}`);
  }
  const joined = resolve(base, relativePath);
  if (joined !== base && !joined.startsWith(`${base}${sep}`)) {
    throw new Error(`${label} escapes the recovery set: ${relativePath}`);
  }
  return joined;
}

function walkFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Asset inventory rejects symlink: ${path}`);
    return entry.isDirectory() ? walkFiles(path) : [path];
  });
}

function fsyncFile(path: string): void {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function fsyncDir(path: string): void {
  try {
    const fd = openSync(path, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Directory fsync is best-effort on some filesystems.
  }
}

function verifyItem(path: string, expected: Item, label: string): void {
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`${label} is missing: ${expected.path}`);
  if (statSync(path).size !== expected.size || digest(path) !== expected.sha256) {
    throw new Error(`${label} checksum mismatch: ${expected.path}`);
  }
}

function verifyAssetsDir(assetsDir: string, expected: Item[]): void {
  if (!existsSync(assetsDir) || !statSync(assetsDir).isDirectory()) {
    throw new Error('Asset directory is missing');
  }
  const actual = walkFiles(assetsDir)
    .map((path) => relative(assetsDir, path))
    .sort();
  const wanted = expected.map((asset) => asset.path).sort();
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    throw new Error(
      `Asset inventory mismatch: expected [${wanted.join(', ')}], found [${actual.join(', ')}]`,
    );
  }
  for (const asset of expected) {
    verifyItem(safeJoin(assetsDir, asset.path, 'Asset path'), asset, 'Asset');
  }
}

type DatabaseProof = {
  integrity: string;
  schemaIdentity: string;
  rowCounts: Record<string, number>;
  userVersion: number;
};

function verifyDatabaseFile(path: string): DatabaseProof {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const integrity = db.pragma('integrity_check', { simple: true }) as string;
    if (integrity !== 'ok') throw new Error(`Database integrity failed: ${integrity}`);
    const violations = foreignKeyViolations(db);
    if (violations.length > 0) {
      throw new Error(
        `Database foreign key violations: ${violations
          .map((violation) => `${violation.table} row ${violation.rowid ?? '?'} -> ${violation.parent}`)
          .join(', ')}`,
      );
    }
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .pluck()
      .all() as string[];
    const rowCounts = Object.fromEntries(
      tables.map((table) => [
        table,
        db.prepare(`SELECT COUNT(*) FROM "${table.replaceAll('"', '""')}"`).pluck().get() as number,
      ]),
    );
    return {
      integrity,
      // Semantic shape, not table names: columns, FKs, indexes and CHECKs.
      schemaIdentity: createHash('sha256').update(JSON.stringify(observeSchemaShape(db))).digest('hex'),
      rowCounts,
      userVersion: db.pragma('user_version', { simple: true }) as number,
    };
  } finally {
    db.close();
  }
}

function readManifest(manifestPath: string): Manifest {
  const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
  if (
    !parsed ||
    typeof parsed.setId !== 'string' ||
    !parsed.snapshot ||
    typeof parsed.snapshot.path !== 'string' ||
    typeof parsed.snapshot.sha256 !== 'string' ||
    !Array.isArray(parsed.assets)
  ) {
    throw new Error('Recovery manifest is malformed');
  }
  const seen = new Set<string>();
  for (const asset of parsed.assets) {
    if (seen.has(asset.path)) throw new Error(`Recovery manifest repeats asset: ${asset.path}`);
    seen.add(asset.path);
  }
  return parsed;
}

/** Verify a recovery set in place. Touches nothing outside the set. */
function verifyRecoverySet(setDir: string, manifest: Manifest): DatabaseProof {
  const snapshotSource = safeJoin(setDir, manifest.snapshot.path, 'Snapshot path');
  verifyItem(snapshotSource, manifest.snapshot, 'Snapshot');
  verifyAssetsDir(join(setDir, 'assets'), manifest.assets);
  return verifyDatabaseFile(snapshotSource);
}

export async function executeChecked(runner: Runner, file: string, args: readonly string[], expected: string) {
  const result = await runner(file, args);
  if (result.timedOut) throw new Error(`${file} timed out`);
  if (result.code !== 0) throw new Error(`${file} exited with exit ${result.code}`);
  if (!result.stdout.includes(expected)) throw new Error(`${file} produced incomplete output`);
  return result.stdout;
}

export async function captureRecoverySet(input: { databasePath: string; assetsPath: string; outputDir: string; allowedRoots: string[] }) {
  const databasePath = safePath(input.databasePath, input.allowedRoots, 'databasePath');
  const assetsPath = safePath(input.assetsPath, input.allowedRoots, 'assetsPath');
  const outputDir = safePath(input.outputDir, input.allowedRoots, 'outputDir');
  if (outputDir === databasePath || outputDir.startsWith(`${dirname(databasePath)}/`)) throw new Error('Recovery output overlaps production data');
  if (!statSync(databasePath).isFile() || !statSync(assetsPath).isDirectory()) throw new Error('Recovery inventory is incomplete');
  const assetFiles = walkFiles(assetsPath);
  const assetInventory = assetFiles.map((path) => item(path, assetsPath));
  const sidecars = [`${databasePath}-wal`, `${databasePath}-shm`].filter(existsSync);
  const sidecarInventory = sidecars.map((path) => item(path));
  mkdirSync(outputDir, { recursive: false });
  try {
    const snapshotPath = join(outputDir, 'snapshot.db');
    const db = new Database(databasePath, { readonly: true, fileMustExist: true });
    try { await db.backup(snapshotPath); } finally { db.close(); }
    fsyncFile(snapshotPath);
    cpSync(assetsPath, join(outputDir, 'assets'), { recursive: true, errorOnExist: true });
    const createdAt = new Date().toISOString();
    const manifest: Manifest = {
      setId: createHash('sha256').update(`${databasePath}:${createdAt}`).digest('hex'), createdAt,
      sourceDatabase: item(databasePath), sourceSidecars: sidecarInventory, snapshot: item(snapshotPath, outputDir), assets: assetInventory,
    };
    const manifestPath = join(outputDir, 'manifest.json');
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    // A set that does not verify is not a recovery set: remove it rather
    // than leave a manifest that a later restore would trust.
    verifyRecoverySet(outputDir, manifest);
    for (const sidecar of sidecarInventory) {
      if (!existsSync(sidecar.path) || statSync(sidecar.path).size !== sidecar.size || digest(sidecar.path) !== sidecar.sha256) {
        throw new Error(`SQLite sidecar changed during capture: ${sidecar.path}`);
      }
    }
    fsyncDir(outputDir);
    return manifestPath;
  } catch (error) {
    rmSync(outputDir, { recursive: true, force: true });
    throw error;
  }
}

export function verifyIsolatedRestore(input: { manifestPath: string; targetDir: string; allowedRoots: string[] }) {
  const manifestPath = safePath(input.manifestPath, input.allowedRoots, 'manifestPath');
  const targetDir = safePath(input.targetDir, input.allowedRoots, 'targetDir');
  const setDir = dirname(manifestPath);
  if (targetDir === setDir || targetDir.startsWith(`${setDir}/`) || setDir.startsWith(`${targetDir}/`)) throw new Error('Restore target is not isolated');
  if (existsSync(targetDir)) throw new Error('Restore target already exists');
  const manifest = readManifest(manifestPath);
  verifyRecoverySet(setDir, manifest);

  mkdirSync(dirname(targetDir), { recursive: true });
  const staging = join(dirname(targetDir), `.verify-restore-${randomUUID()}`);
  try {
    mkdirSync(staging, { recursive: false });
    cpSync(safeJoin(setDir, manifest.snapshot.path, 'Snapshot path'), join(staging, 'restored.db'));
    cpSync(join(setDir, 'assets'), join(staging, 'assets'), { recursive: true });
    verifyItem(join(staging, 'restored.db'), { ...manifest.snapshot, path: 'restored.db' }, 'Snapshot');
    verifyAssetsDir(join(staging, 'assets'), manifest.assets);
    const proof = verifyDatabaseFile(join(staging, 'restored.db'));
    renameSync(staging, targetDir);
    fsyncDir(dirname(targetDir));
    return { setId: manifest.setId, verifiedAt: new Date().toISOString(), integrity: proof.integrity, schemaIdentity: proof.schemaIdentity, rowCounts: proof.rowCounts, assetsVerified: manifest.assets.length };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

export async function restoreRecoverySet(input: {
  manifestPath: string;
  targetDatabasePath: string;
  targetAssetsPath: string;
  allowedRoots: string[];
}) {
  const manifestPath = safePath(input.manifestPath, input.allowedRoots, 'manifestPath');
  const targetDatabasePath = safePath(input.targetDatabasePath, input.allowedRoots, 'targetDatabasePath');
  const targetAssetsPath = safePath(input.targetAssetsPath, input.allowedRoots, 'targetAssetsPath');
  const setDir = dirname(manifestPath);

  if (targetDatabasePath === setDir || targetDatabasePath.startsWith(`${setDir}/`) ||
      targetAssetsPath === setDir || targetAssetsPath.startsWith(`${setDir}/`) ||
      setDir.startsWith(`${targetAssetsPath}/`)) {
    throw new Error('Restore target overlaps the recovery set');
  }
  if (
    targetDatabasePath.startsWith(`${targetAssetsPath}/`) ||
    targetAssetsPath.startsWith(`${targetDatabasePath}/`)
  ) {
    throw new Error('Restore database and assets targets overlap each other');
  }

  const manifest = readManifest(manifestPath);
  // 1. Verify the set before anything at the destination is touched.
  const proof = verifyRecoverySet(setDir, manifest);
  const snapshotSource = safeJoin(setDir, manifest.snapshot.path, 'Snapshot path');

  mkdirSync(dirname(targetDatabasePath), { recursive: true });
  mkdirSync(dirname(targetAssetsPath), { recursive: true });

  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, 'Z');
  const preRestoreBackupPath = join(
    dirname(targetDatabasePath),
    `pre-restore-${stamp}-${manifest.setId.slice(0, 8)}`,
  );
  const stagedDatabase = join(dirname(targetDatabasePath), `.restore-db-${randomUUID()}.tmp`);
  const stagedAssets = join(dirname(targetAssetsPath), `.restore-assets-${randomUUID()}`);
  const oldAssets = join(dirname(targetAssetsPath), `.restore-old-assets-${randomUUID()}`);
  const oldDatabase = join(dirname(targetDatabasePath), `.restore-old-db-${randomUUID()}.tmp`);

  let assetsSwapped = false;
  let databaseSwapped = false;
  let oldAssetsMoved = false;
  let oldDatabaseMoved = false;

  try {
    // 2. Stage beside the targets (same filesystem, so the swap is a rename)
    //    and verify the staged copies.
    cpSync(snapshotSource, stagedDatabase);
    fsyncFile(stagedDatabase);
    verifyItem(stagedDatabase, { ...manifest.snapshot, path: basename(stagedDatabase) }, 'Snapshot');
    verifyDatabaseFile(stagedDatabase);
    cpSync(join(setDir, 'assets'), stagedAssets, { recursive: true });
    verifyAssetsDir(stagedAssets, manifest.assets);

    // 3. Back up the current destination and verify the backup. A destination
    //    that cannot be backed up is not overwritten.
    mkdirSync(preRestoreBackupPath, { recursive: false });
    const destinationExisted = {
      database: existsSync(targetDatabasePath),
      assets: existsSync(targetAssetsPath),
    };
    if (destinationExisted.database) {
      const current = new Database(targetDatabasePath, { readonly: true, fileMustExist: true });
      try {
        await current.backup(join(preRestoreBackupPath, 'database.db'));
      } finally {
        current.close();
      }
      verifyDatabaseFile(join(preRestoreBackupPath, 'database.db'));
    }
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(`${targetDatabasePath}${suffix}`)) {
        cpSync(`${targetDatabasePath}${suffix}`, join(preRestoreBackupPath, `database.db${suffix}`));
      }
    }
    if (destinationExisted.assets) {
      cpSync(targetAssetsPath, join(preRestoreBackupPath, 'assets'), { recursive: true });
      const backupInventory = walkFiles(join(preRestoreBackupPath, 'assets')).map((path) =>
        item(path, join(preRestoreBackupPath, 'assets')),
      );
      verifyAssetsDir(join(preRestoreBackupPath, 'assets'), backupInventory);
    }
    writeFileSync(
      join(preRestoreBackupPath, 'pre-restore.json'),
      JSON.stringify(
        {
          setId: manifest.setId,
          createdAt: new Date().toISOString(),
          targetDatabasePath,
          targetAssetsPath,
          destinationExisted,
        },
        null,
        2,
      ),
    );
    fsyncDir(preRestoreBackupPath);

    // 4. Swap by rename. Originals are kept beside the targets until the
    //    restored destination verifies.
    if (destinationExisted.assets) {
      renameSync(targetAssetsPath, oldAssets);
      oldAssetsMoved = true;
    }
    renameSync(stagedAssets, targetAssetsPath);
    assetsSwapped = true;

    if (destinationExisted.database) {
      renameSync(targetDatabasePath, oldDatabase);
      oldDatabaseMoved = true;
    }
    // Sidecars move even when the database file itself is absent: a stale
    // WAL left beside the restored database would be replayed into it.
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(`${targetDatabasePath}${suffix}`)) {
        renameSync(`${targetDatabasePath}${suffix}`, `${oldDatabase}${suffix}`);
        oldDatabaseMoved = true;
      }
    }
    renameSync(stagedDatabase, targetDatabasePath);
    databaseSwapped = true;
    fsyncDir(dirname(targetDatabasePath));
    fsyncDir(dirname(targetAssetsPath));

    // 5. Verify the restored destination; only then drop the originals.
    const restoredProof = verifyDatabaseFile(targetDatabasePath);
    if (restoredProof.schemaIdentity !== proof.schemaIdentity) {
      throw new Error('Restored database shape differs from the recovery set');
    }
    verifyAssetsDir(targetAssetsPath, manifest.assets);

    if (oldAssetsMoved) rmSync(oldAssets, { recursive: true, force: true });
    if (oldDatabaseMoved) {
      rmSync(oldDatabase, { force: true });
      rmSync(`${oldDatabase}-wal`, { force: true });
      rmSync(`${oldDatabase}-shm`, { force: true });
    }

    return {
      setId: manifest.setId,
      restoredAt: new Date().toISOString(),
      integrity: restoredProof.integrity,
      schemaIdentity: restoredProof.schemaIdentity,
      rowCounts: restoredProof.rowCounts,
      assetsRestored: manifest.assets.length,
      preRestoreBackupPath,
    };
  } catch (error) {
    // Roll the originals back. The pre-restore backup stays either way.
    try {
      if (databaseSwapped && existsSync(targetDatabasePath)) rmSync(targetDatabasePath, { force: true });
      if (oldDatabaseMoved && existsSync(oldDatabase)) {
        renameSync(oldDatabase, targetDatabasePath);
      }
      if (oldDatabaseMoved) {
        for (const suffix of ['-wal', '-shm']) {
          if (existsSync(`${oldDatabase}${suffix}`)) {
            renameSync(`${oldDatabase}${suffix}`, `${targetDatabasePath}${suffix}`);
          }
        }
      }
      if (assetsSwapped && existsSync(targetAssetsPath)) {
        rmSync(targetAssetsPath, { recursive: true, force: true });
      }
      if (oldAssetsMoved && existsSync(oldAssets)) renameSync(oldAssets, targetAssetsPath);
    } catch {
      // The original error is the one to report; the pre-restore backup and
      // any moved originals remain on disk for manual recovery.
    }
    rmSync(stagedDatabase, { force: true });
    rmSync(stagedAssets, { recursive: true, force: true });
    throw error;
  }
}

async function runtimeScenario() {
  const root = mkdtempSync(join(tmpdir(), 'trindade-recovery-runtime-'));
  const source = join(root, 'source'); mkdirSync(join(source, 'photos'), { recursive: true }); writeFileSync(join(source, 'photos', 'probe.txt'), 'probe');
  const db = new Database(join(source, 'probe.db')); db.exec('CREATE TABLE probe (id INTEGER); INSERT INTO probe VALUES (1)'); db.close();
  const manifestPath = await captureRecoverySet({ databasePath: join(source, 'probe.db'), assetsPath: join(source, 'photos'), outputDir: join(root, 'set'), allowedRoots: [root] });
  const proof = verifyIsolatedRestore({ manifestPath, targetDir: join(root, 'restore'), allowedRoots: [root] });
  console.log(JSON.stringify({ scenario: 'verify-isolated', result: 'pass', ...proof })); rmSync(root, { recursive: true, force: true });
}

function parseCliRoots(args: string[], paths: string[]): string[] {
  const custom: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--allow-root' && args[i + 1]) {
      custom.push(resolve(args[++i]));
    }
  }
  if (custom.length > 0) return custom;
  const defaults = ['/app', '/tmp', process.cwd(), tmpdir()].filter(existsSync);
  for (const p of paths) {
    let parent = resolve(p);
    while (!existsSync(parent) && parent !== dirname(parent)) {
      parent = dirname(parent);
    }
    if (existsSync(parent)) defaults.push(parent);
  }
  return [...new Set(defaults)];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const command = args[0];

  if (command === '--verify-isolated') {
    await runtimeScenario();
  } else if (command === 'capture' && args.length >= 4) {
    const databasePath = resolve(args[1]);
    const assetsPath = resolve(args[2]);
    const outputDir = resolve(args[3]);
    const allowedRoots = parseCliRoots(args.slice(4), [databasePath, assetsPath, outputDir]);
    const manifestPath = await captureRecoverySet({
      databasePath,
      assetsPath,
      outputDir,
      allowedRoots,
    });
    console.log(JSON.stringify({ command: 'capture', result: 'ok', manifestPath }));
  } else if (command === 'verify-isolated' && args.length >= 3) {
    const manifestPath = resolve(args[1]);
    const targetDir = resolve(args[2]);
    const allowedRoots = parseCliRoots(args.slice(3), [manifestPath, targetDir]);
    const proof = verifyIsolatedRestore({
      manifestPath,
      targetDir,
      allowedRoots,
    });
    console.log(JSON.stringify({ command: 'verify-isolated', result: 'ok', ...proof }));
  } else if (command === 'restore' && args.length >= 4) {
    const manifestPath = resolve(args[1]);
    const targetDatabasePath = resolve(args[2]);
    const targetAssetsPath = resolve(args[3]);
    const allowedRoots = parseCliRoots(args.slice(4), [manifestPath, targetDatabasePath, targetAssetsPath]);
    const proof = await restoreRecoverySet({
      manifestPath,
      targetDatabasePath,
      targetAssetsPath,
      allowedRoots,
    });
    console.log(JSON.stringify({ command: 'restore', result: 'ok', ...proof }));
  } else {
    throw new Error(
      'Usage:\n' +
      '  recovery.js --verify-isolated\n' +
      '  recovery.js capture <databasePath> <assetsPath> <outputDir> [--allow-root <dir>...]\n' +
      '  recovery.js verify-isolated <manifestPath> <targetDir> [--allow-root <dir>...]\n' +
      '  recovery.js restore <manifestPath> <targetDatabasePath> <targetAssetsPath> [--allow-root <dir>...]'
    );
  }
}
