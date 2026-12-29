import { expect, test, type Locator, type Page } from '@playwright/test';
import { getE2EIdentities, goToProtected } from './auth-helpers';

/**
 * La geometría del pie del teléfono, medida y no deducida de las clases.
 *
 * Las barras de Massas y Salida eran `sticky` dentro de `main`, y el offset de un sticky se mide desde la caja
 * de contenido del contenedor de scroll: al `bottom: 4.75rem` se le sumaban los 96px del `pb-24` de `main` y la
 * barra quedaba 103px por encima de la navegación diaria, con productos viéndose en el hueco, tal como se vio
 * en el iPhone. Arriba del todo la de Massas incluso se metía 45px bajo la navegación. La de Relatórios, fija,
 * dejaba 7px de hueco. Y desde 768px el `md:p-6` pisaba el `pb-24`, así que con la navegación todavía visible
 * el final del contenido quedaba bajo ella.
 *
 * Por eso acá se mide con boundingBox tras scrollear de verdad, con la lista larga que siembra el servidor e2e:
 * una clase correcta con la cuenta equivocada es exactamente el defecto que llegó a planta. La tolerancia es
 * 1px, el redondeo de subpíxel del navegador; un hueco de verdad se mide en decenas.
 *
 * Lo que este spec no puede decir: Safari en un iPhone real y su teclado. Chromium no tiene teclado virtual ni
 * área segura, así que del teclado se comprueba la mitad que sí es del navegador -- que al traer a la vista el
 * campo enfocado respeta el scroll-padding y el campo no queda bajo la barra -- y el área segura queda contada
 * una sola vez en --daily-nav-height.
 */

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  bottom: number;
}

async function box(locator: Locator, name: string): Promise<Box> {
  const found = await locator.boundingBox();
  if (!found) throw new Error(`Sin caja para ${name}`);
  return { ...found, bottom: found.y + found.height };
}

async function scrollMain(page: Page, where: 'top' | 'middle' | 'end'): Promise<void> {
  await page.evaluate((target) => {
    const main = document.querySelector('main') as HTMLElement;
    main.scrollTop =
      target === 'top' ? 0 : target === 'end' ? main.scrollHeight : Math.floor((main.scrollHeight - main.clientHeight) / 2);
  }, where);
  await page.waitForTimeout(150);
}

/** La barra toca la navegación diaria: ni hueco con productos ni solape, y a todo el ancho. */
async function expectAnchored(page: Page, barId: string, label: string): Promise<Box> {
  const nav = await box(page.getByTestId('daily-bottom-nav'), 'navegación diaria');
  const bar = await box(page.getByTestId(barId), barId);
  expect(Math.abs(nav.y - bar.bottom), `${label}: hueco entre la barra y la navegación`).toBeLessThanOrEqual(1);
  expect(bar.x, `${label}: la barra empieza en el borde`).toBeLessThanOrEqual(1);
  expect(Math.abs(bar.width - nav.width), `${label}: la barra y la navegación miden lo mismo`).toBeLessThanOrEqual(1);
  return bar;
}

async function expectLastProductClear(page: Page, productPrefix: string, bar: Box, label: string): Promise<void> {
  const main = await box(page.locator('main'), 'main');
  const last = await box(page.locator(`[data-testid^="${productPrefix}"]`).last(), 'último producto');
  expect(last.bottom, `${label}: el último producto no queda bajo la barra`).toBeLessThanOrEqual(bar.y + 1);
  expect(last.y, `${label}: el último producto se ve entero`).toBeGreaterThanOrEqual(main.y - 1);
}

const MODULES = [
  {
    name: 'Massas',
    path: '/massas-launch',
    bar: 'massas-summary-bar',
    button: 'massas-launch',
    reason: 'massas-launch-disabled-reason',
    products: 'massas-product-',
  },
  {
    name: 'Salida',
    path: '/salida',
    bar: 'salida-summary-bar',
    button: 'salida-launch',
    reason: 'salida-launch-disabled-reason',
    products: 'salida-product-',
  },
];

