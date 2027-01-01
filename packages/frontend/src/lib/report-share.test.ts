import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { shareReportMessage } from './report-share';

/**
 * El relatório con evidencia: si una foto esperada no llegó, no se comparte nada.
 *
 * El botón del Relatório tenía la misma puerta que la baja: sin soporte para adjuntos, o con una foto que no se
 * pudo leer, abría la hoja con el texto solo y el operario creía haber mandado las fotos. Acá se fija que la
 * decisión pasa antes de cualquier apertura -- hoja, portapapeles o enlace de WhatsApp -- y que un relatório que
 * de verdad no tiene fotos sigue saliendo por donde siempre.
 */
describe('shareReportMessage', () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  afterEach(() => {
    if (originalNavigator) {
      Object.defineProperty(globalThis, 'navigator', originalNavigator);
    } else {
      delete (globalThis as { navigator?: unknown }).navigator;
    }
  });

  function installNavigator(value: unknown): void {
    Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
  }

  it('a photo that never arrived opens nothing: no sheet, no clipboard, no whatsapp', async () => {
    let shared = 0;
    let copied = 0;
    let opened = 0;
    installNavigator({
      share: async () => {
        shared += 1;
      },
      canShare: () => true,
      clipboard: {
        writeText: async () => {
          copied += 1;
        },
      },
    });

    const outcome = await shareReportMessage({
      text: 'Relatório da produção',
      photos: [],
      failedPhotos: 2,
      open: () => {
        opened += 1;
      },
    });

    assert.equal(outcome, 'photos-failed');
    assert.equal(shared, 0, 'no se abre la hoja con el texto solo');
    assert.equal(copied, 0, 'no se copia el mensaje incompleto');
    assert.equal(opened, 0, 'no se abre el enlace de WhatsApp');
  });

  it('a device that cannot carry the photos opens nothing and says so explicitly', async () => {
    let shared = 0;
    let copied = 0;
    let opened = 0;
    installNavigator({
      share: async () => {
        shared += 1;
      },
      canShare: () => false,
      clipboard: {
        writeText: async () => {
          copied += 1;
        },
      },
    });
    const file = new File([new Uint8Array([1])], 'relatorio-1.jpg', { type: 'image/jpeg' });

    const outcome = await shareReportMessage({
      text: 'Relatório da produção',
      photos: [file],
      open: () => {
        opened += 1;
      },
    });

    assert.equal(outcome, 'files-unsupported');
    assert.equal(shared, 0, 'no se abre la hoja con el texto solo');
    assert.equal(copied, 0, 'no se copia sin una acción explícita');
    assert.equal(opened, 0, 'no se abre el enlace de WhatsApp');
  });

  it('a report with no photos keeps its usual way out', async () => {
    let sharedWith: { text?: string; files?: readonly unknown[] } | undefined;
    let opened = 0;
    installNavigator({
      share: async (data: { text?: string; files?: readonly unknown[] }) => {
        sharedWith = data;
      },
      canShare: () => true,
    });

    const outcome = await shareReportMessage({
      text: 'Relatório da produção',
      open: () => {
        opened += 1;
      },
    });

    assert.equal(outcome, 'shared');
    assert.equal(sharedWith?.text, 'Relatório da produção');
    assert.equal(sharedWith?.files, undefined, 'sin fotos la hoja recibe sólo el texto');
    assert.equal(opened, 0);
  });
});
