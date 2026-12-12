import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { i18nReady } from './i18n/config';
import './index.css';

const root = document.getElementById('root');

if (!root) {
  throw new Error('Root element not found. Ensure index.html contains <div id="root"></div>.');
}

// Se monta cuando el bundle del idioma activo está registrado: en portugués es inmediato, en español espera su
// chunk chico. Montar antes dejaba ver claves crudas por un instante.
void i18nReady.then(() => {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
});
