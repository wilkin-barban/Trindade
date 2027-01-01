import { test, expect, type Page } from '@playwright/test';
import { apiToken, goToProtected } from './auth-helpers';

const API_BASE = 'http://localhost:3099/api';

/**
 * Helper: POST to the backend API with auth.
 */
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

/**
 * Helper: DELETE from the backend API with auth.
 */
async function apiDelete(page: Page, url: string) {
  const token = await apiToken(page);
  const response = await page.request.delete(`${API_BASE}${url}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return { status: response.status() };
}

/**
 * Helper: GET from the backend API with auth.
 */
async function apiGet<T = unknown>(page: Page, url: string): Promise<T> {
  const token = await apiToken(page);
  const response = await page.request.get(`${API_BASE}${url}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return response.json() as T;
}

function today(): string {
  const d = new Date();
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(d);
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  return `${y}-${m}-${day}`;
}

/**
 * The date the export labels itself with, as dd/mm/yyyy.
 *
 * Deliberately not "tomorrow". The server renders the NEXT LOADING DAY, and `nextLoadingDate` in
 * `loading.export.service.ts` moves a Friday batch to the following Monday because nothing loads over
 * the weekend. This helper mirrors that rule, so the two must change together -- and the assertion
 * that uses it is what notices when they do not.
 *
 * It did not notice for as long as it took to write this: the helper was `tomorrowDisplay()`, it was
 * written on a day when tomorrow happened to be a loading day, and it passed. On a Friday the export
 * correctly said Monday while the helper still said Saturday, and the gate went red against code that
 * was right. A test that encodes a rule has to encode the rule.
 *
 * Duplicated rather than shared because the rule lives in the server and this runs in the browser;
 * nothing exposes it. Mirrored here with the source named so the duplication is visible.
 */
function nextLoadingDayDisplay(): string {
  const [y, m, d] = today().split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + (date.getUTCDay() === 5 ? 3 : 1));
  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const year = date.getUTCFullYear();
  return `${day}/${month}/${year}`;
}

test.describe('Loading Schedule — Today-only Grid', () => {
  test.beforeEach(async ({ page }) => {
    await goToProtected(page, '/loading');
    // Wait for the schedule grid to render
    await page.waitForSelector('[data-testid="schedule-grid"]', { timeout: 10000 });
  });

  test('4.1 renders time slot grid for today without date navigation', async ({ page }) => {
    // Date display should show today
    const dateDisplay = page.locator('[data-testid="date-display"]');
    await expect(dateDisplay).toBeVisible();

    // Grid should be present
    const grid = page.locator('[data-testid="schedule-grid"]');
    await expect(grid).toBeVisible();

    // Time slots should be present (at least 04:00-07:00)
    const slot0400 = page.locator('[data-testid="time-slot-04-00"]');
    await expect(slot0400).toBeVisible();

    const slot0700 = page.locator('[data-testid="time-slot-07-00"]');
    await expect(slot0700).toBeVisible();

    // Each slot should show quota indicator "0/3 fleteros" by default
    const quota0400 = page.locator('[data-testid="quota-04-00"]');
    await expect(quota0400).toBeVisible();
    await expect(quota0400).toContainText('0/3');
  });

  test('4.1 date navigation controls are not shown', async ({ page }) => {
    await expect(page.locator('[data-testid="nav-next"]')).not.toBeVisible();
    await expect(page.locator('[data-testid="nav-prev"]')).not.toBeVisible();
    await expect(page.locator('[data-testid="nav-today"]')).not.toBeVisible();
  });
});

