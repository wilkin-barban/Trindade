import { expect, test } from '@playwright/test';
import { IPHONE_UA, getE2EIdentities, goToProtected } from './auth-helpers';

/** D3 en 390 px: tokens de contraste/microtexto, fecha localizada y Estoque degradado. */
test.use({ viewport: { width: 390, height: 844 }, userAgent: IPHONE_UA });

test.describe('diseño D3 en el teléfono', () => {
  test('Dashboard muestra la fecha localizada, nunca ISO cruda', async ({ page }) => {
    await goToProtected(page, '/dashboard', (await getE2EIdentities(page)).admin);
    const date = page.getByTestId('active-schedule-date');
    await expect(date).toBeVisible({ timeout: 15000 });
    await expect(date).not.toHaveText(/^\d{4}-\d{2}-\d{2}$/);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: 'test-results/design-d3-dashboard-390.png' });
  });

  test('Estoque degradado: aviso visible, sincronizar no primario, sin badges verdes', async ({ page }) => {
    await goToProtected(page, '/estoque', (await getE2EIdentities(page)).admin);
    await expect(page.getByTestId('estoque-non-operational')).toBeVisible({ timeout: 15000 });
    const sync = page.getByTestId('estoque-sync-erp');
    await expect(sync).toBeVisible();
    // Secundario (outline): fondo blanco, no el azul primario.
    const bg = await sync.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).toBe('rgb(255, 255, 255)');
    const greenBadges = await page
      .locator('[data-testid^="delta-badge-"]')
      .evaluateAll((els) =>
        els.filter((el) => /emerald|green/.test(el.className)).length,
      );
    expect(greenBadges).toBe(0);
    await page.screenshot({ path: 'test-results/design-d3-estoque-390.png' });
  });
});
