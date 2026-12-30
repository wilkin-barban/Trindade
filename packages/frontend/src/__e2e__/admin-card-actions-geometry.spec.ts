import { expect, test, type Page } from '@playwright/test';
import { getE2EIdentities, goToProtected } from './auth-helpers';

/**
 * La geometría de las acciones de las tarjetas Admin en el teléfono, medida y no deducida de las clases.
 *
 * En el iPhone las tarjetas de Funcionários dibujaban Editar, Ativar/Desativar, «Redefinir credencial
 * ERP» y Excluir en una sola fila, con las etiquetas pisándose unas a otras. La causa era una suma: la
 * fila era un `flex` sin `wrap`, cada botón lleva `whitespace-nowrap` (la base de Button) y la celda de
 * la tarjeta `overflow-wrap: anywhere`, que baja el min-content de los botones y deja que el flex los
 * encoja por debajo de su texto; como el texto no puede partirse, desborda la caja y se dibuja encima
 * del vecino. Por eso el desbordamiento horizontal del documento medía cero: las cajas cabían, las
 * letras no. Categorias, Tarefas, Motoristas y Veículos compartían exactamente esa estructura, así
 * que la corrección cubre todas las filas de acciones de las tarjetas Admin: que una fila más corta
 * quepa con la fuente de Chromium no garantiza que quepa en Safari.
 *
 * Por eso acá se mide lo que se ve: la caja de cada botón y la caja real de su texto (un Range sobre el
 * nodo), en 390 y 430 px, en portugués y en español, con trabajador activo e inactivo, con credencial
 * ERP y sin ella, y en las demás tarjetas que comparten el patrón (Categorias, Tarefas, Motoristas,
 * Veículos) más la tarjeta y la paginación de Auditoria. En 1440 px se comprueba que la tabla sigue
 * siendo tabla, con las acciones en una fila.
 *
 * Lo que este spec no puede decir: Safari en un iPhone real. Chromium mide el mismo layout CSS, pero la
 * fuente y el área segura del teléfono solo los confirma el teléfono.
 */

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

interface MeasuredButton {
  label: string;
  box: Rect;
  /** La caja de las letras tal como se dibujan: si sale de la caja del botón, la etiqueta se pisa. */
  text: Rect;
}

const rect = (r: { x: number; y: number; width: number; height: number }): Rect => ({
  ...r,
  right: r.x + r.width,
  bottom: r.y + r.height,
});

function overlaps(a: Rect, b: Rect): boolean {
  // 1px de tolerancia: el redondeo de subpíxel. Un solape de verdad se mide en decenas.
  return a.x < b.right - 1 && b.x < a.right - 1 && a.y < b.bottom - 1 && b.y < a.bottom - 1;
}

/** Mide botones y texto dentro de cada fila de la tabla-tarjeta visible, en coordenadas de página. */
async function measureCardRows(page: Page): Promise<{ card: Rect; buttons: MeasuredButton[] }[]> {
  const rows = await page.evaluate(() => {
    const plain = (r: DOMRect) => ({
      x: r.x + window.scrollX,
      y: r.y + window.scrollY,
      width: r.width,
      height: r.height,
    });
    return [...document.querySelectorAll('table.responsive-card-table tbody tr')].map((tr) => ({
      card: plain(tr.getBoundingClientRect()),
      buttons: [...tr.querySelectorAll('button')].map((button) => {
        const range = document.createRange();
        range.selectNodeContents(button);
        return {
          label: (button.textContent ?? '').trim(),
          box: plain(button.getBoundingClientRect()),
          text: plain(range.getBoundingClientRect()),
        };
      }),
    }));
  });
  return rows.map((row) => ({
    card: rect(row.card),
    buttons: row.buttons.map((b) => ({ label: b.label, box: rect(b.box), text: rect(b.text) })),
  }));
}

/**
 * Una tarjeta legible: cada etiqueta entera dentro de su botón, ningún botón ni texto encima de otro,
 * blanco táctil de 48px y nada fuera de la tarjeta. Devuelve las etiquetas para afirmar qué se midió.
 */
