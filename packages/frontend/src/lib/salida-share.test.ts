import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { salidaDaySummaryText, salidaPhotoFiles, shareSalida } from './salida.js';
import type { SalidaMovement } from './salida.js';

/**
 * The day's share is the one action the operator could not find on the phone.
 *
 * These cases pin the three things that make it useful: a day summary that names what left (and not only a total),
 * the photos travelling as files when the browser can carry them, and a fallback that opens WhatsApp instead of
 * silently copying into a clipboard nobody sees.
 */
function movement(overrides: Partial<SalidaMovement> & { id: number }): SalidaMovement {
  return {
    movement_date: '2026-11-14',
    user_id: 1,
    username: 'wilkin',
    display_name: 'Wilkin',
    created_at: '2026-11-14T11:00:00.000Z',
    items: [
      {
        id: overrides.id * 10,
        product_code: '1474',
        product_name: 'EMBALAG. NHOQUE 1kg',
        block: 'embalagens',
        quantity: 20,
        position: 0,
      },
    ],
    photos: [],
    total_units: 20,
    reconciliation: { status: 'pending', ent_lans: [], matched_item_ids: [] },
    ...overrides,
  };
}

const labels = {
  title: 'Salidas del día',
  movements: 'Movimientos',
  total: 'Total',
  operator: 'Operador',
  blocks: { embalagens: 'Embalajes', bobinas: 'Bobinas', 'materia-prima': 'Materia Prima' },
  status: { reconciled: 'ERP OK', partial: 'Parcial', pending: 'Pendente' },
} as const;

describe('salidaDaySummaryText', () => {
  it('names the day, how many movements it holds and products without codes or total', () => {
    const text = salidaDaySummaryText(
      [movement({ id: 1 }), movement({ id: 2, total_units: 5, items: [{
        id: 20,
        product_code: '1900',
        product_name: 'BOBINA ROLO',
        block: 'bobinas',
        quantity: 5,
        position: 0,
      }] })],
      { date: '2026-11-14', labels },
    );

    assert.match(text, /🚛 \*Salidas del día/);
    assert.match(text, /14\/11\/2026/);
    assert.match(text, /Movimientos: 2/);
    // The products keep their Portuguese names; only the labels come from the dictionary.
    assert.match(text, /EMBALAG\. NHOQUE 1kg/);
    assert.match(text, /BOBINA ROLO/);
    assert.match(text, /📦 Embalajes/);
    assert.match(text, /🧵 Bobinas/);
    assert.doesNotMatch(text, /Total:/);
    assert.doesNotMatch(text, /\b1474\b/);
    assert.doesNotMatch(text, /\b1900\b/);
  });

  it('carries the operator alone with emoji and no status line', () => {
    const text = salidaDaySummaryText(
      [
        movement({ id: 1, reconciliation: { status: 'reconciled', ent_lans: [4242], matched_item_ids: [10] } }),
        movement({ id: 2, reconciliation: { status: 'partial', ent_lans: [5151], matched_item_ids: [] } }),
      ],
      { date: '2026-11-14', labels },
    );

    assert.match(text, /👤 WILKIN:/);
    assert.doesNotMatch(text, /ERP OK/);
    assert.doesNotMatch(text, /Parcial/);
    assert.doesNotMatch(text, /4242/);
    assert.doesNotMatch(text, /Operador:/);
  });

  it('answers an empty day with movements count 0 and no total line', () => {
    const text = salidaDaySummaryText([], { date: '2026-11-14', labels });
    assert.match(text, /Movimientos: 0/);
    assert.doesNotMatch(text, /Total:/);
  });

  it('uses operator display name and avoids duplicate products with leading zeros from ERP', () => {
    const text = salidaDaySummaryText(
      [movement({ id: 1, items: [{
        id: 10,
        product_code: '1474',
        product_name: 'EMBALAG. NHOQUE 1kg',
        block: 'embalagens',
        quantity: 20,
        position: 0,
      }] })],
      {
        date: '2026-11-14',
        labels,
        erpOperators: [
          {
            username: 'wilkin',
            name: 'Wilkin Barban',
            products: [
              // 001474 with leading zeros should match 1474 and not duplicate
              { code: '001474', name: 'EMBALAG. NHOQUE 1kg', block: 'embalagens', units: 20 },
              // new product from ERP
              { code: '001900', name: 'BOBINA ROLO', block: 'bobinas', units: 5 },
            ],
          },
          {
            username: 'joaoh',
            name: 'João Henrique',
            erpOnly: true,
            products: [
              { code: '002500', name: 'GORDURA', block: 'materia-prima', units: 10 },
            ],
          },
        ],
      },
    );

    // Operator display names with spaces/accents instead of JOAOH:
    assert.match(text, /👤 Wilkin Barban:/);
    assert.match(text, /👤 João Henrique:/);
    assert.doesNotMatch(text, /👤 JOAOH:/);
    // Product 1474 is only listed once despite ERP having 001474
    const nhoqueMatches = text.match(/EMBALAG\. NHOQUE 1kg/g);
    assert.equal(nhoqueMatches?.length, 1);
    // ERP extra product and ERP-only operator are included
    assert.match(text, /BOBINA ROLO: 5 un/);
    assert.match(text, /GORDURA: 10 un/);
    // Count reflects local movements plus ERP-only operator
    assert.match(text, /Movimientos: 2/);
  });
});