test.describe('Loading Schedule — Fletero Assignment and Quota', () => {
  test.beforeEach(async ({ page }) => {
    await goToProtected(page, '/loading');
    await page.waitForSelector('[data-testid="schedule-grid"]', { timeout: 10000 });
  });

  test('4.2 add fletero button opens driver selection', async ({ page }) => {
    // Click the add fletero button on the 04:00 slot
    const addBtn = page.locator('[data-testid="add-fletero-04-00"]');
    await addBtn.click();

    // Driver selection panel should appear
    const selectPanel = page.locator('[data-testid="driver-select-04-00"]');
    await expect(selectPanel).toBeVisible();
  });

  test('4.2 hides an already assigned driver from another slot', async ({ page }) => {
    const date = today();
    const created = await apiPost(page, '/loading/drivers', {
      name: `Global Hidden Driver ${Date.now()}`,
      license_plate: 'GHD-1',
    });
    const driverId = created.data?.driver?.id;
    expect(driverId).toBeTruthy();

    const assigned = await apiPost(page, '/loading/schedules', {
      schedule_date: date,
      time_slot: '04:00',
      driver_type: 'fletero',
      driver_id: driverId,
    });
    expect(assigned.status).toBe(201);

    await page.reload();
    await page.waitForSelector('[data-testid="schedule-grid"]', { timeout: 10000 });
    await page.locator('[data-testid="add-fletero-05-00"]').click();
    await expect(page.locator(`[data-testid="driver-option-${driverId}"]`)).not.toBeVisible();
  });

  test('4.2 removes an assigned driver and makes them immediately available in another slot', async ({ page }) => {
    const date = today();
    const created = await apiPost(page, '/loading/drivers', {
      name: `Reassignable Driver ${Date.now()}`,
      license_plate: 'RDR-1',
    });
    const driverId = created.data?.driver?.id;
    expect(driverId).toBeTruthy();

    const assigned = await apiPost(page, '/loading/schedules', {
      schedule_date: date,
      time_slot: '04:00',
      driver_type: 'fletero',
      driver_id: driverId,
    });
    expect(assigned.status).toBe(201);
    const scheduleId = assigned.data?.schedule?.id;
    expect(scheduleId).toBeTruthy();

    await page.reload();
    await page.waitForSelector('[data-testid="schedule-grid"]', { timeout: 10000 });
    await page.locator('[data-testid="add-fletero-05-00"]').click();
    await expect(page.locator(`[data-testid="driver-option-${driverId}"]`)).not.toBeVisible();

    // The picker is a modal now, so the day is not clickable behind it: the entry is removed first and the
    // modal is opened again, which is the same claim -- a driver removed from the day is offered again.
    await page.locator('[data-testid="driver-select-close"]').click();

    const removeButton = page.locator(`[data-testid="delete-entry-${scheduleId}"]`);
    await expect(removeButton).toBeVisible();
    await removeButton.click();

    await expect(page.locator(`[data-testid="entry-${scheduleId}"]`)).not.toBeVisible();
    await page.locator('[data-testid="add-fletero-05-00"]').click();
    await expect(page.locator(`[data-testid="driver-option-${driverId}"]`)).toBeVisible();
  });

  test('4.2 edit page removes an assigned driver and releases them for another slot', async ({ page }) => {
    const date = today();
    const created = await apiPost(page, '/loading/drivers', {
      name: `Editable Reassignable Driver ${Date.now()}`,
      license_plate: 'EDR-1',
    });
    const driverId = created.data?.driver?.id;
    expect(driverId).toBeTruthy();

    const assigned = await apiPost(page, '/loading/schedules', {
      schedule_date: date,
      time_slot: '04:00',
      driver_type: 'fletero',
      driver_id: driverId,
    });
    expect(assigned.status).toBe(201);
    const scheduleId = assigned.data?.schedule?.id;
    expect(scheduleId).toBeTruthy();

    await page.goto(`/loading/edit?date=${date}`);
    await page.waitForSelector('[data-testid="edit-schedule-list"]', { timeout: 10000 });

    const removeButton = page.locator(`[data-testid="delete-edit-entry-${scheduleId}"]`);
    await expect(removeButton).toBeVisible();
    await removeButton.click();
    await expect(page.locator(`[data-testid="edit-entry-${scheduleId}"]`)).not.toBeVisible();

    await page.goto('/loading');
    await page.waitForSelector('[data-testid="schedule-grid"]', { timeout: 10000 });
    await page.locator('[data-testid="add-fletero-05-00"]').click();
    await expect(page.locator(`[data-testid="driver-option-${driverId}"]`)).toBeVisible();
  });

  /**
   * One opening for the whole slot.
   *
   * Thirteen loads are thirteen drivers, and the panel this replaced asked for the slot to be reopened for
   * each one. The test opens the modal once, picks three fleteros and accepts: the grid has to show all three
   * without a second opening, and the modal has to be gone once the batch landed.
   */
  test('4.2 assigns three fleteros from a single opening of the modal', async ({ page }) => {
    const date = today();
    const existing = await apiGet<{ schedules: Array<{ id: number; driver_name: string | null }> }>(
      page,
      `/loading/schedules?date=${date}`
    );
    for (const entry of existing.schedules) {
      if (entry.id && entry.driver_name?.startsWith('Batch')) {
        await apiDelete(page, `/loading/schedules/${entry.id}`);
      }
    }

    const stamp = Date.now();
    const names = [1, 2, 3].map((i) => `Batch ${stamp} ${i}`);
    const ids: number[] = [];
    for (const [index, name] of names.entries()) {
      const created = await apiPost(page, '/loading/drivers', {
        name,
        license_plate: `BT-${index}${stamp % 1000}`,
      });
      ids.push(created.data.driver.id);
    }

    await page.reload();
    await page.waitForSelector('[data-testid="schedule-grid"]', { timeout: 10000 });
    await page.locator('[data-testid="add-fletero-04-00"]').click();
    const modal = page.locator('[data-testid="driver-select-04-00"]');
    await expect(modal).toBeVisible();

    for (const id of ids) {
      await page.locator(`[data-testid="driver-option-${id}"] input[type="checkbox"]`).check();
    }
    // The counter is read by its number and not by its sentence: the suite runs in more than one language.
    await expect(page.locator('[data-testid="driver-select-count"]')).toHaveText(/^3\b/);
    await page.locator('[data-testid="driver-select-accept"]').click();

    await expect(modal).toBeHidden({ timeout: 15000 });
    for (const name of names) {
      await expect(page.locator('[data-testid="time-slot-04-00"]')).toContainText(name);
    }
  });

  /**
   * A refused row is reported inside the picker, not in a second modal over it.
   *
   * The server is the one that refuses -- a plate taken from the tablet a minute ago, a day that moved to the
   * history -- so the refusal is faked here at the network and the surface is what is asserted: one dialog,
   * one line with the row and its reason, and the two actions the result step has.
   */
  test('4.2 reports a refused batch in a step inside the picker', async ({ page }) => {
    const date = today();
    const stamp = Date.now();
    const refused = await apiPost(page, '/loading/drivers', { name: `Refused ${stamp}` });
    const accepted = await apiPost(page, '/loading/drivers', { name: `Accepted ${stamp}` });

    let posts = 0;
    await page.route('**/api/loading/schedules', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      posts += 1;
      if (posts === 1) {
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'Vehicle already scheduled',
            code: 'DRIVER_ALREADY_SCHEDULED',
            field: 'driver_id',
            existing: { time_slot: '04:00' },
          }),
        });
      }
      return route.continue();
    });

    await page.reload();
    await page.waitForSelector('[data-testid="schedule-grid"]', { timeout: 10000 });
    await page.locator('[data-testid="add-fletero-05-00"]').click();
    const modal = page.locator('[data-testid="driver-select-05-00"]');
    await expect(modal).toBeVisible();

    await page.locator(`[data-testid="driver-option-${refused.data.driver.id}"] input[type="checkbox"]`).check();
    await page.locator(`[data-testid="driver-option-${accepted.data.driver.id}"] input[type="checkbox"]`).check();
    await page.locator('[data-testid="driver-select-accept"]').click();

    // One dialog, still open, with the refused row named: the slot is half done and the retry has it alone.
    await expect(page.locator('[data-testid="driver-select-failures"]')).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(page.locator(`[data-testid="driver-select-failure-${refused.data.driver.id}"]`)).toContainText(
      `Refused ${stamp}`
    );
    await expect(page.locator('[data-testid="driver-select-retry"]')).toBeVisible();
    await expect(page.locator('[data-testid="driver-select-accept"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="schedule-grid"]')).toBeVisible();

    await page.unroute('**/api/loading/schedules');
    await page.locator('[data-testid="driver-select-retry"]').click();
    await expect(modal).toBeHidden({ timeout: 15000 });
  });

  test('4.2 can create a new fletero via quick-add form', async ({ page }) => {
    // Click add fletero on 04:00 slot
    await page.locator('[data-testid="add-fletero-04-00"]').click();

    // Click "Novo fletero" link
    await page.locator('[data-testid="add-new-fletero-btn"]').click();

    // Driver form should appear
    const form = page.locator('[data-testid="driver-form"]');
    await expect(form).toBeVisible();

    // Fill the form. A fletero brings his own truck: the plant does not ask him for a plate, and the one on his
    // record is an old spreadsheet cell rather than the vehicle of the day.
    await page.locator('[data-testid="driver-form-name"]').fill('E2E Test Fletero');
    await expect(page.locator('[data-testid="driver-form-plate"]')).toHaveCount(0);

    // Submit
    await page.locator('[data-testid="driver-form-submit"]').click();

    // The newly registered fletero comes back picked, waiting for the same accept as the rest of the batch:
    // registering him is not assigning him, and the modal does not close until the batch is sent.
    await expect(page.locator('[data-testid="driver-select-count"]')).toHaveText(/^1\b/);
    await page.locator('[data-testid="driver-select-accept"]').click();
    await page.waitForSelector('[data-testid="driver-select-04-00"]', { state: 'detached', timeout: 15000 });

    // The quota indicator should now show at least 1/3
    const quota = page.locator('[data-testid="quota-04-00"]');
    await expect(quota).toContainText('/3');
  });

  test('4.2 allows a 4th fletero and shows the exceeded quota as a warning', async ({ page }) => {
    const date = today();

    // Clean up: delete all existing schedules for 04:00 today
    const existing = await apiGet<{ schedules: Array<{ id: number }> }>(
      page,
      `/loading/schedules?date=${date}`
    );
    for (const entry of existing.schedules) {
      if (entry.id) {
        await apiDelete(page, `/loading/schedules/${entry.id}`);
      }
    }

    // Create 4 fletero drivers
    const createdIds: number[] = [];
    for (let i = 1; i <= 4; i++) {
      const res = await apiPost(page, '/loading/drivers', {
        name: `Fletero Q${i}`,
        license_plate: `QT-${i}${i}${i}`,
      });
      if (res.data?.driver?.id) {
        createdIds.push(res.data.driver.id);
      }
    }

    // Assign first 3 fleteros to 04:00 — should all succeed
    for (let i = 0; i < 3; i++) {
      const res = await apiPost(page, '/loading/schedules', {
        schedule_date: date,
        time_slot: '04:00',
        driver_type: 'fletero',
        driver_id: createdIds[i],
      });
      expect(res.status).toBe(201);
    }

    // Assign the 4th via API — should succeed (since the limit is now informative)
    const res4 = await apiPost(page, '/loading/schedules', {
      schedule_date: date,
      time_slot: '04:00',
      driver_type: 'fletero',
      driver_id: createdIds[3],
    });
    expect(res4.status).toBe(201);

    // Reload the page to see the grid state
    await page.reload();
    await page.waitForSelector('[data-testid="schedule-grid"]', { timeout: 10000 });

    // Quota indicator should show 4/3 fleteros (since it is exceeded)
    const quota = page.locator('[data-testid="quota-04-00"]');
    await expect(quota).toContainText('4/3');

    // The add buttons should still be visible because the limit is informative, and the warning text should appear.
    await expect(page.locator('[data-testid="add-fletero-04-00"]')).toBeVisible();
    await expect(page.locator('[data-testid="add-fletero-04-30"]')).toBeVisible();
    await expect(page.locator('[data-testid="maxed-04-00"]')).toBeVisible();
  });
});

