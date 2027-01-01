import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { erpLockSummary } from './erp-lock.service.js';

describe('erpLockSummary', () => {
  it('answers null when no cause locks the record', () => {
    assert.equal(erpLockSummary([]), null);
  });

  it('keeps the overridable causes non-absolute', () => {
    assert.deepEqual(erpLockSummary(['claim-active']), { reason: 'claim-active', absolute: false });
    assert.deepEqual(erpLockSummary(['erp-uncertain']), { reason: 'erp-uncertain', absolute: false });
  });

  it('classifies confirmed, sent, partial and reconciled causes as absolute', () => {
    for (const reason of ['erp-confirmed', 'erp-sent', 'erp-partial', 'reconciled', 'reconciled-partial'] as const) {
      assert.deepEqual(erpLockSummary([reason]), { reason, absolute: true });
    }
  });

  it('reports an absolute cause as the reason even when a claim is also active', () => {
    assert.deepEqual(erpLockSummary(['claim-active', 'erp-confirmed']), {
      reason: 'erp-confirmed',
      absolute: true,
    });
  });
});
