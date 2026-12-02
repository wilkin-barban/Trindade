import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const { get, post, patch } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
const qr = vi.hoisted(() => ({ toDataURL: vi.fn(async (_text: string) => 'data:image/png;base64,AA') }));
vi.mock('../api/client', () => ({ api: { get, post, patch }, ApiClientError: class extends Error { status = 500; } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: 'Administrador' } }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'es' } }) }));
vi.mock('qrcode', () => ({ default: { toDataURL: qr.toDataURL } }));
const { ShareAppPage } = await import('./ShareAppPage');

/** El chat se abre con `window.open`: el doble registra la dirección y no abre ninguna ventana. */
const opened = vi.fn((..._args: unknown[]) => null);
const PHONE_PLACEHOLDER = '(11) 9XXXX-XXXX';

/** Las direcciones de WhatsApp que llegaron a abrirse: la conversación, no la ventana en blanco del gesto. */
function whatsappLinks(): string[] {
  return opened.mock.calls
    .map((call) => String(call[0]))
    .filter((url) => url.includes('api.whatsapp.com'));
}

function typePhone(value = '11988887777') {
  fireEvent.change(screen.getByPlaceholderText(PHONE_PLACEHOLDER), { target: { value } });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, 'open').mockImplementation(opened as unknown as typeof window.open);
  get.mockImplementation(async (url: string) => url === '/admin/users'
    ? { users: [{ id: 7, username: 'ana', display_name: 'Ana', role_name: 'Trabalhador', is_active: 1 }] }
    : { version: '1', apkUrl: 'https://example.test/a', webUrl: 'https://example.test' });
  patch.mockResolvedValue({});
  post.mockResolvedValue({});
});

describe('Compartir App: el QR es el código de descarga', () => {
  it('lo dibuja en modo crear aunque no haya operario elegido ni contraseña guardada', async () => {
    render(<ShareAppPage />);

    // Sin nombre escrito todavía: no hay cuenta, y el QR ya tiene que estar.
    await waitFor(() => expect(screen.getByAltText('share.qrCodeAlt')).toBeTruthy());
    expect(screen.queryByTestId('share-qr-pending')).toBeNull();

    // Y sigue estando cuando hay un nombre que todavía no es un operario creado.
    fireEvent.change(screen.getByTestId('share-quick-name'), { target: { value: 'Beto' } });
    await waitFor(() => expect(screen.getByAltText('share.qrCodeAlt')).toBeTruthy());
    expect(qr.toDataURL.mock.calls.at(-1)?.[0]).toBe('https://example.test/a');
  });

  it('con número, apunta a la conversación con el mensaje', async () => {
    render(<ShareAppPage />);
    typePhone();

    await waitFor(() => {
      expect(String(qr.toDataURL.mock.calls.at(-1)?.[0]))
        .toContain('https://api.whatsapp.com/send?phone=5511988887777&text=');
    });
  });
});

describe('Compartir App: WhatsApp sin número', () => {
  it('tiene el botón deshabilitado y lo habilita al escribir el celular', async () => {
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    const button = screen.getByTestId('share-open-whatsapp');
    expect(button).toBeDisabled();
    expect(button.textContent).toBe('share.enterPhoneToSend');

    typePhone();

    await waitFor(() => expect(button).not.toBeDisabled());
    expect(button.textContent).toBe('share.openTextChat');
  });

  it('no abre nada mientras está deshabilitado', async () => {
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    fireEvent.click(screen.getByTestId('share-open-whatsapp'));

    expect(whatsappLinks()).toEqual([]);
    expect(screen.queryByTestId('share-message')).toBeNull();
  });

  it('ya no ofrece «Copiar mensagem»', async () => {
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    expect(screen.queryByText('share.copyMessage')).toBeNull();
  });
});

describe('Compartir App: los avisos van por el diálogo', () => {
  it('un rechazo de la contraseña aparece en el diálogo, no como texto suelto', async () => {
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    fireEvent.click(screen.getByTestId('share-credential-mode-existing'));
    const select = screen.getByRole('combobox');
    await waitFor(() => expect(within(select).getByText(/Ana/)).toBeTruthy());
    fireEvent.change(select, { target: { value: '7' } });
    // La contraseña generada al elegir el trabajador es válida; ésta no cumple la política.
    fireEvent.change(screen.getByLabelText('share.password'), { target: { value: 'corta' } });
    typePhone();
    fireEvent.click(screen.getByTestId('share-open-whatsapp'));

    const dialog = await screen.findByTestId('share-message');
    expect(within(dialog).getByText('share.passwordPolicyError')).toBeTruthy();
    expect(screen.queryByTestId('share-password-notice')).toBeNull();
    expect(patch).not.toHaveBeenCalled();
  });

  it('el rechazo de crear un operario sin nombre llega al diálogo y no a la página', async () => {
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    fireEvent.click(screen.getByTestId('share-create-worker-btn'));

    const dialog = await screen.findByTestId('share-message');
    expect(within(dialog).getByText('share.createNameRequired')).toBeTruthy();
    expect(screen.queryByTestId('share-quick-error')).toBeNull();
  });
});

describe('Compartir App en modo crear', () => {
  it('actualiza la cuenta existente sin crearla antes de abrir WhatsApp', async () => {
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    fireEvent.change(screen.getByTestId('share-quick-name'), { target: { value: 'Ana' } });
    typePhone();
    fireEvent.click(screen.getByTestId('share-open-whatsapp'));

    await waitFor(() => expect(patch).toHaveBeenCalledWith('/admin/users/7', { password: 'ana123456789012' }));
    expect(post).not.toHaveBeenCalled();
    expect(whatsappLinks()).toHaveLength(1);
    expect(decodeURIComponent(whatsappLinks()[0]!)).toContain('ana123456789012');
  });

  it('no abre la conversación si falla la actualización, y lo explica en el diálogo', async () => {
    patch.mockRejectedValue(new Error('falló'));
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    fireEvent.change(screen.getByTestId('share-quick-name'), { target: { value: 'Ana' } });
    typePhone();
    fireEvent.click(screen.getByTestId('share-open-whatsapp'));

    await waitFor(() => expect(patch).toHaveBeenCalled());
    expect(whatsappLinks()).toEqual([]);
    const dialog = await screen.findByTestId('share-message');
    expect(within(dialog).getByText(/share\.passwordServerError/)).toBeTruthy();
  });
});
