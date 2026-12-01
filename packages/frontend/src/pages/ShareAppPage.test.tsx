import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const { get, post, patch } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock('../api/client', () => ({ api: { get, post, patch }, ApiClientError: class extends Error { status = 500; } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: 'Administrador' } }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'es' } }) }));
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async () => 'data:image/png;base64,AA') } }));
const { ShareAppPage } = await import('./ShareAppPage');

beforeEach(() => {
  vi.clearAllMocks();
  get.mockImplementation(async (url: string) => url === '/admin/users'
    ? { users: [{ id: 7, username: 'ana', display_name: 'Ana', role_name: 'Trabalhador', is_active: 1 }] }
    : { version: '1', apkUrl: 'https://example.test/a', webUrl: 'https://example.test' });
  patch.mockResolvedValue({});
  post.mockResolvedValue({});
});

describe('Compartir App en modo crear', () => {
  it('actualiza la cuenta existente sin crearla antes de compartir', async () => {
    const share = vi.fn(async (_data: ShareData) => undefined);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));
    fireEvent.change(screen.getByTestId('share-quick-name'), { target: { value: 'Ana' } });
    fireEvent.click(screen.getByText('share.copyMessage'));
    await waitFor(() => expect(share).toHaveBeenCalled());
    expect(post).not.toHaveBeenCalled();
    expect(patch).toHaveBeenCalledWith('/admin/users/7', { password: 'ana123456789012' });
    expect(share.mock.calls[0][0].text).toContain('ana123456789012');
  });

  it('no comparte si falla la actualización', async () => {
    patch.mockRejectedValue(new Error('falló'));
    const share = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));
    fireEvent.change(screen.getByTestId('share-quick-name'), { target: { value: 'Ana' } });
    fireEvent.click(screen.getByText('share.copyMessage'));
    await waitFor(() => expect(patch).toHaveBeenCalled());
    expect(share).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});
