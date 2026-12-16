import { expect, test, type Page } from '@playwright/test';
import { IPHONE_UA } from './auth-helpers';
import { loginAsAeroOwner, navigateInApp, openErpSession, resetE2eServer } from './aero-owner';

/**
 * Three products, one trip out of the page.
 *
 * The shortcut cannot run inside a browser, so the spec seeds exactly what the page writes before leaving
 * and feeds back exactly what the phone returns. What it can prove, and what the operator actually felt
 * broken, is the count: three products must leave as one envelope and come back as one dialog, instead of
 * three trips through Safari and Scriptable that the plant had no way to follow.
 */
const AERO_SETTINGS_KEY = 'trindade.aero.integration.v1';
const AERO_QUEUE_KEY = 'trindade.aero.queue.v1';

/** A quiet weekday: every spec shares one database, so today is not guaranteed to be empty. */
/**
 * The only day the plant can still write: the API froze every past day when the massas history became read
 * only, so a fixed date no longer has boxes to type in.
 */
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());

/** What the device keeps: the plant's address and the account, and never the password. */
const SETTINGS = JSON.stringify({
  wsUrl: 'http://192.168.25.250:1453/api',
  username: 'wilkin',
  syncEnabled: true,
});

/**
 * The answer the shortcut brings back for a batch: one object per product, the way the ERP replies.
 *
 * `failAtIndex` reproduces the partial batch the plant will eventually hit -- one product refused by the
 * company while the others were recorded.
 */
function batchAnswer(total: number, failAtIndex = -1): unknown[] {
  return Array.from({ length: total }, (_, index) =>
    index === failAtIndex
      ? { success: false, message: 'PRODUTO SEM SALDO' }
      : { success: true, data: { ENT_LAN: 41000 + index, PRO_COD: `c${index}`, PRO_QTY: 20 } },
  );
}

async function openLaunchPage(page: Page) {
  // The configuration is what turns the switch on: seeded before the app reads it. It is seeded once, on the
  // first document -- an init script runs on every navigation, and clearing the queue there wiped the item the
  // app had just written when the flow moved to another screen.
  await page.addInitScript(
    ({ key, value }) => {
      const uid = JSON.parse(window.localStorage.getItem('auth_user') || '{}').id;
      const scoped = typeof uid === 'number' ? `trindade.user.${uid}.${key}` : key;
      if (!window.localStorage.getItem(scoped)) window.localStorage.setItem(scoped, value);
    },
    { key: AERO_SETTINGS_KEY, value: SETTINGS },
  );
  // The password is not part of what the device keeps, so the tab asks for it once -- the same thing an
  // operator does -- and then walks to the launch screen through the app, which is what keeps it in memory.
  await openErpSession(page);
  await navigateInApp(page, '/massas-launch');
  await expect(page.locator('input[type="number"]').first()).toBeVisible({ timeout: 15000 });
}

/** La cola se escribe después de que el servidor emite el ticket, no en el click: se espera, no se asume. */
async function waitForInFlight(page: Page, expected: number): Promise<void> {
  await expect
    .poll(async () => (await readQueue(page))?.inFlight.length ?? -1, { timeout: 15_000 })
    .toBe(expected);
}

async function launchProducts(page: Page, count: number, boxes = '2', startAt = 0) {
  const quantities = page.locator('input[type="number"]');
  for (let index = 0; index < count; index += 1) {
    // `startAt` gives each test its own products. The suite shares one day, and a second launch of a product the
    // same day already recorded is refused by the server -- which is correct, and would have made these tests
    // depend on the order they run in.
    await quantities.nth(startAt + index).fill(boxes);
    await quantities.nth(startAt + index).blur();
  }

  await page.getByRole('button', { name: /Lançar/ }).click();
  const confirm = page.locator('[data-testid="massa-confirm-modal"]');
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: /Confirmar|Lançar/ }).last().click();
  await expect.poll(() => readQueue(page), { timeout: 10000 }).not.toBeNull();
}

async function readQueue(page: Page): Promise<{ items: unknown[]; inFlight: unknown[] } | null> {
  return page.evaluate((key) => {
    const uid = JSON.parse(window.localStorage.getItem('auth_user') || '{}').id;
    const raw = window.localStorage.getItem(typeof uid === 'number' ? `trindade.user.${uid}.${key}` : key);
    return raw ? (JSON.parse(raw) as { items: unknown[]; inFlight: unknown[] }) : null;
  }, AERO_QUEUE_KEY);
}

async function answer(page: Page, action: string, payload: unknown) {
  // La respuesta vuelve al histórico, que es donde vive el diálogo del veredicto desde el rediseño.
  const url = `/massas-history?aero_action=${action}&aero_data=${encodeURIComponent(JSON.stringify(payload))}`;
  // El lanzamiento dejó `window.location` apuntando a `scriptable:///run/…`, que Chromium cancela. Cargar la
  // pantalla limpia primero descarta esa navegación pendiente y deja el documento en un estado conocido; recién
  // entonces se entrega la respuesta. Sin esto, el `goto` del callback competía con el aborto y la página podía
  // quedar a medio montar, sin el diálogo.
  await page.goto('/massas-history').catch(() => page.goto('/massas-history'));
  await page.goto(url);
}

test.use({ viewport: { width: 375, height: 667 }, userAgent: IPHONE_UA });

// The file drives the whole app: a login, a screen, a batch through the bridge, a dialog. 30 s is the suite's
// default and it measures the runner, not the flow, once the suite competes for the machine.
test.describe.configure({ timeout: 60_000 });

