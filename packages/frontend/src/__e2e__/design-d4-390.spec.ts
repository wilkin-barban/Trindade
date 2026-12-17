import { expect, test } from '@playwright/test';
import { getE2EIdentities, goToProtected } from './auth-helpers';

/** D4 en 390 px: título/lang sin inglés, ojo de contraseña, búsqueda Admin y progreso. */
test.use({ viewport: { width: 390, height: 844 } });

test.describe('diseño D4 en el teléfono', () => {
  test('login: contraseña enmascarada con mostrar/ocultar y título sin inglés', async ({ page }) => {
    await page.goto('/login');
    const password = page.locator('#password');
    await expect(password).toBeVisible({ timeout: 15000 });
    await expect(password).toHaveAttribute('type', 'password');
    expect(await page.title()).not.toContain('Operations');
    expect(await page.evaluate(() => document.documentElement.lang)).toMatch(/^(pt-BR|es)$/);
    await page.getByRole('button', { name: /Mostrar (senha|contraseña)/ }).click();
    await expect(password).toHaveAttribute('type', 'text');
  });

  test('Admin busca en la lista y el informe muestra su progreso', async ({ page }) => {
    const admin = (await getE2EIdentities(page)).admin;
    await goToProtected(page, '/admin', admin);
    await expect(page.getByTestId('admin-list-search')).toBeVisible({ timeout: 15000 });
    await page.getByTestId('admin-list-search').fill('zzz-sin-resultado-d4');
    await expect(page.getByText(/zzz-sin-resultado-d4/)).toBeVisible();
    await page.getByTestId('admin-list-search-clear').click();
    await page.goto('/reports');
    await expect(page.getByTestId('report-progress')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('report-progress-summary')).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: 'test-results/design-d4-reports-390.png' });
  });
});
