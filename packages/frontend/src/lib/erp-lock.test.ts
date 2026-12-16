import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isErpLockedError, massasLockState, overrideHeaders, salidaLockState } from './erp-lock';

describe('erp lock error detection', () => {
  it('recognises erp.locked and per-module variants only on 409', () => {
    assert.equal(isErpLockedError({ status: 409, code: 'erp.locked' }), true);
    assert.equal(isErpLockedError({ status: 409, code: 'massas.erp_locked' }), true);
    assert.equal(isErpLockedError({ status: 409, code: 'SALIDA_ERP_LOCKED' }), true);
    assert.equal(isErpLockedError({ status: 409, code: 'idempotency.key_reused' }), false);
    assert.equal(isErpLockedError({ status: 403, code: 'erp.locked' }), false);
    assert.equal(isErpLockedError(null), false);
  });
});

describe('admin override headers', () => {
  it('only an admin with a reason sends the override', () => {
    assert.deepEqual(overrideHeaders(true, '  corrección de planta  '), {
      'X-Admin-Override': 'true',
      'X-Override-Reason': 'corrección de planta',
    });
    assert.deepEqual(overrideHeaders(false, 'motivo'), {});
    assert.deepEqual(overrideHeaders(true, '   '), {});
    assert.deepEqual(overrideHeaders(true, null), {});
    assert.deepEqual(overrideHeaders(true, undefined), {});
  });
});

describe('salida lock state', () => {
  it('derives the known lock in truth order', () => {
    assert.equal(salidaLockState({ reconciliation: { status: 'reconciled' }, erp: { status: 'sent' } }), 'reconciled');
    assert.equal(salidaLockState({ erp: { status: 'partial' } }), 'partial');
    assert.equal(salidaLockState({ reconciliation: { status: 'partial' }, erp: null }), 'partial');
    assert.equal(salidaLockState({ erp: { status: 'sent' } }), 'sent');
    assert.equal(salidaLockState({ erp: null }, { currentTripPayloads: 8 }), 'claim_active');
    assert.equal(salidaLockState({ erp: { status: 'failed' } }, { retryState: 'review' }), 'claim_active');
    assert.equal(salidaLockState({ erp: null }), null);
    assert.equal(salidaLockState({ erp: { status: 'failed' } }, { retryState: 'ready' }), null);
    assert.equal(salidaLockState(null), null);
  });
});

describe('massas lock state', () => {
  it('reconciled and in-flight launches are locked, queued ones are not', () => {
    assert.equal(massasLockState({ reconciled: true, launchId: 1 }), 'reconciled');
    assert.equal(massasLockState({ reconciled: false, inFlightLaunchIds: new Set([2]), launchId: 2 }), 'claim_active');
    assert.equal(massasLockState({ reconciled: false, inFlightLaunchIds: [3], launchId: 2 }), null);
    assert.equal(massasLockState({ reconciled: false, launchId: 2 }), null);
  });
});
