import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n/config';

const mocks = vi.hoisted(() => ({
  user: { id: 1, username: 'admin', role: 'Administrador' },
  get: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn(),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: mocks.user, logout: vi.fn() }) }));
vi.mock('../../api/client', () => ({ api: mocks, ApiClientError: class extends Error {}, markPasswordChangedNotice: vi.fn() }));
import { AdminDashboard } from './AdminDashboard';

function driver(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    name: 'Motorista',
    phone: null,
    license_plate: null,
    driver_type: 'fletero',
    is_active: 1,
    created_by_user_id: null,
    has_history: false,
    history_counts: { loading_schedules: 0, total: 0 },
    ...overrides,
  };
}

beforeEach(async () => {
  await i18n.changeLanguage('es');
  window.history.replaceState({}, '', '?tab=drivers');
  mocks.user = { id: 1, username: 'admin', role: 'Administrador' };
  mocks.get.mockResolvedValue({ drivers: [driver()] });
  mocks.post.mockResolvedValue({});
  mocks.patch.mockResolvedValue({});
  mocks.del.mockResolvedValue({});
  mocks.del.mockClear();
});

it('admin can delete a fletero and a casa driver without history', async () => {
  mocks.get.mockResolvedValue({
    drivers: [driver(), driver({ id: 8, name: 'De la casa', driver_type: 'casa' })],
  });
  render(<AdminDashboard />);
  expect(await screen.findByTestId('admin-driver-delete-7')).toBeEnabled();
  expect(screen.getByTestId('admin-driver-delete-8')).toBeEnabled();
});

it('driver with history shows the delete button disabled with the reason', async () => {
  mocks.get.mockResolvedValue({
    drivers: [driver({ has_history: true, history_counts: { loading_schedules: 3, total: 3 } })],
  });
  render(<AdminDashboard />);
  expect(await screen.findByTestId('admin-driver-delete-7')).toBeDisabled();
  expect(screen.getByTestId('admin-driver-delete-disabled-reason-7')).toHaveTextContent(
    'Tiene cronogramas: no es posible eliminarlo.',
  );
});

it('worker can delete a fletero but not a casa driver, with the reason visible', async () => {
  mocks.user = { id: 2, username: 'worker', role: 'Trabalhador' };
  mocks.get.mockResolvedValue({
    drivers: [driver(), driver({ id: 8, name: 'De la casa', driver_type: 'casa' })],
  });
  render(<AdminDashboard />);
  expect(await screen.findByTestId('admin-driver-delete-7')).toBeEnabled();
  expect(screen.getByTestId('admin-driver-delete-8')).toBeDisabled();
  expect(screen.getByTestId('admin-driver-delete-disabled-reason-8')).toHaveTextContent(
    'Conductor de la casa: solo un administrador puede eliminarlo.',
  );
});

it('confirming the dialog deletes through the API', async () => {
  render(<AdminDashboard />);
  fireEvent.click(await screen.findByTestId('admin-driver-delete-7'));
  fireEvent.click(await screen.findByRole('button', { name: 'Eliminar permanentemente' }));
  await waitFor(() => expect(mocks.del).toHaveBeenCalledWith('/admin/drivers/7'));
});

it('a DRIVER_HAS_HISTORY refusal shows the server counts, not the generic line', async () => {
  mocks.del.mockRejectedValue(Object.assign(new Error('refused'), {
    status: 400,
    code: 'DRIVER_HAS_HISTORY',
    body: { history_counts: { loading_schedules: 2, total: 2 } },
  }));
  render(<AdminDashboard />);
  fireEvent.click(await screen.findByTestId('admin-driver-delete-7'));
  fireEvent.click(await screen.findByRole('button', { name: 'Eliminar permanentemente' }));
  expect(await screen.findByText(/2 cronogramas de carga/)).toBeInTheDocument();
});
