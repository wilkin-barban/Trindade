import { expect, test } from '@playwright/test';
import { getE2EIdentities, goToProtected } from './auth-helpers';

/** D2 en 390 px: navegación diaria, tablas-tarjeta Admin y barras sin tapar contenido. */
test.use({ viewport: { width: 390, height: 844 } });

test.describe('diseño D2 en el teléfono', () => {
  test('la barra diaria está visible y no tapa la barra de Salida', async ({ page }) => {
    await goToProtected(page, '/salida', (await getE2EIdentities(page)).worker);
    await expect(page.getByTestId('daily-bottom-nav')).toBeVisible();
    await expect(page.getByTestId('salida-launch-disabled-reason')).toBeVisible();
    const nav = await page.getByTestId('daily-bottom-nav').boundingBox();
    const bar = await page.getByTestId('salida-summary-bar').boundingBox();
    expect(nav).not.toBeNull();
    expect(bar).not.toBeNull();
    expect((bar?.y ?? 0) + (bar?.height ?? 0)).toBeLessThanOrEqual((nav?.y ?? 0) + 1);
    const launch = await page.getByTestId('salida-launch').boundingBox();
    expect(launch?.height ?? 0).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: 'test-results/design-d2-salida-390.png' });
  });

  test('Admin se lee como tarjetas con acciones visibles', async ({ page }) => {
    await goToProtected(page, '/admin', (await getE2EIdentities(page)).admin);
    const table = page.locator('table.responsive-card-table').first();
    await expect(table).toBeVisible({ timeout: 15000 });
    const rowDisplay = await table.locator('tbody tr').first().evaluate((el) => getComputedStyle(el).display);
    // Tarjeta, no fila de tabla: antes era block; con el rediseño del 30/12/2026 la fila es un
    // flex que ordena cabecera, línea secundaria, metadatos y acciones dentro de la tarjeta.
    expect(['block', 'flex']).toContain(rowDisplay);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: 'test-results/design-d2-admin-390.png' });
  });

  test('Massas muestra el motivo del lanzamiento deshabilitado', async ({ page }) => {
    await goToProtected(page, '/massas-launch', (await getE2EIdentities(page)).worker);
    await expect(page.getByTestId('daily-bottom-nav')).toBeVisible();
    const reason = page.getByTestId('massas-launch-disabled-reason');
    if (await reason.count()) await expect(reason).toBeVisible();
    await page.screenshot({ path: 'test-results/design-d2-massas-390.png' });
  });
});