for (const module of MODULES) {
  test(`${module.name}: la barra de lanzamiento va pegada a la navegación en el teléfono`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await goToProtected(page, module.path, (await getE2EIdentities(page)).worker);
    await expect(page.getByTestId(module.bar)).toBeVisible({ timeout: 15000 });

    const products = page.locator(`[data-testid^="${module.products}"]`);
    // La lista larga de verdad: sin scroll no hay defecto que medir.
    expect(await products.count()).toBeGreaterThanOrEqual(10);
    await expect(page.getByTestId(module.reason)).toBeVisible();

    for (const viewport of [
      { width: 390, height: 844 },
      { width: 430, height: 932 },
    ]) {
      await page.setViewportSize(viewport);
      for (const where of ['top', 'middle', 'end'] as const) {
        await scrollMain(page, where);
        const label = `${module.name} ${viewport.width} ${where}`;
        const bar = await expectAnchored(page, module.bar, label);
        const button = await box(page.getByTestId(module.button), 'botón de lanzamiento');
        expect(button.height, `${label}: botón de 48px`).toBeGreaterThanOrEqual(48);
        expect(button.bottom, `${label}: el botón vive dentro de la barra`).toBeLessThanOrEqual(bar.bottom + 1);
        if (where === 'end') await expectLastProductClear(page, module.products, bar, label);
      }
    }

    // En español la barra dice lo mismo y mide lo mismo: el motivo no se corta ni empuja la barra.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'ES', exact: true }).click();
    await expect(page.getByTestId(module.reason)).toHaveText('Ingresa una cantidad para habilitar el lanzamiento.');
    await scrollMain(page, 'middle');
    await expectAnchored(page, module.bar, `${module.name} 390 es`);
    await page.screenshot({ path: `test-results/launch-bars-${module.name.toLowerCase()}-390.png` });

    // El campo enfocado no queda bajo la barra: el navegador lo trae a la vista respetando el scroll-padding
    // de main, que es el hueco que ocupan la barra y la navegación. Es la mitad comprobable del teclado.
    await scrollMain(page, 'top');
    await products.nth(5).locator('input').evaluate((el) => (el as HTMLInputElement).focus());
    await page.waitForTimeout(200);
    const focused = await box(products.nth(5).locator('input'), 'campo enfocado');
    const barAfterFocus = await box(page.getByTestId(module.bar), module.bar);
    expect(focused.bottom, `${module.name}: el campo enfocado no queda bajo la barra`).toBeLessThanOrEqual(barAfterFocus.y + 1);

    // Con cantidad la barra pierde el motivo y se achica; sigue pegada y el último producto sigue libre.
    await products.first().locator('input').fill('2');
    await expect(page.getByTestId(module.reason)).toHaveCount(0);
    await expect(page.getByTestId(module.button)).toBeEnabled();
    await scrollMain(page, 'middle');
    await expectAnchored(page, module.bar, `${module.name} 390 con cantidad`);
    await scrollMain(page, 'end');
    const bar = await expectAnchored(page, module.bar, `${module.name} 390 con cantidad, al final`);
    await expectLastProductClear(page, module.products, bar, `${module.name} 390 con cantidad, al final`);
  });
}

test('Relatórios comparte el ancla, y en tablet y escritorio nada queda bajo la navegación', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await goToProtected(page, '/reports', (await getE2EIdentities(page)).worker);
  await expect(page.getByTestId('report-save-bar')).toBeVisible({ timeout: 15000 });

  await scrollMain(page, 'middle');
  await expectAnchored(page, 'report-save-bar', 'Relatórios 390 middle');
  await scrollMain(page, 'end');
  const saveBar = await expectAnchored(page, 'report-save-bar', 'Relatórios 390 end');
  expect((await box(page.getByTestId('submit-report-btn'), 'guardar')).height).toBeGreaterThanOrEqual(44);
  // La última tarjeta del formulario, la de las fotos, no queda bajo la barra fija.
  const lastCardBottom = await page.getByTestId('report-save-bar').evaluate((el) => {
    const previous = el.previousElementSibling as HTMLElement | null;
    return previous ? previous.getBoundingClientRect().bottom : null;
  });
  expect(lastCardBottom).not.toBeNull();
  expect(lastCardBottom ?? 0).toBeLessThanOrEqual(saveBar.y + 1);

  // 640-1023: la navegación diaria existe (lg:hidden) y las barras ya están en el flujo (sm:static). El final
  // del contenido tiene que poder salir de debajo de la navegación, que es lo que el md:p-6 impedía.
  for (const width of [640, 800]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/salida');
    await expect(page.getByTestId('salida-summary-bar')).toBeVisible({ timeout: 15000 });
    await scrollMain(page, 'end');
    expect(await page.getByTestId('salida-summary-bar').evaluate((el) => getComputedStyle(el).position)).toBe('static');
    const nav = await box(page.getByTestId('daily-bottom-nav'), 'navegación diaria');
    const bar = await box(page.getByTestId('salida-summary-bar'), 'barra de Salida');
    expect(bar.bottom, `Salida ${width}: la barra estática sale de debajo de la navegación`).toBeLessThanOrEqual(nav.y + 1);
  }

  await page.setViewportSize({ width: 800, height: 1000 });
  await page.goto('/reports');
  await expect(page.getByTestId('report-save-bar')).toBeVisible({ timeout: 15000 });
  await scrollMain(page, 'end');
  expect(await page.getByTestId('report-save-bar').evaluate((el) => getComputedStyle(el).position)).toBe('static');
  const tabletNav = await box(page.getByTestId('daily-bottom-nav'), 'navegación diaria');
  const tabletSave = await box(page.getByTestId('report-save-bar'), 'barra de guardar');
  expect(tabletSave.bottom, 'Relatórios 800: guardar sale de debajo de la navegación').toBeLessThanOrEqual(tabletNav.y + 1);

  // Escritorio: sin navegación diaria y la barra en el flujo, como antes.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/massas-launch');
  await expect(page.getByTestId('massas-summary-bar')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('daily-bottom-nav')).toBeHidden();
  expect(await page.getByTestId('massas-summary-bar').evaluate((el) => getComputedStyle(el).position)).toBe('static');
  await scrollMain(page, 'end');
  const desktopBar = await box(page.getByTestId('massas-summary-bar'), 'barra de Massas');
  expect(desktopBar.bottom).toBeLessThanOrEqual(900);
  await expectLastProductClear(page, 'massas-product-', desktopBar, 'Massas 1440');
});
