import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userScopedKey } from '../lib/user-storage';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../i18n/config';
import type { StockDay, StockProduct } from '../lib/stock';
import { DeviceProvider } from '../contexts/DeviceContext';
import type { Device } from '../lib/device-detection';

const get = vi.fn();
const post = vi.fn();
const vault = vi.fn();
const audit = vi.fn();
const triggerSync = vi.fn();

let mockUser: { id: number; username: string; role: string } | null = {
  id: 1,
  username: 'wilkin',
  role: 'Administrador',
};

vi.mock('../api/client', () => ({
  api: {
    get: (...args: unknown[]) => get(...args),
    post: (...args: unknown[]) => post(...args),
  },
  ApiClientError: class ApiClientError extends Error {
    constructor(message: string, public status = 500, public code = 'API_ERROR') {
      super(message);
    }
  },
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: mockUser,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock('../lib/aero-vault', () => ({
  fetchAeroVaultSettings: (...args: unknown[]) => vault(...args),
}));

vi.mock('../lib/aero-audit', () => ({
  postAeroAuditEvent: (...args: unknown[]) => audit(...args),
  newAeroAttempt: () => ({ attemptId: 'test-attempt-123', startedAt: 123456789 }),
  aeroAttemptHeaders: (attempt?: { attemptId: string }) =>
    attempt ? { 'X-Trindade-Attempt': attempt.attemptId } : {},
}));

vi.mock('../lib/aero-mirror', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/aero-mirror')>();
  return {
    ...actual,
    triggerAeroMovementsSync: (...args: unknown[]) => triggerSync(...args),
  };
});

vi.mock('../lib/date', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/date')>();
  return {
    ...actual,
    saoPauloToday: () => '2026-11-13',
  };
});

const { EstoquePage } = await import('./EstoquePage');

function generateCatalog(count = 25): StockProduct[] {
  return Array.from({ length: count }, (_, i) => {
    const num = i + 1;
    const code = String(1000 + num);
    return {
      code,
      name: `PRODUTO ${num}`,
      category: i < 10 ? 'Massas' : 'Terceirizados',
      unitsPerBox: 10,
      boxes: i === 0 ? 5 : i === 1 ? 2 : 0,
      units: i === 0 ? 50 : i === 1 ? 20 : 0,
    };
  });
}

function renderComponent(initialRoute = '/estoque', device?: Device) {
  return render(
    <DeviceProvider device={device}>
      <MemoryRouter initialEntries={[initialRoute]}>
        <Routes>
          <Route path="/estoque" element={<EstoquePage />} />
          <Route path="/dashboard" element={<div data-testid="dashboard-page">Dashboard</div>} />
        </Routes>
      </MemoryRouter>
    </DeviceProvider>,
  );
}

describe('EstoquePage', () => {
  const stockDay: StockDay = {
    date: '2026-11-13',
    products: generateCatalog(25),
    totalBoxes: 7,
    totalUnits: 70,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockUser = { id: 1, username: 'wilkin', role: 'Administrador' };
    vault.mockResolvedValue({
      configured: true,
      wsUrl: 'http://192.168.25.250:1453/api',
      username: 'TRINDADE',
      hasPassword: true,
    });
    audit.mockResolvedValue({ ok: true, status: 200, code: null });
    triggerSync.mockImplementation(async (_settings: unknown, options: { onAttempt?: (id: string) => void }) => {
      options.onAttempt?.('attempt-estoque-1');
      return true;
    });
    get.mockImplementation(async (path: string) => {
      if (path.startsWith('/stock')) {
        return stockDay;
      }
      if (path.startsWith('/integration/aero/movements')) {
        return null;
      }
      return null;
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('S1: administrator sees the cards, non-administrator is redirected to /dashboard', async () => {
    // Administrator
    renderComponent();
    await waitFor(() => {
      expect(screen.getByTestId('estoque-sync-erp')).toBeInTheDocument();
    });
    expect(screen.getByTestId('estoque-card-1001')).toBeInTheDocument();

    cleanup();

    // Non-administrator
    mockUser = { id: 2, username: 'operador', role: 'Operador' };
    renderComponent();
    await waitFor(() => {
      expect(screen.getByTestId('dashboard-page')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('estoque-sync-erp')).not.toBeInTheDocument();
    expect(screen.queryByTestId('estoque-card-1001')).not.toBeInTheDocument();
  });

  it('shows the non-operational banner while loading and when the day is empty', async () => {
    // Loading: the stock request never answers, and the banner is already there.
    get.mockImplementation(() => new Promise(() => undefined));
    const loadingView = renderComponent();
    const banner = screen.getByTestId('estoque-non-operational');
    expect(banner).toHaveAttribute('role', 'note');
    expect(banner.textContent).toMatch(/não está operacional|no está operativo/i);
    loadingView.unmount();

    // Empty: no products, same banner.
    get.mockImplementation(async (path: string) => {
      if (path.startsWith('/stock')) return { date: '2026-11-13', products: [], totalBoxes: 0, totalUnits: 0 };
      return null;
    });
    renderComponent();
    await waitFor(() => {
      expect(screen.getByTestId('estoque-non-operational')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('estoque-card-1001')).not.toBeInTheDocument();
  });

  it('treats a mirror from another day as not synced instead of subtracting different days', async () => {
    get.mockImplementation(async (path: string) => {
      if (path.startsWith('/stock')) return stockDay;
      if (path.startsWith('/integration/aero/movements')) {
        // Yesterday's snapshot: the page asked for today and must not use it as today's balance.
        return {
          date: '2026-11-12',
          movements: [
            {
              ent_lan: 9,
              product_code: '001001',
              product_desc: 'PRODUTO 1',
              quantity: 30,
              entry_date: '2026-11-12',
              operator_name: 'WILKIN',
              movement_type: 'E',
            },
          ],
        };
      }
      return null;
    });

    renderComponent();

    await waitFor(() => {
      expect(screen.getByTestId('estoque-card-1001')).toBeInTheDocument();
    });
    const card1 = screen.getByTestId('estoque-card-1001');
    expect(within(card1).getByText(/pendente/i)).toBeInTheDocument();
    expect(within(card1).getByTestId('delta-badge-1001')).toHaveTextContent('—');
  });

  it('S2 & S3: renders header with São Paulo date label and 25 products with physical metrics and pending ERP state', async () => {
    renderComponent();

    // S2: Read-only date badge in header
    await waitFor(() => {
      expect(screen.getByText(/13\/11\/2026/)).toBeInTheDocument();
    });
    // No date picker or input in page
    expect(document.querySelector('input[type="date"]')).toBeNull();

    // S3: 25 products rendered
    for (let i = 1; i <= 25; i++) {
      const code = String(1000 + i);
      const card = screen.getByTestId(`estoque-card-${code}`);
      expect(card).toBeInTheDocument();
      expect(within(card).getByText(`PRODUTO ${i}`)).toBeInTheDocument();
    }

    // Physical boxes and units
    const card1 = screen.getByTestId('estoque-card-1001');
    expect(within(card1).getByText(/5\s*cx/i)).toBeInTheDocument();
    expect(within(card1).getByText(/50\s*un/i)).toBeInTheDocument();

    // When mirror is null, ERP shows pending state
    expect(within(card1).getByText(/pendente/i)).toBeInTheDocument();
  });

  it('S5: delta badges and suggestion button follow físico vs ERP', async () => {
    // Return an ERP balance reading resolved by explicit backend links.
    // Product 1001: Físico = 50 un. ERP = 30 un. Delta = +20 (Físico > ERP -> amber badge, Entrada action)
    // Product 1002: Físico = 20 un. ERP = 40 un. Delta = -20 (Físico < ERP -> red badge, Saída action)
    // Product 1003: Físico = 0 un. ERP = 0 un. Delta = 0 (badge neutro D3: el módulo no es operativo y el verde sugeriría dato válido)
    get.mockImplementation(async (path: string) => {
      if (path.startsWith('/stock')) {
        return stockDay;
      }
      if (path.startsWith('/integration/aero/stock-balances')) {
        return {
          snapshot: {
            id: 1,
            source: 'seed_capture',
            capturedAt: '2026-12-30T11:26:00.000Z',
            syncedAt: '2026-12-30T11:26:05.000Z',
          },
          balances: [
            { productCode: '001001', productName: 'PRODUTO 1', unit: 'UN', estQua: null, estOut: null, saldo: 30, avgCost: null, valuedTotal: null },
            { productCode: '001002', productName: 'PRODUTO 2', unit: 'UN', estQua: null, estOut: null, saldo: 40, avgCost: null, valuedTotal: null },
            { productCode: '001003', productName: 'PRODUTO 3', unit: 'UN', estQua: null, estOut: null, saldo: 0, avgCost: null, valuedTotal: null },
          ],
          matches: [
            { productCode: '001001', productName: 'PRODUTO 1', status: 'matched', catalogCode: '1001' },
            { productCode: '001002', productName: 'PRODUTO 2', status: 'matched', catalogCode: '1002' },
            { productCode: '001003', productName: 'PRODUTO 3', status: 'matched', catalogCode: '1003' },
          ],
        };
      }
      if (path.startsWith('/integration/aero/movements')) {
        return null;
      }
      return null;
    });

    renderComponent();

    await waitFor(() => {
      expect(screen.getByTestId('estoque-card-1001')).toBeInTheDocument();
    });

    const card1 = screen.getByTestId('estoque-card-1001');
    const badge1 = within(card1).getByTestId('delta-badge-1001');
    expect(badge1).toHaveTextContent(/\+?20/);
    expect(badge1.className).toMatch(/amber/);

    const entradaBtn = within(card1).getByRole('button', { name: /entrada/i });
    expect(entradaBtn).toBeInTheDocument();
    expect(entradaBtn.className).toMatch(/min-h-\[44px\]/);

    // Clicking Entrada explains the suggestion in the neutral dialog and never claims a completed write.
    fireEvent.click(entradaBtn);
    await waitFor(() => {
      expect(screen.getByTestId('estoque-suggestion')).toBeInTheDocument();
    });
    // A suggestion is not an accomplished action: it must not open the green success dialog.
    expect(screen.queryByTestId('estoque-message')).not.toBeInTheDocument();
    expect(screen.getAllByText(/sugest/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/entrada/i).length).toBeGreaterThan(0);

    // Dismiss dialog
    fireEvent.click(screen.getByTestId('estoque-suggestion-close'));
    await waitFor(() => {
      expect(screen.queryByTestId('estoque-suggestion')).not.toBeInTheDocument();
    });

    // Product 1002: Físico < ERP
    const card2 = screen.getByTestId('estoque-card-1002');
    const badge2 = within(card2).getByTestId('delta-badge-1002');
    expect(badge2).toHaveTextContent(/-20/);
    expect(badge2.className).toMatch(/red/);

    const saidaBtn = within(card2).getByRole('button', { name: /sa[ií]da/i });
    expect(saidaBtn).toBeInTheDocument();
    expect(saidaBtn.className).toMatch(/min-h-\[44px\]/);

    fireEvent.click(saidaBtn);
    await waitFor(() => {
      expect(screen.getByTestId('estoque-suggestion')).toBeInTheDocument();
    });
    expect(screen.getAllByText(/sugest/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/sa[ií]da/i).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId('estoque-suggestion-close'));

    // Product 1003: Delta = 0
    const card3 = screen.getByTestId('estoque-card-1003');
    const badge3 = within(card3).getByTestId('delta-badge-1003');
    expect(badge3).toHaveTextContent(/0/);
    expect(badge3.className).not.toMatch(/emerald|green/);
    expect(badge3.className).toMatch(/gray/);
    expect(within(card3).queryByRole('button', { name: /entrada|sa[ií]da/i })).toBeNull();
  });

  it('S7: with a balance reading, the ERP figure is the real saldo (not the day movement) and its sync time shows', async () => {
    get.mockImplementation(async (path: string) => {
      if (path.startsWith('/stock')) return stockDay;
      if (path.startsWith('/integration/aero/stock-balances')) {
        return {
          snapshot: {
            id: 1,
            source: 'seed_capture',
            capturedAt: '2026-12-30T11:26:00.000Z',
            syncedAt: '2026-12-30T11:26:05.000Z',
          },
          balances: [
            {
              productCode: '001001',
              productName: 'PRODUTO 1',
              unit: 'UN',
              estQua: 50,
              estOut: 5,
              saldo: 45,
              avgCost: null,
              valuedTotal: null,
            },
            {
              productCode: '001002',
              productName: 'PRODUTO 2',
              unit: 'UN',
              estQua: null,
              estOut: null,
              saldo: 99,
              avgCost: null,
              valuedTotal: null,
            },
          ],
          matches: [
            { productCode: '001001', productName: 'PRODUTO 1', status: 'matched', catalogCode: '1001' },
            { productCode: '001002', productName: 'PRODUTO 2', status: 'unmatched', catalogCode: null },
          ],
        };
      }
      if (path.startsWith('/integration/aero/movements')) {
        // The day net for 1001 would be 30; the balance reading (45) is the figure that must win.
        return {
          date: '2026-11-13',
          movements: [
            {
              ent_lan: 1,
              product_code: '001001',
              product_desc: 'PRODUTO 1',
              quantity: 30,
              entry_date: '2026-11-13',
              operator_name: 'WILKIN',
              movement_type: 'E',
            },
          ],
        };
      }
      return null;
    });

    renderComponent();

    await waitFor(() => {
      expect(screen.getByTestId('estoque-card-1001')).toBeInTheDocument();
    });
    const card1 = screen.getByTestId('estoque-card-1001');
    expect(within(card1).getByText(/ERP \(Saldo\)/i)).toBeInTheDocument();
    expect(within(card1).getByText(/45\s*un/i)).toBeInTheDocument();
    // Físico 50 − saldo 45 = +5, no el +20 que daría el movimiento del día.
    expect(within(card1).getByTestId('delta-badge-1001')).toHaveTextContent(/\+5/);
    expect(screen.getByTestId('estoque-balance-sync')).toBeInTheDocument();

    // A product without an approved ERP link renders as unlinked, never with the foreign balance.
    const card2 = screen.getByTestId('estoque-card-1002');
    expect(within(card2).getByText(/código no vinculado|código não vinculado/i)).toBeInTheDocument();
    expect(within(card2).queryByText(/99\s*un/i)).not.toBeInTheDocument();
    expect(within(card2).getByTestId('delta-badge-1002')).toHaveTextContent('—');
  });

  it('H-01: five colliding ERP codes never paint balances on their zero-stripped catalog cards', async () => {
    const collisionStock: StockDay = {
      date: '2026-11-13',
      products: [
        { code: '39', name: 'MASSA DISCO 200G', category: 'Massas', unitsPerBox: 10, boxes: 1, units: 10 },
        { code: '84', name: 'MASSA DISCO 500G', category: 'Massas', unitsPerBox: 20, boxes: 1, units: 20 },
        { code: '1047', name: 'MASSA ROLO 2KG', category: 'Massas', unitsPerBox: 6, boxes: 1, units: 6 },
        { code: '1192', name: 'MASSA QUADRADA', category: 'Massas', unitsPerBox: 15, boxes: 1, units: 15 },
        { code: '5000', name: 'MASSA ROLO 1KG', category: 'Massas', unitsPerBox: 10, boxes: 1, units: 10 },
      ],
      totalBoxes: 5,
      totalUnits: 61,
    };
    get.mockImplementation(async (path: string) => {
      if (path.startsWith('/stock')) return collisionStock;
      if (path.startsWith('/integration/aero/stock-balances')) {
        return {
          snapshot: {
            id: 1,
            source: 'seed_capture',
            capturedAt: '2026-12-30T11:26:00.000Z',
            syncedAt: '2026-12-30T11:26:05.000Z',
          },
          balances: [
            { productCode: '000039', productName: 'MASSA TRADICIONAL 1KG', unit: 'UN', estQua: null, estOut: null, saldo: 500, avgCost: null, valuedTotal: null },
            { productCode: '000084', productName: 'MASSA PARA PASTEL DISCO 500G', unit: 'UN', estQua: null, estOut: null, saldo: 8336, avgCost: null, valuedTotal: null },
            { productCode: '001047', productName: 'MASSA CASEIRA 500G', unit: 'UN', estQua: null, estOut: null, saldo: 10, avgCost: null, valuedTotal: null },
            { productCode: '001192', productName: 'MASSA TRADICIONAL 500G', unit: 'UN', estQua: null, estOut: null, saldo: 20, avgCost: null, valuedTotal: null },
            { productCode: '005000', productName: 'MASSA PARA PASTEL ROLO 1 KG', unit: 'UN', estQua: 5591, estOut: 0, saldo: 5591, avgCost: 7.5, valuedTotal: 41932.5 },
          ],
          matches: [
            { productCode: '000039', productName: 'MASSA TRADICIONAL 1KG', status: 'unmatched', catalogCode: null },
            { productCode: '000084', productName: 'MASSA PARA PASTEL DISCO 500G', status: 'unmatched', catalogCode: null },
            { productCode: '001047', productName: 'MASSA CASEIRA 500G', status: 'ambiguous', catalogCode: null },
            { productCode: '001192', productName: 'MASSA TRADICIONAL 500G', status: 'unmatched', catalogCode: null },
            { productCode: '005000', productName: 'MASSA PARA PASTEL ROLO 1 KG', status: 'unmatched', catalogCode: null },
          ],
        };
      }
      if (path.startsWith('/integration/aero/movements')) return null;
      return null;
    });

    renderComponent();

    await waitFor(() => {
      expect(screen.getByTestId('estoque-card-39')).toBeInTheDocument();
    });
    for (const [code, foreign] of [
      ['39', /500\s*un/i],
      ['84', /8336\s*un/i],
      ['1047', /10\s*un/i],
      ['1192', /20\s*un/i],
      ['5000', /5591\s*un/i],
    ] as const) {
      const card = screen.getByTestId(`estoque-card-${code}`);
      expect(within(card).getByText(/código no vinculado|código não vinculado/i)).toBeInTheDocument();
      expect(within(card).queryByText(foreign)).not.toBeInTheDocument();
      expect(within(card).getByTestId(`delta-badge-${code}`)).toHaveTextContent('—');
      expect(within(card).queryByRole('button', { name: /entrada|sa[ií]da/i })).toBeNull();
    }
  });

  it('S4: estoque-sync-erp requests the bridge with callbackPath ending in /estoque and audits requested event', async () => {
    renderComponent();

    await waitFor(() => {
      expect(screen.getByTestId('estoque-sync-erp')).toBeInTheDocument();
    });

    const syncBtn = screen.getByTestId('estoque-sync-erp');
    expect(syncBtn.className).toMatch(/min-h-\[44px\]/);
    fireEvent.click(syncBtn);

    await waitFor(() => {
      expect(vault).toHaveBeenCalled();
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'read_history',
          phase: 'requested',
          destinationUrl: expect.stringMatching(/\/movimentoitem$/),
        }),
      );
      expect(triggerSync).toHaveBeenCalledWith(
        expect.objectContaining({ wsUrl: 'http://192.168.25.250:1453/api' }),
        expect.objectContaining({
          date: '2026-11-13',
          callbackPath: expect.stringMatching(/\/estoque$/),
          includeExits: false,
        }),
      );
    });
  });

  it('S4 & S6: outcomes (failure and success) render inside MessageDialog and NOT as loose body text', async () => {
    // 1. Initial load failure
    get.mockImplementation(async (path: string) => {
      if (path.startsWith('/stock')) {
        throw new Error('Falha ao carregar estoque');
      }
      return null;
    });

    renderComponent();

    await waitFor(() => {
      expect(screen.getByTestId('estoque-message')).toBeInTheDocument();
    });
    // No loose alert banner in page body
    expect(document.querySelector('[role="alert"]:not([data-testid="estoque-message"]):not([data-testid="estoque-suggestion"])')).toBeNull();

    // Close error dialog
    fireEvent.click(screen.getByTestId('estoque-message-dismiss'));
    await waitFor(() => {
      expect(screen.queryByTestId('estoque-message')).not.toBeInTheDocument();
    });

    cleanup();

    // 2. Bridge trigger failure
    get.mockImplementation(async (path: string) => {
      if (path.startsWith('/stock')) return stockDay;
      return null;
    });
    triggerSync.mockResolvedValue(false);

    renderComponent();
    await waitFor(() => {
      expect(screen.getByTestId('estoque-sync-erp')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('estoque-sync-erp'));
    await waitFor(() => {
      expect(screen.getByTestId('estoque-message')).toBeInTheDocument();
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'read_history',
        phase: 'result',
        error: expect.stringContaining('bridge_not_started'),
        destinationUrl: expect.stringMatching(/\/movimentoitem$/),
      }),
    );
    // Dialog closes cleanly
    fireEvent.click(screen.getByTestId('estoque-message-dismiss'));

    cleanup();

    // 3. Callback return success
    get.mockImplementation(async (path: string) => {
      if (path.startsWith('/stock')) return stockDay;
      if (path.includes('/last-result')) {
        return {
          data: {
            success: true,
            data: [
              {
                ENT_LAN: 10,
                PRO_COD: '001001',
                PRO_DES: 'PRODUTO 1',
                PRO_QTD: 30,
                ENT_DTA: '2026-11-13',
                ENT_USU: 'WILKIN',
                ENTSAI: 'E',
              },
            ],
          },
        };
      }
      return null;
    });
    post.mockResolvedValue({
      saved: 1, skipped: 0, massas: 1, insumos: 0, snapshotId: 1,
      sourceKind: 'bridge_ticket', attemptId: 'attempt-estoque-1', date: '2026-11-13', sides: ['E'],
    });
    localStorage.setItem(userScopedKey('trindade.aero.estoque-movimentos-attempt.v1', 1),
      JSON.stringify({ action: 'movimentos', attemptId: 'attempt-estoque-1', startedAt: 1, date: '2026-11-13' }),
    );

    renderComponent('/estoque?aero_attempt=attempt-estoque-1&aero_action=movimentos&aero_data=&aero_result=stored&aero_bridge=2.3.0');

    await waitFor(() => {
      expect(post).toHaveBeenCalledWith('/integration/aero/movements/from-ticket', {
        attemptId: 'attempt-estoque-1',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('estoque-message')).toBeInTheDocument();
    });
    const messageDialog = screen.getByTestId('estoque-message');
    expect(within(messageDialog).getByText(/sincroniz/i)).toBeInTheDocument();
    expect(document.querySelector('[role="alert"]:not([data-testid="estoque-message"]):not([data-testid="estoque-suggestion"])')).toBeNull();
  });

  it('H-02: en escritorio deshabilita la sincronización ERP, muestra el banner y no pide ticket', async () => {
    renderComponent('/estoque', { family: 'desktop', osName: 'Windows', isMobile: false });
    const button = await screen.findByTestId('estoque-sync-erp');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-describedby', expect.stringContaining('aero-device-banner'));
    expect(screen.getByTestId('aero-device-banner')).toBeInTheDocument();

    fireEvent.click(button);
    expect(triggerSync).not.toHaveBeenCalled();
    expect(vault).not.toHaveBeenCalled();
  });
});
