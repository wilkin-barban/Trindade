import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userScopedKey } from '../../lib/user-storage';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n/config';
import {
  SALIDA_AUDIT_DESTINATION,
  SALIDA_FALLBACK_PRODUCTS,
  SALIDA_TICKET_REFUSED,
  writeSalidaLastMovement,
  type SalidaMovement,
} from '../../lib/salida';
import {
  SALIDA_PENDING_ATTEMPT_STORAGE_KEY,
  saveAeroPendingAttempt,
} from '../../lib/aero-pending-attempt';
import { saoPauloToday } from '../../lib/date';
import { DeviceProvider } from '../../contexts/DeviceContext';
import type { Device } from '../../lib/device-detection';

/**
 * The launch screen of Salida / Baixa, asserted through the things that can go wrong on it.
 *
 * A block that is switched off must take its quantities with it, or the operator discards a block and the numbers
 * come back when it is switched on again. A quantity that is not a whole number of units is not a quantity, and a
 * launch whose ERP step fails has to keep the movement and say so -- the whole point of writing Trindade first.
 *
 * The launch also has to leave a trail. The `salida_sync` pair is asserted here in the three shapes it takes: a
 * ticket the vault refused (nothing left, one requested line with the refusal code), a trip that was armed (a
 * requested line whose attempt is the one stored for the return), and the answer the shortcut brings back (a
 * result line with that same attempt, the ERP's sentence and the HTTP outcome).
 */
const get = vi.fn();
const post = vi.fn();
const upload = vi.fn();
const ticket = vi.fn();

/** Every audit line this page posted, in the order it posted them. */
let audit: Array<Record<string, unknown>> = [];

vi.mock('../../api/client', () => ({
  api: {
    get: (...args: unknown[]) => get(...args),
    post: (...args: unknown[]) => post(...args),
    upload: (...args: unknown[]) => upload(...args),
  },
  apiUrl: (path: string) => path,
  ApiClientError: class ApiClientError extends Error {},
}));

vi.mock('../../lib/aero-vault', async () => {
  const actual = await vi.importActual<typeof import('../../lib/aero-vault')>('../../lib/aero-vault');
  return {
    ...actual,
    requestAeroBridgeTicket: (...args: unknown[]) => ticket(...args),
    releaseAeroSalidaClaim: async () => undefined,
  };
});

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, username: 'wilkin', role: 'Administrador' },
    token: 'token',
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

const { SalidaLaunchPage } = await import('./SalidaLaunchPage');

const MOVEMENT: SalidaMovement = {
  id: 12,
  movement_date: '2026-11-13',
  user_id: 1,
  username: 'wilkin',
  display_name: 'Wilkin',
  created_at: '2026-11-13T11:00:00.000Z',
  items: [
    {
      id: 1,
      product_code: '1357',
      product_name: 'EMBALAG. DISCO 200g',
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
};

function photoFile(name: string, type = 'image/jpeg'): File {
  return new File(['x'], name, { type });
}

function renderPage(entry = '/salida', device?: Device) {
  return render(
    <DeviceProvider device={device}>
      <MemoryRouter initialEntries={[entry]}>
        <SalidaLaunchPage />
      </MemoryRouter>
    </DeviceProvider>,
  );
}

async function renderReady(entry = '/salida', device?: Device) {
  const view = renderPage(entry, device);
  await screen.findByTestId('salida-date');
  return view;
}

/** The two lines of one trip, by phase. */
function lineOf(phase: 'requested' | 'result', event = 'salida_sync'): Record<string, unknown> {
  const found = audit.find((entry) => entry.event === event && entry.phase === phase);
  expect(found, `no ${phase} ${event} line was posted`).toBeDefined();
  return found!;
}

/** No line may carry a credential: the log is read by more people than the vault is. */
function expectNoCredential(entries: readonly Record<string, unknown>[]) {
  const text = JSON.stringify(entries).toLowerCase();
  for (const forbidden of ['authorization', 'password', 'senha', 'credential', 'basic ']) {
    expect(text).not.toContain(forbidden);
  }
}

beforeEach(async () => {
  get.mockReset();
  post.mockReset();
  upload.mockReset();
  ticket.mockReset();
  localStorage.clear();
  audit = [];

  get.mockImplementation(async (url: string) => {
    if (url === '/salida/catalog') return { products: [...SALIDA_FALLBACK_PRODUCTS] };
    // El día confirma que el movimiento del outbox existe y sigue pendiente: es lo que valida el aviso.
    if (url.startsWith('/salida?date=')) return { movements: [MOVEMENT] };
    return {};
  });

  post.mockImplementation(async (path: string, body?: unknown) => {
    if (path === '/integration/aero/log') {
      audit.push(body as Record<string, unknown>);
      return { ok: true };
    }
    return { movement: MOVEMENT };
  });

  let objects = 0;
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: () => `blob:salida/${++objects}`,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: () => undefined,
  });

  await i18n.changeLanguage('es');
});

