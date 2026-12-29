import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readAeroBatchResult } from './aero-feedback';
import {
  aeroBatchDetailLines,
  aeroBridgeErrorMessage,
  aeroMissingSetupMessage,
  aeroTicketErrorMessage,
} from './aero-truthful-feedback';

const t = (key: string, options?: Record<string, unknown>) =>
  options ? `${key}:${Object.values(options).join('|')}` : key;

describe('truthful Aero feedback', () => {
  it('names the exact missing configuration field', () => {
    assert.equal(aeroMissingSetupMessage({ wsUrl: '', username: 'wilkin', hasPassword: true }, t), 'aeroFeedback.missingUrl');
    assert.equal(aeroMissingSetupMessage({ wsUrl: 'http://192.168.25.250:1453/api', username: '', hasPassword: true }, t), 'aeroFeedback.missingUsername');
    assert.equal(aeroMissingSetupMessage({ wsUrl: 'http://192.168.25.250:1453/api', username: 'wilkin', hasPassword: false }, t), 'aeroFeedback.missingPassword');
    assert.equal(aeroMissingSetupMessage({ wsUrl: 'http://192.168.25.250:1453/api', username: 'wilkin', hasPassword: true }, t), null);
  });

  it('maps real ticket codes without calling every refusal expired', () => {
    assert.equal(aeroTicketErrorMessage({ code: 'AERO_BRIDGE_IN_FLIGHT' }, t, 'Massa A'), 'Massa A: aeroFeedback.ticket.inFlight');
    assert.equal(aeroTicketErrorMessage({ code: 'AERO_BRIDGE_FORBIDDEN' }, t), 'aeroFeedback.ticket.forbidden');
    assert.equal(aeroTicketErrorMessage({ code: 'AERO_VAULT_NOT_CONFIGURED' }, t), 'aeroFeedback.ticket.vaultNotConfigured');
    assert.equal(aeroTicketErrorMessage({ code: 'AERO_TICKET_UNUSABLE' }, t), 'aeroFeedback.ticket.unusable');
    assert.equal(aeroTicketErrorMessage({ code: 'SOMETHING_ELSE' }, t), 'aeroFeedback.ticket.unknownCode:SOMETHING_ELSE');
    assert.equal(aeroTicketErrorMessage(new TypeError('Failed to fetch'), t), 'aeroFeedback.ticket.network');
  });

  it('keeps safe bridge context and write uncertainty', () => {
    const message = aeroBridgeErrorMessage(
      {
        code: 'erp_timeout',
        message: 'The request timed out.',
        endpoint: 'http://user:secret@192.168.25.250:1453/api/saidasitem?token=abc',
        bodyIndex: 1,
        uncertain: true,
      },
      t,
      { subject: 'Produto A · 10 un · WILKIN', write: true },
    );
    assert.match(message, /Produto A/);
    assert.match(message, /aeroFeedback\.bridge\.timeout/);
    assert.match(message, /http:\/\/192\.168\.25\.250:1453\/api\/saidasitem/);
    assert.doesNotMatch(message, /secret|token=abc/);
    assert.match(message, /aeroFeedback\.context\.bodyIndex:2/);
    assert.match(message, /aeroFeedback\.context\.uncertainWrite/);
  });

  it('names accepted, refused and legacy-unanswered batch products', () => {
    const partial = readAeroBatchResult(
      [
        { success: true, message: 'Gravado' },
        { success: false, code: 'erp_http_error', message: 'Item sem CST', httpStatus: 500 },
      ],
      2,
    );
    assert.deepEqual(aeroBatchDetailLines(partial, ['Massa A · 10 un', 'Massa B · 5 un'], t), [
      'aeroFeedback.batch.accepted:Massa A · 10 un',
      'aeroFeedback.batch.failedItem:Massa B · 5 un|Item sem CST · HTTP 500',
    ]);

    const legacy = readAeroBatchResult({ success: true, message: 'Gravado' }, 3);
    const lines = aeroBatchDetailLines(legacy, ['A', 'B', 'C'], t);
    assert.ok(lines.includes('aeroFeedback.batch.unanswered:B'));
    assert.ok(lines.includes('aeroFeedback.batch.unanswered:C'));
    assert.ok(lines.includes('aeroFeedback.batch.legacyIncomplete'));
  });
});
