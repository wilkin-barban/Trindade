import { expect, test } from '@playwright/test';
import { AERO_OWNER, loginAsAeroOwner, openErpSession } from './aero-owner';
import { loginViaApi } from './auth-helpers';

/**
 * The tab iOS opens when the shortcut comes back.
 *
 * The defect this file exists for: the ERP password lived in `sessionStorage`, which is per tab. The first tab
 * could read `/movimentoitem`; the tab the shortcut returned to could not, so it asked for the password again.
 * The vault moved the secret to the server, and what a second tab needs is only a ticket. Nothing here runs the
 * real iPhone shortcut: Chromium cannot, and pretending otherwise would be a lie. What is simulated is the one
 * thing the phone decides -- which tab receives the return URL -- and everything after it is the real app.
 */

const PASSWORD = 'senha-cofre-e2e';
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

test.use({ viewport: { width: 390, height: 844 }, userAgent: IPHONE_UA });

test.describe('the ERP vault across tabs', () => {
  test('a second tab does not expose the password or a history sync button', async ({ page, context }) => {
    await loginAsAeroOwner(page);

    // One save, in the admin panel, with the password typed exactly once.
    await openErpSession(page, PASSWORD);
    await expect(page.locator('[data-testid="aero-state"]')).toContainText(/Configurado|Configurado/i);

    // The browser keeps no copy of it, in either storage, and the legacy session key was purged.
    const storage = await page.evaluate(() => ({
      local: { ...localStorage },
      session: { ...sessionStorage },
      legacy: sessionStorage.getItem('trindade.aero.session.v1'),
    }));
    expect(JSON.stringify(storage)).not.toContain(PASSWORD);
    expect(storage.legacy).toBeNull();

    // The tab iOS opens: a fresh document of the same context. It shares `localStorage` (the session) but not
    // `sessionStorage`, which is precisely the condition that used to break this.
    const second = await context.newPage();
    await second.goto('/massas-history');

    await expect(second.locator('[data-testid="massas-sync-erp"]')).toHaveCount(0);
    await expect(second.getByText(/no está guardada en el servidor|não está guardada no servidor/)).toHaveCount(0);
    const stillNoSecret = await second.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
    expect(stillNoSecret).not.toContain(PASSWORD);
  });

  test('a new session reuses the vault instead of emptying it', async ({ page }) => {
    await loginAsAeroOwner(page);
    await openErpSession(page, PASSWORD);

    // Signing in again is a new session with a new token and no session password: the vault is the only thing
    // that can answer, and it must still be configured.
    await loginViaApi(page, AERO_OWNER);
    await page.goto('/admin');
    await page.locator('[data-testid="admin-tab-integration"]').click();

    await expect(page.locator('[data-testid="aero-state"]')).toContainText(/Configurado/i);
    await expect(page.getByText(/guardada en el servidor|guardada no servidor/i).first()).toBeVisible();
    await expect(page.locator('[data-testid="aero-ws-pass"]')).toHaveValue('');
  });
});
