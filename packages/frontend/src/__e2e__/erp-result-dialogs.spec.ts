import { expect, test } from '@playwright/test';
import { IPHONE_UA, getE2EIdentities, loginViaApi } from './auth-helpers';
import { AERO_OWNER, acceptVaultReauth, ensureAeroOwner } from './aero-owner';

/**
 * The verdicts of the two actions that leave the app.
 *
 * The phone runs Scriptable, so both come back as a URL, not as a screen. What matters to the plant is
 * that returning to the page says what happened and that the window can be closed with a thumb.
 */
const API = 'http://localhost:3099/api';

/** Eleven readable movements dated for the day the plant is querying. */
function movementsAnswer(success: boolean, day: string) {
  const seats = Array.from({ length: 11 }, (_, index) => ({
    ENT_LAN: 20000 + index,
    PRO_COD: '001192',
    PRO_DES: 'MASSA QUADRADA',
    PRO_QTD: 15,
    ENT_DTA: day,
    ENT_USU: 'WILKIN',
    ENTSAI: 'E',
  }));
  return JSON.stringify(success ? { success: true, data: seats } : { success: false, message: 'Firebird indisponível' });
}

function movementsCallbackUrl(success: boolean, day: string) {
  const params = new URLSearchParams({
    date: day,
    aero_attempt: 'e2e-movimentos-attempt',
    aero_action: 'movimentos',
    aero_data: movementsAnswer(success, day),
    aero_bridge: '2.3.0',
  });
  return `/massas-history?${params}`;
}

async function serverDay(page: import('@playwright/test').Page, token: string): Promise<string> {
  const response = await page.request.get(`${API}/reports/receipts`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.ok()).toBeTruthy();
  const { date } = await response.json();
  expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  return date;
}

test.use({ viewport: { width: 375, height: 667 }, userAgent: IPHONE_UA });