function expectReadableCards(
  rows: { card: Rect; buttons: MeasuredButton[] }[],
  where: string,
  minHeight = 48,
): string[][] {
  expect(rows.length, `${where}: hay tarjetas que medir`).toBeGreaterThan(0);
  for (const [index, row] of rows.entries()) {
    for (const button of row.buttons) {
      const at = `${where} tarjeta ${index + 1} «${button.label}»`;
      expect(button.box.height, `${at}: blanco táctil`).toBeGreaterThanOrEqual(minHeight);
      expect(button.text.x, `${at}: el texto no sale por la izquierda`).toBeGreaterThanOrEqual(button.box.x - 1);
      expect(button.text.right, `${at}: el texto no sale por la derecha`).toBeLessThanOrEqual(button.box.right + 1);
      expect(button.text.y, `${at}: el texto no sale por arriba`).toBeGreaterThanOrEqual(button.box.y - 1);
      expect(button.text.bottom, `${at}: el texto no sale por abajo`).toBeLessThanOrEqual(button.box.bottom + 1);
      expect(button.box.x, `${at}: dentro de la tarjeta`).toBeGreaterThanOrEqual(row.card.x - 1);
      expect(button.box.right, `${at}: dentro de la tarjeta`).toBeLessThanOrEqual(row.card.right + 1);
    }
    for (let i = 0; i < row.buttons.length; i++) {
      for (let j = i + 1; j < row.buttons.length; j++) {
        const [a, b] = [row.buttons[i], row.buttons[j]];
        expect(overlaps(a.box, b.box), `${where} tarjeta ${index + 1}: «${a.label}» y «${b.label}» no se solapan`).toBe(false);
        expect(overlaps(a.text, b.text), `${where} tarjeta ${index + 1}: los textos de «${a.label}» y «${b.label}» no se pisan`).toBe(false);
      }
    }
  }
  return rows.map((row) => row.buttons.map((b) => b.label));
}

/**
 * Excluir/Eliminar vive en la rejilla (rediseño del 30/12/2026): ocupa la celda que le toca,
 * con el mismo ancho y el mismo alto que el primer botón de su tarjeta, y ya no es un bloque
 * a todo el ancho. Lo destructivo se lee en el texto y el contorno, no en el tamaño.
 */
function expectDestructiveInGrid(
  rows: { card: Rect; buttons: MeasuredButton[] }[],
  where: string,
  removeLabel: string,
): void {
  for (const [index, row] of rows.entries()) {
    const destructive = row.buttons[row.buttons.length - 1];
    if (destructive.label !== removeLabel) continue;
    const first = row.buttons[0];
    expect(
      Math.abs(destructive.box.width - first.box.width),
      `${where} tarjeta ${index + 1}: «${removeLabel}» con el ancho de su celda`,
    ).toBeLessThanOrEqual(2);
    expect(
      Math.abs(destructive.box.height - first.box.height),
      `${where} tarjeta ${index + 1}: «${removeLabel}» con el alto de sus hermanos`,
    ).toBeLessThanOrEqual(2);
    expect(
      destructive.box.width,
      `${where} tarjeta ${index + 1}: «${removeLabel}» no es un bloque a todo el ancho`,
    ).toBeLessThan(row.card.width / 2);
  }
}

