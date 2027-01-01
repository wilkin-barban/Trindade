import '@testing-library/jest-dom/vitest';
import { loadLanguageBundle } from '../i18n/config';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach } from 'vitest';
import { resetActiveStorageUser, setActiveStorageUser } from '../lib/user-storage';

// Los dos idiomas en memoria para la suite: la aplicación los carga bajo demanda, y una prueba que cambia de idioma
// no debería esperar un chunk. En producción sigue entrando sólo el activo.
beforeAll(async () => {
  await loadLanguageBundle('pt-BR');
  await loadLanguageBundle('es');
});

// Testing Library cleans up after each test only when the runner exposes globals; this lane does not,
// so the unmount is explicit and every test starts from an empty document.
// Fase 3 (9A): el estado local vive bajo el namespace de su dueño. La suite
// actúa como la cuenta 1 (la de los mocks de auth) salvo que una prueba fije
// otro usuario; sin esto, las escrituras sin dueño se descartan a propósito.
// The web's ERP dispatch flows are written for iPhone + Scriptable. Tests run as that device by default so a
// flow that expects a ticket stays a supported-device flow; tests for desktop/unknown inject DeviceProvider.
const TEST_IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

beforeEach(() => {
  setActiveStorageUser(1);
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: TEST_IPHONE_UA });
});

afterEach(() => {
  cleanup();
  resetActiveStorageUser();
});