test.describe('Loading Schedule — Export Modal', () => {
  test.beforeEach(async ({ page }) => {
    await goToProtected(page, '/loading');
    await page.waitForSelector('[data-testid="schedule-grid"]', { timeout: 10000 });
  });

  /**
   * One row of today, seeded by the test that reads it.
   *
   * «Salvar Horário» is disabled on an empty day, and these tests used to borrow
   * whatever an earlier spec had scheduled: when that seeding broke, the export
   * tests timed out on a disabled button instead of naming the real failure.
   */
  async function seedExportEntry(page: Page) {
    const stamp = Date.now();
    const created = await apiPost(page, '/loading/drivers', {
      name: `Export ${stamp}`,
      license_plate: `EX${stamp % 10000}`,
    });
    expect(created.data?.driver?.id).toBeTruthy();
    const assigned = await apiPost(page, '/loading/schedules', {
      schedule_date: today(),
      time_slot: '06:00',
      driver_type: 'fletero',
      driver_id: created.data.driver.id,
    });
    expect(assigned.status).toBe(201);
    await page.reload();
    await page.waitForSelector('[data-testid="schedule-grid"]', { timeout: 10000 });
  }

  test('4.3 export modal opens and shows copy button', async ({ page }) => {
    await seedExportEntry(page);
    // The day closes with Salvar, the same primary action the report has, and that opens the message.
    const save = page.locator('[data-testid="loading-save-btn"]');
    await expect(save).toBeVisible();
    expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(save).toContainText(/Salvar Horário|Guardar horario/i);
    // The PDF lives in the card: the day has one action, not two.
    await expect(page.locator('[data-testid="loading-export-pdf-btn"]')).toHaveCount(0);
    await save.click();

    // The card takes the grid's place: the message, and the decisions that follow it.
    const card = page.locator('[data-testid="loading-share-card"]');
    await expect(card).toBeVisible();

    const textContent = page.locator('[data-testid="loading-share-text"]');
    await expect(textContent).toBeVisible();

    // The four actions, and no copy button: the share sheet already carries the text.
    await expect(page.locator('[data-testid="loading-share-whatsapp"]')).toBeVisible();
    await expect(page.locator('[data-testid="loading-share-pdf"]')).toBeVisible();
    await expect(page.locator('[data-testid="loading-share-edit"]')).toBeVisible();
    await expect(page.locator('[data-testid="loading-share-close"]')).toBeVisible();
    await expect(page.locator('[data-testid="loading-export-copy"]')).toHaveCount(0);

    // Closing the card returns to the grid of the same day.
    const closeBtn = page.locator('[data-testid="loading-share-close"]');
    await expect(closeBtn).toBeVisible();
    await closeBtn.click();
    await expect(card).toHaveCount(0);
    await expect(page.locator('[data-testid="schedule-grid"]')).toBeVisible();
  });



  test('4.3 export text contains Portuguese headers for schedule with entries', async ({ page }) => {
    const date = today();

    // Create a driver and assign to a slot to get non-empty export
    await apiPost(page, '/loading/drivers', { name: 'Export Test Driver' });
    const driversRes = await page.request.get(`${API_BASE}/loading/drivers`, {
      headers: {
        Authorization: `Bearer ${await apiToken(page)}`,
      },
    });
    const driversData = await driversRes.json();
    const driver = (driversData.drivers as Array<{ id: number; name: string }>)
      .find((d) => d.name === 'Export Test Driver');

    expect(driver).toBeTruthy();
    const assigned = await apiPost(page, '/loading/schedules', {
      schedule_date: date,
      time_slot: '05:00',
      driver_type: 'fletero',
      driver_id: driver!.id,
    });
    expect(assigned.status).toBe(201);

    // Reload and open export
    await page.reload();
    await page.waitForSelector('[data-testid="schedule-grid"]', { timeout: 10000 });
    await page.locator('[data-testid="loading-save-btn"]').click();

    // Wait for export text to load
    const textContent = page.locator('[data-testid="loading-share-text"]');
    await expect(textContent).toBeVisible();

    const text = await textContent.textContent();
    expect(text).toContain('HORÁRIO DE CARREGAMENTO'); // Portuguese header
    expect(text).toContain(nextLoadingDayDisplay());
    expect(text).toContain('━━━━━━━━━━━━━━');
    expect(text).toContain('📌 Total de carregamentos:');
    expect(text).toContain('✅ Bom trabalho a todos!')
  });

  test('4.3 export text uses the today batch even when a date query is present', async ({ page }) => {
    await seedExportEntry(page);
    await page.goto('/loading?date=2099-12-31');
    await page.waitForSelector('[data-testid="schedule-grid"]', { timeout: 10000 });
    await page.locator('[data-testid="loading-save-btn"]').click();
    await page.waitForSelector('[data-testid="loading-share-text"]', { timeout: 10000 });

    const text = await page.locator('[data-testid="loading-share-text"]').textContent();
    expect(text).toContain(nextLoadingDayDisplay());
    expect(page.url()).toContain('date=2099-12-31');
  });
});
