import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

/**
 * Fase D4 (diseño web): i18n sin restos, iconografía Lucide y formularios.
 * Lo corregido no puede volver: voseo en es, portugués en es, título en inglés,
 * emojis de UI en Dashboard/Relatórios/Compartilhar, contraseñas sin ojo y
 * paginación «0 registros».
 */
const src = new URL('..', import.meta.url).pathname;
const read = (path: string) => readFileSync(join(src, path), 'utf8');
const es = read('i18n/locales/es.json');
const pt = read('i18n/locales/pt-BR.json');

describe('diseño D4 web', () => {
  it('español neutro con tú: sin voseo en las cadenas es', () => {
    const voseo = /\b(vos|tenés|querés|podés|acá|Usá|Elegí|Volvé|Intentá|Revisá|Verificá|Probá|Configurá|Sincronizá|Cambiá|Informá|Seleccioná|Restablecé|pegalo|copialo|guardala|descargala)\b/;
    assert.equal(voseo.test(es), false);
  });

  it('sin restos pt en es ni en en el título', () => {
    for (const resto of ['Salida / Baixa', 'Calculador de Estoque', 'Testar conexão', 'Reenviar ao ERP', 'Histórico de Saídas', 'Integração ERP']) {
      assert.equal(es.includes(resto), false, resto);
    }
    assert.equal(pt.includes('Calculador de Estoque'), false);
    const index = readFileSync(join(src, '..', 'index.html'), 'utf8');
    assert.equal(index.includes('Operations'), false);
    assert.ok(index.includes('Operações'));
    const config = read('i18n/config.ts');
    assert.ok(config.includes('document.documentElement.lang'));
    assert.ok(config.includes('app.documentTitle'));
  });

  it('emojis de UI fuera de Dashboard, Relatórios y Compartilhar: Lucide', () => {
    const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
    for (const path of [
      'pages/DashboardPage.tsx',
      'pages/ReportsPage.tsx',
      'pages/ReportEditPage.tsx',
      'pages/ReportViewPage.tsx',
      'pages/ReportHistoryPage.tsx',
      'pages/ShareAppPage.tsx',
      'components/reports/MassasReportSection.tsx',
    ]) {
      assert.equal(emoji.test(read(path)), false, path);
    }
  });

  it('toda contraseña usa PasswordInput con mostrar/ocultar', () => {
    for (const path of [
      'pages/LoginPage.tsx',
      'pages/ChangePasswordPage.tsx',
      'pages/ShareAppPage.tsx',
      'pages/admin/AdminDashboard.tsx',
      'pages/admin/AdminWorkerErpCredentialSection.tsx',
      'pages/admin/AdminErpCredentialConfirmDialog.tsx',
      'pages/massas/AeroIntegrationPanel.tsx',
    ]) {
      const text = read(path);
      assert.ok(text.includes('PasswordInput'), path);
      assert.equal(/<Input[^>]*type="password"/.test(text), false, path);
    }
  });

  it('paginación oculta con 0 registros y plural de registro', () => {
    for (const path of ['pages/ReportHistoryPage.tsx', 'pages/LoadingHistoryPage.tsx']) {
      assert.ok(read(path).includes('pagination.total > 0'), path);
    }
    assert.ok(read('pages/admin/AuditPage.tsx').includes('total > 0'));
    assert.ok(es.includes('"pagination_one"') && es.includes('{{count}} registro'));
    assert.ok(pt.includes('"pagination_one"') && pt.includes('{{count}} registro'));
  });

  it('búsqueda Admin, progreso de informe y Assaí sin columna vacía', () => {
    assert.ok(read('pages/admin/AdminDashboard.tsx').includes('admin-list-search'));
    assert.ok(read('pages/ReportsPage.tsx').includes('ReportProgress'));
    assert.ok(read('pages/AssaiCalculatorPage.tsx').includes('—'));
  });
});
