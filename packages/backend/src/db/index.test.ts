import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import { openDatabase } from './index.js';
import { stampSchemaVersion } from './schema-version.js';
import { TEST_VAULT_KEY } from '../test-helper.js';

describe('safe database startup', () => {
  const directories: string[] = [];
  afterEach(() => directories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })));
  const target = () => { const dir = mkdtempSync(join(tmpdir(), 'trindade-startup-')); directories.push(dir); return join(dir, 'app.db'); };

  it('initializes references and seeds only the guest among the fixed users for a positively fresh target', () => {
    const path = target();
    const db = openDatabase(path);
    // El invitado es el ÚNICO usuario fijo de una instalación fresca: la directiva lo pide así.
    assert.equal(db.prepare("SELECT COUNT(*) FROM users WHERE username != 'invitado'").pluck().get(), 0);
    assert.equal(db.prepare("SELECT COUNT(*) FROM users WHERE username = 'invitado'").pluck().get(), 1);
    assert.ok((db.prepare('SELECT COUNT(*) FROM roles').pluck().get() as number) > 0);
    db.close();
  });

  it('refuses a target whose parent is not a directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trindade-startup-'));
    directories.push(dir);
    const blocker = join(dir, 'not-a-directory');
    writeFileSync(blocker, 'occupied');

    assert.throws(() => openDatabase(join(blocker, 'app.db')), /startup refused: Database parent is not a directory/);
    assert.equal(readFileSync(blocker, 'utf8'), 'occupied');
  });

  it('permits a legitimate write after reopening an existing database', () => {
    const path = target();
    const seed = new Database(path);
    seed.exec(readFileSync(join(import.meta.dirname, 'schema.sql'), 'utf8'));
    seed.exec(readFileSync(join(import.meta.dirname, 'seed.sql'), 'utf8'));
    stampSchemaVersion(seed);
    seed.close();

    const db = openDatabase(path);
    assert.doesNotThrow(() => db.prepare("INSERT INTO settings VALUES ('editable','yes',datetime('now'))").run());
    db.close();
  });

  it('reopens an existing installation without resetting its contents', () => {
    const path = target();
    const seed = new Database(path);
    seed.exec(readFileSync(join(import.meta.dirname, 'schema.sql'), 'utf8'));
    seed.exec(readFileSync(join(import.meta.dirname, 'seed.sql'), 'utf8'));
    seed.prepare("INSERT INTO settings VALUES ('preserved','yes',datetime('now'))").run();
    stampSchemaVersion(seed);
    seed.close();

    const db = openDatabase(path);
    assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'preserved'").pluck().get(), 'yes');
    db.close();
  });

  it('serves login through existing-install startup without writing production data', async () => {
    const path = target();
    const seed = new Database(path);
    seed.exec(readFileSync(join(import.meta.dirname, 'schema.sql'), 'utf8'));
    seed.exec(readFileSync(join(import.meta.dirname, 'seed.sql'), 'utf8'));
    seed.prepare('INSERT INTO users (username,password_hash,display_name,role_id,is_active) VALUES (?,?,?,?,1)')
      .run('existing-admin', bcrypt.hashSync('existing-password', 4), 'Existing Admin', 1);
    const reportId = Number(seed.prepare("INSERT INTO reports (user_id,turno,report_date) VALUES (1,'tarde','2026-08-01')").run().lastInsertRowid);
    seed.prepare('INSERT INTO report_photos (report_id,file_path,file_size,mime_type,public_token,created_at) VALUES (?,?,?,?,?,?)')
      .run(reportId, 'expired.jpg', 7, 'image/jpeg', 'expired-token', '2000-01-01 00:00:00');
    seed.prepare('INSERT INTO report_photos (report_id,file_path,file_size,mime_type,public_token,created_at) VALUES (?,?,?,?,?,?)')
      .run(reportId, 'retained.jpg', 8, 'image/jpeg', 'retained-token', '2999-01-01 00:00:00');
    stampSchemaVersion(seed);
    seed.close();
    const photosDir = join(path, '..', 'photos');
    mkdirSync(photosDir, { recursive: true });
    writeFileSync(join(photosDir, 'expired.jpg'), 'expired');
    writeFileSync(join(photosDir, 'retained.jpg'), 'retained');
    const before = readFileSync(path);
    const retainedBefore = readFileSync(join(photosDir, 'retained.jpg'));
    const { NODE_TEST_CONTEXT: _nodeTestContext, ...serverEnv } = process.env;
    const serverPath = join(import.meta.dirname, '../../dist/server.js');
    const child = spawn(process.execPath, [serverPath], {
      cwd: join(import.meta.dirname, '../../'),
      // The vault key is stated, never inherited: a child that reads the developer's shell would make this test
      // pass on one machine and die with `VaultKeyError` on a clean clone.
      env: { ...serverEnv, AERO_VAULT_KEY: TEST_VAULT_KEY, DATABASE_PATH: path, JWT_SECRET: 'existing-install-test-secret-32-bytes', HOST: '127.0.0.1', PORT: '0', PHOTOS_DIR: photosDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let logs = '';
    child.stdout.on('data', chunk => { logs += chunk; });
    child.stderr.on('data', chunk => { logs += chunk; });
    try {
      // El puerto lo elige el sistema y se lee de la línea de arranque, igual que en `cache-policy.test.ts`. Antes
      // este test elegía un número derivado del pid y esperaba el health con 50 intentos de 50 ms: bajo la suite
      // completa fallaba con `0 !== 200` sin poder decir si el hijo había muerto o sólo tardaba más de 2,5 s.
      const baseUrl = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`server did not start: ${logs}`)), 30_000);
        const collect = () => {
          const listening = /Server listening at http:\/\/127\.0\.0\.1:(\d+)/.exec(logs);
          if (listening) {
            clearTimeout(timer);
            resolve(`http://127.0.0.1:${listening[1]}`);
          }
        };
        child.stdout.on('data', collect);
        child.stderr.on('data', collect);
        child.once('exit', code => {
          clearTimeout(timer);
          reject(new Error(`server exited with code ${code}: ${logs}`));
        });
      });
      const healthStatus = (await fetch(`${baseUrl}/api/health`)).status;
      assert.equal(healthStatus, 200, logs);
      const response = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'existing-admin', password: 'existing-password' }),
      });
      assert.equal(response.status, 200, logs);
      assert.ok((await response.json() as { token?: string }).token);
      await new Promise(resolve => setTimeout(resolve, 25));
    } finally {
      if (child.exitCode === null) {
        child.kill('SIGTERM');
        await new Promise(resolve => child.once('exit', resolve));
      }
    }
    assert.equal(existsSync(join(photosDir, 'expired.jpg')), false);
    assert.deepEqual(readFileSync(join(photosDir, 'retained.jpg')), retainedBefore);
    assert.deepEqual(readFileSync(path), before);
  });

  it('refuses a target whose parent directory does not exist', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trindade-startup-'));
    directories.push(dir);
    const dataDir = join(dir, 'data');

    // Deliberate: the database layer never invents filesystem paths. A missing
    // parent is a loud configuration failure, not a fresh installation, because
    // silently seeding an empty database at an unintended path produces an app
    // that looks healthy while showing no data. The repository ships
    // packages/backend/data/.gitkeep so a fresh clone already has the directory.
    assert.throws(() => openDatabase(join(dataDir, 'app.db')), /startup refused: Database parent cannot be inspected safely/);
    assert.equal(existsSync(dataDir), false);
  });

  it('refuses an ambiguous target before mutation', () => {
    const path = target(); writeFileSync(path, '');
    assert.throws(() => openDatabase(path), /startup refused/);
    assert.equal(readFileSync(path).length, 0);
  });
});
