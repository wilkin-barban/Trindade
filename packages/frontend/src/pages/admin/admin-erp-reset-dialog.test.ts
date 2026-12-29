import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

/**
 * El reset/borrado de la credencial ERP, leído como fuente y como locales.
 *
 * La auditoría de diseño (P1, 16/12/2026) encontró `window.confirm` + `window.prompt`
 * pidiendo la contraseña del administrador en claro en el iPhone, con los textos
 * `erpReset*` en español dentro del locale pt-BR. Esto fija que ningún flujo admin de
 * credencial ERP vuelva al diálogo del navegador y que cada idioma diga lo suyo.
 */
const dashboard = readFileSync(new URL('./AdminDashboard.tsx', import.meta.url), 'utf8');
const section = readFileSync(new URL('./AdminWorkerErpCredentialSection.tsx', import.meta.url), 'utf8');
const pt = JSON.parse(
  readFileSync(new URL('../../i18n/locales/pt-BR.json', import.meta.url), 'utf8'),
) as { admin: { workers: Record<string, unknown> } };
const es = JSON.parse(
  readFileSync(new URL('../../i18n/locales/es.json', import.meta.url), 'utf8'),
) as { admin: { workers: Record<string, unknown> } };

function erpResetBlock(workers: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(workers).filter(([key]) => key.startsWith('erpReset')),
  ) as Record<string, string>;
}

describe('admin ERP credential reset/delete dialog', () => {
  it('never asks through window.confirm or window.prompt', () => {
    for (const source of [dashboard, section]) {
      assert.equal(source.includes('window.confirm('), false);
      assert.equal(source.includes('window.prompt('), false);
      assert.ok(source.includes('AdminErpCredentialConfirmDialog'));
    }
  });

  it('resets through the same endpoint, with the password from the dialog', () => {
    const reset = dashboard.slice(
      dashboard.indexOf('async function confirmErpReset'),
      dashboard.indexOf('async function handleProfileSubmit'),
    );
    assert.ok(reset.includes('`/integration/aero/settings/users/${erpResetTarget.id}`'));
    assert.ok(reset.includes('current_password: password'));
    // Un rechazo se lee inline en el diálogo, no en el banner general de la página.
    assert.ok(reset.includes("setErpResetError(t('admin.workers.erpResetError'))"));
    assert.ok(dashboard.includes('testId="admin-erp-reset-dialog"'));
    assert.ok(section.includes('testId="admin-worker-erp-delete-dialog"'));
  });

  it('keeps the erpReset keys in parity and in their own language', () => {
    const ptBlock = erpResetBlock(pt.admin.workers);
    const esBlock = erpResetBlock(es.admin.workers);
    assert.deepEqual(Object.keys(ptBlock).sort(), Object.keys(esBlock).sort());
    assert.ok(Object.keys(ptBlock).length >= 6);

    // Portugués de planta, sin el español que traía el bloque.
    assert.equal(ptBlock.erpReset, 'Redefinir credencial ERP');
    assert.match(ptBlock.erpResetTitle, /Redefinir a credencial ERP de \{\{username\}\}\?/);
    assert.match(ptBlock.erpResetPasswordLabel, /Sua senha de administrador/);
    for (const value of Object.values(ptBlock)) {
      assert.equal(value.includes('¿'), false, value);
      assert.equal(/contraseña|Resetear|reseteada/i.test(value), false, value);
    }

    // Español, con su apertura de pregunta y su vocabulario.
    assert.match(esBlock.erpResetTitle, /^¿Resetear la credencial ERP de \{\{username\}\}\?$/);
    assert.match(esBlock.erpResetPasswordLabel, /Tu contraseña de administrador/);
    assert.match(esBlock.erpResetError, /No fue posible resetear/);
  });
});
