import { expect, test, type Page } from '@playwright/test';
import { getE2EIdentities, loginViaApi } from './auth-helpers';

/**
 * Los botones de desbloqueo administrativo a 390 px, medidos y no deducidos de las clases.
 *
 * En el iPhone, «Desbloqueio administrativo» (Salida) desbordaba su caja por ambos lados: el botón
 * vive en una celda de media fila de la tarjeta, la base de Button impone `whitespace-nowrap` y la
 * etiqueta no llevaba el patrón de envoltura que sí usan «Verificar no ERP» y el reenvío en la misma
 * tarjeta. En Massas, «Editar com desbloqueio» y «Excluir com desbloqueio» eran botones ghost: texto
 * rojo suelto sin caja, indistinguibles de un texto roto al lado del botón con borde de verificar.
 *
 * La corrección les da a los tres el mismo patrón de botón de peligro: borde rojo claro, fondo rojo
 * suave, texto que envuelve dentro de un span, ancho completo en el teléfono y altura táctil de 48 px.
 * Este spec mide la caja real del texto (un Range sobre el contenido) contra la caja del botón, en
 * portugués y en español —el idioma con las etiquetas más largas— y exige que el botón se vea botón:
 * borde visible y ancho de tarjeta en el teléfono, no el ancho de su texto.
 *
 * Lo que este spec no puede decir: Safari en un iPhone real. Chromium mide el mismo layout CSS,
 * pero la fuente y el área segura del teléfono solo los confirma el teléfono.
 */

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

async function setLanguage(page: Page, lang: 'pt-BR' | 'es'): Promise<void> {
  await page.addInitScript((value) => window.localStorage.setItem('i18nextLng', value), lang);
}

/** La caja del botón y la caja real de su contenido, en coordenadas de viewport. */
async function measureButton(
  page: Page,
  testId: string,
): Promise<{ box: Rect; text: Rect; borderTopWidth: number }> {
  return page.getByTestId(testId).evaluate((el) => {
    const plain = (r: DOMRect): Rect => ({
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      right: r.right,
      bottom: r.bottom,
    });
    const range = document.createRange();
    range.selectNodeContents(el);
    return {
      box: plain(el.getBoundingClientRect()),
      text: plain(range.getBoundingClientRect()),
      borderTopWidth: parseFloat(getComputedStyle(el).borderTopWidth || '0'),
    };
  });
}

async function expectButtonHoldsItsLabel(page: Page, testId: string): Promise<void> {
  const { box, text, borderTopWidth } = await measureButton(page, testId);
  const tol = 1; // redondeo de subpíxel; un desborde de verdad se mide en decenas
  expect(text.x, `el texto de ${testId} sale por la izquierda`).toBeGreaterThanOrEqual(box.x - tol);
  expect(text.right, `el texto de ${testId} sale por la derecha`).toBeLessThanOrEqual(box.right + tol);
  expect(text.y, `el texto de ${testId} sale por arriba`).toBeGreaterThanOrEqual(box.y - tol);
  expect(text.bottom, `el texto de ${testId} sale por abajo`).toBeLessThanOrEqual(box.bottom + tol);
  expect(box.height, `la altura táctil de ${testId}`).toBeGreaterThanOrEqual(44);
  // En el teléfono el botón ocupa la tarjeta, no el ancho de su etiqueta, y se ve como botón.
  expect(box.width, `el ancho de ${testId} en 390 px`).toBeGreaterThanOrEqual(250);
  expect(borderTopWidth, `el borde visible de ${testId}`).toBeGreaterThanOrEqual(1);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    'desborde horizontal del documento',
  ).toBeLessThanOrEqual(0);
}

/** Una salida incierta: el ERP puede ya haberla grabado, así que editar/borrar exige desbloqueo. */
async function mockSalidaUncertain(page: Page, userId: number): Promise<void> {
  const date = today();
  const movement = {
    id: 66,
    movement_date: date,
    user_id: userId,
    username: 'wilkin',
    display_name: 'Wilkin',
    created_at: `${date}T11:27:00.000Z`,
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
    photos: [],
    total_units: 6,
    reconciliation: { status: 'pending', ent_lans: [], matched_item_ids: [] },
    erp: { status: 'failed', message: 'deadlock', sentAt: null },
    erp_uncertain_item_ids: [660],
    erp_blocked_item_ids: [660],
    erp_verified_absent_item_ids: [],
  };
  await page.route('**/api/salida/history**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ days: [{ date, total_units: 6, movements: [movement] }] }),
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

/** Un lanzamiento de Massas con despacho incierto: bloqueado, con override solo para el admin. */
async function mockMassasUncertain(
  page: Page,
  user: { id: number; username: string },
): Promise<void> {
  const date = today();
  const launch = {
    id: 653,
    launch_date: date,
    product_code: '001192',
    product_name: 'MASSA QUADRADA',
    boxes: 4,
    units: 60,
    user_id: user.id,
    username: user.username,
    display_name: 'Wilkin',
    ent_lan: null,
    erp_dispatch_state: 'uncertain',
    created_at: `${date}T12:46:00.000Z`,
    updated_at: `${date}T12:46:00.000Z`,
  };
  const dayView = {
    date,
    products: [
      { code: '001192', name: 'MASSA QUADRADA', unitsPerBox: 15, totalBoxes: 4, totalUnits: 60 },
    ],
    launches: [launch],
    totalBoxes: 4,
    totalUnits: 60,
  };
  await page.route('**/api/massas-launch**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(dayView),
    }),
  );
  await page.route('**/api/massas-launch/history**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ days: [] }),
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

test.describe('botones de desbloqueo administrativo a 390 px', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const lang of ['pt-BR', 'es'] as const) {
    const suffix = lang === 'es' ? 'es' : 'pt';

    test(`Salida: el desbloqueo cabe en su botón y se ve botón (${lang})`, async ({ page }) => {
      const identities = await getE2EIdentities(page);
      const login = await loginViaApi(page, identities.admin);
      await setLanguage(page, lang);
      await mockSalidaUncertain(page, login.user.id);

      await page.goto('/salida-history');
      const button = page.getByTestId('salida-delete-override-66');
      await expect(button).toBeVisible();
      await expect(button).toContainText(lang === 'es' ? 'Desbloqueo administrativo' : 'Desbloqueio administrativo');
      // La captura útil es la tarjeta con sus acciones: se desplaza el botón al centro del
      // viewport y se captura lo que el operador ve, no la página entera cosida.
      await button.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await page.screenshot({ path: `test-results/botones-override-salida-${suffix}.png` });
      await expectButtonHoldsItsLabel(page, 'salida-delete-override-66');
    });

    test(`Massas: editar/excluir con desbloqueo son botones y caben (${lang})`, async ({ page }) => {
      const identities = await getE2EIdentities(page);
      const login = await loginViaApi(page, identities.admin);
      await setLanguage(page, lang);
      await mockMassasUncertain(page, login.user);

      await page.goto('/massas-history');
      const edit = page.getByTestId('massas-override-edit-653');
      const del = page.getByTestId('massas-override-delete-653');
      await expect(edit).toBeVisible();
      await expect(del).toBeVisible();
      await expect(edit).toContainText(lang === 'es' ? 'con desbloqueo' : 'com desbloqueio');
      await edit.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await page.screenshot({ path: `test-results/botones-override-massas-${suffix}.png` });
      await expectButtonHoldsItsLabel(page, 'massas-override-edit-653');
      await expectButtonHoldsItsLabel(page, 'massas-override-delete-653');
    });
  }
});
