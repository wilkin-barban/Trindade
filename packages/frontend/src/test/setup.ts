import '@testing-library/jest-dom/vitest';
import { loadLanguageBundle } from '../i18n/config';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeAll } from 'vitest';

// Los dos idiomas en memoria para la suite: la aplicación los carga bajo demanda, y una prueba que cambia de idioma
// no debería esperar un chunk. En producción sigue entrando sólo el activo.
beforeAll(async () => {
  await loadLanguageBundle('pt-BR');
  await loadLanguageBundle('es');
});

// Testing Library cleans up after each test only when the runner exposes globals; this lane does not,
// so the unmount is explicit and every test starts from an empty document.
afterEach(() => {
  cleanup();
});
