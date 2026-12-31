import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const { get, post, patch, ApiClientError } = vi.hoisted(() => {
  class ApiClientError extends Error {
    status: number;
    details?: unknown;
    code?: string;
    constructor(status: number, message: string, details?: unknown, code?: string) {
      super(message);
      this.name = 'ApiClientError';
      this.status = status;
      this.details = details;
      this.code = code;
    }
  }
  return { get: vi.fn(), post: vi.fn(), patch: vi.fn(), ApiClientError };
});
const qr = vi.hoisted(() => ({ toDataURL: vi.fn(async (_text: string) => 'data:image/png;base64,AA') }));
vi.mock('../api/client', () => ({ api: { get, post, patch }, ApiClientError }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: 'Administrador' } }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'es' } }) }));
vi.mock('qrcode', () => ({ default: { toDataURL: qr.toDataURL } }));
const { ShareAppPage } = await import('./ShareAppPage');

/** El chat se abre con `window.open`: el doble registra la dirección y no abre ninguna ventana. */
const opened = vi.fn((..._args: unknown[]) => null);
/** La descarga del navegador dejó de existir como camino: el doble falla si alguien la intenta. */
const fetchMock = vi.fn();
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
  vi.stubGlobal('fetch', fetchMock);
  get.mockImplementation(async (url: string) => url === '/admin/users'
    ? { users: [{ id: 7, username: 'ana', display_name: 'Ana', role_name: 'Trabalhador', is_active: 1 }] }
    : { version: '1', apkUrl: 'https://example.test/a', webUrl: 'https://example.test' });
  patch.mockResolvedValue({});
  post.mockResolvedValue({});
  // La descarga del navegador no existe como camino: el que habla con el servidor es `api`.
  fetchMock.mockImplementation(async () => {
    throw new Error('the page must not fetch the APK: `api` is the only client');
  });
});

/** La respuesta del endpoint de preparación, con la forma que declara el backend. */
const PREPARED = {
  version: 'v0.9.0',
  buildNumber: 9001,
  fileName: 'trindade-0.9.0.apk',
  sha256: 'a'.repeat(64),
  size: 11686022,
  preparedAt: '2026-11-20T09:30:00.000Z',
};

describe('Compartir App: el QR es el código de descarga', () => {
  it('lo dibuja en modo crear aunque no haya operario elegido ni contraseña guardada', async () => {
    render(<ShareAppPage />);

    // Sin nombre escrito todavía: no hay cuenta, y el QR ya tiene que estar.
    await waitFor(() => expect(screen.getByAltText('share.qrCodeAlt')).toBeTruthy());
    expect(screen.queryByTestId('share-qr-pending')).toBeNull();

    // Y sigue estando cuando hay un nombre que todavía no es un operario creado.
    fireEvent.change(screen.getByTestId('share-quick-name'), { target: { value: 'Beto' } });
    await waitFor(() => expect(screen.getByAltText('share.qrCodeAlt')).toBeTruthy());
    await waitFor(() => expect(qr.toDataURL.mock.calls.at(-1)?.[0]).toBe('https://example.test/a'));
  });

  it('con número, sigue apuntando a la descarga y nunca a la conversación', async () => {
    render(<ShareAppPage />);
    typePhone();

    await waitFor(() => expect(screen.getByAltText('share.qrCodeAlt')).toBeTruthy());
    // La conversación lleva el mensaje, y el mensaje puede llevar la temporal: el QR no es una credencial.
    for (const call of qr.toDataURL.mock.calls) {
      expect(String(call[0])).not.toContain('whatsapp');
      expect(String(call[0])).not.toContain('text=');
    }
    await waitFor(() => expect(qr.toDataURL.mock.calls.at(-1)?.[0]).toBe('https://example.test/a'));
  });
});