test.describe('a launch of many products leaves once', () => {
  // Each test owns the server's day. The suite shares one database for the whole run, so without this a test
  // asserts counts that the previous file already moved -- which is why this spec passed alone and failed in the
  // suite. The reset drops and reseeds the in-memory database; the identities handed out at boot survive it.
  test.beforeEach(async ({ page }) => {
    await resetE2eServer(page);
  });


  test('three products travel in one envelope and come back in one dialog', async ({ page }) => {
    await loginAsAeroOwner(page);
    await openLaunchPage(page);
    await launchProducts(page, 3);

    // The three products left together: one trip with three products in flight, nothing left behind for a
    // second trip the operator never asked for.
    await waitForInFlight(page, 3);
    const queue = (await readQueue(page))!;
    expect(queue.inFlight).toHaveLength(3);
    expect(queue.items).toHaveLength(0);

    // The shortcut returns once, with the three answers the company gave.
    await answer(page, 'entrada_lote', batchAnswer(3));

    const result = page.locator('[data-testid="massa-result-modal"]');
    await expect(result).toBeVisible({ timeout: 28_000 });
    await expect(result).toContainText('3 lançamentos sincronizados');
    await expect(result.locator('[data-testid="massa-result-mirror-hint"]')).toBeVisible();

    // Nothing spills sideways, and the dialog is thumb-sized.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    const close = result.locator('[data-testid="massa-result-close"]');
    expect((await close.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  });

  test('one refused product comes back as a warning with the retry in the operator hand', async ({ page }) => {
    await loginAsAeroOwner(page);
    await openLaunchPage(page);
    await launchProducts(page, 3, '1', 3);
    // The shortcut answers a batch the page has to have written first: delivering it before the ticket exists is
    // a reply to a question nobody asked, and the page has no way to attach it. The first test waits for this;
    // the two that followed did not, and that is the race that made them pass alone and fail in a suite.
    await waitForInFlight(page, 3);

    // The ERP records two and refuses the third.
    await answer(page, 'entrada_lote', batchAnswer(3, 2));

    const result = page.locator('[data-testid="massa-result-modal"]');
    await expect(result).toBeVisible({ timeout: 28_000 });
    await expect(result).toContainText('Sincronização Parcial');
    await expect(result).toContainText('2 de 3 sincronizados');

    // Exactly the refused product waits for the operator, at the front of the queue, and no second trip was
    // taken on its own. The queue is written by the app after the dialog renders, so this waits for the write
    // instead of reading the storage once and blaming the app for winning a race it was going to win.
    await expect
      .poll(async () => (await readQueue(page))?.items.length, { timeout: 30_000 })
      .toBe(1);
    const queue = (await readQueue(page))!;
    expect(queue.inFlight).toHaveLength(0);

    const retry = result.locator('[data-testid="massa-result-retry"]');
    await expect(retry).toContainText('Reenviar falhas (1)');
    expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  });

  test('a phone still on the old eight actions does not open a batch dialog for one product', async ({ page }) => {
    await loginAsAeroOwner(page);
    await openLaunchPage(page);
    await launchProducts(page, 1, '2', 6);
    await waitForInFlight(page, 1);

    // Un producto solo viaja por `entrada`, sin `bodies`, igual que antes del lote.
    await waitForInFlight(page, 1);
    const queue = (await readQueue(page))!;
    expect(queue.inFlight).toHaveLength(1);

    // The old shortcut answers a bare object, not an array.
    await answer(page, 'entrada', { success: true, data: {} });

    // Un producto suelto conserva el mensaje de siempre: no hay lote que anunciar.
    const result = page.locator('[data-testid="massa-result-modal"]');
    await expect(result).toBeVisible({ timeout: 28_000 });
    await expect(result).toContainText('Sincronizado com o ERP');
  });

  test('a composite launch and read returns in one trip without triggering a second ticket (S3, S5)', async ({ page }) => {
    await loginAsAeroOwner(page);
    await openLaunchPage(page);
    await launchProducts(page, 1, '2', 8);
    await waitForInFlight(page, 1);

    // The bridge returns the composite payload: launch verdict + day's movements read
    const compositePayload = {
      launch: { success: true, data: { ENT_LAN: 42001 } },
      read: {
        success: true,
        data: [
          {
            ENT_LAN: 42001,
            PRO_COD: '001192',
            PRO_DES: 'MASSA DE PASTEL',
            PRO_QTD: 20,
            ENT_DTA: DAY,
            ENT_USU: 'WILKIN',
            ENTSAI: 'E',
          },
        ],
      },
    };

    await answer(page, 'entrada', compositePayload);

    const result = page.locator('[data-testid="massa-result-modal"]');
    await expect(result).toBeVisible({ timeout: 28_000 });
    await expect(result).toContainText('Sincronizado com o ERP');
    // One return, one message: the auto-read folds into this dialog; no
    // second success dialog waits behind it.
    await expect(page.locator('[data-testid="aero-sync-result-modal"]')).toHaveCount(0);

    // Close the verdict dialog: it must NOT navigate to scriptable:///run/... (no second trip)
    const close = result.locator('[data-testid="massa-result-close"]');
    await close.click();
    await expect(result).toHaveCount(0);
    await expect(page.locator('[data-testid="aero-sync-result-modal"]')).toHaveCount(0);

    // Remains on massas-history without launching another bridge trip
    expect(page.url()).toContain('/massas-history');
  });
});
