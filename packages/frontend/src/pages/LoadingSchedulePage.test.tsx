import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n/config';

/**
 * Reloading the day must not take the modal with it.
 *
 * A batch that half lands reloads the grid while the modal is still open, holding the rows the server
 * refused. The screen used to answer every reload with a spinner over the whole page, which unmounted the
 * modal and with it the only list of what was still owed: the operator saw the modal vanish and had to
 * remember, row by row, which drivers never entered.
 */
const get = vi.fn();
const post = vi.fn();

vi.mock('../api/client', () => ({
  api: {
    get: (...args: unknown[]) => get(...args),
    post: (...args: unknown[]) => post(...args),
    del: vi.fn(),
  },
  ApiClientError: class ApiClientError extends Error {},
}));

const fetchExport = vi.fn(async (date: string) => `RELATÓRIO ${date}`);

vi.mock('../lib/loading-share', async () => ({
  fetchLoadingExportText: (date: string) => fetchExport(date),
  exportLoadingPdf: vi.fn(),
  shareLoadingMessage: vi.fn(async () => 'copied'),
}));

const { LoadingSchedulePage } = await import('./LoadingSchedulePage');

function driver(id: number, name: string) {
  return { id, name, license_plate: null, phone: null, driver_type: 'fletero' as const };
}

let dayRequests = 0;
/** Cuántas lecturas del día llegaron a contestar: la puerta que se abre es la que se puede esperar. */
let dayReadsSettled = 0;
/** Si este test abre la puerta de la relectura del día, en vez de que conteste sola. */
let holdRereads = false;

/**
 * La relectura que dispara un lote se deja abierta hasta que el test la suelta.
 *
 * Antes era un `setTimeout` de 300 ms: la lectura contestaba sola, hubiera o no un test mirándola. Si el test
 * terminaba primero, su continuación corría sobre un árbol ya desmontado -- y era esa continuación la que aparecía
 * como error asíncrono después del teardown. Una puerta que el test cierra es la misma pausa con un final conocido.
 */
let heldReads: Array<() => void> = [];

function holdTheDayRead(): Promise<void> {
  return new Promise<void>((resolve) => {
    heldReads.push(resolve);
  });
}

/** Suelta lo que esté abierto: después de esto, ninguna lectura queda con una continuación por correr. */
function releaseHeldReads(): void {
  const pending = heldReads;
  heldReads = [];
  for (const release of pending) release();
}

beforeEach(() => {
  fetchExport.mockClear();
  dayRequests = 0;
  dayReadsSettled = 0;
  holdRereads = false;
  get.mockReset();
  post.mockReset();
  get.mockImplementation(async (url: string) => {
    if (url.startsWith('/loading/schedules')) {
      dayRequests += 1;
      // La primera lectura contesta en el acto; la relectura de un lote puede quedarse en el aire, que es el rato
      // en que un spinner sobre la página se habría llevado el modal.
      if (holdRereads && dayRequests > 1) await holdTheDayRead();
      dayReadsSettled += 1;
      return { schedules: [] };
    }
    if (url.startsWith('/loading/time-slots')) return { timeSlots: ['04:00'] };
    if (url.startsWith('/loading/vehicles')) return { vehicles: [] };
    if (url.startsWith('/loading/drivers')) return { drivers: [driver(1, 'Carlos'), driver(4, 'Silvana')] };
    return {};
  });
});

/**
 * Nada de lo que este archivo arranca puede sobrevivir al test que lo arrancó.
 *
 * Lo que sobraba era una relectura con su `setTimeout` vivo: su continuación corría sobre el árbol desmontado y, al
 * final del archivo, después del teardown, y eso es lo que ensuciaba la salida. Se suelta acá, con el DOM todavía en
 * pie, y un test que la deje abierta lo dice: la limpieza no esconde lo que el test debía haber cerrado.
 */
afterEach(async () => {
  const pending = heldReads;
  releaseHeldReads();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(pending, 'a mocked reread outlived its test').toHaveLength(0);
});

beforeAll(async () => {
  await i18n.changeLanguage('es');
});