describe('Compartir App: enlaces públicos en desarrollo', () => {
  it('usa el origen local, no producción, cuando la release no responde', async () => {
    get.mockImplementation(async (url: string) => {
      if (url === '/admin/users') return { users: [] };
      throw new Error('offline');
    });

    render(<ShareAppPage />);

    await waitFor(() => expect(screen.getByText('share.releaseError')).toBeTruthy());
    const origin = window.location.origin;
    await waitFor(() => expect(qr.toDataURL.mock.calls.at(-1)?.[0]).toBe(`${origin}/api/app/download-apk`));

    fireEvent.click(screen.getByText('iPhone / Web'));
    await waitFor(() => expect(qr.toDataURL.mock.calls.at(-1)?.[0]).toBe(origin));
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

    // Con número pero sin operario creado, sigue deshabilitado: enviar no crea la cuenta.
    await waitFor(() => expect(button.textContent).toBe('share.createRequiredBeforeSend'));
    expect(button).toBeDisabled();

    // Sin credenciales en el mensaje, el número es lo único que hacía falta.
    fireEvent.click(screen.getByLabelText('share.includeCredentials'));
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
  it('un rechazo del restablecimiento aparece en el diálogo, no como texto suelto', async () => {
    post.mockRejectedValue(new ApiClientError(404, 'not found'));
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    fireEvent.click(screen.getByTestId('share-credential-mode-existing'));
    const select = screen.getByRole('combobox');
    await waitFor(() => expect(within(select).getByText(/Ana/)).toBeTruthy());
    fireEvent.change(select, { target: { value: '7' } });
    // Elegir no precarga ninguna contraseña: el campo espera a que el servidor la genere.
    expect((screen.getByTestId('share-temporary-password') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByTestId('share-reset-password-btn'));

    const dialog = await screen.findByTestId('share-message');
    expect(dialog.textContent).toContain('share.passwordNotFoundError');
    expect(screen.queryByTestId('share-quick-error')).toBeNull();
    expect(patch).not.toHaveBeenCalled();
  });

  it('restablecer muestra la temporal del servidor una vez y habilita el envío con ella', async () => {
    post.mockResolvedValue({
      user: { id: 7, username: 'ana', display_name: 'Ana', must_change_password: true },
      temporary_password: 'Temporal-Servidor-123',
    });
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    fireEvent.click(screen.getByTestId('share-credential-mode-existing'));
    const select = screen.getByRole('combobox');
    await waitFor(() => expect(within(select).getByText(/Ana/)).toBeTruthy());
    fireEvent.change(select, { target: { value: '7' } });
    typePhone();
    // Antes de restablecer no se promete contraseña ni se puede enviar con credenciales.
    expect(screen.getByTestId('share-open-whatsapp')).toBeDisabled();
    expect(document.body.textContent).not.toContain('Temporal-Servidor-123');

    fireEvent.click(screen.getByTestId('share-reset-password-btn'));

    await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/users/7/reset-password'));
    expect(patch).not.toHaveBeenCalled();
    await waitFor(() =>
      expect((screen.getByTestId('share-temporary-password') as HTMLInputElement).value)
        .toBe('Temporal-Servidor-123'));
    expect(screen.getByTestId('share-reset-success')).toBeTruthy();
    expect(screen.getByTestId('share-open-whatsapp')).not.toBeDisabled();

    fireEvent.click(screen.getByTestId('share-open-whatsapp'));
    expect(whatsappLinks()).toHaveLength(1);
    const sent = decodeURIComponent(whatsappLinks()[0]!);
    expect(sent).toContain('Temporal-Servidor-123');
    expect(sent).toContain('Deberás cambiar esta contraseña temporal al entrar.');
  });
});

describe('el rechazo de preparar un build viejo se lee en el idioma de la pantalla', () => {
  it('no muestra el mensaje en inglés que devuelve el servidor', async () => {
    // El servidor contesta un ApiClientError con su código y una frase en inglés; la pantalla no la muestra.
    (post as unknown as { mockRejectedValueOnce: (v: unknown) => void }).mockRejectedValueOnce(
      new (ApiClientError as unknown as new (status: number, message: string, details?: unknown, code?: string) => Error)(
        502,
        'The latest release carries build 8018, and build 8021 is already served, so nothing was replaced.',
        undefined,
        'APK_RELEASE_NOT_NEWER',
      ),
    );

    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    fireEvent.click(screen.getByTestId('share-prepare-apk'));

    const dialog = await screen.findByTestId('share-message');
    const text = dialog.textContent ?? '';
    // La frase sale del diccionario del módulo, no del mensaje en inglés que devuelve el servidor.
    expect(text).toContain('share.apkPrepareNotNewer');
    expect(text).not.toContain('The latest release');
  });
});

describe('los rechazos del canal interno también se leen en el idioma de la pantalla', () => {
  it.each([
    {
      code: 'APK_CHANNEL_UNREACHABLE',
      key: 'share.apkPrepareChannelUnreachable',
      serverMessage:
        'The internal channel answered 404, so nothing was replaced. Publish the channel release and try again when the server can reach GitHub.',
    },
    {
      code: 'APK_CHANNEL_INCOMPLETE',
      key: 'share.apkPrepareChannelIncomplete',
      serverMessage:
        'The internal channel does not publish trindade.apk, so nothing was replaced. Run the build that uploads the three assets and try again.',
    },
    {
      code: 'APK_PREPARE_BUSY',
      key: 'share.apkPrepareBusy',
      serverMessage: 'Another preparation holds the APK folder, so nothing was replaced.',
    },
    {
      code: 'APK_TARGET_BUSY',
      key: 'share.apkPrepareTargetBusy',
      serverMessage:
        'The APK folder already holds trindade-0.8.13-8022-aaaa.apk with another content, so nothing was replaced.',
    },
    {
      code: 'APK_BUILD_DISAGREES',
      key: 'share.apkPrepareBuildDisagrees',
      serverMessage:
        "The channel's build.json announces build 8022, and the trindade.apk it carries is build 8021, so nothing was replaced. Publish the APK that build.json describes.",
    },
  ])('$code muestra la clave del diccionario y no la frase en inglés', async ({ code, key, serverMessage }) => {
    // La API ya lee el canal `internal` y contesta estos tres códigos: sin entrada en el mapa, la pantalla
    // mostraría la oración del servidor, que está en inglés.
    post.mockRejectedValue(new ApiClientError(502, serverMessage, undefined, code));

    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    fireEvent.click(screen.getByTestId('share-prepare-apk'));

    const dialog = await screen.findByTestId('share-message');
    const text = dialog.textContent ?? '';
    expect(text).toContain(key);
    expect(text).not.toContain('nothing was replaced');
    expect(text).not.toContain(serverMessage);
  });
});

describe('un solo creador de cuentas', () => {
  it('ofrece el botón de crear y dice que la cuenta va antes de enviar', async () => {
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    expect(screen.getByTestId('share-create-worker-btn')).toBeTruthy();
    expect(screen.getByTestId('share-create-before-send')).toBeTruthy();
  });
});

describe('Compartir App en modo crear', () => {
  it('crea sin contraseña del cliente y muestra la temporal que devuelve el servidor', async () => {
    post.mockResolvedValue({
      user: { id: 9, username: 'beto', display_name: 'Beto', must_change_password: true },
      temporary_password: 'Temporal-Creada-456',
    });
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    fireEvent.change(screen.getByTestId('share-quick-name'), { target: { value: 'Beto' } });
    typePhone();
    // Antes de crear: ni contraseña prometida en la vista previa ni envío con credenciales.
    expect((screen.getByTestId('share-temporary-password') as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('share-open-whatsapp')).toBeDisabled();

    fireEvent.click(screen.getByTestId('share-create-worker-btn'));

    await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/users', {
      username: 'beto',
      display_name: 'Beto',
      role_id: 2,
    }, { headers: { 'Idempotency-Key': expect.any(String) } }));
    expect(patch).not.toHaveBeenCalled();
    await waitFor(() =>
      expect((screen.getByTestId('share-temporary-password') as HTMLInputElement).value)
        .toBe('Temporal-Creada-456'));
    expect(screen.getByTestId('share-create-success')).toBeTruthy();
    expect(screen.getByTestId('share-open-whatsapp')).not.toBeDisabled();

    fireEvent.click(screen.getByTestId('share-open-whatsapp'));
    expect(whatsappLinks()).toHaveLength(1);
    expect(decodeURIComponent(whatsappLinks()[0]!)).toContain('Temporal-Creada-456');
  });

  it('cambiar el nombre invalida la temporal emitida', async () => {
    post.mockResolvedValue({
      user: { id: 9, username: 'beto', display_name: 'Beto', must_change_password: true },
      temporary_password: 'Temporal-Creada-456',
    });
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    fireEvent.change(screen.getByTestId('share-quick-name'), { target: { value: 'Beto' } });
    typePhone();
    fireEvent.click(screen.getByTestId('share-create-worker-btn'));
    await waitFor(() =>
      expect((screen.getByTestId('share-temporary-password') as HTMLInputElement).value)
        .toBe('Temporal-Creada-456'));

    fireEvent.change(screen.getByTestId('share-quick-name'), { target: { value: 'Beto Silva' } });

    expect((screen.getByTestId('share-temporary-password') as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('share-open-whatsapp')).toBeDisabled();
    expect(document.body.textContent).not.toContain('Temporal-Creada-456');
  });

  it('un login que ya existe guía a restablecer, sin PATCH silencioso ni envío', async () => {
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    fireEvent.change(screen.getByTestId('share-quick-name'), { target: { value: 'Ana' } });
    typePhone();
    fireEvent.click(screen.getByTestId('share-create-worker-btn'));

    const dialog = await screen.findByTestId('share-message');
    expect(dialog.textContent).toContain('share.createUserAlreadyExistsReset');
    expect(post).not.toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();
    expect(whatsappLinks()).toEqual([]);
  });
});

describe('Compartir App: preparar el APK en el servidor', () => {
  it('llama al endpoint de preparación y muestra versión, tamaño y hash en el diálogo', async () => {
    post.mockResolvedValue(PREPARED);
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    fireEvent.click(screen.getByTestId('share-prepare-apk'));

    await waitFor(() => expect(post).toHaveBeenCalledWith('/app/prepare-apk', {}));
    const dialog = await screen.findByTestId('share-message');
    expect(dialog.textContent).toContain('share.apkPreparedTitle');
    expect(dialog.textContent).toContain('v0.9.0');
    expect(dialog.textContent).toContain('9001');
    expect(dialog.textContent).toMatch(/11[.,]1\s*MB/);
    expect(dialog.textContent).toContain('a'.repeat(64));
  });

  it('no descarga ni comparte el archivo: la descarga deja de existir en este botón', async () => {
    post.mockResolvedValue(PREPARED);
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    fireEvent.click(screen.getByTestId('share-prepare-apk'));

    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('explica en el diálogo la causa cuando el servidor rechaza la preparación', async () => {
    // El código del servidor manda sobre la oración: la frase que se muestra es la de la planta.
    post.mockRejectedValue(new ApiClientError(502, 'The asset carries no SHA-256 digest', undefined, 'APK_CHECKSUM_MISSING'));
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    fireEvent.click(screen.getByTestId('share-prepare-apk'));

    const dialog = await screen.findByTestId('share-message');
    expect(within(dialog).getByText('share.apkPrepareChecksumMissing')).toBeTruthy();
  });

  it('preparar no crea el operario ni restablece su contraseña', async () => {
    post.mockResolvedValue(PREPARED);
    render(<ShareAppPage />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users'));

    // Un nombre que todavía no es un operario creado: el camino viejo lo creaba antes de compartir el archivo.
    fireEvent.change(screen.getByTestId('share-quick-name'), { target: { value: 'Beto' } });
    typePhone();
    fireEvent.click(screen.getByTestId('share-prepare-apk'));

    await waitFor(() => expect(post).toHaveBeenCalledWith('/app/prepare-apk', {}));
    expect(post).not.toHaveBeenCalledWith('/admin/users', expect.anything());
    expect(patch).not.toHaveBeenCalled();
    const dialog = await screen.findByTestId('share-message');
    expect(dialog.textContent).not.toContain('share.createRequiredBeforeSend');
    expect(dialog.textContent).toContain('share.apkPreparedTitle');
  });
});
