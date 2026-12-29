import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canSendPendingRow } from './massas-unified';
import {
  canRelaunchSalida,
  salidaOffersResend,
  salidaOutboxNeedsVerify,
  salidaSendableItemIds,
  type SalidaMovement,
} from './salida';
import { massasLockState, salidaLockState } from './erp-lock';
import {
  aeroBridgeErrorMessage,
  aeroTicketErrorMessage,
  isAeroDeadlockDetail,
} from './aero-truthful-feedback';

const t = (key: string) => key;

describe('anti-duplicado por incertidumbre ERP (web)', () => {
  it('una fila Masas incierta/confirmada no se envía; la libre sí', () => {
    const base = { state: 'pendingErp' as const, ownerUserId: 7 };
    assert.equal(canSendPendingRow({ ...base, erpDispatchState: null }, { userId: 7 }), true);
    assert.equal(canSendPendingRow({ ...base, erpDispatchState: 'uncertain' }, { userId: 7 }), false);
    assert.equal(canSendPendingRow({ ...base, erpDispatchState: 'confirmed' }, { userId: 7, isAdmin: true }), false);
    assert.equal(canSendPendingRow({ ...base, erpDispatchState: 'reconciled' }, { userId: 7, isAdmin: true }), false);
  });

  it('el bloqueo de edición nombra la incertidumbre del servidor', () => {
    assert.equal(
      massasLockState({ reconciled: false, launchId: 546, erpDispatchState: 'uncertain' }),
      'uncertain',
    );
    assert.equal(
      salidaLockState({ erp: { status: 'failed' }, reconciliation: null, erp_uncertain_item_ids: [3] }),
      'uncertain',
    );
  });

  it('Salida #66: incierto del servidor pide verificar sin outbox local y no relanza', () => {
    const movement = {
      id: 66,
      username: 'operador',
      erp: { status: 'failed', message: 'deadlock -913', sentAt: '2026-12-16T00:00:00Z' },
      reconciliation: null,
      erp_uncertain_item_ids: [10],
      erp_blocked_item_ids: [10],
      items: [
        { id: 10, product_code: '1673', product_name: 'GORDURA VEGETAL', block: 'materia-prima', quantity: 6, position: 0 },
      ],
    } as unknown as SalidaMovement;
    assert.equal(salidaOutboxNeedsVerify(null, movement), true);
    assert.equal(canRelaunchSalida(movement), false);
    assert.equal(salidaOffersResend(movement, 'operador', false), false);
    assert.deepEqual(salidaSendableItemIds(movement), []);
  });

  it('lote parcial Salida: el fallido cierto sigue enviable junto al incierto', () => {
    const movement = {
      id: 70,
      username: 'operador',
      erp: { status: 'partial', message: null, sentAt: '2026-12-16T00:00:00Z' },
      reconciliation: null,
      erp_uncertain_item_ids: [10],
      erp_blocked_item_ids: [10, 11],
      items: [
        { id: 10, product_code: '1673', product_name: 'GORDURA VEGETAL', block: 'materia-prima', quantity: 6, position: 0 },
        { id: 11, product_code: '1356', product_name: 'EMBALAG', block: 'embalagens', quantity: 10, position: 1 },
        { id: 12, product_code: '1357', product_name: 'EMBALAG 2', block: 'embalagens', quantity: 10, position: 2 },
      ],
    } as unknown as SalidaMovement;
    assert.deepEqual(salidaSendableItemIds(movement), [12]);
    assert.equal(canRelaunchSalida(movement), true);
    assert.equal(salidaOffersResend(movement, 'operador', false), true);
  });

  it('deadlock -913 se distingue del host inalcanzable y el 409 incierto tiene mensaje propio', () => {
    assert.equal(isAeroDeadlockDetail('deadlock update conflicts SQLSTATE -913'), true);
    assert.equal(isAeroDeadlockDetail('connect ECONNREFUSED'), false);
    const deadlock = aeroBridgeErrorMessage(
      { code: 'erp_http_error', message: 'SQLSTATE -913 deadlock', httpStatus: 404, uncertain: true },
      t,
      { write: true },
    );
    assert.match(deadlock, /aeroFeedback\.bridge\.deadlock/);
    assert.doesNotMatch(deadlock, /aeroFeedback\.bridge\.unreachable/);
    const unreachable = aeroBridgeErrorMessage(
      { code: 'erp_unreachable', message: 'connect failed', uncertain: true },
      t,
      { write: true },
    );
    assert.match(unreachable, /aeroFeedback\.bridge\.unreachable/);
    assert.equal(
      aeroTicketErrorMessage({ code: 'AERO_BRIDGE_UNCERTAIN' }, t),
      'aeroFeedback.ticket.uncertain',
    );
    assert.equal(
      aeroTicketErrorMessage({ code: 'SALIDA_ERP_UNCERTAIN' }, t),
      'aeroFeedback.ticket.uncertain',
    );
  });
});
