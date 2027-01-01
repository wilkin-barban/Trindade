import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SALIDA_AUDIT_DESTINATION,
  SALIDA_TICKET_REFUSED,
  buildSalidaPayloads,
  buildSalidaTrips,
  resolveSalidaTripItemIds,
  salidaTripCount,
  salidaReadRequestedEvent,
  salidaReadResultEvent,
  salidaSyncRequestedEvent,
  salidaSyncResultEvent,
  clearSalidaOutbox,
  clearSalidaLastMovement,
  isSalidaVisible,
  readSalidaLastMovement,
  readSalidaOutbox,
  salidaDateLine,
  salidaTimeLabel,
  salidaEntLans,
  salidaItemsFromQuantities,
  salidaMovementBlocks,
  salidaPhotoRejection,
  salidaProductsByBlock,
  salidaQuantity,
  salidaReconciliationLabelKey,
  salidaReconciliationStatus,
  salidaSummaryText,
  salidaTodayLine,
  salidaTotalUnits,
  SALIDA_WHATSAPP_URL_MAX,
  shareSalida,
  submitSalida,
  takeSalidaTrip,
  writeSalidaLastMovement,
  writeSalidaOutbox,
  salidaBatchToDialogOutcome,
  salidaBatchToErpStatus,
  salidaPrimaryStatus,
  canRelaunchSalida,
  salidaOffersResend,
  salidaOutboxIsOwed,
  salidaOutboxNeedsVerify,
  salidaTripProgress,
  settleSalidaOutboxAfterVerify,
  salidaSeatsOfDay,
  filterSessionMovements,
  isSalidaReadOnly,
  salidaClassifyError,
  salidaActionableErrorMessage,
  recordSalidaErpResult,
  salidaErpResultRefusal,
  SALIDA_FALLBACK_PRODUCTS,
  SALIDA_OUTSIDE_TODAY,
  SALIDA_MAX_PHOTOS,
  type SalidaMovement,
  type SalidaProduct,
} from './salida.js';
import type { StorageLike } from './aero-integration';
import { AERO_RESPONSE_MAX, buildAeroAuditBody, type AeroAuditBody } from './aero-audit';
import { loadAeroPendingAttempt, saveAeroPendingAttempt } from './aero-pending-attempt';

/** A storage that behaves like the browser's, without one. */
function memoryStorage(): StorageLike & { dump(): Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    dump: () => Object.fromEntries(map),
  };
}

/** A day of the catalogue the backend serves, the way the tests want to read it. */
const CATALOG: SalidaProduct[] = [
  ...SALIDA_FALLBACK_PRODUCTS,
];

function movement(overrides: Partial<SalidaMovement> = {}): SalidaMovement {
  return {
    id: 12,
    movement_date: '2026-11-13',
    user_id: 1,
    username: 'wilkin',
    display_name: 'Wilkin',
    created_at: '2026-11-13T11:00:00.000Z',
    items: [
      {
        id: 1,
        product_code: '1474',
        product_name: 'EMBALAG. NHOQUE 1kg',
        block: 'embalagens',
        quantity: 20,
        position: 0,
      },
      {
        id: 2,
        product_code: '1673',
        product_name: 'GORDURA VEGETAL',
        block: 'materia-prima',
        quantity: 5,
        position: 1,
      },
    ],
    photos: [],
    total_units: 25,
    reconciliation: { status: 'pending', ent_lans: [], matched_item_ids: [] },
    ...overrides,
  };
}

describe('the fixed catalogue', () => {
  const grouped = salidaProductsByBlock(CATALOG);

  it('has 19 products split 11 / 3 / 5', () => {
    assert.equal(CATALOG.length, 19);
    assert.equal(grouped.embalagens.length, 11);
    assert.equal(grouped.bobinas.length, 3);
    assert.equal(grouped['materia-prima'].length, 5);
  });

  it('carries no 1040, 1474 or 1473 and only one 1673', () => {
    assert.equal(CATALOG.some((product) => product.code === '1040'), false);
    assert.equal(CATALOG.some((product) => product.code === '1474'), false);
    assert.equal(CATALOG.some((product) => product.code === '1473'), false);
    assert.equal(CATALOG.filter((product) => product.code === '1673').length, 1);
  });

  it('keeps the Portuguese names the ERP knows', () => {
    assert.equal(grouped.bobinas[0]?.name, 'BOBINA ROLO');
    assert.equal(grouped['materia-prima'][3]?.name, 'AÇÚCAR 5kg');
    assert.equal(grouped.embalagens[0]?.name, 'EMBALAG. DISCO 200g');
  });
});

describe('who sees the module', () => {
  it('is every account with a session, and nobody without one', () => {
    // La beta terminó: el servidor acepta cualquier cuenta autenticada y el menú la sigue.
    assert.equal(isSalidaVisible({ username: 'wilkin' }), true);
    assert.equal(isSalidaVisible({ username: 'admin' }), true);
    assert.equal(isSalidaVisible({ username: 'worker' }), true);
    assert.equal(isSalidaVisible({ username: 'operador' }), true);
    // Un inicio de sesión sin nombre sigue siendo una sesión: el servidor decide qué puede escribir.
    assert.equal(isSalidaVisible({}), true);
    // Sin sesión, no.
    assert.equal(isSalidaVisible(null), false);
    assert.equal(isSalidaVisible(undefined), false);
  });
});

describe('quantities', () => {
  it('accepts only whole units above zero', () => {
    assert.equal(salidaQuantity('20'), 20);
    assert.equal(salidaQuantity(' 7 '), 7);
    assert.equal(salidaQuantity('0'), 0);
    assert.equal(salidaQuantity('12.5'), 0);
    assert.equal(salidaQuantity('1e3'), 0);
    assert.equal(salidaQuantity('-3'), 0);
    assert.equal(salidaQuantity(''), 0);
    assert.equal(salidaQuantity(null), 0);
    assert.equal(salidaQuantity(4), 4);
    assert.equal(salidaQuantity(4.5), 0);
  });

  it('builds the items of the active blocks only, in catalogue order', () => {
    const items = salidaItemsFromQuantities(
      { '1673': '5', '1357': '20', '1900': '3' },
      CATALOG,
      ['embalagens', 'materia-prima'],
    );
    assert.deepEqual(items, [
      { code: '1357', quantity: 20 },
      { code: '1673', quantity: 5 },
    ]);
  });

  it('counts the units of a launch', () => {
    assert.equal(salidaTotalUnits([{ quantity: 20 }, { quantity: 5 }]), 25);
    assert.equal(salidaTotalUnits([]), 0);
  });
});

