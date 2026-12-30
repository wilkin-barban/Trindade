import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { buildMassasPayloadPlan } from './aero.payloads.service.js';

/**
 * ENT_OBS sigue siendo «Trindade #12, #13», pero ahora lo escribe el servidor desde
 * launchGroups; ningún cliente puede inventar la observación ni los ids que despacha.
 */
describe('la observación que ata un ticket con sus lanzamientos', () => {
  function declaredObservations(path: string): string[] {
    const source = readFileSync(path, 'utf8');
    const found: string[] = [];
    for (const match of source.matchAll(/Trindade #\d+(?:, #\d+)*/g)) found.push(match[0]);
    return [...new Set(found)];
  }
  const packagesRoot = join(import.meta.dirname, '..', '..', '..', '..');

  it('server builds the same observation format web/Android declare', () => {
    const declared = [
      ...declaredObservations(join(packagesRoot, 'frontend/src/lib/aero-observation.test.ts')),
      ...declaredObservations(join(packagesRoot, 'android/app/src/test/java/com/trindade/app/aero/AeroLogicTest.kt')),
    ];
    assert.ok(declared.length > 0);
    for (const observation of declared) {
      const ids = [...observation.matchAll(/#(\d+)/g)].map((match) => Number(match[1]));
      const db = new Database(':memory:');
      db.exec(`
        CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, display_name TEXT);
        CREATE TABLE massa_launches (
          id INTEGER PRIMARY KEY, launch_date TEXT, product_code TEXT, boxes INTEGER,
          user_id INTEGER, ent_lan INTEGER, user_name_snapshot TEXT
        );
        INSERT INTO users VALUES (1, 'wilkin', 'Wilkin');
      `);
      const insert = db.prepare(
        "INSERT INTO massa_launches VALUES (?, '2026-12-15', '1045', 1, 1, NULL, NULL)",
      );
      for (const id of ids) insert.run(id);
      const plan = buildMassasPayloadPlan(db, [ids], { userId: 1, isAdmin: false });
      assert.equal(plan.payloads[0].ENT_OBS, observation);
      db.close();
    }
  });
});
