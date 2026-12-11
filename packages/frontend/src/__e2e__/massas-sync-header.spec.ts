import { expect, test } from '@playwright/test';
import { loginAsAeroOwner } from './aero-owner';

/**
 * The history date selector remains usable without a manual sync control.
 */

/** The plant's day, not the browser's: the server closes on São Paulo's clock. */
function today(): string {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(new Date());
  const pick = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

test.use({ viewport: { width: 375, height: 667 } });

test.describe('sync in the history', () => {
  test('keeps the day selector without manual sync or its timestamp', async ({ page }) => {
    await loginAsAeroOwner(page);
    await page.goto('/massas-history');
    const date = today();
    await page.locator('[data-testid="massas-history-date"]').fill(date);
    await expect(page.locator('[data-testid="massas-history-date"]')).toHaveValue(date);
    await expect(page.locator('[data-testid="massas-sync-erp"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="massas-last-sync"]')).toHaveCount(0);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  /**
   * A closed day keeps its mirror, not its button.
   *
   * Yesterday is already recorded and the API refuses to reopen it, so offering "Sincronizar com ERP" there
   * would promise a write that comes back as 409. The row disappears with the button: an action that cannot
   * run is not explained by dimming it, it is simply not offered.
   */
  test('the sync action is not offered on a past day', async ({ page }) => {
    await loginAsAeroOwner(page);
    await page.goto('/massas-history');

    const yesterday = new Date(`${today()}T12:00:00Z`);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const past = yesterday.toISOString().slice(0, 10);

    await page.locator('[data-testid="massas-history-date"]').fill(past);
    await expect(page.locator('[data-testid="massas-history-date"]')).toHaveValue(past);

    await expect(page.locator('[data-testid="massas-sync-erp"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="massas-sync-header"]')).toHaveCount(0);

    // The selected past day remains visible even though synchronization is not offered.
    await expect(page.locator('[data-testid="massas-history-date"]')).toHaveValue(past);
  });
});