describe('the ERP payload', () => {
  const payloads = buildSalidaPayloads(
    [
      { code: '1357', quantity: 20 },
      { code: '1673', quantity: 5 },
    ],
    { date: '2026-11-13', username: 'wilkin', products: CATALOG },
  );

  it('writes one payload per product, in the order given', () => {
    assert.equal(payloads.length, 2);
    assert.equal(payloads[0]?.PRO_COD, '001357');
    assert.equal(payloads[1]?.PRO_COD, '001673');
  });

  it('carries every field of S7 and none of the entry ones', () => {
    assert.deepEqual(payloads[0], {
      PRO_COD: '001357',
      PRO_DES: 'EMBALAG. DISCO 200g',
      PRO_QTD: 2000,
      PED_DTA: '2026-11-13',
      PED_USU: 'WILKIN',
      PED_SER: 'APL',
      PED_DTANOT: '2026-11-13',
      PED_OBS: 'Saida de insumos via Trindade',
      LOTES: [],
    });
    assert.equal('PRO_CST' in (payloads[0] ?? {}), false);
    assert.equal('PED_DTMOVI' in (payloads[0] ?? {}), false);
  });

  it('multiplies units by 100 and pads the code to six digits', () => {
    const [single] = buildSalidaPayloads([{ code: '1012', quantity: 7 }], {
      date: '2026-11-13',
      username: 'wilkin',
      products: CATALOG,
    });
    assert.equal(single?.PRO_QTD, 700);
    assert.equal(single?.PRO_COD, '001012');
  });

  it('drops codes the catalogue does not carry and repeats', () => {
    const kept = buildSalidaPayloads(
      [
        { code: '1040', quantity: 4 },
        { code: '1474', quantity: 8 },
        { code: '1473', quantity: 7 },
        { code: '1357', quantity: 3 },
        { code: '1357', quantity: 9 },
      ],
      { date: '2026-11-13', username: 'wilkin', products: CATALOG },
    );
    assert.equal(kept.length, 1);
    assert.equal(kept[0]?.PRO_COD, '001357');
    assert.equal(kept[0]?.PRO_QTD, 300);
  });
});