/** Lanzar opens the confirmation; Confirmar is what actually sends. */
function confirmLaunch() {
  fireEvent.click(screen.getByTestId('salida-launch'));
  fireEvent.click(screen.getByTestId('salida-confirm-action'));
}

describe('SalidaLaunchPage', () => {
  it('shows the plant day and the session operator', async () => {
    await renderReady();

    expect(screen.getByTestId('salida-date').textContent).toMatch(/^Hoje · \d{2}\/\d{2}\/\d{4}$/);
    expect(screen.getByTestId('salida-operator').textContent).toContain('wilkin');
    // The operator is the session, and the label says so: it is not an empty field the reader can fill in.
    expect(screen.getByTestId('salida-operator').textContent).toContain('Sesión');
    expect(screen.getByTestId('salida-operator').textContent).not.toContain('Solo lectura');
    // No date input exists: the day is the plant's and the operator cannot choose another one.
    expect(screen.queryByTestId('salida-history-date')).toBeNull();
  });

  it('hides the product code in the row and keeps it in the accessible name', async () => {
    await renderReady();

    const row = screen.getByTestId('salida-product-1357');
    // The row reads name + quantity: the code is traceability, not something the operator has to read.
    expect(row.textContent).toContain('EMBALAG. DISCO 200g');
    expect(row.textContent).not.toContain('1357');

    // It is still there for a screen reader, for the tests and for the payload that leaves.
    expect(row.getAttribute('data-testid')).toContain('1357');
    expect(screen.getByTestId('salida-quantity-1357').getAttribute('aria-label')).toContain('1357');

    // S3: 1474 and 1473 leave the catalogue definitively
    expect(screen.queryByTestId('salida-product-1474')).toBeNull();
    expect(screen.queryByTestId('salida-product-1473')).toBeNull();
  });

  it('clears the quantities of a block that is switched off', async () => {
    await renderReady();

    fireEvent.change(screen.getByTestId('salida-quantity-1357'), { target: { value: '20' } });
    expect(screen.getByTestId('salida-summary-units').textContent).toContain('20');

    fireEvent.click(screen.getByTestId('salida-block-switch-embalagens'));

    expect(screen.queryByTestId('salida-quantity-1357')).toBeNull();
    expect(screen.getByTestId('salida-summary-units').textContent).toContain('0');

    fireEvent.click(screen.getByTestId('salida-block-switch-embalagens'));
    expect((screen.getByTestId('salida-quantity-1357') as HTMLInputElement).value).toBe('');
  });

  it('counts only whole units above zero', async () => {
    await renderReady();

    const field = screen.getByTestId('salida-quantity-1357');
    fireEvent.change(field, { target: { value: '2.5' } });

    expect(screen.getByTestId('salida-summary-units').textContent).toContain('0');
    expect(screen.getByTestId('salida-launch')).toBeDisabled();

    fireEvent.change(field, { target: { value: '20' } });
    expect(screen.getByTestId('salida-summary-units').textContent).toContain('20');
    expect(screen.getByTestId('salida-launch')).toBeEnabled();
  });

  it('adds up the products and units of every active block', async () => {
    await renderReady();

    fireEvent.change(screen.getByTestId('salida-quantity-1357'), { target: { value: '20' } });
    fireEvent.change(screen.getByTestId('salida-quantity-1673'), { target: { value: '5' } });

    expect(screen.getByTestId('salida-summary-products').textContent).toBe('2');
    expect(screen.getByTestId('salida-summary-units').textContent).toContain('25');
  });

  it('renders product count in launch button when products are loaded and no count in zero (S1)', async () => {
    await renderReady();

    const launchBtn = screen.getByTestId('salida-launch');
    expect(launchBtn.textContent).toBe('Lanzar salida');

    fireEvent.change(screen.getByTestId('salida-quantity-1357'), { target: { value: '20' } });
    expect(launchBtn.textContent).toBe('Lanzar salida (1)');

    fireEvent.change(screen.getByTestId('salida-quantity-1673'), { target: { value: '5' } });
    expect(launchBtn.textContent).toBe('Lanzar salida (2)');

    fireEvent.change(screen.getByTestId('salida-quantity-1357'), { target: { value: '' } });
    fireEvent.change(screen.getByTestId('salida-quantity-1673'), { target: { value: '' } });
    expect(launchBtn.textContent).toBe('Lanzar salida');
  });

  it('sends saida trip with callbackPath targeting /salida-history (S2)', async () => {
    ticket.mockImplementation(async () => ({ ticket: 'A'.repeat(43), ticketUrl: 'https://trindademasas.duckdns.org/api/integration/aero/bridge-tickets/redeem', expiresAt: '2099-01-01T00:00:00.000Z', attemptId: 'attempt-launch-1' }));

    await renderReady();
    fireEvent.change(screen.getByTestId('salida-quantity-1357'), { target: { value: '20' } });
    confirmLaunch();

    await waitFor(() => expect(ticket).toHaveBeenCalledTimes(1));
    expect(ticket.mock.calls[0]?.[0]).toMatchObject({
      action: 'saida',
      callbackPath: expect.stringContaining('/salida-history'),
    });
  });

  it('does not render any photo picker or photo section on the launch screen', async () => {
    await renderReady();
    expect(screen.queryByTestId('salida-photo-input')).toBeNull();
    expect(screen.queryByText(i18n.t('salida.photosTitle'))).toBeNull();
  });

  it('renders a 44px-high control that navigates to salida history', async () => {
    await renderReady();
    const historyBtn = screen.getByTestId('salida-nav-history');
    expect(historyBtn).toBeInTheDocument();
    expect(historyBtn.textContent).toMatch(/Histórico de Saídas|Historial de salidas/);
    expect(historyBtn.className).toContain('min-h-[44px]');
  });

  it('writes the movement in Trindade before asking the ERP, and keeps it pending when the trip is refused', async () => {
    const order: string[] = [];
    post.mockImplementation(async (path: string, body?: unknown) => {
      // The audit trail is its own column of evidence: it must not disturb the order of the operation itself.
      if (path === '/integration/aero/log') {
        audit.push(body as Record<string, unknown>);
        return { ok: true };
      }
      order.push(`post:${path}`);
      return { movement: MOVEMENT };
    });
    ticket.mockImplementation(async () => {
      order.push('ticket');
      throw new Error('ticket refused');
    });

    await renderReady();

    fireEvent.change(screen.getByTestId('salida-quantity-1357'), { target: { value: '20' } });
    confirmLaunch();

    await waitFor(() => expect(screen.getByTestId('salida-erp-answer')).toBeInTheDocument());

    expect(order).toEqual(['post:/salida', 'ticket']);
    expect(post).toHaveBeenCalledWith('/salida', { items: [{ code: '1357', quantity: 20 }] }, { headers: { 'Idempotency-Key': expect.any(String) } });
    expect(ticket.mock.calls[0]?.[0]).toMatchObject({ action: 'saida' });

    // The movement is not lost: the dialog says the ERP has not answered and the outbox offers a resend.
    expect(screen.getByTestId('salida-erp-answer').textContent).toContain('Todavía no hay respuesta del ERP');
    expect(screen.getByTestId('salida-success-total').textContent).toContain('25');
    // El aviso se dibuja cuando el día confirma que el movimiento sigue pendiente.
    expect(await screen.findByTestId('salida-outbox')).toBeInTheDocument();
    // And the form is empty, so the same quantities cannot be filed twice.
    expect((screen.getByTestId('salida-quantity-1357') as HTMLInputElement).value).toBe('');
  });

  it('logs a refused ticket with its code and leaves nothing owed', async () => {
    ticket.mockImplementation(async () => {
      throw new Error('ticket refused');
    });

    await renderReady();
    fireEvent.change(screen.getByTestId('salida-quantity-1357'), { target: { value: '20' } });
    confirmLaunch();

    await waitFor(() => expect(screen.getByTestId('salida-erp-answer')).toBeInTheDocument());

    await waitFor(() => expect(audit.length).toBeGreaterThan(0));
    const refused = lineOf('requested');
    expect(refused.event).toBe('salida_sync');
    expect(refused.phase).toBe('requested');
    expect(refused.client).toBe('web');
    expect(refused.error).toBe(SALIDA_TICKET_REFUSED);
    expect(String(refused.note ?? '')).toMatch(/not sent/);
    expect(refused.destinationUrl).toBe(SALIDA_AUDIT_DESTINATION);
    // Nothing was armed: no attempt survives to be paired with a callback that will never come.
    expect(localStorage.getItem(userScopedKey(SALIDA_PENDING_ATTEMPT_STORAGE_KEY, 1))).toBeNull();
    expectNoCredential(audit);
  });

  it('stores the attempt it logs, so the answer can be paired with the request', async () => {
    ticket.mockImplementation(async () => ({ ticket: 'A'.repeat(43), ticketUrl: 'https://trindademasas.duckdns.org/api/integration/aero/bridge-tickets/redeem', expiresAt: '2099-01-01T00:00:00.000Z', attemptId: 'attempt-launch-1' }));

    await renderReady();
    fireEvent.change(screen.getByTestId('salida-quantity-1357'), { target: { value: '20' } });
    fireEvent.change(screen.getByTestId('salida-quantity-1673'), { target: { value: '5' } });
    confirmLaunch();

    await waitFor(() => expect(audit.length).toBeGreaterThan(0));

    const requested = lineOf('requested');
    const stored = JSON.parse(localStorage.getItem(userScopedKey(SALIDA_PENDING_ATTEMPT_STORAGE_KEY, 1)) ?? 'null') as {
      action: string;
      attemptId: string;
      date?: string;
    } | null;

    expect(requested.event).toBe('salida_sync');
    expect(requested.client).toBe('web');
    expect(requested.error).toBeNull();
    // The trip names its batch, so a launch of more than eight products reads as more than one line.
    expect(String(requested.note ?? '')).toMatch(/trip 1\/1/);
    expect(String(requested.note ?? '')).toMatch(/batch 2/);
    expect(requested.payload).toEqual({ action: 'saida', movementId: 12, itemIds: [1, 2] });
    expect(requested.attemptId).toBe(stored?.attemptId);
    expect(stored?.action).toBe('saida');
    expect(stored?.date).toBe(saoPauloToday());
    expectNoCredential(audit);
  });

  it('does not render success dialog when bridge parameters arrive on launch page (S2)', async () => {
    writeSalidaLastMovement(MOVEMENT);
    const data = encodeURIComponent(JSON.stringify({ success: true, message: 'Saidas enviadas' }));

    await renderReady(`/salida?aero_action=saida&aero_data=${data}`);

    expect(screen.queryByTestId('salida-success-dialog')).toBeNull();
    expect(screen.queryByTestId('salida-erp-answer')).toBeNull();
  });

  it('shows a failed local save in a dialog without requesting an ERP ticket', async () => {
    post.mockRejectedValue(new Error('Save refused'));
    await renderReady();
    fireEvent.change(screen.getByTestId('salida-quantity-1357'), { target: { value: '20' } });
    confirmLaunch();
    const dialog = await screen.findByRole('dialog', { name: i18n.t('ui.actionFailed') });
    expect(dialog).toHaveTextContent(/No se pudo registrar en Trindade: EMBALAG\. DISCO 200g/);
    expect(dialog).toHaveTextContent(/nada se envió al ERP/);
    expect(dialog).not.toHaveTextContent('Save refused');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(ticket).not.toHaveBeenCalled();
  });

  it('falls back to the fixed catalogue when the server does not answer', async () => {
    get.mockImplementation(async (url: string) => {
      if (url === '/salida/catalog') throw new Error('offline');
      return {};
    });

    await renderReady();

    expect(screen.getByTestId('salida-catalog-fallback')).toBeInTheDocument();
    expect(screen.getByTestId('salida-quantity-1357')).toBeInTheDocument();
  });
});

