import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

/**
 * Fase D3 (diseño web): guardas del sistema visual.
 *
 * Lo que la auditoría encontró no puede volver por la puerta de atrás: microtexto
 * bajo 12px, `window.confirm/prompt/alert` como sistema de mensajes, Estoque con
 * botón primario o badges verdes, y la fecha ISO cruda del Dashboard.
 */
const src = new URL('..', import.meta.url).pathname;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const sources = walk(src).filter(
  (path) => /\.(tsx|ts)$/.test(path) && !/\.test\.(tsx|ts)$/.test(path) && !path.includes('__e2e__'),
);

describe('diseño D3 web', () => {
  it('ningún texto por debajo de 12px', () => {
    for (const path of sources) {
      const text = readFileSync(path, 'utf8');
      assert.equal(/text-\[(?:10|11)px\]/.test(text), false, path);
    }
  });

  it('ningún window.confirm/prompt/alert: un solo sistema de mensajes y diálogos', () => {
    for (const path of sources) {
      const text = readFileSync(path, 'utf8');
      assert.equal(/window\.(confirm|prompt|alert)\(/.test(text), false, path);
    }
  });

  it('tokens de contraste, radio y sombra viven en tailwind.config', () => {
    const config = readFileSync(join(src, '..', 'tailwind.config.ts'), 'utf8');
    for (const token of ["400: '#6b7280'", "600: '#15803d'", "600: '#047857'", 'borderRadius', 'boxShadow']) {
      assert.ok(config.includes(token), token);
    }
  });

  it('Estoque degradado: sincronizar secundario y sin badges verdes', () => {
    const estoque = readFileSync(join(src, 'pages/EstoquePage.tsx'), 'utf8');
    const sync = estoque.slice(estoque.indexOf('estoque-sync-erp') - 400, estoque.indexOf('estoque-sync-erp'));
    assert.ok(sync.includes('variant="outline"'), 'sync no es primario');
    assert.equal(/bg-emerald-100|bg-green-100/.test(estoque), false);
  });

  it('Dashboard no muestra la fecha ISO cruda', () => {
    const dashboard = readFileSync(join(src, 'pages/DashboardPage.tsx'), 'utf8');
    assert.ok(dashboard.includes('formatLocalizedDate(summary.activeScheduleDate'));
  });
});