describe('the trips to the ERP', () => {
  const items = Array.from({ length: 19 }, (_, index) => ({ id: index + 1 }));

  it('declares up to eight item ids per ticket', () => {
    const trips = buildSalidaTrips(items);
    assert.deepEqual(trips.map((trip) => trip.itemIds.length), [8, 8, 3]);
    assert.deepEqual(trips[0]!.itemIds, [1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('arms the saida action on every trip', () => {
    for (const trip of buildSalidaTrips(items)) assert.equal(trip.action, 'saida');
  });

  it('sends nothing when there is nothing to send', () => {
    assert.deepEqual(buildSalidaTrips([]), []);
  });

  it('deduplicates ids and drops invalid ones', () => {
    assert.deepEqual(buildSalidaTrips([{ id: 1 }, { id: 1 }, { id: 0 }, { id: 2 }])[0]!.itemIds, [1, 2]);
  });

  it('resolves a legacy payload trip by product code, or refuses it', () => {
    const movementItems = [
      { id: 5, product_code: '1357', product_name: 'A', block: 'embalagens' as const, quantity: 1, position: 0 },
      { id: 6, product_code: '1673', product_name: 'B', block: 'materia-prima' as const, quantity: 1, position: 1 },
    ];
    assert.deepEqual(
      resolveSalidaTripItemIds({ action: 'saida', itemIds: [], legacyProductCodes: ['001357', '1673'] }, movementItems),
      [5, 6],
    );
    assert.equal(
      resolveSalidaTripItemIds({ action: 'saida', itemIds: [], legacyProductCodes: ['9999'] }, movementItems),
      null,
    );
    assert.equal(resolveSalidaTripItemIds({ action: 'saida', itemIds: [99] }, movementItems), null);
    assert.equal(salidaTripCount({ action: 'saida', itemIds: [], legacyProductCodes: ['1357'] }), 1);
  });
});

describe('the write order', () => {
  it('persists in Trindade, then uploads photos, then calls the ERP', async () => {
    const calls: string[] = [];
    const result = await submitSalida([{ code: '1357', quantity: 20 }], {
      create: async () => {
        calls.push('create');
        return movement();
      },
      uploadPhotos: async () => {
        calls.push('photos');
      },
      sendToErp: async () => {
        calls.push('erp');
        return true;
      },
    });

    assert.deepEqual(calls, ['create', 'photos', 'erp']);
    assert.equal(result.erp, 'sent');
    assert.equal(result.movement?.id, 12);
  });

  it('never calls the ERP when Trindade could not write', async () => {
    const calls: string[] = [];
    const result = await submitSalida([{ code: '1357', quantity: 20 }], {
      create: async () => {
        calls.push('create');
        throw new Error('sin conexión');
      },
      uploadPhotos: async () => {
        calls.push('photos');
      },
      sendToErp: async () => {
        calls.push('erp');
        return true;
      },
    });

    assert.deepEqual(calls, ['create']);
    assert.equal(result.movement, null);
    assert.equal(result.erp, 'pending');
    assert.match(result.error ?? '', /sin conexión/);
  });

  it('keeps the movement when the photos or the ERP fail', async () => {
    const result = await submitSalida([{ code: '1357', quantity: 20 }], {
      create: async () => movement(),
      uploadPhotos: async () => {
        throw new Error('foto grande');
      },
      sendToErp: async () => false,
    });

    assert.equal(result.movement?.id, 12);
    assert.equal(result.photoError, true);
    assert.equal(result.erp, 'pending');
  });
});

describe('photos', () => {
  const image = (size: number, type = 'image/jpeg') => ({ size, type });

  it('allows three photos and refuses the fourth', () => {
    assert.equal(SALIDA_MAX_PHOTOS, 3);
    assert.equal(salidaPhotoRejection([image(10), image(10)], 0), null);
    assert.equal(salidaPhotoRejection([image(10)], 2), null);
    assert.equal(salidaPhotoRejection([image(10)], 3), 'count');
    assert.equal(salidaPhotoRejection([image(10), image(10)], 2), 'count');
  });

  it('refuses a file over 5 MB and a type the server would not accept', () => {
    assert.equal(salidaPhotoRejection([image(5 * 1024 * 1024)], 0), null);
    assert.equal(salidaPhotoRejection([image(5 * 1024 * 1024 + 1)], 0), 'size');
    assert.equal(salidaPhotoRejection([image(10, 'image/gif')], 0), 'type');
    assert.equal(salidaPhotoRejection([image(10, 'image/webp')], 0), null);
  });
});

describe('the summary an operator forwards', () => {
  const text = salidaSummaryText(movement());

  it('names the day with module emoji, the operator alone with emoji, blocks with emojis, and products without codes or total', () => {
    assert.match(text, /🚛 \*Saída \/ Baixa — 13\/11\/2026\*/);
    assert.match(text, /👤 WILKIN:/);
    assert.match(text, /📦 Embalagens/);
    assert.match(text, /🌾 Matéria-Prima/);
    // La línea sigue el formato del Relatório: nombre corto de la tabla aprobada y la cantidad exacta.
    // `EMBALAG. NHOQUE 1kg` no está en la tabla y ya entra en veinte caracteres: se respeta tal cual.
    assert.match(text, /- EMBALAG\. NHOQUE 1kg: 20 un/);
    assert.match(text, /- GORDURA: 5 un/);
    assert.doesNotMatch(text, /Operador:/);
    assert.doesNotMatch(text, /Total:/);
  });

  it('never contains a product code like 1356 or 1474 in the message', () => {
    const textWith1356 = salidaSummaryText({
      movement_date: '2026-11-13',
      username: 'wilkin',
      items: [
        {
          id: 1,
          product_code: '1356',
          product_name: 'EMBALAG. DISCO 400g',
          block: 'embalagens',
          quantity: 10,
          position: 0,
        },
      ],
    });
    assert.doesNotMatch(textWith1356, /\b1356\b/);
    assert.doesNotMatch(text, /\b1474\b/);
    assert.doesNotMatch(text, /\b1673\b/);
  });

  it('translates the block titles when the screen passes its dictionary', () => {
    const spanish = salidaSummaryText(movement(), {
      embalagens: 'Embalajes',
      bobinas: 'Bobinas',
      'materia-prima': 'Materia Prima',
    });
    assert.match(spanish, /Embalajes/);
    assert.match(spanish, /Materia Prima/);
    assert.doesNotMatch(spanish, /Embalagens/);
    // The product keeps its Portuguese name in both languages: it is the ERP's name.
    assert.match(spanish, /EMBALAG\. NHOQUE 1kg/);
  });

  it('copies the text when the platform cannot share files', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const written: string[] = [];
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        share: undefined,
        clipboard: { writeText: async (value: string) => void written.push(value) },
      },
    });
    try {
      const outcome = await shareSalida({ text, photos: [] });
      assert.equal(outcome, 'copied');
      assert.deepEqual(written, [text]);
    } finally {
      if (original) Object.defineProperty(globalThis, 'navigator', original);
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
  });
});

describe('reconciliation badges', () => {
  it('reads the state the server sent', () => {
    assert.equal(salidaReconciliationStatus(movement()), 'pending');
    assert.equal(
      salidaReconciliationStatus({ reconciliation: { status: 'reconciled', ent_lans: [1], matched_item_ids: [1] } }),
      'reconciled',
    );
    assert.equal(salidaReconciliationStatus({ reconciliation: null }), 'pending');
  });

  it('names the badge in both languages through one key', () => {
    assert.equal(salidaReconciliationLabelKey('reconciled'), 'salida.erpOk');
    assert.equal(salidaReconciliationLabelKey('partial'), 'salida.erpPartial');
    assert.equal(salidaReconciliationLabelKey('pending'), 'salida.erpPending');
  });

  it('lists the ENT_LAN values once, smallest first', () => {
    assert.deepEqual(
      salidaEntLans({ reconciliation: { status: 'partial', ent_lans: [9, 4, 9], matched_item_ids: [] } }),
      [4, 9],
    );
    assert.deepEqual(salidaEntLans(null), []);
  });

  it('names the blocks a movement covers in screen order', () => {
    assert.deepEqual(salidaMovementBlocks(movement()), ['embalagens', 'materia-prima']);
  });
});

describe('the fixed date line', () => {
  it('is Hoje with the plant day as dd/mm/yyyy', () => {
    assert.equal(salidaDateLine('2026-11-13'), 'Hoje · 13/11/2026');
    assert.equal(salidaDateLine('2026-11-13', 'Hoy'), 'Hoy · 13/11/2026');
    // 01:30 UTC is still the previous day in São Paulo.
    assert.equal(salidaTodayLine(new Date('2026-11-13T01:30:00.000Z')), 'Hoje · 12/11/2026');
  });
});

describe('the hour of a movement', () => {
  it('is read on the plant clock even across midnight and rejects an invalid value', () => {
    // Regression pin: the Android card now follows this same rule.
    assert.equal(salidaTimeLabel('2026-12-30T21:38:50Z'), '18:38');
    assert.equal(salidaTimeLabel('2026-12-31T02:02:06Z'), '23:02');
    assert.equal(salidaTimeLabel('not-a-timestamp'), '—');
  });
});

describe('the trips that must survive leaving the page', () => {
  it('stores the remaining trips and hands them out one at a time', () => {
    const storage = memoryStorage();
    const trips = buildSalidaTrips(Array.from({ length: 10 }, (_, index) => ({ id: index + 1 })));
    writeSalidaOutbox(
      { movementId: 12, date: '2026-11-13', trips, startedAt: '2026-11-13T11:00:00.000Z' },
      storage,
    );

    const stored = readSalidaOutbox(storage);
    assert.equal(stored?.trips.length, 2);

    const first = takeSalidaTrip(stored);
    assert.equal(first.trip?.itemIds.length, 8);
    assert.equal(first.rest?.trips.length, 1);

    const second = takeSalidaTrip(first.rest);
    assert.equal(second.trip?.itemIds.length, 2);
    assert.equal(second.rest, null);

    clearSalidaOutbox(storage);
    assert.equal(readSalidaOutbox(storage), null);
  });

  it('keeps a legacy movement when adding another and clears only the specified movement', () => {
    const storage = memoryStorage();
    const trips = buildSalidaTrips([{ id: 1 }]);
    const first = { movementId: 12, date: '2026-11-13', trips, startedAt: '2026-11-13T11:00:00Z' };
    const second = { ...first, movementId: 13 };
    storage.setItem('trindade.salida.outbox.v1', JSON.stringify(first));

    writeSalidaOutbox(second, storage);
    assert.deepEqual(readSalidaOutbox(storage, 12), first);
    assert.deepEqual(readSalidaOutbox(storage, 13), second);

    clearSalidaOutbox(storage, 13);
    assert.equal(readSalidaOutbox(storage, 13), null);
    assert.deepEqual(readSalidaOutbox(storage), first);
  });

  it('keeps an explicit ready or review state across a reload', () => {
    const storage = memoryStorage();
    const trips = buildSalidaTrips([{ id: 1 }]);
    for (const retryState of ['ready', 'review'] as const) {
      const queue = { movementId: 12, date: '2026-11-13', trips, startedAt: '2026-11-13T11:00:00Z', retryState };
      writeSalidaOutbox(queue, storage);
      assert.deepEqual(readSalidaOutbox(storage, 12), queue);
    }
  });

  it('refuses an outbox it cannot trust', () => {
    const storage = memoryStorage();
    storage.setItem('trindade.salida.outbox.v1', '{not json');
    assert.equal(readSalidaOutbox(storage), null);
  });
});

describe('the movement the return dialog shows', () => {
  it('round-trips through the session and is dropped once shown', () => {
    const storage = memoryStorage();
    writeSalidaLastMovement(movement(), storage);
    const read = readSalidaLastMovement(storage);
    assert.equal(read?.id, 12);
    assert.equal(read?.total_units, 25);
    clearSalidaLastMovement(storage);
    assert.equal(readSalidaLastMovement(storage), null);
  });
});

describe('batch verdict and erp mapping (T1)', () => {
  it('maps batch outcome states to dialog outcomes', () => {
    assert.equal(salidaBatchToDialogOutcome('complete'), 'ok');
    assert.equal(salidaBatchToDialogOutcome('partial'), 'partial');
    assert.equal(salidaBatchToDialogOutcome('failed'), 'error');
    assert.equal(salidaBatchToDialogOutcome('unreadable'), 'unreadable');
    assert.equal(salidaBatchToDialogOutcome('legacy', 1, 1), 'ok');
    assert.equal(salidaBatchToDialogOutcome('legacy', 0, 1), 'error');
  });

  it('maps batch outcome states to erp status for backend persistence', () => {
    assert.equal(salidaBatchToErpStatus('complete'), 'sent');
    assert.equal(salidaBatchToErpStatus('partial'), 'partial');
    assert.equal(salidaBatchToErpStatus('failed'), 'failed');
    assert.equal(salidaBatchToErpStatus('unreadable'), 'failed');
    assert.equal(salidaBatchToErpStatus('legacy', 1, 1), 'sent');
    assert.equal(salidaBatchToErpStatus('legacy', 0, 1), 'failed');
  });

  it('persists currentTripPayloads in outbox across navigation', () => {
    const storage = memoryStorage();
    writeSalidaOutbox(
      {
        movementId: 99,
        date: '2026-11-16',
        trips: [{ action: 'saida', itemIds: [], legacyProductCodes: ['1357', '1356'] }],
        startedAt: '2026-11-16T15:13:55.000Z',
        currentTripPayloads: 2,
      },
      storage,
    );
    const read = readSalidaOutbox(storage);
    assert.equal(read?.currentTripPayloads, 2);
  });
});

describe('movement primary status and relaunch rules (T3)', () => {
  it('marks a sent transmission without reconciliation as unconfirmed', () => {
    assert.equal(salidaPrimaryStatus({
      erp: { status: 'sent', message: 'OK', sentAt: '2026-11-16T15:14:00Z' },
      reconciliation: { status: 'pending', ent_lans: [], matched_item_ids: [] },
    }), 'unconfirmed');
  });

  it('prioritizes a sent transmission over partial reconciliation', () => {
    assert.equal(salidaPrimaryStatus({
      erp: { status: 'sent', message: 'OK', sentAt: '2026-11-16T15:14:00Z' },
      reconciliation: { status: 'partial', ent_lans: [123], matched_item_ids: [1] },
    }), 'unconfirmed');
  });

  it('prioritizes reconciliation over a sent transmission', () => {
    assert.equal(salidaPrimaryStatus({
      erp: { status: 'sent', message: 'OK', sentAt: '2026-11-16T15:14:00Z' },
      reconciliation: { status: 'reconciled', ent_lans: [123], matched_item_ids: [1] },
    }), 'reconciled');
  });

  it('prioritizes reconciliation over a failed transmission', () => {
    assert.equal(salidaPrimaryStatus({
      erp: { status: 'failed', message: 'Erro', sentAt: '2026-11-16T15:14:00Z' },
      reconciliation: { status: 'reconciled', ent_lans: [123], matched_item_ids: [1] },
    }), 'reconciled');
  });

  it('follows the strict order of truth: reconciled > unconfirmed > partial > pending', () => {
    // A transmission without reconciliation is unconfirmed.
    assert.equal(
      salidaPrimaryStatus({
        erp: { status: 'sent', message: 'OK', sentAt: '2026-11-16T15:14:00Z' },
        reconciliation: { status: 'pending', ent_lans: [], matched_item_ids: [] },
      }),
      'unconfirmed',
    );
    assert.equal(
      salidaPrimaryStatus({
        erp: { status: 'sent', message: 'OK', sentAt: '2026-11-16T15:14:00Z' },
        reconciliation: { status: 'reconciled', ent_lans: [123], matched_item_ids: [1] },
      }),
      'reconciled',
    );

    // 2. Conciliado when reconciliation is reconciled and erp is not sent
    assert.equal(
      salidaPrimaryStatus({
        erp: null,
        reconciliation: { status: 'reconciled', ent_lans: [123], matched_item_ids: [1] },
      }),
      'reconciled',
    );

    // 3. Parcial for either partial
    assert.equal(
      salidaPrimaryStatus({
        erp: { status: 'partial', message: 'Item 2 falhou', sentAt: '2026-11-16T15:14:00Z' },
        reconciliation: { status: 'pending', ent_lans: [], matched_item_ids: [] },
      }),
      'partial',
    );
    assert.equal(
      salidaPrimaryStatus({
        erp: null,
        reconciliation: { status: 'partial', ent_lans: [123], matched_item_ids: [1] },
      }),
      'partial',
    );

    // 4. Pendente otherwise
    assert.equal(
      salidaPrimaryStatus({
        erp: { status: 'failed', message: 'Erro', sentAt: '2026-11-16T15:14:00Z' },
        reconciliation: { status: 'pending', ent_lans: [], matched_item_ids: [] },
      }),
      'pending',
    );
    assert.equal(
      salidaPrimaryStatus({
        erp: null,
        reconciliation: { status: 'pending', ent_lans: [], matched_item_ids: [] },
      }),
      'pending',
    );
  });

  it('offers relaunch only for null or failed erp, and never for accepted movements', () => {
    // Can relaunch:
    assert.equal(canRelaunchSalida({ erp: null, reconciliation: { status: 'pending', ent_lans: [], matched_item_ids: [] } }), true);
  });

  /**
   * Quién puede reenviar una baja al ERP.
   *
   * Reenviar escribe en la empresa y la baja viaja a nombre de quien la lanzó: el histórico dibuja el día de
   * toda la planta, así que la oferta es del dueño o de un administrador.
   */
  it('offers the resend to the owner and to an administrator, and to nobody else', () => {
    const pending = movement({ username: 'ana', erp: null });

    assert.equal(salidaOffersResend(pending, 'ana', false), true);
    // La sesión puede traer otro casing: el nombre es el mismo.
    assert.equal(salidaOffersResend(pending, ' ANA ', false), true);
    assert.equal(salidaOffersResend(pending, 'wilkin', false), false);
    assert.equal(salidaOffersResend(pending, '', false), false);
    assert.equal(salidaOffersResend(pending, null, false), false);
    assert.equal(salidaOffersResend(pending, 'wilkin', true), true);
  });

  it('offers a verified missing sent movement only to its owner or an administrator', () => {
    const sent = movement({ username: 'ana', erp: { status: 'sent', message: 'OK', sentAt: '2026-11-13T12:00:00Z' }, reconciliation: { status: 'pending', ent_lans: [], matched_item_ids: [] } });
    assert.equal(salidaOffersResend(sent, 'ana', false, false, true), true);
    assert.equal(salidaOffersResend(sent, 'other', false, false, true), false);
    assert.equal(salidaOffersResend(sent, 'other', true, false, true), true);
  });

  it('never offers the resend on a movement the erp already took', () => {
    const sent = movement({
      username: 'ana',
      erp: { status: 'sent', message: null, sentAt: '2026-11-13T12:00:00.000Z' },
    });
    const partial = movement({
      username: 'ana',
      erp: { status: 'partial', message: null, sentAt: '2026-11-13T12:00:00.000Z' },
    });
    const failed = movement({
      username: 'ana',
      erp: { status: 'failed', message: 'AERO_ERP_UNREACHABLE', sentAt: '2026-11-13T12:00:00.000Z' },
    });

    assert.equal(salidaOffersResend(sent, 'ana', true), false);
    assert.equal(salidaOffersResend(partial, 'ana', true), false);
    // Un intento fallido sí se puede repetir, y es el caso que la pantalla ofrece.
    assert.equal(salidaOffersResend(failed, 'ana', false), true);
    assert.equal(
      canRelaunchSalida({
        erp: { status: 'failed', message: 'Falha', sentAt: '2026-11-16T15:14:00Z' },
        reconciliation: { status: 'pending', ent_lans: [], matched_item_ids: [] },
      }),
      true,
    );

    // Must NOT offer relaunch:
    assert.equal(
      canRelaunchSalida({
        erp: { status: 'sent', message: 'OK', sentAt: '2026-11-16T15:14:00Z' },
        reconciliation: { status: 'pending', ent_lans: [], matched_item_ids: [] },
      }),
      false,
    );
    assert.equal(
      canRelaunchSalida({
        erp: null,
        reconciliation: { status: 'reconciled', ent_lans: [100], matched_item_ids: [1] },
      }),
      false,
    );
    assert.equal(
      canRelaunchSalida({
        erp: { status: 'partial', message: 'Parcial', sentAt: '2026-11-16T15:14:00Z' },
        reconciliation: { status: 'pending', ent_lans: [], matched_item_ids: [] },
      }),
      false,
    );
  });

  it('never offers the resend on a baixa the erp already settled', () => {
    // El incidente del 2026-12-10: la baja que falló por red quedó conciliada con un asiento que era de otra baja.
    // Reenviarla le daría a la empresa un segundo documento de la misma salida.
    const reconciled = movement({
      username: 'ana',
      erp: { status: 'failed', message: 'AERO_ERP_UNREACHABLE', sentAt: '2026-12-10T15:50:48.000Z' },
      reconciliation: { status: 'reconciled', ent_lans: [342888], matched_item_ids: [1] },
    });
    const partiallyReconciled = movement({
      username: 'ana',
      erp: { status: 'failed', message: 'AERO_ERP_UNREACHABLE', sentAt: '2026-12-10T15:50:48.000Z' },
      reconciliation: { status: 'partial', ent_lans: [342888], matched_item_ids: [1] },
    });

    assert.equal(salidaOffersResend(reconciled, 'ana', false), false);
    assert.equal(salidaOffersResend(reconciled, 'wilkin', true), false);
    // Reconciled gana incluso al viaje que todavía debe un documento: el asiento ya existe.
    assert.equal(salidaOffersResend(reconciled, 'ana', true, true), false);
    assert.equal(salidaOffersResend(partiallyReconciled, 'ana', false), false);
    // Un viaje que aún debe un documento sí se reenvía, aunque la reconciliación sea parcial.
    assert.equal(salidaOffersResend(partiallyReconciled, 'ana', false, true), true);
  });

  it('identifies earlier days as read-only and today as manageable (S9)', () => {
    assert.equal(isSalidaReadOnly('2026-11-12', '2026-11-13'), true);
    assert.equal(isSalidaReadOnly('2026-11-13', '2026-11-13'), false);
  });

  it('canRelaunchSalida respects isToday if provided (S9)', () => {
    const pendingMov = { erp: null, reconciliation: { status: 'pending' as const, ent_lans: [], matched_item_ids: [] } };
    assert.equal(canRelaunchSalida(pendingMov, true), true);
    assert.equal(canRelaunchSalida(pendingMov, false), false);
  });

  it('filters movements to session user only when multiple operators are present', () => {
    const mov1 = movement({ id: 1, username: 'wilkin' });
    const mov2 = movement({ id: 2, username: 'wilkin' });
    const mov3 = movement({ id: 3, username: 'jaime' });

    // Single operator: returns all
    assert.deepEqual(filterSessionMovements([mov1, mov2], 'wilkin'), [mov1, mov2]);
    // Multiple operators: returns only session user
    assert.deepEqual(filterSessionMovements([mov1, mov2, mov3], 'wilkin'), [mov1, mov2]);
    assert.deepEqual(filterSessionMovements([mov1, mov2, mov3], 'jaime'), [mov3]);
  });
});

describe('connectivity error classification (T4)', () => {
  it('classifies all 5 error categories accurately', () => {
    assert.equal(salidaClassifyError('wifi_required'), 'wifi');
    assert.equal(salidaClassifyError('AERO_UNREACHABLE', 'sem conexao com o host'), 'wifi');
    assert.equal(salidaClassifyError('timeout'), 'timeout');
    assert.equal(salidaClassifyError('AERO_TIMEOUT', 'timed out waiting for reply'), 'timeout');
    assert.equal(salidaClassifyError('blocked_mixed_content'), 'mixed_content');
    assert.equal(salidaClassifyError('AERO_BLOCKED_MIXED_CONTENT'), 'mixed_content');
    assert.equal(salidaClassifyError('ticket_expired'), 'expired_ticket');
    assert.equal(salidaClassifyError('SALIDA_TICKET_REFUSED'), 'generic');
    assert.equal(salidaClassifyError('AERO_BRIDGE_IN_FLIGHT', 'ticket in flight'), 'generic');
    assert.equal(salidaClassifyError('bridge_unreadable'), 'unreadable');
    assert.equal(salidaClassifyError('AERO_BRIDGE_UNREADABLE'), 'unreadable');
    assert.equal(salidaClassifyError('other_error'), 'generic');
  });

  it('returns actionable sentences via i18n lookup', () => {
    const mockT = (key: string, options?: Record<string, unknown>) => `key:${key}${options?.detail ? `:${String(options.detail)}` : ''}`;
    assert.equal(salidaActionableErrorMessage('wifi_required', null, mockT), 'key:aeroFeedback.bridge.unreachable');
    assert.equal(salidaActionableErrorMessage('timeout', null, mockT), 'key:aeroFeedback.bridge.timeout');
    assert.equal(salidaActionableErrorMessage('blocked_mixed_content', null, mockT), 'key:aeroFeedback.bridge.mixedContent');
    assert.equal(salidaActionableErrorMessage('ticket_expired', null, mockT), 'key:aeroFeedback.bridge.expiredTicket');
    assert.equal(salidaActionableErrorMessage('bridge_unreadable', null, mockT), 'key:aeroFeedback.bridge.unreadable');
    assert.match(salidaActionableErrorMessage('unknown', 'Erro desconhecido', mockT), /aeroFeedback\.bridge\.unknown/);
    assert.match(salidaActionableErrorMessage('unknown', 'Erro desconhecido', mockT), /Erro desconhecido/);
    assert.equal(salidaActionableErrorMessage('AERO_BRIDGE_IN_FLIGHT', 'ticket', mockT), 'key:aeroFeedback.ticket.inFlight');
  });
});

describe('the audit pair of one trip (S13)', () => {
  const ATTEMPT = { attemptId: 'attempt-saida-1', startedAt: 1_700_000_000_000 };
  const payloads = buildSalidaPayloads(
    [
      { code: '1357', quantity: 20 },
      { code: '1673', quantity: 5 },
    ],
    { date: '2026-11-13', username: 'wilkin', products: CATALOG },
  );
  const trip = { index: 1, total: 2 };

  function body(event: Parameters<typeof buildAeroAuditBody>[0], at = ATTEMPT.startedAt): AeroAuditBody {
    return buildAeroAuditBody(event, at);
  }

  it('names the same attempt on the requested and the result line', () => {
    const requested = body(
      salidaSyncRequestedEvent({ movementId: 12, itemIds: [1, 2], trip, attempt: ATTEMPT, destinationUrl: SALIDA_AUDIT_DESTINATION }),
    );
    const result = body(
      salidaSyncResultEvent({ attempt: ATTEMPT, outcome: 'ok', message: 'Saidas enviadas', trip: { index: 1, total: 1 } }),
      ATTEMPT.startedAt + 2400,
    );

    assert.equal(requested.event, 'salida_sync');
    assert.equal(result.event, 'salida_sync');
    assert.equal(requested.phase, 'requested');
    assert.equal(result.phase, 'result');
    assert.equal(requested.attemptId, ATTEMPT.attemptId);
    assert.equal(result.attemptId, ATTEMPT.attemptId);
    assert.equal(requested.client, 'web');
    assert.equal(result.client, 'web');
    assert.equal(requested.destinationUrl, SALIDA_AUDIT_DESTINATION);
    assert.equal(result.destinationUrl, SALIDA_AUDIT_DESTINATION);
    // The trip says which of the batches it is, because a launch of more than eight products is more than one.
    assert.match(requested.note ?? '', /trip 1\/2/);
    assert.match(requested.note ?? '', /batch 2/);
    assert.match(result.note ?? '', /trip 1\/1/);
    assert.equal(result.durationMs, 2400);
  });

  it('carries the declared intention, never ERP payloads', () => {
    const requested = body(
      salidaSyncRequestedEvent({ movementId: 12, itemIds: [1, 2], trip, attempt: ATTEMPT }),
    );
    assert.deepEqual(requested.payload, { action: 'saida', movementId: 12, itemIds: [1, 2] });
  });

  it('reports the ERP answer and the HTTP outcome of the result', () => {
    const ok = body(salidaSyncResultEvent({ attempt: ATTEMPT, outcome: 'ok', message: 'Saidas enviadas' }));
    assert.equal(ok.httpStatus, 200);
    assert.equal(ok.response, 'Saidas enviadas');
    assert.equal(ok.error, null);

    const refused = body(
      salidaSyncResultEvent({ attempt: ATTEMPT, outcome: 'error', message: 'Produto inexistente' }),
    );
    assert.equal(refused.httpStatus, null);
    assert.match(refused.error ?? '', /^AERO_/);
    assert.match(refused.error ?? '', /Produto inexistente/);
  });

  it('names a refused ticket before anything left the page', () => {
    const refused = body(
      salidaSyncRequestedEvent({
        movementId: 12,
        itemIds: [1, 2],
        trip: { index: 1, total: 3 },
        error: SALIDA_TICKET_REFUSED,
        note: 'batch 2 not sent',
      }),
    );
    assert.equal(refused.event, 'salida_sync');
    assert.equal(refused.phase, 'requested');
    assert.equal(refused.error, SALIDA_TICKET_REFUSED);
    assert.equal(refused.httpStatus, undefined);
    assert.match(refused.note ?? '', /not sent/);
  });

  it('trims the ERP sentence to the column the server enforces', () => {
    const long = 'X'.repeat(AERO_RESPONSE_MAX + 500);
    const result = body(salidaSyncResultEvent({ attempt: ATTEMPT, outcome: 'ok', message: long }));
    assert.ok((result.response ?? '').length <= AERO_RESPONSE_MAX);
  });

  it('writes the read pair of Conferir no ERP', () => {
    const requested = body(
      salidaReadRequestedEvent({
        date: '2026-11-13',
        payload: { date: '2026-11-13', entrySaida: 'S' },
        attempt: ATTEMPT,
      }),
    );
    const result = body(salidaReadResultEvent({ date: '2026-11-13', attempt: ATTEMPT, seats: 3, stored: 3 }));

    assert.equal(requested.event, 'read_history');
    assert.equal(requested.phase, 'requested');
    assert.equal(result.event, 'read_history');
    assert.equal(result.phase, 'result');
    assert.equal(requested.attemptId, ATTEMPT.attemptId);
    assert.equal(result.attemptId, ATTEMPT.attemptId);
    assert.equal(result.httpStatus, 200);
    assert.match(requested.note ?? '', /date=2026-11-13/);
    assert.match(result.note ?? '', /seats=3/);
    assert.match(result.note ?? '', /stored=3/);
  });

  it('reports a refused read with its code and no invented status', () => {
    const result = body(
      salidaReadResultEvent({ date: '2026-11-13', attempt: ATTEMPT, seats: null, error: 'movements_unreadable' }),
    );
    assert.equal(result.httpStatus, null);
    assert.match(result.error ?? '', /^AERO_MOVEMENTS_UNREADABLE/);
    assert.match(result.note ?? '', /refused/);
  });

  it('never writes a credential or an Authorization value', () => {
    const bodies = [
      body(salidaSyncRequestedEvent({ movementId: 12, itemIds: [1, 2], trip, attempt: ATTEMPT })),
      body(salidaSyncResultEvent({ attempt: ATTEMPT, outcome: 'ok', message: 'OK' })),
      body(salidaReadRequestedEvent({ date: '2026-11-13', payload: { date: '2026-11-13' }, attempt: ATTEMPT })),
      body(salidaReadResultEvent({ date: '2026-11-13', attempt: ATTEMPT, seats: 2, stored: 2 })),
    ];

    const forbiddenKey = /authorization|password|senha|credential|token|secret/i;
    const forbiddenText = /authorization|password|senha|basic\s/i;

    function walk(value: unknown, path: string): void {
      if (Array.isArray(value)) {
        for (const entry of value) walk(entry, path);
        return;
      }
      if (typeof value === 'object' && value !== null) {
        for (const [key, inner] of Object.entries(value)) {
          assert.equal(forbiddenKey.test(key), false, `credential-like key at ${path}.${key}`);
          walk(inner, `${path}.${key}`);
        }
        return;
      }
      if (typeof value === 'string') {
        assert.equal(forbiddenText.test(value), false, `credential-like text at ${path}`);
      }
    }

    for (const auditBody of bodies) walk(auditBody, 'body');
  });

  it('keeps a saida attempt in storage, apart from the entry trips', () => {
    const storage = memoryStorage();
    saveAeroPendingAttempt(
      { action: 'saida', attemptId: 'attempt-saida-9', startedAt: 5, date: '2026-11-13' },
      storage,
    );

    assert.deepEqual(loadAeroPendingAttempt('saida', storage), {
      action: 'saida',
      attemptId: 'attempt-saida-9',
      startedAt: 5,
      date: '2026-11-13',
    });
    // The launch page must not borrow the identifier of an entry that is still in flight, nor the reverse.
    assert.equal(loadAeroPendingAttempt('entrada', storage), null);
    assert.equal(loadAeroPendingAttempt('movimentos', storage), null);
  });
});

/**
 * El veredicto que el servidor se niega a guardar (A1).
 *
 * `POST /salida/:id/erp-result` contesta `409 SALIDA_OUTSIDE_TODAY` cuando el movimiento no es del día de planta.
 * La pantalla tiene que poder decir la frase, así que el módulo devuelve el rechazo en vez de tragárselo -- y la
 * auditoría conserva el código: mostrar el rechazo no puede costar el rastro que sobrevive a la pantalla.
 */
describe('the ERP verdict the server refuses to store (A1)', () => {
  const ATTEMPT = { attemptId: 'attempt-outside', startedAt: 1_700_000_000_000 };

  interface StubCall {
    url: string;
    body: Record<string, unknown> | null;
  }

  /** Un `fetch` que contesta por URL, para que el veredicto y su línea de auditoría tengan cada uno su respuesta. */
  function stubFetch(answer: (url: string) => Response | Error): { calls: StubCall[]; restore: () => void } {
    const calls: StubCall[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      let body: Record<string, unknown> | null = null;
      if (typeof init?.body === 'string') {
        try {
          body = JSON.parse(init.body) as Record<string, unknown>;
        } catch {
          body = null;
        }
      }
      calls.push({ url, body });
      const next = answer(url);
      if (next instanceof Error) throw next;
      return next;
    }) as typeof fetch;
    return { calls, restore: () => void (globalThis.fetch = original) };
  }

  /** El cliente lee el idioma de `localStorage` en cada request; en node hay que poner uno. */
  function stubLocalStorage(): () => void {
    const original = (globalThis as { localStorage?: Storage }).localStorage;
    const store = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
      clear: () => store.clear(),
      key: (index: number) => [...store.keys()][index] ?? null,
      get length() {
        return store.size;
      },
    };
    return () => void ((globalThis as { localStorage?: unknown }).localStorage = original);
  }

  function jsonResponse(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }

  /** La línea que el módulo escribió para `erp-result`, una vez que la promesa de la auditoría llegó a `fetch`. */
  async function auditLineOf(stub: { calls: StubCall[] }): Promise<StubCall> {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const line = stub.calls.find((call) => call.url === '/api/integration/aero/log');
    assert.ok(line, 'the refusal must leave an audit line');
    return line;
  }

  it('recognises the plant-day refusal and nothing else', () => {
    assert.equal(salidaErpResultRefusal({ status: 409, code: SALIDA_OUTSIDE_TODAY }), 'outside_today');
    // Otro `409`, un `5xx` y una caída de red no son la negativa por fecha.
    assert.equal(salidaErpResultRefusal({ status: 409, code: 'SALIDA_ERP_CONFIRMED' }), null);
    assert.equal(salidaErpResultRefusal({ status: 500, code: SALIDA_OUTSIDE_TODAY }), null);
    assert.equal(salidaErpResultRefusal(new TypeError('Failed to fetch')), null);
    assert.equal(salidaErpResultRefusal(null), null);
  });

  it('answers the plant-day refusal to the screen and keeps its code in the audit trail', async () => {
    const restoreStorage = stubLocalStorage();
    const stub = stubFetch((url) =>
      url === '/api/salida/12/erp-result'
        ? jsonResponse(409, {
            error: 'Movimento de outro dia: o resultado do ERP só pode ser registrado hoje.',
            code: SALIDA_OUTSIDE_TODAY,
          })
        : jsonResponse(200, { ok: true }),
    );
    try {
      const recorded = await recordSalidaErpResult(12, { status: 'sent', message: 'Saida enviada', attemptId: ATTEMPT.attemptId }, ATTEMPT);

      assert.equal(recorded.movement, null);
      assert.equal(recorded.refusal, 'outside_today');

      const line = await auditLineOf(stub);
      assert.equal(line.body?.event, 'salida_sync');
      assert.equal(line.body?.phase, 'result');
      assert.equal(line.body?.attemptId, ATTEMPT.attemptId);
      assert.match(String(line.body?.error), /SALIDA_OUTSIDE_TODAY/);
    } finally {
      stub.restore();
      restoreStorage();
    }
  });

  it('names a network record failure without confusing it with the plant-day refusal', async () => {
    const restoreStorage = stubLocalStorage();
    const stub = stubFetch((url) =>
      url === '/api/salida/12/erp-result' ? new TypeError('Failed to fetch') : jsonResponse(200, { ok: true }),
    );
    try {
      const recorded = await recordSalidaErpResult(12, { status: 'failed', attemptId: ATTEMPT.attemptId }, ATTEMPT);

      assert.equal(recorded.movement, null);
      assert.equal(recorded.refusal, 'record_failed');

      const line = await auditLineOf(stub);
      assert.match(String(line.body?.error), /AERO_ERP_RESULT_RECORD_FAILED/);
    } finally {
      stub.restore();
      restoreStorage();
    }
  });

  it('still answers the stored movement when the server accepts the verdict', async () => {
    const restoreStorage = stubLocalStorage();
    const stored = movement({ id: 12 });
    const stub = stubFetch(() => jsonResponse(200, { movement: stored }));
    try {
      const recorded = await recordSalidaErpResult(12, { status: 'sent', attemptId: ATTEMPT.attemptId }, ATTEMPT);

      assert.deepEqual(recorded, { movement: stored, refusal: null });
      assert.equal(stub.calls.length, 1, 'an accepted verdict is one request and no audit line of its own');
    } finally {
      stub.restore();
      restoreStorage();
    }
  });
});

