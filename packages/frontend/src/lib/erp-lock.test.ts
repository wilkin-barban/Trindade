import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isAbsoluteErpLockedError, isErpLockedError, massasLockIsAbsolute, massasLockState, overrideHeaders, salidaLockIsAbsolute, salidaLockState } from './erp-lock';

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

describe('absolute erp lock (regla de Wilkin, 21/12/2026)', () => {
  it('massas: reconciled and confirmed (sent) are absolute; the rest keeps the override', () => {
    assert.equal(massasLockIsAbsolute('reconciled'), true);
    assert.equal(massasLockIsAbsolute('sent'), true);
    assert.equal(massasLockIsAbsolute('uncertain'), false);
    assert.equal(massasLockIsAbsolute('claim_active'), false);
    assert.equal(massasLockIsAbsolute('partial'), false);
    assert.equal(massasLockIsAbsolute(null), false);
    assert.equal(massasLockIsAbsolute(undefined), false);
  });

  it('salida: mirror reconciliation, a settled unit item or a sent/partial verdict is absolute', () => {
    assert.equal(salidaLockIsAbsolute({ reconciliation: { status: 'reconciled' } }), true);
    assert.equal(salidaLockIsAbsolute({ reconciliation: { status: 'partial' } }), true);
    // Item bloqueado y no incierto: su unidad quedó confirmada o conciliada.
    assert.equal(salidaLockIsAbsolute({ erp_blocked_item_ids: [10, 11], erp_uncertain_item_ids: [10] }), true);
    // Solo incierto: el override auditado sigue existiendo.
    assert.equal(salidaLockIsAbsolute({ erp_blocked_item_ids: [10], erp_uncertain_item_ids: [10] }), false);
    // Ampliación de Wilkin (21/12/2026): el veredicto registrado sent/partial
    // ya es la aceptación del ERP, aunque ninguna unidad ni el espejo lo
    // prueben por separado; también es absoluto.
    assert.equal(salidaLockIsAbsolute({ erp: { status: 'sent' } }), true);
    assert.equal(salidaLockIsAbsolute({ erp: { status: 'partial' } }), true);
    // Un veredicto fallido no llegó al ERP: no bloquea en absoluto.
    assert.equal(salidaLockIsAbsolute({ erp: { status: 'failed' } }), false);
    assert.equal(salidaLockIsAbsolute({}), false);
    assert.equal(salidaLockIsAbsolute(null), false);
  });

  it('massas: an imported launch (ent_lan) reads as sent and is absolute', () => {
    assert.equal(massasLockState({ reconciled: false, launchId: 7, imported: true }), 'sent');
    assert.equal(massasLockIsAbsolute(massasLockState({ reconciled: false, launchId: 7, imported: true })), true);
    assert.equal(massasLockState({ reconciled: false, launchId: 7, imported: false }), null);
  });

  it('detects the absolute marker only on an erp.locked 409', () => {
    assert.equal(isAbsoluteErpLockedError({ status: 409, code: 'erp.locked', details: { absolute: true } }), true);
    assert.equal(isAbsoluteErpLockedError({ status: 409, code: 'erp.locked', details: { reasons: ['reconciled'] } }), false);
    assert.equal(isAbsoluteErpLockedError({ status: 409, code: 'erp.locked' }), false);
    assert.equal(isAbsoluteErpLockedError({ status: 400, code: 'erp.locked', details: { absolute: true } }), false);
    assert.equal(isAbsoluteErpLockedError(null), false);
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

  it('uses the server lock summary when the movement carries one', () => {
    assert.equal(salidaLockState({ lock: { reason: 'claim-active', absolute: false } }), 'claim_active');
    assert.equal(salidaLockState({ lock: { reason: 'erp-uncertain', absolute: false } }), 'uncertain');
    assert.equal(salidaLockState({ lock: { reason: 'erp-confirmed', absolute: true } }), 'sent');
    assert.equal(salidaLockState({ lock: { reason: 'reconciled-partial', absolute: true } }), 'partial');
    assert.equal(salidaLockState({ lock: null, erp: { status: 'failed' } }), null);
  });
});

describe('salida absolute lock marker', () => {
  it('trusts the server absolute classification when present', () => {
    assert.equal(salidaLockIsAbsolute({ lock: { reason: 'erp-confirmed', absolute: true } }), true);
    assert.equal(salidaLockIsAbsolute({ lock: { reason: 'claim-active', absolute: false } }), false);
    // The legacy DTO derivation still applies when a previous server does not send the summary.
    assert.equal(salidaLockIsAbsolute({ erp: { status: 'sent' } }), true);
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
