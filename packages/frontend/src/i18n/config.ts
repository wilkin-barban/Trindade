import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import ptBR from './locales/pt-BR.json';

/**
 * Los idiomas que la aplicación habla, y cuál se registra en el arranque.
 *
 * Antes se importaban los dos JSON de forma estática: ~17,5 KB gzip de portugués más ~17,7 KB de español en el
 * primer byte, de los cuales se usaba uno. Ahora el activo se registra en `init()` y el otro llega bajo demanda.
 * Los dos archivos comparten claves -- lo fija `i18n-parity` --, así que el fallback no necesita estar antes del
 * primer pintado: cuando el activo es español se prefetchea en cuanto la página queda ociosa.
 */
export const SUPPORTED_LANGUAGES = ['pt-BR', 'es'] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];
export const FALLBACK_LANGUAGE: SupportedLanguage = 'pt-BR';
/** La misma clave que usa el detector para guardar la elección, para leerla antes de `init()`. */
export const LANGUAGE_STORAGE_KEY = 'i18nextLng';

/** Cualquier etiqueta del navegador, reducida a los dos idiomas que existen acá. */
export function normalizeLanguage(value: string | null | undefined): SupportedLanguage | null {
  if (!value) return null;
  const lower = value.trim().toLowerCase();
  if (lower.startsWith('es')) return 'es';
  if (lower.startsWith('pt')) return 'pt-BR';
  return null;
}

/** La precedencia que el detector ya anunciaba: lo guardado, después el navegador, y pt-BR de piso. */
export function detectLanguage(): SupportedLanguage {
  // El módulo también se importa desde la lane de node, donde no hay `window`: ahí manda el piso.
  if (typeof window === 'undefined') return FALLBACK_LANGUAGE;
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
  } catch {
    // Almacenamiento bloqueado: se decide por el navegador, como si no hubiera preferencia.
  }
  return normalizeLanguage(stored) ?? normalizeLanguage(window.navigator?.language) ?? FALLBACK_LANGUAGE;
}

const loaders: Record<SupportedLanguage, () => Promise<{ default: Record<string, unknown> }>> = {
  'pt-BR': () => import('./locales/pt-BR.json'),
  es: () => import('./locales/es.json'),
};

/**
 * Trae el bundle que falte y lo registra.
 *
 * Se llama al cambiar de idioma, y también después del primer pintado cuando el activo es español: el fallback
 * portugués no tiene que llegar antes que la pantalla, sólo antes de que haga falta.
 */
export async function loadLanguageBundle(language: string): Promise<void> {
  const target = normalizeLanguage(language);
  if (!target || i18n.hasResourceBundle(target, 'translation')) return;
  const module = await loaders[target]();
  i18n.addResourceBundle(target, 'translation', module.default, true, true);
}

/** Cambia de idioma con su bundle cargado: sin recarga y sin claves crudas en el camino. */
export async function changeLanguage(language: SupportedLanguage): Promise<void> {
  await loadLanguageBundle(language);
  await i18n.changeLanguage(language);
}

/**
 * El documento habla el idioma de la interfaz: `lang` para lectores de pantalla y
 * el título de la pestaña, sin restos en inglés. Se aplica al arrancar y en cada
 * cambio; el título sale del bundle ya cargado, nunca de una copia acá.
 */
export function applyDocumentLanguage(language: string): void {
  if (typeof document === 'undefined') return;
  const target = normalizeLanguage(language) ?? FALLBACK_LANGUAGE;
  document.documentElement.lang = target;
  const title = i18n.t('app.documentTitle', { lng: target });
  if (title && title !== 'app.documentTitle') document.title = title;
}

const initial = detectLanguage();

/**
 * El arranque de i18n, como promesa.
 *
 * `main.tsx` la espera antes de montar: el bundle del idioma activo tiene que estar registrado antes del primer
 * render o la pantalla muestra claves crudas por un instante. En portugués se resuelve en el acto -- ese bundle vino
 * en el mismo archivo -- y en español espera un chunk chico.
 */
// Cambiar de idioma por cualquier vía trae su bundle: la barra usa `changeLanguage`, pero una prueba o una
// pantalla futura pueden llamar a i18next directo y no queremos claves crudas.
i18n.on('languageChanged', (language) => {
  void loadLanguageBundle(language).then(() => applyDocumentLanguage(language));
});

export const i18nReady = i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    // Sólo el idioma activo: el otro se descarga cuando se pide.
    resources: initial === FALLBACK_LANGUAGE ? { [FALLBACK_LANGUAGE]: { translation: ptBR } } : {},
    lng: initial,
    fallbackLng: FALLBACK_LANGUAGE,
    interpolation: {
      escapeValue: false, // React already escapes
    },
    detection: {
      order: ['localStorage', 'navigator'],
      caches: ['localStorage'],
    },
  })
  .then(async () => {
    // El idioma activo, si no vino en el arranque.
    await loadLanguageBundle(initial);
    applyDocumentLanguage(initial);
    // Y el fallback, cuando la página ya no tiene trabajo urgente: existe enseguida de la primera pintada, sin
    // bloquearla.
    if (typeof window === 'undefined') return;
    const idle = (
      window as unknown as { requestIdleCallback?: (callback: () => void) => number }
    ).requestIdleCallback;
    const prefetchFallback = () => void loadLanguageBundle(FALLBACK_LANGUAGE);
    if (typeof idle === 'function') idle(prefetchFallback);
    else setTimeout(prefetchFallback, 1200);
  });

export default i18n;
