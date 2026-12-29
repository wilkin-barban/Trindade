import { expect, test } from '@playwright/test';
import { getE2EIdentities, goToProtected } from './auth-helpers';

/**
 * Editar usuario: sección Credencial ERP del trabajador en móvil y escritorio.
 * Mocks locales de usuarios/estado; ninguna credencial real se lee ni se guarda.
 */
for (const width of [390, 1440]) {
  test.describe(`Credencial ERP admin visual ${width}px`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 } });

    test('muestra estado, campos y botones completos sin revelar senha', async ({ page }) => {
      const identities = await getE2EIdentities(page);
      await page.route('**/api/admin/users**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            users: [
              {
                id: 42,
                username: 'jaime',
                display_name: 'Jaime',
                role_id: 2,
                role_name: 'Trabalhador',
                is_active: 1,
                must_change_password: false,
                erp_credential_configured: true,
              },
            ],
          }),
        }),
      );
      await page.route('**/api/integration/aero/settings/users/42', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            configured: true,
            wsUrl: 'http://192.168.25.250:1453/api',
            username: 'JAIME',
            hasPassword: true,
            vaultVersion: 2,
            updatedAt: '2026-12-16T11:00:00.000Z',
          }),
        }),
      );

      await goToProtected(page, '/admin', identities.admin);
      await page.getByTestId('admin-tab-workers').click();
      await expect(page.getByTestId('admin-worker-erp-42')).toBeVisible();
      await page.locator('tr', { hasText: 'jaime' }).getByRole('button').first().click();

      const section = page.getByTestId('admin-worker-erp-credential-42');
      await expect(section).toBeVisible();
      await expect(page.getByTestId('admin-worker-erp-status')).toBeVisible();
      await expect(page.getByTestId('admin-worker-erp-username')).toHaveValue('JAIME');
      await expect(page.getByTestId('admin-worker-erp-password')).toHaveValue('');
      for (const id of ['admin-worker-erp-save', 'admin-worker-erp-test', 'admin-worker-erp-delete']) {
        const button = page.getByTestId(id);
        await expect(button).toBeVisible();
        const box = await button.boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);
        if (width === 390) expect(box?.width ?? 0).toBeGreaterThan(260);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `test-results/admin-erp-credential-${width}.png`, fullPage: true });
    });

    test('reset y borrado confirman en diálogo propio con contraseña enmascarada y error inline', async ({ page }) => {
      const identities = await getE2EIdentities(page);
      await page.route('**/api/admin/users**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            users: [
              {
                id: 42,
                username: 'jaime',
                display_name: 'Jaime',
                role_id: 2,
                role_name: 'Trabalhador',
                is_active: 1,
                must_change_password: false,
                erp_credential_configured: true,
              },
            ],
          }),
        }),
      );
      await page.route('**/api/integration/aero/settings/users/42', (route) => {
        if (route.request().method() === 'DELETE') {
          return route.fulfill({
            status: 401,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'Senha da conta incorreta.', code: 'auth.reauth_failed' }),
          });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            configured: true,
            wsUrl: 'http://192.168.25.250:1453/api',
            username: 'JAIME',
            hasPassword: true,
            vaultVersion: 2,
            updatedAt: '2026-12-16T11:00:00.000Z',
          }),
        });
      });

      await goToProtected(page, '/admin', identities.admin);
      await page.getByTestId('admin-tab-workers').click();
      await page.getByTestId('admin-worker-erp-reset-42').click();

      const resetDialog = page.getByTestId('admin-erp-reset-dialog');
      await expect(resetDialog).toBeVisible();
      const password = page.getByTestId('admin-erp-reset-dialog-password');
      await expect(password).toHaveAttribute('type', 'password');
      const dialogBox = await resetDialog.boundingBox();
      expect(dialogBox?.x ?? -1).toBeGreaterThanOrEqual(0);
      expect((dialogBox?.x ?? 0) + (dialogBox?.width ?? 0)).toBeLessThanOrEqual(width + 1);
      for (const id of ['admin-erp-reset-dialog-cancel', 'admin-erp-reset-dialog-confirm']) {
        const box = await page.getByTestId(id).boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);
        if (width === 390) expect(box?.width ?? 0).toBeGreaterThan(260);
      }
      await page.screenshot({ path: `test-results/admin-erp-reset-dialog-${width}.png` });

      // Sin contraseña: error inline, el diálogo sigue abierto.
      await page.getByTestId('admin-erp-reset-dialog-confirm').click();
      await expect(page.getByTestId('admin-erp-reset-dialog-error')).toBeVisible();
      await expect(resetDialog).toBeVisible();

      // Contraseña rechazada por el servidor: error inline, sin cerrar ni perder el campo.
      await password.fill('senha-errada');
      await page.getByTestId('admin-erp-reset-dialog-confirm').click();
      await expect(page.getByTestId('admin-erp-reset-dialog-error')).toBeVisible();
      await expect(resetDialog).toBeVisible();
      await expect(password).toHaveValue('senha-errada');

      await page.getByTestId('admin-erp-reset-dialog-cancel').click();
      await expect(resetDialog).toBeHidden();

      // Borrado desde Editar usuario: diálogo propio anidado; cancelar no cierra la edición.
      await page.locator('tr', { hasText: 'jaime' }).getByRole('button').first().click();
      const section = page.getByTestId('admin-worker-erp-credential-42');
      await expect(section).toBeVisible();
      await page.getByTestId('admin-worker-erp-current-password').fill('admin-pass');
      await page.getByTestId('admin-worker-erp-delete').click();
      const deleteDialog = page.getByTestId('admin-worker-erp-delete-dialog');
      await expect(deleteDialog).toBeVisible();
      await page.screenshot({ path: `test-results/admin-erp-delete-dialog-${width}.png` });
      await page.keyboard.press('Escape');
      await expect(deleteDialog).toBeHidden();
      await expect(section).toBeVisible();

      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBeLessThanOrEqual(0);
    });
  });
}