describe('salida i18n parity', () => {
  type Dictionary = { [key: string]: string | Dictionary };

  function read(locale: string): Dictionary {
    const url = new URL(`../i18n/locales/${locale}.json`, import.meta.url);
    return JSON.parse(readFileSync(url, 'utf8')) as Dictionary;
  }

  function flatten(node: Dictionary, prefix = ''): Map<string, string> {
    const flat = new Map<string, string>();
    for (const [key, value] of Object.entries(node)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (typeof value === 'string') flat.set(path, value);
      else for (const [inner, text] of flatten(value, path)) flat.set(inner, text);
    }
    return flat;
  }

  const pt = flatten(read('pt-BR'));
  const es = flatten(read('es'));

  it('labels the reconciliation states in both languages', () => {
    for (const key of ['salida.erpOk', 'salida.erpPending', 'salida.erpPartial']) {
      assert.ok((pt.get(key) ?? '').trim().length > 0, `pt-BR is missing ${key}`);
      assert.ok((es.get(key) ?? '').trim().length > 0, `es is missing ${key}`);
    }
  });

  it('names an unconfirmed transmission explicitly in both languages', () => {
    assert.equal(pt.get('salida.erpUnconfirmed'), 'Enviado, sem confirmação');
    assert.equal(es.get('salida.erpUnconfirmed'), 'Enviado, sin confirmación');
  });

  it('has the same salida keys on both sides', () => {
    const ptKeys = [...pt.keys()].filter((key) => key.startsWith('salida.'));
    const esKeys = [...es.keys()].filter((key) => key.startsWith('salida.'));
    assert.ok(ptKeys.length >= 30, `expected a full salida namespace, got ${ptKeys.length} keys`);
    assert.deepEqual(ptKeys.filter((key) => !es.has(key)), []);
    assert.deepEqual(esKeys.filter((key) => !pt.has(key)), []);
  });

  it('keeps the two navigation entries and their help entries in both languages', () => {
    for (const key of ['nav.salida', 'nav.salidaHistory', 'moduleHelp.salida.title', 'moduleHelp.salidaHistory.title']) {
      assert.ok((pt.get(key) ?? '').trim().length > 0, `pt-BR is missing ${key}`);
      assert.ok((es.get(key) ?? '').trim().length > 0, `es is missing ${key}`);
    }
  });
  it('refuses a WhatsApp deep link longer than the network accepts and falls back to copying', async () => {
    // A day of many movements makes a long message, and a deep link that long comes back as a 414 page the
    // operator cannot act on. The share answers `copied` and the text is on the clipboard instead.
    const windowLike = globalThis as unknown as { window?: { open?: (url: string) => unknown } };
    const originalWindow = windowLike.window;
    const opened: string[] = [];
    const written: string[] = [];
    windowLike.window = { open: (url: string) => { opened.push(url); return {}; } };
    // `navigator` is a getter on the global object: it is replaced by descriptor, and restored the same way.
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { clipboard: { writeText: async (value: string) => { written.push(value); } } },
    });

    try {
      const longText = 'x'.repeat(SALIDA_WHATSAPP_URL_MAX + 100);
      const outcome = await shareSalida({ text: longText });

      assert.equal(outcome, 'copied');
      assert.deepEqual(opened, [], 'a link that long must not be opened');
      assert.deepEqual(written, [longText]);
    } finally {
      windowLike.window = originalWindow;
      if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
      else delete (globalThis as { navigator?: unknown }).navigator;
    }
  });

});

