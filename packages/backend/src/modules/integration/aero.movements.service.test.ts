import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';

import { buildTestApp, type TestFixtures } from '../../test-helper.js';
import { getSaoPauloDateString } from '../../utils/date.js';
import {
  ingestAeroReadAttempt,
  issueAeroReadAttempt,
  listAeroMovements,
  parseRawAeroMovements,
  saveAeroMovementSnapshot,
} from './aero.movements.service.js';

function dateIn(days: number): string {
  const anchor = new Date(`${getSaoPauloDateString()}T12:00:00Z`);
  anchor.setUTCDate(anchor.getUTCDate() + days);
  return anchor.toISOString().slice(0, 10);
}
const TODAY = dateIn(0);
const TOMORROW = dateIn(1);
const SEAT = {
  ent_lan: 10542,
  product_code: '001192',
  product_desc: 'MASSA QUADRADA',
  quantity: 90,
  entry_date: TODAY,
  operator_name: 'WILKIN',
  movement_type: 'E' as const,
};

describe('Aero movements storage with provenance', () => {
  let app: FastifyInstance;
  let db: Database.Database;
  let fixtures: TestFixtures;

  before(async () => {
    const built = await buildTestApp();
    app = built.app;
    db = built.db;
    fixtures = built.fixtures;
  });
  after(async () => {
    await app.close();
    db.close();
  });
  beforeEach(() => {
    db.prepare('DELETE FROM aero_movements').run();
    db.prepare('DELETE FROM aero_movement_read_attempts').run();
    db.prepare('DELETE FROM aero_movement_skipped_seats').run();
    db.prepare('DELETE FROM aero_movement_snapshots').run();
  });

  function save(
    date: string,
    movements: (Omit<typeof SEAT, 'movement_type'> & { movement_type: 'E' | 'S' })[],
    attemptId = `attempt-${date}-${movements.length}`,
  ) {
    return saveAeroMovementSnapshot(db, {
      sourceKind: 'android_read_attempt',
      attemptId,
      userId: fixtures.admin.id,
      date,
      sides: ['E', 'S'],
      movements,
      skipped: 0,
    });
  }

  it('refuses a snapshot dated before today and writes nothing', () => {
    const refused = save(dateIn(-1), [{ ...SEAT, entry_date: dateIn(-1) }]);
    assert.equal('code' in refused && refused.code, 'MASSAS_HISTORY_FROZEN');
    assert.equal((db.prepare('SELECT COUNT(*) AS count FROM aero_movements').get() as { count: number }).count, 0);
  });

  it('writes today/tomorrow with first/last snapshot provenance', () => {
    const saved = save(TODAY, [SEAT]);
    assert.equal('saved' in saved && saved.saved, 1);
    const listed = listAeroMovements(db, TODAY);
    assert.equal(listed[0].first_snapshot_id, 'snapshotId' in saved ? saved.snapshotId : null);
    assert.equal(listed[0].last_snapshot_id, listed[0].first_snapshot_id);
    assert.equal(listed[0].source_kind, 'android_read_attempt');
    const tomorrow = save(TOMORROW, [{ ...SEAT, entry_date: TOMORROW }]);
    assert.equal('saved' in tomorrow && tomorrow.saved, 1);
  });

  it('repairs mojibake on ingest and listing; legacy rows keep snapshot NULL', () => {
    db.prepare(
      `INSERT INTO aero_movements
         (movement_date, ent_lan, product_code, product_desc, quantity, entry_date, operator_name, movement_type, synced_at)
       VALUES (?, 90001, '001074', 'AĂ\u0087UCAR 5 KG', 162, ?, 'JOĂ\u0083O', 'E', '2026-11-26T10:00:00.000Z')`,
    ).run(TODAY, TODAY);
    const saved = save(TODAY, [
      { ent_lan: 90002, product_code: '001236', product_desc: '320 G PĂO DE ALHO TR', quantity: 20, entry_date: TODAY, operator_name: 'SĂ\u0089RGIO', movement_type: 'E' },
      { ent_lan: 90003, product_code: '001074', product_desc: 'AÃ\u0087UCAR 5 KG', quantity: 5, entry_date: TODAY, operator_name: 'AÃ‡UCAR', movement_type: 'S' },
    ]);
    assert.equal('saved' in saved && saved.saved, 2);
    const listed = listAeroMovements(db, TODAY);
    assert.deepEqual(listed.map((row) => [row.ent_lan, row.product_desc, row.operator_name]), [
      [90001, 'AÇUCAR 5 KG', 'JOÃO'],
      [90002, '320 G PÃO DE ALHO TR', 'SÉRGIO'],
      [90003, 'AÇUCAR 5 KG', 'AÇUCAR'],
    ]);
    assert.equal(listed[0].first_snapshot_id, null);
    assert.equal(listed[0].last_snapshot_id, null);
  });

  it('parser discards/counts empty PRO_DES and wrong date/side, never stores them', () => {
    const parsed = parseRawAeroMovements({
      success: true,
      data: [
        { ENT_LAN: 36813, PRO_COD: '000039', PRO_DES: '', PRO_QTD: 528, ENT_DTA: TODAY, ENT_USU: 'JOSIANE', ENTSAI: 'E' },
        { ENT_LAN: 36814, PRO_COD: '001192', PRO_DES: 'MASSA QUADRADA', PRO_QTD: 90, ENT_DTA: TODAY, ENT_USU: 'WILKIN', ENTSAI: 'E' },
        { ENT_LAN: 36815, PRO_COD: '001192', PRO_DES: 'MASSA QUADRADA', PRO_QTD: 90, ENT_DTA: TOMORROW, ENT_USU: 'WILKIN', ENTSAI: 'E' },
        { ENT_LAN: 36816, PRO_COD: '001192', PRO_DES: 'MASSA QUADRADA', PRO_QTD: 90, ENT_DTA: TODAY, ENT_USU: 'WILKIN', ENTSAI: 'S' },
      ],
    }, TODAY, ['E']);
    assert.equal(parsed?.movements.length, 1);
    assert.equal(parsed?.movements[0].ent_lan, 36814);
    assert.equal(parsed?.skipped, 3);
    assert.deepEqual(parsed?.skippedSeats.map((seat) => [seat.ent_lan, seat.product_code, seat.reason]), [
      [36813, '000039', 'missing_product_desc'],
      [36815, '001192', 'entry_date_mismatch'],
      [36816, '001192', 'movement_type_mismatch'],
    ]);
  });

  it('persists skipped-seat detail with the snapshot without storing the seat in the mirror', () => {
    const attempt = issueAeroReadAttempt(db, { userId: fixtures.worker.id, date: TODAY, sides: ['E'] });
    const saved = ingestAeroReadAttempt(db, {
      userId: fixtures.worker.id,
      isAdmin: false,
      attemptId: attempt.attemptId,
      rawResult: { success: true, data: [
        { ENT_LAN: 36813, PRO_COD: '000039', PRO_DES: '', PRO_QTD: 528, ENT_DTA: TODAY, ENT_USU: 'JOSIANE', ENTSAI: 'E' },
        { ENT_LAN: 36814, PRO_COD: '001192', PRO_DES: 'MASSA QUADRADA', PRO_QTD: 90, ENT_DTA: TODAY, ENT_USU: 'WILKIN', ENTSAI: 'E' },
      ] },
    });
    assert.equal('skipped' in saved && saved.skipped, 1);
    const rows = db.prepare(
      'SELECT side, reason, ent_lan, product_code, quantity, operator_name FROM aero_movement_skipped_seats',
    ).all();
    assert.deepEqual(rows, [{
      side: 'E', reason: 'missing_product_desc', ent_lan: 36813,
      product_code: '000039', quantity: 528, operator_name: 'JOSIANE',
    }]);
    assert.equal(listAeroMovements(db, TODAY).some((row) => row.ent_lan === 36813), false);
  });

  it('read-attempt is one-use, owner-bound and identical retry is idempotent', () => {
    const attempt = issueAeroReadAttempt(db, { userId: fixtures.worker.id, date: TODAY, sides: ['E'] });
    assert.equal(attempt.payloadBodies.length, 1);
    const raw = { success: true, data: [
      { ENT_LAN: 10542, PRO_COD: '001192', PRO_DES: 'MASSA QUADRADA', PRO_QTD: 90, ENT_DTA: TODAY, ENT_USU: 'WILKIN', ENTSAI: 'E' },
    ] };
    const foreign = ingestAeroReadAttempt(db, {
      userId: fixtures.admin.id, isAdmin: false, attemptId: attempt.attemptId, rawResult: raw,
    });
    assert.equal('code' in foreign && foreign.code, 'AERO_MOVEMENTS_ATTEMPT_FORBIDDEN');
    const saved = ingestAeroReadAttempt(db, {
      userId: fixtures.worker.id, isAdmin: false, attemptId: attempt.attemptId, rawResult: raw,
    });
    assert.equal('saved' in saved && saved.saved, 1);
    const retry = ingestAeroReadAttempt(db, {
      userId: fixtures.worker.id, isAdmin: false, attemptId: attempt.attemptId, rawResult: raw,
    });
    assert.equal('snapshotId' in retry && retry.snapshotId, 'snapshotId' in saved ? saved.snapshotId : null);
    const different = ingestAeroReadAttempt(db, {
      userId: fixtures.worker.id, isAdmin: false, attemptId: attempt.attemptId,
      rawResult: { success: true, data: [] },
    });
    assert.equal('code' in different && different.code, 'AERO_MOVEMENTS_ATTEMPT_CONFLICT');
  });
});
