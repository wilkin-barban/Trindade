import { expect, test, type Page } from '@playwright/test';
import { getE2EIdentities, loginViaApi } from './auth-helpers';

/**
 * Fase 3 web: comprobación visual con mocks locales (sin ERP real) de los
 * flujos tocados —bloqueo/progreso multi-viaje de Salida y reauth del vault—
 * en teléfono (390) y escritorio (1440). Las capturas quedan en
 * test-results/phase3-*.png para revisarlas; las aserciones fijan que el
 * progreso, el bloqueo y la reauth se ven sin desborde horizontal.
 */
function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

async function mockSalida(page: Page, userId: number): Promise<void> {
  const date = today();
  const movement = {
    id: 7,
    movement_date: date,
    user_id: userId,
    username: 'wilkin',
    display_name: 'Wilkin',
    created_at: `${date}T11:00:00.000Z`,
    items: Array.from({ length: 19 }, (_, index) => ({
      id: index + 1,
      product_code: `P${index + 1}`,
      product_name: `Producto ${index + 1}`,
      block: 'embalagens',
      quantity: 1,
      position: index,
    })),
    photos: [],
    total_units: 19,
    reconciliation: { status: 'partial', ent_lans: [41001], matched_item_ids: [1, 2, 3, 4, 5, 6, 7, 8] },
    erp: { status: 'partial', message: null, sentAt: `${date}T11:01:00.000Z` },
  };
  await page.addInitScript(
    ({ key, value }) => window.localStorage.setItem(key, value),
    {
      key: `trindade.user.${userId}.trindade.salida.outbox.v1`,
      value: JSON.stringify([
        {
          movementId: 7,
          date,
          trips: [
            { action: 'saida', itemIds: [9, 10, 11, 12, 13, 14, 15, 16] },
            { action: 'saida', itemIds: [17, 18, 19] },
          ],
          startedAt: `${date}T11:00:00.000Z`,
          retryState: 'ready',
          attemptId: 'attempt-visual',
          claimedItemIds: [1, 2, 3, 4, 5, 6, 7, 8],
          totalTrips: 3,
          completedTrips: 1,
        },
      ]),
    },
  );
  await page.route('**/api/salida/history**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ days: [{ date, total_units: 19, movements: [movement] }] }),
    }),
  );
  await page.route('**/api/integration/aero/movements**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ date, movements: [] }),
    }),
  );
}

for (const width of [390, 1440]) {
  test.describe(`Fase 3 visual ${width}px`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 } });

    test('Salida muestra progreso multi-viaje y bloqueo; el vault pide reauth', async ({ page }) => {
      const identities = await getE2EIdentities(page);
      const login = await loginViaApi(page, identities.admin);
      await mockSalida(page, login.user.id);

      await page.goto('/salida-history');
      await expect(page.getByTestId('salida-trip-progress-7')).toBeVisible();
      await expect(page.getByTestId('salida-locked-7')).toBeVisible();
      await expect(page.getByTestId('salida-resend-7')).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `test-results/phase3-salida-${width}.png`, fullPage: true });

      await page.goto('/admin');
      await page.locator('[data-testid="admin-tab-integration"]').click();
      await expect(page.locator('[data-testid="aero-current-password"]')).toBeVisible();
      await expect(page.locator('[data-testid="aero-current-password"]')).toHaveValue('');
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `test-results/phase3-reauth-${width}.png`, fullPage: true });
    });
  });
}
