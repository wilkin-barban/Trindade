import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n/config';

const mocks = vi.hoisted(() => ({
  user: { id: 1, username: 'admin', role: 'Administrador' },
  get: vi.fn(), post: vi.fn(), patch: vi.fn(),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: mocks.user, logout: vi.fn() }) }));
vi.mock('../../api/client', () => ({ api: mocks, ApiClientError: class extends Error {}, markPasswordChangedNotice: vi.fn() }));
import { AdminDashboard } from './AdminDashboard';

beforeEach(async () => {
  await i18n.changeLanguage('es');
  window.history.replaceState({}, '', '?tab=drivers');
  mocks.get.mockResolvedValue({ drivers: [{ id: 7, name: 'Conductor', phone: '11999999999', driver_type: 'fletero', is_active: 1, created_by_user_id: 1 }] });
  mocks.post.mockResolvedValue({});
  mocks.patch.mockResolvedValue({});
  mocks.post.mockClear();
  mocks.patch.mockClear();
});

it('disables and clears the house phone visually, restores fletero input, and sends null on update', async () => {
  render(<AdminDashboard />);
  fireEvent.click(await screen.findByRole('button', { name: 'Editar' }));
  const form = screen.getByTestId('admin-drivers-modal');
  const phone = within(form).getAllByRole('textbox')[1];
  const kind = within(form).getByRole('combobox');
  expect(phone).toBeEnabled();
  fireEvent.change(phone, { target: { value: '11888888888' } });
  fireEvent.change(kind, { target: { value: 'casa' } });
  expect(phone).toBeDisabled();
  expect(phone).toHaveValue('');
  fireEvent.change(kind, { target: { value: 'fletero' } });
  expect(phone).toBeEnabled();
  expect(phone).toHaveValue('11888888888');
  fireEvent.change(kind, { target: { value: 'casa' } });
  fireEvent.click(within(form).getByTestId('admin-drivers-accept'));
  await waitFor(() => expect(mocks.patch).toHaveBeenCalledWith('/admin/drivers/7', expect.objectContaining({ phone: null, driver_type: 'casa' })));
});

it('sends null for a newly created house driver', async () => {
  render(<AdminDashboard />);
  fireEvent.click(await screen.findByTestId('admin-drivers-new'));
  const form = screen.getByTestId('admin-drivers-modal');
  fireEvent.change(within(form).getAllByRole('textbox')[0], { target: { value: 'Novo' } });
  fireEvent.change(within(form).getByRole('combobox'), { target: { value: 'casa' } });
  fireEvent.click(within(form).getByTestId('admin-drivers-accept'));
  await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/admin/drivers', expect.objectContaining({ phone: null, driver_type: 'casa' }), { headers: { 'Idempotency-Key': expect.any(String) } }));
});