describe('asientos del día leído', () => {
  it('keeps the asked day and counts the seats dated elsewhere', () => {
    const movements = [
      { entryDate: '2026-12-11', entLan: 343071 },
      { entryDate: '2026-12-10', entLan: 342755 },
      { entryDate: '2026-12-11', entLan: 343000 },
    ];

    const split = salidaSeatsOfDay(movements, '2026-12-11');

    assert.deepEqual(split.seats.map((seat) => seat.entLan), [343071, 343000]);
    assert.equal(split.dropped, 1);
  });

  it('answers an empty day without inventing seats', () => {
    assert.deepEqual(salidaSeatsOfDay([], '2026-12-11'), { seats: [], dropped: 0 });
    assert.deepEqual(salidaSeatsOfDay([{ entryDate: '2026-12-10' }], '2026-12-11'), { seats: [], dropped: 1 });
  });
});


describe('Fase 3 multi-trip progress and verify-first recovery', () => {
  const items = Array.from({ length: 19 }, (_, index) => ({
    id: index + 1,
    product_code: '1900',
    product_name: `P${index + 1}`,
    block: 'bobinas' as const,
    quantity: 1,
    position: index,
  }));
  const movement19 = (matched: number[]): SalidaMovement => ({
    id: 12,
    movement_date: '2026-12-15',
    user_id: 1,
    username: 'wilkin',
    created_at: '2026-12-15T11:00:00.000Z',
    items,
    photos: [],
    total_units: 19,
    reconciliation: {
      status: matched.length === 19 ? 'reconciled' : matched.length > 0 ? 'partial' : 'pending',
      ent_lans: [],
      matched_item_ids: matched,
    },
    erp: { status: 'partial', message: null, sentAt: '2026-12-15T11:01:00.000Z' },
  });
  const outboxAfterFirstTrip = () => ({
    movementId: 12,
    date: '2026-12-15',
    trips: buildSalidaTrips(items.slice(8)),
    startedAt: '2026-12-15T11:00:00.000Z',
    retryState: 'ready' as const,
    attemptId: 'attempt-1',
    claimedItemIds: items.slice(0, 8).map((item) => item.id),
    totalTrips: 3,
    completedTrips: 1,
  });

  it('cuts >8 into disjoint trips of at most 8 and reports truthful progress', () => {
    const trips = buildSalidaTrips(items);
    assert.deepEqual(trips.map((trip) => trip.itemIds.length), [8, 8, 3]);
    assert.equal(new Set(trips.flatMap((trip) => trip.itemIds)).size, 19);
    const progress = salidaTripProgress(outboxAfterFirstTrip());
    assert.deepEqual(progress, {
      completedTrips: 1,
      totalTrips: 3,
      currentTrip: 2,
      remainingTrips: 2,
      confirmedItems: 8,
      remainingItems: 11,
      totalItems: 19,
      state: 'ready',
    });
  });

  it('persists total/completed trip counters across a reload', () => {
    const storage = memoryStorage();
    writeSalidaOutbox(outboxAfterFirstTrip(), storage);
    const stored = readSalidaOutbox(storage, 12);
    assert.equal(stored?.totalTrips, 3);
    assert.equal(stored?.completedTrips, 1);
  });

  it('an uncertain trip is never owed for blind resend, even overdue', () => {
    const uncertain = {
      ...outboxAfterFirstTrip(),
      retryState: undefined,
      currentTripPayloads: 8,
      startedAt: '2026-12-15T08:00:00.000Z',
    };
    assert.equal(salidaOutboxNeedsVerify(uncertain, movement19([])), true);
    assert.equal(salidaOutboxIsOwed(uncertain, [movement19([])]), false);
    const review = { ...outboxAfterFirstTrip(), retryState: 'review' as const };
    assert.equal(salidaOutboxIsOwed(review, [movement19([])]), false);
    assert.equal(salidaOutboxIsOwed(outboxAfterFirstTrip(), [movement19([])]), true);
  });

  it('verify settlement: missing head becomes ready, confirmed head is dropped, partial stays review', () => {
    const review = { ...outboxAfterFirstTrip(), retryState: 'review' as const };
    const missing = settleSalidaOutboxAfterVerify(review, movement19(items.slice(0, 8).map((i) => i.id)));
    assert.equal(missing.action, 'ready');
    if (missing.action === 'ready') {
      assert.equal(missing.outbox.trips[0]?.itemIds[0], 9);
      assert.equal(missing.outbox.currentTripPayloads, undefined);
    }

    const headConfirmed = settleSalidaOutboxAfterVerify(
      review,
      movement19(items.slice(0, 16).map((i) => i.id)),
    );
    assert.equal(headConfirmed.action, 'ready');
    if (headConfirmed.action === 'ready') {
      assert.deepEqual(headConfirmed.outbox.trips.map((trip) => trip.itemIds), [[17, 18, 19]]);
      assert.equal(headConfirmed.outbox.completedTrips, 2);
      assert.equal(headConfirmed.outbox.claimedItemIds?.length, 16);
    }

    const partial = settleSalidaOutboxAfterVerify(
      review,
      movement19([...items.slice(0, 8).map((i) => i.id), 9]),
    );
    assert.equal(partial.action, 'review');

    assert.equal(
      settleSalidaOutboxAfterVerify(review, movement19(items.map((i) => i.id))).action,
      'clear',
    );
  });
});
