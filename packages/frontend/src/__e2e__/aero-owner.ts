import { expect, type Page } from '@playwright/test';
import { getE2EIdentities, loginViaApi } from './auth-helpers';

const API = 'http://localhost:3099/api';

/**
 * The one account the company integration belongs to.
 *
 * `isAeroAllowed` opens the panel and the sync switch to both plant roles, and the vault is per account. This
 * helper keeps using the owner because the URL field is owner-only, and a second spec creating `wilkin` with
 * another password would lock the first one out -- a test collision, not a product defect.
 */
export const AERO_OWNER = { username: 'wilkin', password: 'wilkin-result-dialogs-2026' } as const;

/**
 * Creates the owner if this run did not, through the fixture admin.
 *
 * Creation now returns a server-generated temporary password and forces a change, so the helper
 * completes that first-login change to the owner's known e2e password. If the account already
 * exists with that password, it is left alone; if it exists in another state, the fixture admin
 * resets it and the same change is completed.
 */
export async function ensureAeroOwner(page: Page): Promise<void> {
  const existing = await page.request.post(`${API}/auth/login`, { data: AERO_OWNER });
  if (existing.ok()) return;

  const identities = await getE2EIdentities(page);
  const login = await page.request.post(`${API}/auth/login`, { data: identities.admin });
  const token = (await login.json()).token as string;
  const created = await page.request.post(`${API}/admin/users`, {
    headers: { authorization: `Bearer ${token}` },
    data: { username: AERO_OWNER.username, display_name: 'Wilkin', role_id: 1 },
  });
  expect([201, 400]).toContain(created.status());

  let temporaryPassword: string | undefined;
  if (created.status() === 201) {
    temporaryPassword = ((await created.json()) as { temporary_password?: string }).temporary_password;
  } else {
    const users = await page.request.get(`${API}/admin/users`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const owner = ((await users.json()) as { users: { id: number; username: string }[] }).users
      .find((user) => user.username === AERO_OWNER.username);
    expect(owner).toBeTruthy();
    const reset = await page.request.post(`${API}/admin/users/${owner!.id}/reset-password`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(reset.status()).toBe(200);
    temporaryPassword = ((await reset.json()) as { temporary_password?: string }).temporary_password;
  }
  expect(temporaryPassword).toBeTruthy();

  const temporaryLogin = await page.request.post(`${API}/auth/login`, {
    data: { username: AERO_OWNER.username, password: temporaryPassword },
  });
  expect(temporaryLogin.status()).toBe(200);
  const temporaryToken = ((await temporaryLogin.json()) as { token: string }).token;
  const changed = await page.request.post(`${API}/auth/change-password`, {
    headers: { authorization: `Bearer ${temporaryToken}` },
    data: { currentPassword: temporaryPassword, newPassword: AERO_OWNER.password },
  });
  expect(changed.status()).toBe(200);
}

/** The owner, created if needed and logged in for the next page. */
export async function loginAsAeroOwner(page: Page): Promise<void> {
  await ensureAeroOwner(page);
  await loginViaApi(page, AERO_OWNER);
}

/**
 * The owner's bearer token, for the API calls the helpers make outside the page's own session.
 *
 * `page.request` does not inherit the `localStorage` that `loginViaApi` seeds, so a helper that has to talk to
 * the API asks for a token of its own. It is the owner's, because the address is owner-only; the vault itself is
 * per authenticated operator.
 */
export async function loginAeroOwnerForApi(page: Page): Promise<string> {
  const login = await page.request.post(`${API}/auth/login`, { data: AERO_OWNER });
  expect(login.status()).toBe(200);
  return ((await login.json()) as { token: string }).token;
}

/**
 * Empties the vault of the owner, so a spec that reads it starts from «not configured».
 *
 * The vault used to be `sessionStorage`: every test threw it away with its browser context. It is now one row
 * per owner in the server's database, shared by every spec of the run, and a spec that saved a plant address or
 * a password leaves it for the next one. A spec that depends on the vault says what it expects to find instead
 * of inheriting whatever the previous file wrote.
 *
 * It runs as the owner through the API, not through the panel: clearing a spec's precondition is not the
 * behaviour under test, and the panel's own clear button is exercised by the spec that tests the form.
 */
export async function resetAeroVault(page: Page): Promise<void> {
  await loginAsAeroOwner(page);
  const token = await loginAeroOwnerForApi(page);
  // Fase 3: borrar la credencial exige Administrador reautenticado, igual que guardarla.
  const removed = await page.request.delete(`${API}/integration/aero/settings`, {
    headers: { authorization: `Bearer ${token}` },
    data: { current_password: AERO_OWNER.password },
  });
  expect(removed.status()).toBe(204);
}

/**
 * Writes the vault of the owner, for the specs that need the state and not the form.
 *
 * The panel's save is a behaviour of its own and stays covered by the specs that test it. Everything else
 * only needs the server to hold a known address, user and secret before the screen opens.
 */
export async function saveAeroVault(
  page: Page,
  input: { wsUrl: string; username: string; password: string },
): Promise<void> {
  await loginAsAeroOwner(page);
  const token = await loginAeroOwnerForApi(page);
  const saved = await page.request.put(`${API}/integration/aero/settings`, {
    headers: { authorization: `Bearer ${token}` },
    // Fase 3: el PUT exige reauth de Administrador con la contraseña de la cuenta.
    data: { ...input, current_password: AERO_OWNER.password },
  });
  expect(saved.status()).toBe(200);
  // The server answers with the fact and never with the secret (I1): the helper proves the password landed
  // without ever reading it back.
  const body = (await saved.json()) as { hasPassword?: boolean; password?: unknown };
  expect(body.hasPassword).toBe(true);
  expect(body.password).toBeUndefined();
}

/**
 * Saves the ERP credential through the panel, the way an operator writes it once.
 *
 * It used to live in this tab's `sessionStorage`, and that is what the vault replaced: the secret now leaves
 * the browser on save, encrypted, and never comes back. The path stays here because it is still the only
 * screen that accepts a new password.
 */
/**
 * Fase 3: el PUT del vault lleva `current_password` (reauth admin) y el
 * servidor lo exige. La spec verifica que la reauth viaja en el cuerpo y lo
 * deja pasar tal cual: retirarla era el andamiaje contra el backend Fase 2 y
 * contra Fase 3 cada guardado sin reauth cuenta como fallo (401, y 429 tras
 * diez fallos de la cuenta).
 */
export async function acceptVaultReauth(page: Page): Promise<void> {
  await page.route('**/api/integration/aero/settings', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    expect(typeof body.current_password).toBe('string');
    expect(String(body.current_password).length).toBeGreaterThan(0);
    await route.continue();
  });
}

export async function openErpSession(page: Page, password = 'senha'): Promise<void> {
  await acceptVaultReauth(page);
  await page.goto('/admin');
  await page.locator('[data-testid="admin-tab-integration"]').click();
  await page.locator('[data-testid="aero-ws-user"]').fill('wilkin');
  await page.locator('[data-testid="aero-ws-pass"]').fill(password);
  // Fase 3: guardar la credencial exige reauth con la contraseña de la cuenta.
  await page.locator('[data-testid="aero-current-password"]').fill(AERO_OWNER.password);
  await page.locator('[data-testid="aero-save"]').click();
  await expect(page.getByText(/Configuración guardada|Configuração salva/)).toBeVisible();
}

/**
 * Puts the e2e server back to the state a single-file run starts from.
 *
 * The suite shares one server and one database for the whole run, so a spec that asserts an exact count of what
 * exists -- how many products left, how many rows the day holds -- inherits whatever the previous file wrote. The
 * e2e app mounts a test-only reset that drops and reseeds its in-memory database, and the identities already
 * handed out keep working because the reset re-creates the same users.
 */
export async function resetE2eServer(page: Page): Promise<void> {
  const response = await page.request.post('http://localhost:3099/__test_reset');
  expect(response.status()).toBe(204);
}

/** Leaves the current screen for another one of the app, without a reload: the app's own navigation. */
export async function navigateInApp(page: Page, href: string): Promise<void> {
  const openSidebar = page.getByRole('button', { name: /Abrir men/ });
  if (await openSidebar.isVisible().catch(() => false)) {
    await openSidebar.click();
  }
  await page.locator(`a[href="${href}"]`).first().click();
  await expect(page).toHaveURL(new RegExp(`${href.replace('/', '\\/')}$`));
}

