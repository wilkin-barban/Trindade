import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const { post, logout, markNotice, ApiClientError } = vi.hoisted(() => {
  class ApiClientError extends Error {
    status: number;
    code?: string;
    constructor(status: number, message: string, code?: string) {
      super(message);
      this.name = 'ApiClientError';
      this.status = status;
      this.code = code;
    }
  }
  return { post: vi.fn(), logout: vi.fn(), markNotice: vi.fn(), ApiClientError };
});

let mockUser: { id: number; username: string; role: string; mustChangePassword: boolean } | null = {
  id: 2,
  username: 'ana',
  role: 'Trabalhador',
  mustChangePassword: true,
};
let mockLoading = false;

vi.mock('../api/client', () => ({
  api: { post },
  ApiClientError,
  markPasswordChangedNotice: markNotice,
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: mockUser, isLoading: mockLoading, logout }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options?.username ? `${key}:${String(options.username)}` : key,
  }),
}));

const { ChangePasswordPage } = await import('./ChangePasswordPage');

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/change-password']}>
      <Routes>
        <Route path="/change-password" element={<ChangePasswordPage />} />
        <Route path="/login" element={<div data-testid="login-page">login</div>} />
        <Route path="/dashboard" element={<div data-testid="dashboard-page">dashboard</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

function fill(current: string, next: string, confirm: string) {
  fireEvent.change(screen.getByLabelText('auth.temporaryPassword'), { target: { value: current } });
  fireEvent.change(screen.getByLabelText('auth.newPassword'), { target: { value: next } });
  fireEvent.change(screen.getByLabelText('auth.confirmNewPassword'), { target: { value: confirm } });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser = { id: 2, username: 'ana', role: 'Trabalhador', mustChangePassword: true };
  mockLoading = false;
  post.mockResolvedValue({ success: true });
});

describe('ChangePasswordPage', () => {
  it('sends an account without the flag to the dashboard and an anonymous visit to login', async () => {
    mockUser = { ...mockUser!, mustChangePassword: false };
    const first = renderPage();
    await waitFor(() => expect(screen.getByTestId('dashboard-page')).toBeTruthy());
    first.unmount();

    mockUser = null;
    renderPage();
    await waitFor(() => expect(screen.getByTestId('login-page')).toBeTruthy());
  });

  it('rejects the temporary itself, a weak password and a mismatched confirmation without calling the API', async () => {
    renderPage();

    fill('Temporal-Servidor-123', 'Temporal-Servidor-123', 'Temporal-Servidor-123');
    fireEvent.click(screen.getByTestId('change-password-submit'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('auth.passwordMustDiffer'));

    fill('Temporal-Servidor-123', 'corta', 'corta');
    fireEvent.click(screen.getByTestId('change-password-submit'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('auth.passwordTooShort'));

    fill('Temporal-Servidor-123', 'minha-frase-nova-2026', 'outra-frase-nova-2026');
    fireEvent.click(screen.getByTestId('change-password-submit'));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('auth.passwordConfirmationMismatch'));

    expect(post).not.toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();
  });

  it('changes the password, then signs out to the login with the notice marked', async () => {
    renderPage();

    fill('Temporal-Servidor-123', 'minha-frase-nova-2026', 'minha-frase-nova-2026');
    fireEvent.click(screen.getByTestId('change-password-submit'));

    await waitFor(() => expect(screen.getByTestId('login-page')).toBeTruthy());
    expect(post).toHaveBeenCalledWith('/auth/change-password', {
      currentPassword: 'Temporal-Servidor-123',
      newPassword: 'minha-frase-nova-2026',
    });
    // The change revoked every session: the notice explains the login, and logout forgets this tab.
    expect(markNotice).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('shows the server refusal and stays on the screen', async () => {
    post.mockRejectedValue(new ApiClientError(400, 'auth.invalidCurrentPassword'));
    renderPage();

    fill('errada-temporal-123', 'minha-frase-nova-2026', 'minha-frase-nova-2026');
    fireEvent.click(screen.getByTestId('change-password-submit'));

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('auth.invalidCurrentPassword'));
    expect(logout).not.toHaveBeenCalled();
    expect(screen.queryByTestId('login-page')).toBeNull();
  });

  it('signs out from the exit button without changing anything', async () => {
    renderPage();

    fireEvent.click(screen.getByTestId('change-password-sign-out'));

    await waitFor(() => expect(screen.getByTestId('login-page')).toBeTruthy());
    expect(logout).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
  });
});
