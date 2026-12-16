import { expect, test, type Page } from '@playwright/test';
import { getE2EIdentities, loginViaApi } from './auth-helpers';

/**
 * Caso Salida #66: una salida incierta muestra un solo panel de alerta y el
 * botón de verificar a ancho completo; otra ya verificada ausente muestra
 * «Enviar ao ERP» para el mismo movimiento. Mocks locales, sin ERP real, en
 * teléfono (390) y escritorio (1440).
 */
function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

async function mockSalida(page: Page, userId: number): Promise<void> {
  const date = today();
  const base = {
    movement_date: date,
    user_id: userId,
    username: 'wilkin',
    display_name: 'Wilkin',
    created_at: `${date}T11:27:00.000Z`,
    photos: [],
    total_units: 6,
    reconciliation: { status: 'pending', ent_lans: [], matched_item_ids: [] },
    erp: { status: 'failed', message: 'deadlock', sentAt: null },
  };
  const uncertain = {
    ...base,
    id: 66,
    items: [
      {
        id: 660,
        product_code: '1673',
        product_name: 'GORDURA VEGETAL',
        block: 'materia-prima',
        quantity: 6,
        position: 0,
      },
    ],
    erp_uncertain_item_ids: [660],
    erp_blocked_item_ids: [660],
    erp_verified_absent_item_ids: [],
  };
  const verifiedAbsent = {
    ...base,
    id: 67,
    items: [
      {
        id: 670,
        product_code: '1673',
        product_name: 'GORDURA VEGETAL',
        block: 'materia-prima',
        quantity: 6,
        position: 0,
      },
    ],
    erp_uncertain_item_ids: [],
    erp_blocked_item_ids: [],
    erp_verified_absent_item_ids: [670],
  };
  await page.route('**/api/salida/history**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ days: [{ date, total_units: 12, movements: [uncertain, verifiedAbsent] }] }),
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
  test.describe(`Salida incierta visual ${width}px`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 } });

    test('un panel incierto, verificar completo y Enviar ao ERP tras ausencia probada', async ({ page }) => {
      const identities = await getE2EIdentities(page);
      const login = await loginViaApi(page, identities.admin);
      await mockSalida(page, login.user.id);

      await page.goto('/salida-history');

      const panel = page.getByTestId('salida-trip-uncertain-66');
      await expect(panel).toBeVisible();
      await expect(panel).toContainText('Envio não confirmado');
      await expect(page.getByTestId('salida-locked-66')).toHaveCount(0);
      await expect(page.getByTestId('salida-resend-66')).toHaveCount(0);

      const verify = page.getByTestId('salida-verify-66');
      await expect(verify).toBeVisible();
      await expect(verify).toContainText('Verificar no ERP');

      await expect(page.getByTestId('salida-verified-absent-67')).toBeVisible();
      const send = page.getByTestId('salida-resend-67');
      await expect(send).toBeVisible();
      await expect(send).toContainText('Enviar ao ERP');
      await expect(page.getByTestId('salida-verify-67')).toHaveCount(0);

      for (const button of [verify, send]) {
        const fits = await button.evaluate(
          (element) => element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight + 1,
        );
        expect(fits).toBe(true);
        if (width === 390) {
          const box = await button.boundingBox();
          expect(box?.width ?? 0).toBeGreaterThan(300);
        }
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `test-results/salida-uncertain-${width}.png`, fullPage: true });
    });
  });
}
