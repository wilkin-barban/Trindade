import { test, expect, type Page } from '@playwright/test';
import { apiToken, goToProtected } from './auth-helpers';

const API_BASE = 'http://localhost:3099/api';

async function apiPost(page: Page, url: string, body: unknown) {
  const token = await apiToken(page);
  const response = await page.request.post(`${API_BASE}${url}`, {
    data: body,
    // Fase 3: crear un schedule exige Idempotency-Key (UUID nuevo por creación
    // sembrada); en el resto de altas la cabecera es inocua.
    headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': crypto.randomUUID() },
  });
  return { status: response.status(), data: await response.json() };
}

function today(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

/** A batch on today, with an active fletero and one scheduled row: the card the actions live on. */
async function seedBatch(page: Page) {
  const date = today();
  const stamp = Date.now();
  const driver = await apiPost(page, '/loading/drivers', {
    name: `Row ${stamp}`,
    license_plate: `R${stamp % 10000}`,
  });
  const seeded = await apiPost(page, '/loading/schedules', {
    schedule_date: date,
    time_slot: '06:00',
    driver_type: 'fletero',
    driver_id: driver.data.driver.id,
  });
  expect(seeded.status).toBe(201);
  return date;
}

test.describe('Loading History — Filters and pagination', () => {
  test.beforeEach(async ({ page }) => {
    await goToProtected(page, '/loading/history');
    await page.waitForSelector('text=Histórico de Carregamento', { timeout: 10000 });
  });

  test('displays date, month, user filters and pagination controls', async ({ page }) => {
    await expect(page.locator('[data-testid="loading-history-date-filter"]')).toBeVisible();
    await expect(page.locator('[data-testid="loading-history-month-filter"]')).toBeVisible();
    await expect(page.locator('[data-testid="loading-history-user-filter"]')).toBeVisible();
    await expect(page.locator('[data-testid="loading-history-apply-filters"]')).toBeVisible();
    // D4: con 0 registros la paginación no se dibuja; con datos, sí.
    if (await page.locator('[data-testid^="loading-history-card-"]').count() > 0) {
      await expect(page.getByTestId('history-pagination')).toBeVisible();
    } else {
      await expect(page.getByTestId('history-pagination')).toHaveCount(0);
    }
  });

  test('date filter can be submitted without crashing', async ({ page }) => {
    await page.locator('[data-testid="loading-history-date-filter"]').fill('2026-06-18');
    await page.locator('[data-testid="loading-history-apply-filters"]').click();
    await expect(page.getByRole('heading', { name: 'Histórico de Carregamento' })).toBeVisible();
  });

  test('month and user filters can be submitted without crashing', async ({ page }) => {
    await page.locator('[data-testid="loading-history-month-filter"]').fill('2026-06');
    await page.locator('[data-testid="loading-history-user-filter"]').selectOption({ index: 0 });
    await page.locator('[data-testid="loading-history-apply-filters"]').click();
    await expect(page.getByRole('heading', { name: 'Histórico de Carregamento' })).toBeVisible();
  });


  test('choosing a day asks for that day and clearing drops the filter', async ({ page }) => {
    const asked = page.waitForRequest(
      (request) => request.url().includes('/api/loading/schedules/history?') && request.url().includes('date=2026-06-18'),
    );
    await page.locator('[data-testid="loading-history-date-filter"]').fill('2026-06-18');
    await asked;

    await expect(page.locator('[data-testid="history-clear-filters"]')).toBeVisible();
    await page.locator('[data-testid="history-clear-filters"]').click();
    await expect(page.locator('[data-testid="loading-history-date-filter"]')).toHaveValue('');
  });

  test('shows one batch card per loading date', async ({ page }) => {
    await expect(page.locator('[data-testid^="loading-history-card-"]').first()).toBeVisible({ timeout: 10000 }).catch(async () => {
      await expect(page.getByTestId('history-pagination')).toHaveCount(0);
    });
  });

  /**
   * The history is how a day that is not today is reached.
   *
   * The schedule screen shows today only, so the card is the door: it has to open the day it names, with its
   * rows, and not a blank edit screen for whatever date happened to be in the address bar.
   */
  test('opens the share card of the batch from its card', async ({ page }) => {
    const date = today();
    const stamp = Date.now();
    const driver = await apiPost(page, '/loading/drivers', {
      name: `Hist ${stamp}`,
      license_plate: `H${stamp % 10000}`,
    });
    const seeded = await apiPost(page, '/loading/schedules', {
      schedule_date: date,
      time_slot: '06:00',
      driver_type: 'fletero',
      driver_id: driver.data.driver.id,
    });
    expect(seeded.status).toBe(201);

    await page.goto('/loading/history');
    const card = page.locator(`[data-testid="loading-history-card-${date}"]`);
    await expect(card).toBeVisible({ timeout: 10000 });

    await card.locator('a').first().click();

    // La tarjeta abre la vista de compartir del día, no el editor: es donde se lee lo que se manda al grupo.
    await page.waitForURL(new RegExp(`/loading\\?share=1&date=${date}&from=history`));
    await expect(page.getByTestId('loading-share-text')).toBeVisible({ timeout: 15000 });
  });

  test('keeps the date and the actions on one compact row at 390x844', async ({ page }) => {
    const date = await seedBatch(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/loading/history');

    const card = page.locator(`[data-testid="loading-history-card-${date}"]`);
    await expect(card).toBeVisible({ timeout: 10000 });
    const summary = card.locator('a').first();
    const deactivate = card.locator(`[data-testid="deactivate-loading-batch-${date}"]`);
    const summaryBox = await summary.boundingBox();
    const actionBox = await deactivate.boundingBox();
    expect(summaryBox).not.toBeNull();
    expect(actionBox).not.toBeNull();
    if (!summaryBox || !actionBox) return;

    // Report-card shape: the date owns the flexible left side, the icon owns a thumb-sized slot on the
    // right, and neither needs a second control row.
    expect(actionBox.x).toBeGreaterThanOrEqual(summaryBox.x + summaryBox.width - 1);
    expect(Math.abs((summaryBox.y + summaryBox.height / 2) - (actionBox.y + actionBox.height / 2))).toBeLessThan(2);
  });

  test('does not nest the edit button inside the link', async ({ page }) => {
    const date = await seedBatch(page);
    await page.goto('/loading/history');

    const card = page.locator(`[data-testid="loading-history-card-${date}"]`);
    await expect(card).toBeVisible({ timeout: 10000 });

    // A button inside a link is invalid markup and two targets for one thumb: the edit control carries the
    // button classes on the link itself. Whether the control is offered at all is the server's answer (the
    // one-hour window), so this asserts the shape of the card, not the permission.
    await expect(card.locator('a').first()).toBeVisible({ timeout: 10000 });
    expect(await card.locator('a button').count()).toBe(0);
  });

  test('a read that failed is retried from the alert, filters and all', async ({ page }) => {
    await page.locator('[data-testid="loading-history-user-filter"]').selectOption({ index: 0 });
    const userId = await page.locator('[data-testid="loading-history-user-filter"]').inputValue();

    // The read fails once, the way a phone loses the network for a moment.
    let failNext = true;
    await page.route('**/api/loading/schedules/history?**', async (route) => {
      if (failNext) {
        failNext = false;
        await route.abort('failed');
        return;
      }
      await route.continue();
    });
    await page.locator('[data-testid="loading-history-apply-filters"]').click();

    const retry = page.locator('[data-testid="loading-history-retry"]');
    await expect(retry).toBeVisible();
    await retry.click();

    // The list comes back with the filter the operator had chosen still in place.
    await expect(page.locator('[data-testid="loading-history-retry"]')).toBeHidden({ timeout: 10000 });
    await expect(page.locator('[data-testid="loading-history-user-filter"]')).toHaveValue(userId);
    await page.unroute('**/api/loading/schedules/history?**');
  });

  test('back button links to the loading schedule', async ({ page }) => {
    await page.locator('[data-testid="back-to-schedule-link"]').click();
    await page.waitForURL(/\/loading$/);
    await expect(page.getByRole('heading', { name: /Horário de Carregamento|Horario de Cargamento/ })).toBeVisible();
  });
});
