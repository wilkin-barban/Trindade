import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createIdempotencyIntent,
  createSyncGuard,
  intentFingerprint,
  isIdempotencyConflict,
  newIdempotencyKey,
} from './idempotency';

describe('idempotency intent', () => {
  it('generates UUID-shaped keys', () => {
    assert.match(
      newIdempotencyKey(),
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    assert.notEqual(newIdempotencyKey(), newIdempotencyKey());
  });

  it('reuses the key on retry of the same intention, renews on changed content', () => {
    let counter = 0;
    const intent = createIdempotencyIntent(() => `key-${++counter}`);
    const body = { date: '2026-12-15', items: [{ product_code: '1', boxes: 2 }] };
    assert.equal(intent.keyFor(body), 'key-1');
    // Retry after a timeout: same content, same key.
    assert.equal(intent.keyFor({ items: [{ boxes: 2, product_code: '1' }], date: '2026-12-15' }), 'key-1');
    // The user changed the content and confirms again: a new intention.
    assert.equal(intent.keyFor({ ...body, items: [{ product_code: '1', boxes: 3 }] }), 'key-2');
    assert.deepEqual(intent.headersFor({ ...body, items: [{ product_code: '1', boxes: 3 }] }), {
      'Idempotency-Key': 'key-2',
    });
  });

  it('renews after success even for identical content', () => {
    let counter = 0;
    const intent = createIdempotencyIntent(() => `key-${++counter}`);
    assert.equal(intent.keyFor({ a: 1 }), 'key-1');
    intent.succeed();
    assert.equal(intent.current(), null);
    assert.equal(intent.keyFor({ a: 1 }), 'key-2');
  });

  it('fingerprint is order-insensitive for objects and order-sensitive for arrays', () => {
    assert.equal(intentFingerprint({ a: 1, b: [1, 2] }), intentFingerprint({ b: [1, 2], a: 1 }));
    assert.notEqual(intentFingerprint([1, 2]), intentFingerprint([2, 1]));
    assert.equal(intentFingerprint({ a: 1, b: undefined }), intentFingerprint({ a: 1 }));
  });

  it('recognises only 409 idempotency.* as an idempotency conflict', () => {
    assert.equal(isIdempotencyConflict({ status: 409, code: 'idempotency.key_reused' }), true);
    assert.equal(isIdempotencyConflict({ status: 409, code: 'erp.locked' }), false);
    assert.equal(isIdempotencyConflict({ status: 400, code: 'idempotency.invalid' }), false);
    assert.equal(isIdempotencyConflict(new Error('x')), false);
    assert.equal(isIdempotencyConflict(null), false);
  });
});

describe('sync guard', () => {
  it('blocks the second tap in the same tick, before any await', () => {
    const guard = createSyncGuard();
    assert.equal(guard.tryAcquire(), true);
    assert.equal(guard.busy, true);
    assert.equal(guard.tryAcquire(), false);
    guard.release();
    assert.equal(guard.busy, false);
    assert.equal(guard.tryAcquire(), true);
  });
});