/**
 * The launch screen of the remediation: the beta is enforced by the server and by the route gate, so the visible
 * «Solo wilkin» badge added nothing an operator could act on and only stole the width of the title on a phone.
 *
 * The header is asserted on its stacking classes because that is the defect the screenshot shows: two columns at
 * 390 px turn a two-line title into three lines and a one-line subtitle into six.
 */
describe('SalidaLaunchPage — iPhone header', () => {
  it('shows no private-beta badge and no «Solo wilkin» text', async () => {
    render(
      <MemoryRouter initialEntries={['/salida']}>
        <SalidaLaunchPage />
      </MemoryRouter>,
    );
    await screen.findByTestId('salida-date');

    expect(screen.queryByTestId('salida-beta-badge')).toBeNull();
    expect(screen.queryByTestId('salida-solo-wilkin')).toBeNull();
    expect(screen.queryByText(/solo wilkin/i)).toBeNull();
    expect(screen.queryByText(/beta privada/i)).toBeNull();
  });

  it('stacks the title above the help action on a phone and keeps them in one row on a desktop', async () => {
    render(
      <MemoryRouter initialEntries={['/salida']}>
        <SalidaLaunchPage />
      </MemoryRouter>,
    );
    await screen.findByTestId('salida-date');

    const header = screen.getByTestId('salida-launch-header');
    expect(header.className).toContain('flex-col');
    expect(header.className).toContain('sm:flex-row');
    expect(header.contains(screen.getByTestId('salida-launch-help'))).toBe(true);
  });
  it('opens the confirmation instead of sending, and Cancelar leaves everything untouched', async () => {
    await renderReady();
    fireEvent.change(screen.getByTestId('salida-quantity-1357'), { target: { value: '20' } });
    fireEvent.change(screen.getByTestId('salida-quantity-1673'), { target: { value: '5' } });

    fireEvent.click(screen.getByTestId('salida-launch'));

    // The operator reads what is leaving: the products, the total, and two decisions.
    const dialog = screen.getByTestId('salida-confirm-modal');
    expect(dialog).toBeTruthy();
    expect(screen.getByTestId('salida-confirm-item-1357').textContent).toContain('20 un');
    expect(screen.getByTestId('salida-confirm-total').textContent).toContain('25');
    // Nothing left the page: no movement, no ticket.
    expect(post).not.toHaveBeenCalled();
    expect(ticket).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('salida-confirm-cancel'));
    expect(screen.queryByTestId('salida-confirm-modal')).toBeNull();
    expect(post).not.toHaveBeenCalled();
    expect(ticket).not.toHaveBeenCalled();
  });

  it('Confirmar is what writes the movement and arms the trip', async () => {
    ticket.mockImplementation(async () => ({ ticket: 'A'.repeat(43), ticketUrl: 'https://trindademasas.duckdns.org/api/integration/aero/bridge-tickets/redeem', expiresAt: '2099-01-01T00:00:00.000Z', attemptId: 'attempt-launch-1' }));

    await renderReady();
    fireEvent.change(screen.getByTestId('salida-quantity-1357'), { target: { value: '20' } });
    confirmLaunch();

    await waitFor(() => expect(post).toHaveBeenCalledWith('/salida', expect.anything(), { headers: { 'Idempotency-Key': expect.any(String) } }));
    await waitFor(() => expect(ticket).toHaveBeenCalledTimes(1));
  });


  it('confirms the local save but does not claim ERP acceptance when the bridge opens', async () => {
    post.mockResolvedValue({ movement: MOVEMENT });
    ticket.mockResolvedValue({ ticket: 'A'.repeat(43), ticketUrl: 'https://trindademasas.duckdns.org/api/integration/aero/bridge-tickets/redeem', expiresAt: '2099-01-01T00:00:00.000Z', attemptId: 'attempt-launch-2' });
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });

    await renderReady();
    fireEvent.change(screen.getByTestId('salida-quantity-1357'), { target: { value: '20' } });
    confirmLaunch();

    const dialog = await screen.findByTestId('salida-success-dialog');
    expect(dialog).toBeInTheDocument();
    expect(ticket).toHaveBeenCalledTimes(1);
    const answer = within(dialog).getByTestId('salida-erp-answer');
    expect(answer.textContent).toContain('Registrado en Trindade: EMBALAG. DISCO 200g');
    expect(answer.textContent).toContain('Todavía no hay respuesta del ERP');
    expect(answer).not.toHaveTextContent(i18n.t('salida.erpAccepted'));
    expect(within(dialog).getByTestId('salida-success-total').textContent).toContain('25');
    // Y el formulario quedó vacío: no se puede enviar dos veces.
    expect((screen.getByTestId('salida-quantity-1357') as HTMLInputElement).value).toBe('');
  });

  /**
   * Un outbox cuyo movimiento ya no está no se anuncia en la pantalla de lanzamiento.
   *
   * La cola queda en el teléfono después de borrar una salida: leerla sin preguntar dejaba el banner "Saída
   * pendente" sobre un movimiento que no existe. Se valida contra el día y, si no está, se limpia.
   */
  it('hides and clears an outbox whose movement the day does not have', async () => {
    const { SALIDA_OUTBOX_KEY } = await import('../../lib/salida');
    localStorage.setItem(userScopedKey(SALIDA_OUTBOX_KEY, 1),
      JSON.stringify({
        movementId: 404,
        date: saoPauloToday(),
        trips: [{ action: 'saida', payloads: [{ PRO_COD: '1357', PRO_QTD: 2000 }] }],
        startedAt: new Date().toISOString(),
      }),
    );
    get.mockImplementation(async (url: string) => {
      if (url === '/salida/catalog') return { products: [...SALIDA_FALLBACK_PRODUCTS] };
      if (url.startsWith('/salida?date=')) return { movements: [] };
      return {};
    });

    await renderReady();

    await waitFor(() => expect(screen.queryByTestId('salida-outbox')).toBeNull());
    await waitFor(() => expect(localStorage.getItem(userScopedKey(SALIDA_OUTBOX_KEY, 1))).toBeNull());
  });

  /** Si el día no se puede leer, tampoco se inventa un pendiente. */
  it.each(['sent', 'partial', 'invalid response'] as const)('does not discard retry trips after %s', async (scenario) => {
    const { SALIDA_OUTBOX_KEY } = await import('../../lib/salida');
    const saved = JSON.stringify({
      movementId: 12,
      date: saoPauloToday(),
      trips: [{ action: 'saida', payloads: [{ PRO_COD: '1357', PRO_QTD: 2000 }] }],
      startedAt: new Date().toISOString(),
    });
    localStorage.setItem(userScopedKey(SALIDA_OUTBOX_KEY, 1), saved);
    const movement: SalidaMovement = {
      ...MOVEMENT,
      erp: { status: scenario === 'partial' ? 'partial' : 'sent', message: null, sentAt: new Date().toISOString() },
    };
    get.mockImplementation(async (path: string) => {
      if (path === '/salida/catalog') return { products: [...SALIDA_FALLBACK_PRODUCTS] };
      if (path.startsWith('/salida?date=')) return scenario === 'invalid response' ? {} : { movements: [movement] };
      return {};
    });
    await renderReady();
    await waitFor(() => expect(get).toHaveBeenCalledWith(`/salida?date=${saoPauloToday()}`));
    expect(screen.queryByTestId('salida-outbox')).not.toBeInTheDocument();
    expect(localStorage.getItem(userScopedKey(SALIDA_OUTBOX_KEY, 1))).toBe(saved);
  });

  it('does not invent a pending outbox when the day cannot be read', async () => {
    const { SALIDA_OUTBOX_KEY } = await import('../../lib/salida');
    localStorage.setItem(userScopedKey(SALIDA_OUTBOX_KEY, 1),
      JSON.stringify({
        movementId: 12,
        date: saoPauloToday(),
        trips: [{ action: 'saida', payloads: [{ PRO_COD: '1357', PRO_QTD: 2000 }] }],
        startedAt: new Date().toISOString(),
      }),
    );
    get.mockImplementation(async (url: string) => {
      if (url === '/salida/catalog') return { products: [...SALIDA_FALLBACK_PRODUCTS] };
      if (url.startsWith('/salida?date=')) throw new Error('offline');
      return {};
    });

    await renderReady();

    await waitFor(() => expect(screen.queryByTestId('salida-outbox')).toBeNull());
    // La cola no se destruye por una lectura fallida: sólo se deja de mostrar.
    expect(localStorage.getItem(userScopedKey(SALIDA_OUTBOX_KEY, 1))).not.toBeNull();
  });

  it('H-02: en escritorio guarda el movimiento en Trindade pero no pide ticket al ERP', async () => {
    await renderReady('/salida', { family: 'desktop', osName: 'Windows', isMobile: false });
    expect(screen.getByTestId('aero-device-banner')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('salida-quantity-1357'), { target: { value: '20' } });
    confirmLaunch();

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/salida', expect.anything(), { headers: { 'Idempotency-Key': expect.any(String) } }),
    );
    expect(ticket).not.toHaveBeenCalled();
  });
});