describe('LoadingSchedulePage', () => {
  it('asks for the day the history sent, not for today', async () => {
    render(
      <MemoryRouter initialEntries={['/loading?share=1&date=2026-11-10&from=history']}>
        <LoadingSchedulePage />
      </MemoryRouter>,
    );

    // La grilla sigue leyendo el día en curso, pero la tarjeta habla del día que el historial pidió.
    await waitFor(() => expect(fetchExport).toHaveBeenCalledWith('2026-11-10'));
    await waitFor(() => expect(screen.getByTestId('loading-share-text').textContent).toBe('RELATÓRIO 2026-11-10'));
    expect(screen.getByTestId('loading-share-subtitle').textContent).toContain('10/11/2026');
    // Y la vista es de solo lectura, con su vuelta al historial.
    expect(screen.getByTestId('loading-share-back')).toBeInTheDocument();
    expect(screen.queryByTestId('loading-share-edit')).toBeNull();
    // El export no se pide para otro día; la lectura del lote sí, porque la puerta de fleteros cuenta ese día.
    expect(fetchExport).not.toHaveBeenCalledWith(expect.not.stringMatching('2026-11-10'));
    expect(fetchExport).toHaveBeenCalledTimes(1);
  });

  it('keeps the way to the fleteros next to the share card', async () => {
    // La puerta a los fleteros se perdió cuando la ShareCard reemplazó al diálogo: el botón de guardar abría la
    // tarjeta y no quedaba forma de mandar el día a cada conductor. Vuelve al lado del share general, y sólo
    // cuando ese día tiene un fletero con teléfono.
    get.mockImplementation(async (url: string) => {
      if (url.startsWith('/loading/schedules')) return { schedules: [{ driver_id: 1 }] };
      if (url.startsWith('/loading/time-slots')) return { timeSlots: ['04:00'] };
      if (url.startsWith('/loading/vehicles')) return { vehicles: [] };
      if (url.startsWith('/loading/drivers')) {
        return {
          drivers: [
            { id: 1, name: 'Carlos', phone: '+55 11 98888-7777', driver_type: 'fletero' },
            { id: 4, name: 'Silvana', phone: null, driver_type: 'fletero' },
          ],
        };
      }
      return {};
    });

    render(
      <MemoryRouter initialEntries={['/loading?share=1&date=2026-11-10&from=history']}>
        <LoadingSchedulePage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByTestId('loading-share-text')).toBeInTheDocument());
    const door = screen.getByTestId('loading-share-fleteros');
    expect(door).toBeInTheDocument();

    fireEvent.click(door);
    // El diálogo se abre con el texto del día; la lista de fleteros aparece sólo si el lote trae alguno con
    // teléfono, y eso lo cubre el test del propio diálogo.
    await waitFor(() => expect(screen.getByTestId('loading-export-modal')).toBeInTheDocument());
    expect(screen.getByTestId('loading-export-close')).toBeInTheDocument();
  });

  it('does not offer the fletero door when the day has nobody to reach', async () => {
    get.mockImplementation(async (url: string) => {
      if (url.startsWith('/loading/schedules')) return { schedules: [{ driver_id: 1 }] };
      if (url.startsWith('/loading/time-slots')) return { timeSlots: ['04:00'] };
      if (url.startsWith('/loading/vehicles')) return { vehicles: [] };
      if (url.startsWith('/loading/drivers')) {
        return { drivers: [{ id: 1, name: 'Carlos', phone: '   ', driver_type: 'fletero' }] };
      }
      return {};
    });

    render(
      <MemoryRouter initialEntries={['/loading?share=1&date=2026-11-10&from=history']}>
        <LoadingSchedulePage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByTestId('loading-share-text')).toBeInTheDocument());
    // Nadie con teléfono: no hay a quién escribirle, así que la puerta no se dibuja.
    await waitFor(() => expect(screen.queryByTestId('loading-share-fleteros')).toBeNull());
  });

  it('shows Editar in fromHistory when the date is today and user can edit', async () => {
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    render(
      <MemoryRouter initialEntries={[`/loading?share=1&date=${today}&from=history&canEdit=1`]}>
        <LoadingSchedulePage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByTestId('loading-share-text')).toBeInTheDocument());
    expect(screen.getByTestId('loading-share-back')).toBeInTheDocument();
    expect(screen.getByTestId('loading-share-edit')).toBeInTheDocument();
  });

  it('hides Editar in fromHistory on today for a worker who cannot edit', async () => {
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    render(
      <MemoryRouter initialEntries={[`/loading?share=1&date=${today}&from=history`]}>
        <LoadingSchedulePage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByTestId('loading-share-text')).toBeInTheDocument());
    expect(screen.getByTestId('loading-share-back')).toBeInTheDocument();
    expect(screen.queryByTestId('loading-share-edit')).toBeNull();
  });

  it('keeps today for the share card the grid opens by itself', async () => {
    render(
      <MemoryRouter initialEntries={['/loading?share=1&date=2026-11-10']}>
        <LoadingSchedulePage />
      </MemoryRouter>,
    );

    // Sin `from=history` la tarjeta es la del módulo: su día es hoy, como siempre.
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    await waitFor(() => expect(fetchExport).toHaveBeenCalledWith(today));
    expect(screen.queryByTestId('loading-share-back')).toBeNull();
  });

  it('keeps the open modal, and the rows it still owes, through the reload of a half-sent batch', async () => {
    holdRereads = true;
    post.mockImplementation(async (_url: string, body: { driver_id: number }) => {
      if (body.driver_id === 4) throw Object.assign(new Error('Veículo já agendado nesta data.'), { status: 409 });
      return { schedule: { id: 90 } };
    });
    render(
      <MemoryRouter>
        <LoadingSchedulePage />
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByTestId('schedule-grid')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('add-fletero-04-00'));
    // La relectura que la puerta dispara está en el aire: la abre el test, no un reloj. Es la misma pausa que
    // antes medía el `setTimeout`, con un final que el test conoce.
    await waitFor(() => expect(heldReads).toHaveLength(1));
    releaseHeldReads();
    await waitFor(() => expect(screen.getByTestId('driver-option-1')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('driver-option-1'));
    fireEvent.click(screen.getByTestId('driver-option-4'));
    // Opening the picker rereads the day, so the count starts here: what this test asserts is the reread the
    // batch itself asks for, on top of the one the opening made.
    const beforeAccept = dayRequests;
    fireEvent.click(screen.getByTestId('driver-select-accept'));

    await waitFor(() => expect(screen.getByTestId('driver-select-failures')).toBeInTheDocument());
    await waitFor(() => expect(dayRequests).toBe(beforeAccept + 1), { interval: 5 });

    // While the day is being reread the grid is still there behind the modal, and so is the refusal.
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByTestId('schedule-grid')).toBeInTheDocument();
    expect(screen.getByTestId('driver-select-failure-4')).toHaveTextContent('Silvana');

    // Y la relectura termina dentro del test: se suelta y se espera, para que su continuación corra con el modal
    // todavía abierto en vez de después del desmontaje.
    releaseHeldReads();
    await waitFor(() => expect(dayReadsSettled).toBe(dayRequests));
    expect(screen.getByTestId('driver-select-failures')).toBeInTheDocument();
  });

  /**
   * A read that failed is not a day without loads.
   *
   * The grid drew itself anyway, with every hour saying nobody was scheduled, and the only sign of the truth
   * was a red line above it. On a phone the operator reads the grid, not the line: the day looked empty and the
   * crew looked idle. The failure takes the grid's place, and it comes with the retry.
   */
  it('says the read failed instead of drawing an empty day', async () => {
    get.mockImplementation(async (url: string) => {
      if (url.startsWith('/loading/schedules')) throw new Error('Network Error');
      if (url.startsWith('/loading/time-slots')) return { timeSlots: ['04:00'] };
      if (url.startsWith('/loading/drivers')) return { drivers: [driver(1, 'Carlos')] };
      return {};
    });
    render(
      <MemoryRouter>
        <LoadingSchedulePage />
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByTestId('loading-schedule-read-error')).toBeInTheDocument());
    expect(screen.queryByTestId('schedule-grid')).toBeNull();
    expect(screen.getByText('Network Error')).toBeInTheDocument();
  });

  it('rereads the day from the failure itself', async () => {
    let failures = 1;
    get.mockImplementation(async (url: string) => {
      if (url.startsWith('/loading/schedules')) {
        if (failures > 0) {
          failures -= 1;
          throw new Error('Network Error');
        }
        return { schedules: [] };
      }
      if (url.startsWith('/loading/time-slots')) return { timeSlots: ['04:00'] };
      if (url.startsWith('/loading/drivers')) return { drivers: [driver(1, 'Carlos')] };
      return {};
    });
    render(
      <MemoryRouter>
        <LoadingSchedulePage />
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByTestId('loading-schedule-retry')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('loading-schedule-retry'));

    await waitFor(() => expect(screen.getByTestId('schedule-grid')).toBeInTheDocument());
    expect(screen.queryByTestId('loading-schedule-read-error')).toBeNull();
  });
});
