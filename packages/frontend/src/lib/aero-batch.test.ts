import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AERO_BATCH_MAX, buildAeroLaunchTrips, groupAeroLaunchIds } from './aero-batch';

/**
 * Fase 2: a trip declares launchGroups of ids; the server builds ERP bodies. Grouping is by
 * product/date/owner, one group per certified body, at most eight groups per ticket.
 */
const base = {
  date: '2026-12-15',
  singleCallbackPath: '/massas-history?aero_action=entrada&aero_data=',
  batchCallbackPath: '/massas-history?aero_action=entrada_lote&aero_data=',
};

const item = (id: number, productCode = '1192', operatorName = 'WILKIN') => ({
  productCode,
  productName: 'MASSA',
  quantity: 15,
  operatorName,
  launchIds: [id],
});

describe('aero batch: launchGroups a launch declares', () => {
  it('asks for entrada with one group when a single product travels', () => {
    const trips = buildAeroLaunchTrips({ ...base, groups: [item(11)] });
    assert.equal(trips.length, 1);
    assert.equal(trips[0]!.action, 'entrada');
    assert.deepEqual(trips[0]!.launchGroups, [[11]]);
    assert.equal(trips[0]!.callbackPath, base.singleCallbackPath);
  });

  it('asks for entrada_lote when two products travel together', () => {
    const trips = buildAeroLaunchTrips({ ...base, groups: [item(11), item(12, '84')] });
    assert.equal(trips[0]!.action, 'entrada_lote');
    assert.deepEqual(trips[0]!.launchGroups, [[11], [12]]);
    assert.equal(trips[0]!.callbackPath, base.batchCallbackPath);
  });

  it('merges same product/owner ids into one group and splits owners', () => {
    const groups = groupAeroLaunchIds(
      [item(11), item(12), item(13, '1192', 'JAIME'), item(14, '001192')],
      base.date,
    );
    assert.deepEqual(groups, [[11, 12, 14], [13]]);
  });

  it('drops items without launch ids instead of inventing a payload', () => {
    const groups = groupAeroLaunchIds(
      [{ productCode: '1192', productName: 'MASSA', quantity: 15 }, item(11)],
      base.date,
    );
    assert.deepEqual(groups, [[11]]);
    assert.deepEqual(buildAeroLaunchTrips({ ...base, groups: [] }), []);
  });

  it('fills one ticket up to eight groups and splits nine into eight plus one entrada', () => {
    const groups = Array.from({ length: 9 }, (_, index) => item(index + 1, String(1000 + index)));
    const trips = buildAeroLaunchTrips({ ...base, groups });
    assert.equal(AERO_BATCH_MAX, 8);
    assert.deepEqual(trips.map((trip) => trip.launchGroups.length), [8, 1]);
    assert.equal(trips[0]!.action, 'entrada_lote');
    assert.equal(trips[1]!.action, 'entrada');
    assert.deepEqual(trips[1]!.launchGroups, [[9]]);
  });

  it('walks a long launch in order', () => {
    const groups = Array.from({ length: 17 }, (_, index) => item(index + 1, String(1000 + index)));
    const trips = buildAeroLaunchTrips({ ...base, groups });
    assert.deepEqual(trips.map((trip) => trip.launchGroups.length), [8, 8, 1]);
    assert.deepEqual(trips.flatMap((trip) => trip.launchGroups.flat()), groups.map((g) => g.launchIds[0]));
  });
});