test.describe('result dialogs on a phone screen', () => {
  test('the movements sync says how many seats came back, and closes with a thumb', async ({ page }) => {
    const identities = await getE2EIdentities(page);
    const { token } = await loginViaApi(page, identities.worker);
    const day = await serverDay(page, token);

    // Fase 2: el callback nombra el attempt guardado y el espejo se confirma desde el ticket;
    // el servidor (interceptado aquí) devuelve los conteos que la ventana muestra.
    await page.addInitScript((date) => {
      const uid = JSON.parse(localStorage.getItem('auth_user') || '{}').id;
      localStorage.setItem(
        typeof uid === 'number' ? `trindade.user.${uid}.trindade.aero.pending-attempt.v1` : 'trindade.aero.pending-attempt.v1',
        JSON.stringify({ action: 'movimentos', attemptId: 'e2e-movimentos-attempt', startedAt: Date.now(), date }),
      );
    }, day);
    await page.route('**/api/integration/aero/movements/from-ticket', async (route) => {
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          saved: 11, skipped: 0, massas: 11, insumos: 0, snapshotId: 1,
          sourceKind: 'bridge_ticket', attemptId: 'e2e-movimentos-attempt', date: day, sides: ['E'],
        }),
      });
    });

    await page.goto(movementsCallbackUrl(true, day));

    const dialog = page.locator('[data-testid="aero-sync-result-modal"]');
    await expect(dialog).toBeVisible();
    // Eleven seats, all of them dough: the window counts the masses lens, not the raw answer.
    await expect(dialog).toContainText('Massas Sincronizadas');
    await expect(page.locator('[data-testid="aero-result-message"]')).toHaveText(
      /11 linhas de massa lidas do ERP para \d{2}\/\d{2}\/\d{4}\./,
    );

    const close = page.locator('[data-testid="aero-result-close"]');
    expect((await close.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    // The dialog never spills sideways on the narrowest phone we support.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);

    await close.click();
    await expect(dialog).toHaveCount(0);
  });

  test('the movements sync reports the failure the ERP gave, not an empty day', async ({ page }) => {
    const identities = await getE2EIdentities(page);
    const { token } = await loginViaApi(page, identities.worker);

    await page.goto(movementsCallbackUrl(false, await serverDay(page, token)));

    const dialog = page.locator('[data-testid="aero-sync-result-modal"]');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Falha ao Sincronizar');
    await expect(page.locator('[data-testid="aero-result-message"]')).toContainText(
      'Não foi possível ler as massas do ERP',
    );
    // The company's own words, kept as written.
    await expect(page.locator('[data-testid="aero-result-hint"]')).toContainText('Firebird indisponível');
  });

  test('the connection test asks for a ticket and shows the verdict the shortcut returns', async ({ page }) => {
    // The integration lives in the admin area now, so the run needs that account to exist (S11).
    await ensureAeroOwner(page);
    await loginViaApi(page, AERO_OWNER);
    await acceptVaultReauth(page);
    await page.goto('/admin');
    await page.locator('[data-testid="admin-tab-integration"]').click();
    await expect(page.locator('[data-testid="admin-integration-tab"]')).toBeVisible();

    // The panel is the page in its own tab, so the fields are already there: no accordion to open first.
    const urlField = page.locator('[data-testid="aero-ws-url"]');
    await expect(urlField).toBeVisible();
    await expect(urlField).toHaveValue('http://192.168.25.250:1453/api');
    await expect(urlField).toBeDisabled();
    await page.locator('[data-testid="aero-ws-user"]').fill('wilkin');
    await page.locator('[data-testid="aero-ws-pass"]').fill('segredo');
    await page.locator('[data-testid="aero-current-password"]').fill(AERO_OWNER.password);
    await page.locator('[data-testid="aero-save"]').click();
    await expect(page.getByText(/guardada en el servidor|guardada no servidor/i).first()).toBeVisible();

    // The page cannot reach the plant's LAN, so it no longer probes: it asks for a `test` ticket and the
    // script is the one that calls `/usuarios`. Chromium cannot open a scriptable:// URL, and that is fine:
    // what is asserted is the ticket, which is the whole hand-off.
    const ticket = page.waitForResponse(
      (response) => response.url().includes('/bridge-tickets') && response.request().method() === 'POST',
    );
    await page.locator('[data-testid="aero-test"]').click();
    const issued = await ticket;
    expect(issued.status()).toBe(201);
    expect((issued.request().postDataJSON() as { action?: string }).action).toBe('test');

    // The verdict travels back in the return URL, exactly as the shortcut would deliver it.
    const answer = encodeURIComponent(JSON.stringify({ success: false, message: 'Firebird indisponível' }));
    const callbackUrl = `/admin?tab=integration&aero_action=test&aero_data=${answer}`;
    // The click set `window.location` to `scriptable://`, and Chromium cancels that navigation when the next one
    // starts; the cancellation can surface as ERR_ABORTED on this goto. One retry, and only for that case.
    await page.goto(callbackUrl).catch(() => page.goto(callbackUrl));

    const dialog = page.locator('[data-testid="aero-test-result-modal"]');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(/Falha no Teste|Falla en la Prueba/);

    const close = page.locator('[data-testid="aero-result-close"]');
    expect((await close.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await close.click();
    await expect(dialog).toHaveCount(0);
  });

  test('the launch result points at the mirror once the company confirmed the entry', async ({ page }) => {
    const identities = await getE2EIdentities(page);
    await loginViaApi(page, identities.worker);

    const answer = encodeURIComponent(JSON.stringify({ success: true, message: 'Lançamento confirmado no ERP' }));
    await page.goto(`/massas-history?aero_action=entrada&aero_data=${answer}`);

    const dialog = page.locator('[data-testid="massa-result-modal"]');
    await expect(dialog).toBeVisible();
    // La lectura del día la hace la página al cerrar: el aviso ya no manda a actualizar nada a mano.
    await expect(page.locator('[data-testid="massa-result-mirror-hint"]')).toContainText(
      /lê o dia|lee el día/,
    );
    await expect(page.locator('[data-testid="massa-result-mirror-hint"]')).not.toContainText(
      /Atualize a aba|Actualizá la pestaña/,
    );
  });

  test('a launch the company refused does not promise a seat', async ({ page }) => {
    const identities = await getE2EIdentities(page);
    await loginViaApi(page, identities.worker);

    const answer = encodeURIComponent(JSON.stringify({ success: false, message: 'Firebird indisponível' }));
    await page.goto(`/massas-history?aero_action=entrada&aero_data=${answer}`);

    await expect(page.locator('[data-testid="massa-result-modal"]')).toBeVisible();
    await expect(page.locator('[data-testid="massa-result-mirror-hint"]')).toHaveCount(0);
  });
});