async function expectNoHorizontalOverflow(page: Page, where: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${where}: sin desplazamiento horizontal`).toBeLessThanOrEqual(0);
}

const json = (body: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

/**
 * Datos de planta sintéticos para cada pestaña: activo e inactivo en todas, y en Funcionários las
 * cuatro combinaciones de activo/inactivo con credencial ERP y sin ella, que es lo que decide si la
 * tarjeta lleva tres acciones o cuatro. Ningún dato real ni ninguna credencial: solo el booleano.
 */
async function mockAdminLists(page: Page): Promise<void> {
  await page.route('**/api/admin/users**', (route) =>
    route.fulfill(json({
      users: [
        { id: 42, username: 'ativo.erp', display_name: 'Ativo Com ERP', role_id: 2, is_active: 1, erp_credential_configured: true },
        { id: 43, username: 'inativo.erp', display_name: 'Inativo Com ERP', role_id: 2, is_active: 0, erp_credential_configured: true },
        { id: 44, username: 'ativo.sem', display_name: 'Ativo Sem ERP', role_id: 2, is_active: 1, erp_credential_configured: false },
        { id: 45, username: 'inativo.sem', display_name: 'Inativo Sem ERP', role_id: 2, is_active: 0, erp_credential_configured: false, must_change_password: true },
      ],
    })),
  );
  await page.route('**/api/admin/categories**', (route) =>
    route.fulfill(json({
      categories: [
        { id: 7, name_pt: 'Conferência de câmaras', name_es: 'Revisión de cámaras', category_type: 'temperature', sort_order: 1, is_active: 1 },
        { id: 8, name_pt: 'Categoria inativa', name_es: 'Categoría inactiva', category_type: 'check', sort_order: 2, is_active: 0 },
      ],
    })),
  );
  await page.route('**/api/admin/tasks**', (route) =>
    route.fulfill(json({
      tasks: [
        { id: 11, category_id: 7, name_pt: 'Temperatura da câmara fria', name_es: 'Temperatura de la cámara fría', is_active: 1, created_by_user_id: null, task_type: 'temperature', temperature_readings: 3 },
        { id: 12, category_id: 8, name_pt: 'Tarefa inativa', name_es: 'Tarea inactiva', is_active: 0, created_by_user_id: null, task_type: 'check', temperature_readings: 1 },
      ],
    })),
  );
  await page.route('**/api/admin/drivers**', (route) =>
    route.fulfill(json({
      drivers: [
        { id: 21, name: 'Motorista Ativo', license_plate: null, phone: '11999990000', driver_type: 'casa', is_active: 1, created_by_user_id: null, has_history: false, history_counts: { loading_schedules: 0, total: 0 } },
        { id: 22, name: 'Motorista Inativo', license_plate: null, phone: null, driver_type: 'fletero', is_active: 0, created_by_user_id: null, has_history: false, history_counts: { loading_schedules: 0, total: 0 } },
      ],
    })),
  );
  await page.route('**/api/admin/vehicles**', (route) =>
    route.fulfill(json({
      vehicles: [
        { id: 31, description: 'Caminhão refrigerado', license_plate: 'ABC1D23', is_active: 1 },
        { id: 32, description: 'Veículo inativo', license_plate: 'XYZ9K87', is_active: 0 },
      ],
    })),
  );
}

const LABELS = {
  pt: { edit: 'Editar', activate: 'Ativar', deactivate: 'Desativar', erp: 'Redefinir credencial ERP', remove: 'Excluir' },
  es: { edit: 'Editar', activate: 'Activar', deactivate: 'Desactivar', erp: 'Resetear credencial ERP', remove: 'Eliminar' },
} as const;

for (const width of [390, 430]) {
  test(`Admin ${width}px: las acciones de cada tarjeta se leen enteras, sin pisarse, en pt y es`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 932 });
    await mockAdminLists(page);
    await goToProtected(page, '/admin', (await getE2EIdentities(page)).admin);

    for (const language of ['pt', 'es'] as const) {
      if (language === 'es') await page.getByRole('button', { name: 'ES', exact: true }).click();
      const t = LABELS[language];

      // Funcionários: la tarjeta de las capturas, con sus cuatro combinaciones.
      await page.getByTestId('admin-tab-workers').click();
      await expect(page.getByTestId('admin-worker-erp-reset-42')).toBeVisible();
      const workers = await measureCardRows(page);
      expect(expectReadableCards(workers, `${width}px ${language} Funcionários`)).toEqual([
        [t.edit, t.deactivate, t.erp, t.remove],
        [t.edit, t.activate, t.erp, t.remove],
        [t.edit, t.deactivate, t.remove],
        [t.edit, t.activate, t.remove],
      ]);
      expectDestructiveInGrid(workers, `${width}px ${language} Funcionários`, t.remove);
      await expectNoHorizontalOverflow(page, `${width}px ${language} Funcionários`);
      if (language === 'pt') await page.screenshot({ path: `test-results/admin-funcionarios-acciones-${width}.png`, fullPage: true });

      // Las demás tarjetas compartían el mismo patrón flex/nowrap/anywhere y reciben la misma
      // rejilla, con el mismo piso de 48px y el destructivo en su celda cuando existe.
      const tabs: [string, string[][]][] = [
        ['categories', [[t.edit, t.deactivate, t.remove], [t.edit, t.activate, t.remove]]],
        ['tasks', [[t.edit, t.deactivate, t.remove], [t.edit, t.activate, t.remove]]],
        ['drivers', [[t.edit, t.deactivate, t.remove], [t.edit, t.activate, t.remove]]],
        ['vehicles', [[t.edit, t.deactivate, t.remove], [t.edit, t.activate, t.remove]]],
      ];
      for (const [tab, expected] of tabs) {
        await page.getByTestId(`admin-tab-${tab}`).click();
        await expect(page.locator('table.responsive-card-table tbody tr')).toHaveCount(2);
        const rows = await measureCardRows(page);
        expect(expectReadableCards(rows, `${width}px ${language} ${tab}`)).toEqual(expected);
        expectDestructiveInGrid(rows, `${width}px ${language} ${tab}`, t.remove);
        await expectNoHorizontalOverflow(page, `${width}px ${language} ${tab}`);
      }
    }
  });

  test(`Auditoria ${width}px: la tarjeta y la paginación no se pisan, en pt y es`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 932 });
    await page.route('**/api/admin/audit**', (route) =>
      route.fulfill(json({
        logs: [
          {
            id: 9001,
            user_id: 42,
            display_name: 'Pessoa Com Nome Comprido De Planta',
            action: 'update',
            entity_type: 'users',
            entity_id: 42,
            ip_address: null,
            details: JSON.stringify({ campo: 'credencial_erp_redefinida', origem: 'painel_administrativo' }),
            created_at: '2026-12-17T11:09:00.000Z',
          },
        ],
        total: 1234,
        page: 1,
        limit: 20,
        totalPages: 62,
      })),
    );
    await goToProtected(page, '/admin/audit', (await getE2EIdentities(page)).admin);
    await expect(page.getByTestId('audit-pagination')).toBeVisible();

    // La tarjeta de auditoría no lleva fila de acciones; lo que puede romperse es la paginación,
    // donde el recuento y Anterior/Próximo o Anterior/Siguiente comparten fila.
    for (const [language, expectedButtons] of [
      ['pt', ['Anterior', 'Próximo']],
      ['es', ['Anterior', 'Siguiente']],
    ] as const) {
      if (language === 'es') await page.getByRole('button', { name: 'ES', exact: true }).click();
      await expect(page.getByTestId('audit-pagination')).toContainText(expectedButtons[1]);
    const measured = await page.evaluate(() => {
      const plain = (r: DOMRect) => ({ x: r.x, y: r.y, width: r.width, height: r.height });
      const bar = document.querySelector('[data-testid="audit-pagination"]') as HTMLElement;
      return {
        bar: plain(bar.getBoundingClientRect()),
        buttons: [...bar.querySelectorAll('button')].map((button) => {
          const range = document.createRange();
          range.selectNodeContents(button);
          return {
            label: (button.textContent ?? '').trim(),
            box: plain(button.getBoundingClientRect()),
            text: plain(range.getBoundingClientRect()),
          };
        }),
        cells: [...document.querySelectorAll('table.responsive-card-table tbody td')].map((td) => ({
          scrollWidth: td.scrollWidth,
          clientWidth: td.clientWidth,
          truncated: td.classList.contains('truncate'),
        })),
      };
    });
    const buttons = measured.buttons.map((b) => ({ label: b.label, box: rect(b.box), text: rect(b.text) }));
    expect(buttons.map((b) => b.label)).toEqual([...expectedButtons]);
    for (const button of buttons) {
      expect(button.box.height, `Auditoria ${width}px ${language} «${button.label}»: blanco táctil`).toBeGreaterThanOrEqual(44);
      expect(button.text.x).toBeGreaterThanOrEqual(button.box.x - 1);
      expect(button.text.right, `Auditoria ${width}px ${language} «${button.label}»: el texto entero`).toBeLessThanOrEqual(button.box.right + 1);
      expect(button.box.right).toBeLessThanOrEqual(rect(measured.bar).right + 1);
    }
    expect(overlaps(buttons[0].box, buttons[1].box)).toBe(false);
    // Salvo la celda de detalles, que se corta a propósito con su título completo, ninguna celda
    // esconde texto fuera de su caja.
    for (const cell of measured.cells.filter((c) => !c.truncated)) {
      expect(cell.scrollWidth).toBeLessThanOrEqual(cell.clientWidth + 1);
    }
    await expectNoHorizontalOverflow(page, `Auditoria ${width}px ${language}`);
    }
  });
}

test('Admin 1440px: la tabla sigue siendo tabla, con las acciones en una fila', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockAdminLists(page);
  await goToProtected(page, '/admin', (await getE2EIdentities(page)).admin);
  await page.getByTestId('admin-tab-workers').click();
  await expect(page.getByTestId('admin-worker-erp-reset-42')).toBeVisible();
  await expect(page.locator('table.responsive-card-table thead')).toBeVisible();

  const rows = await measureCardRows(page);
  expect(expectReadableCards(rows, '1440px Funcionários', 36)).toEqual([
    ['Editar', 'Desativar', 'Redefinir credencial ERP', 'Excluir'],
    ['Editar', 'Ativar', 'Redefinir credencial ERP', 'Excluir'],
    ['Editar', 'Desativar', 'Excluir'],
    ['Editar', 'Ativar', 'Excluir'],
  ]);
  // En escritorio nadie pidió tarjetas: las cuatro acciones comparten fila, en orden.
  for (const row of rows) {
    const tops = row.buttons.map((b) => b.box.y);
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
    for (let i = 1; i < row.buttons.length; i++) {
      expect(row.buttons[i].box.x).toBeGreaterThanOrEqual(row.buttons[i - 1].box.right);
    }
  }
  await expectNoHorizontalOverflow(page, '1440px Funcionários');
  await page.screenshot({ path: 'test-results/admin-funcionarios-acciones-1440.png', fullPage: true });
});