describe('salidaPhotoFiles', () => {
  it('turns the record photos into files the share sheet can carry', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      assert.equal(url, 'https://example.test/api/salida/photos/public/abc');
      return { ok: true, blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }) };
    }) as typeof fetch;
    try {
      const { files } = await salidaPhotoFiles([
        { id: 7, mime_type: 'image/jpeg', publicUrl: 'https://example.test/api/salida/photos/public/abc' },
      ]);
      assert.equal(files.length, 1);
      assert.equal(files[0]!.name, 'salida-7.jpg');
      assert.equal(files[0]!.type, 'image/jpeg');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('counts the photos that could not be fetched instead of hiding them', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    try {
      const read = await salidaPhotoFiles([
        { id: 1, mime_type: 'image/jpeg', publicUrl: 'https://example.test/a.jpg' },
        { id: 2, mime_type: 'image/jpeg', url: '/b.jpg' },
      ]);
      assert.deepEqual(read.files, []);
      assert.equal(read.failed, 2, 'las dos fotos no llegaron y el mensaje no puede salir sin ellas');
    } finally {
      globalThis.fetch = original;
    }
  });

});

describe('shareSalida fallbacks', () => {
  function withBrowser(options: { share?: unknown; clipboard?: unknown; open?: unknown }, fn: () => Promise<void>) {
    return async () => {
      const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: options.share === undefined && options.clipboard === undefined
          ? {}
          : { share: options.share, clipboard: options.clipboard },
      });
      Object.defineProperty(globalThis, 'window', { configurable: true, value: { open: options.open } });
      try {
        await fn();
      } finally {
        if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
        else Reflect.deleteProperty(globalThis, 'navigator');
        if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
        else Reflect.deleteProperty(globalThis, 'window');
      }
    };
  }

  it('opens WhatsApp when the browser has no share sheet', withBrowser(
    { open: () => ({}) },
    async () => {
      const opened: string[] = [];
      Object.defineProperty(globalThis.window, 'open', {
        configurable: true,
        value: (url: string) => {
          opened.push(url);
          return {};
        },
      });

      const outcome = await shareSalida({ text: 'Hola planta' });

      assert.equal(outcome, 'shared');
      assert.equal(opened.length, 1);
      assert.match(opened[0]!, /^https:\/\/api\.whatsapp\.com\/send\?text=/);
      assert.match(opened[0]!, /Hola%20planta/);
    },
  ));

  it('copies the text when the WhatsApp popup is blocked', withBrowser(
    { open: () => null, clipboard: { writeText: async () => {} } },
    async () => {
      const outcome = await shareSalida({ text: 'Hola planta' });
      assert.equal(outcome, 'copied');
    },
  ));

  it('does not jump to WhatsApp when a photo of the message could not be read', withBrowser(
    { open: () => ({}) },
    async () => {
      const opened: string[] = [];
      Object.defineProperty(globalThis.window, 'open', {
        configurable: true,
        value: (url: string) => {
          opened.push(url);
          return {};
        },
      });

      const outcome = await shareSalida({ text: 'Hola planta', failedPhotos: 1 });

      assert.equal(outcome, 'photos-failed', 'la evidencia no llegó: no se comparte');
      assert.equal(opened.length, 0, 'y no se abre WhatsApp');
    },
  ));

  it('refuses to send the summary when the platform cannot carry the photos it expects', withBrowser(
    { open: () => ({}), clipboard: { writeText: async () => {} } },
    async () => {
      const opened: string[] = [];
      const copied: string[] = [];
      Object.defineProperty(globalThis.window, 'open', {
        configurable: true,
        value: (url: string) => {
          opened.push(url);
          return {};
        },
      });
      Object.defineProperty(globalThis.navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text: string) => void copied.push(text) },
      });
      const file = new File([new Uint8Array([1])], 'salida-1.jpg', { type: 'image/jpeg' });
      Object.defineProperty(globalThis.navigator, 'share', { configurable: true, value: undefined });
      Object.defineProperty(globalThis.navigator, 'canShare', { configurable: true, value: undefined });

      const outcome = await shareSalida({ text: 'Hola', photos: [file] });

      assert.equal(outcome, 'files-unsupported', 'sin soporte para adjuntos se distingue de una foto caída');
      assert.equal(opened.length, 0, 'sin adjuntos no se abre WhatsApp');
      assert.deepEqual(copied, [], 'y no se copia un mensaje incompleto sin acción explícita');
    },
  ));

  it('treats a share sheet failure after files as uncertain instead of silently sending text only', withBrowser(
    { open: () => ({}), clipboard: { writeText: async () => {} } },
    async () => {
      const opened: string[] = [];
      const copied: string[] = [];
      Object.defineProperty(globalThis.window, 'open', {
        configurable: true,
        value: (url: string) => {
          opened.push(url);
          return {};
        },
      });
      Object.defineProperty(globalThis.navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text: string) => void copied.push(text) },
      });
      Object.defineProperty(globalThis.navigator, 'share', {
        configurable: true,
        value: async () => {
          throw new Error('sheet failed after files');
        },
      });
      Object.defineProperty(globalThis.navigator, 'canShare', { configurable: true, value: () => true });
      const file = new File([new Uint8Array([1])], 'salida-1.jpg', { type: 'image/jpeg' });

      const outcome = await shareSalida({ text: 'Hola', photos: [file] });

      assert.equal(outcome, 'uncertain');
      assert.equal(opened.length, 0, 'no se abre una segunda vía con el texto solo');
      assert.deepEqual(copied, [], 'tampoco se copia sin que el operario lo pida');
    },
  ));

  it('prefers the share sheet with the files when the platform can carry them', withBrowser(
    { share: async (data: ShareData) => { assert.equal(data.files?.length, 1); assert.equal(data.text, 'Hola'); } },
    async () => {
      const file = new File([new Uint8Array([1])], 'salida-1.jpg', { type: 'image/jpeg' });
      Object.defineProperty(globalThis.navigator, 'canShare', { configurable: true, value: () => true });
      const outcome = await shareSalida({ text: 'Hola', photos: [file] });
      assert.equal(outcome, 'shared');
    },
  ));
});
