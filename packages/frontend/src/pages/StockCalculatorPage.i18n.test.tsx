import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeLanguage } from '../i18n/config';

const get = vi.fn();

vi.mock('../api/client', () => ({
  api: { get: (...args: unknown[]) => get(...args) },
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, username: 'admin', role: 'Administrador' },
    token: 'token',
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

const { StockCalculatorPage } = await import('./StockCalculatorPage');

const DAY = {
  date: '2026-11-13',
  products: [
    {
      code: '787',
      name: 'CANUDO',
      category: 'Terceirizados',
      unitsPerBox: 30,
      boxes: 5,
      units: 150,
    },
  ],
  totalBoxes: 5,
  totalUnits: 150,
};

function renderPage() {
  return render(
    <MemoryRouter>
      <StockCalculatorPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  get.mockReset();
  get.mockImplementation(async (url: string) => {
    if (url.startsWith('/stock?date=')) return DAY;
    if (url === '/stock/history') return { days: [] };
    return {};
  });
});

afterEach(async () => {
  await changeLanguage('pt-BR');
});

describe('StockCalculatorPage labels', () => {
  it('shows Tercerizados in Spanish', async () => {
    await changeLanguage('es');
    renderPage();

    const tab = await screen.findByTestId('stock-tab-Terceirizados');
    expect(tab).toHaveTextContent('Tercerizados (1)');
  });

  it('keeps Terceirizados in Portuguese', async () => {
    await changeLanguage('pt-BR');
    renderPage();

    const tab = await screen.findByTestId('stock-tab-Terceirizados');
    expect(tab).toHaveTextContent('Terceirizados (1)');
  });
});
