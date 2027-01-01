import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The Spanish and Portuguese dictionaries have to say the same things.
 *
 * A key that exists in only one language is not a missing translation: it is a screen that shows the raw
 * key name, or a Portuguese sentence, to whoever reads the app in the other language.
 */
const LOCALES = ['pt-BR', 'es'] as const;

type Dictionary = { [key: string]: string | Dictionary };

function read(locale: string): Dictionary {
  const url = new URL(`../i18n/locales/${locale}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as Dictionary;
}

function flatten(node: Dictionary, prefix = ''): Map<string, string> {
  const flat = new Map<string, string>();
  for (const [key, value] of Object.entries(node)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') flat.set(path, value);
    else for (const [inner, text] of flatten(value, path)) flat.set(inner, text);
  }
  return flat;
}

const dictionaries = new Map(LOCALES.map((locale) => [locale, flatten(read(locale))]));

describe('locale parity', () => {
  it('has the same keys in Portuguese and Spanish', () => {
    const [pt, es] = [dictionaries.get('pt-BR')!, dictionaries.get('es')!];
    assert.deepEqual([...pt.keys()].filter((key) => !es.has(key)), [], 'keys only in pt-BR');
    assert.deepEqual([...es.keys()].filter((key) => !pt.has(key)), [], 'keys only in es');
  });

  it('keeps the operator label of the baixa saying it is the session, in both languages', () => {
    // The operator of a salida is not a field: it is the session that created the movement, and the label next
    // to the username has to say that instead of "read-only", which the reader takes for a disabled control.
    assert.equal(dictionaries.get('es')!.get('salida.session'), 'Sesión');
    assert.equal(dictionaries.get('pt-BR')!.get('salida.session'), 'Sessão');
    for (const locale of LOCALES) {
      assert.equal(dictionaries.get(locale)!.has('salida.readOnly'), false, `${locale} kept salida.readOnly`);
    }
  });

  it('keeps the screen labels that were Portuguese in Spanish in their own language', () => {
    const pt = dictionaries.get('pt-BR')!;
    const es = dictionaries.get('es')!;

    // Portuguese stays Portuguese (the plant's language) on the screens where it was already fixed.
    assert.equal(pt.get('massas.navHistory'), 'Histórico de Massas');
    assert.equal(pt.get('salida.navHistory'), 'Histórico de Saídas');
    assert.equal(pt.get('salida.historyTitle'), 'Histórico de Saídas');
    assert.equal(pt.get('loading.save'), 'Salvar Horário');
    assert.equal(pt.get('stock.terceirizados'), 'Terceirizados');
    assert.equal(pt.get('salida.today'), 'Hoje');
    assert.equal(pt.get('audit.actions.refresh'), 'Renovação de sessão');
    assert.equal(pt.get('erpLock.overrideDelete'), 'Excluir com desbloqueio');

    // Spanish shows Spanish and no longer falls back to the Portuguese words or verbs.
    assert.equal(es.get('massas.navHistory'), 'Historial de Masas');
    assert.equal(es.get('salida.navHistory'), 'Historial de salidas');
    assert.equal(es.get('salida.historyTitle'), 'Historial de salidas');
    assert.equal(es.get('moduleHelp.salidaHistory.title'), 'Historial de Salidas');
    assert.equal(es.get('loading.save'), 'Guardar horario');
    assert.equal(es.get('stock.terceirizados'), 'Tercerizados');
    assert.equal(es.get('reports.receiptsSubtitle'), 'Productos que no son masa, incluidos los tercerizados.');
    assert.equal(es.get('salida.today'), 'Hoy');
    assert.equal(es.get('audit.actions.refresh'), 'Renovación de sesión');
    assert.equal(es.get('erpLock.overrideDelete'), 'Eliminar con desbloqueo');

    for (const key of [
      'massas.navHistory',
      'salida.navHistory',
      'salida.historyTitle',
      'loading.save',
      'stock.terceirizados',
      'reports.receiptsSubtitle',
      'salida.today',
      'audit.actions.refresh',
      'erpLock.overrideDelete',
    ]) {
      assert.notEqual(es.get(key), undefined, `es is missing ${key}`);
      assert.doesNotMatch(
        es.get(key) ?? '',
        /Histórico de Massas|Histórico de Salidas|Salvar Horario|Terceirizados|terceirizados|Excluir/,
        `es ${key} still carries Portuguese`,
      );
    }
  });

  it('keeps the placeholders of the ERP results in both languages', () => {
    for (const locale of LOCALES) {
      const flat = dictionaries.get(locale)!;
      for (const key of ['massas.erp.syncOk_one', 'massas.erp.syncOk_other']) {
        assert.match(flat.get(key) ?? '', /\{\{count\}\}/, `${locale} ${key} lost {{count}}`);
        assert.match(flat.get(key) ?? '', /\{\{date\}\}/, `${locale} ${key} lost {{date}}`);
      }
      for (const key of ['massas.erp.syncEmpty']) {
        assert.match(flat.get(key) ?? '', /\{\{date\}\}/, `${locale} ${key} lost {{date}}`);
      }
      for (const key of [
        'massas.erp.syncOkTitle',
        'massas.erp.syncErrorTitle',
        'massas.erp.syncError',
        'massas.erp.mirrorHint',
        'massas.aero.resultTestOkTitle',
        'massas.aero.resultTestErrorTitle',
        'massas.aero.resultTestWarnTitle',
        'massas.close',
      ]) {
        assert.ok((flat.get(key) ?? '').trim().length > 0, `${locale} is missing ${key}`);
      }
    }
  });
});

/**
 * Parity between the two dictionaries is not enough: a key that no dictionary defines renders raw on the
 * screen in every language. That is how the dashboard ended up showing `reports.shareWhatsApp` and
 * `loading.edit` — the keys were missing from both locales, so the parity test above could not see them.
 *
 * This scans the screens (pages, components and the lib helpers that hand keys to them) for the keys they
 * actually ask for — direct `t('…')` calls and the `*Key` props that carry a key to a component — and
 * requires each one to resolve in both languages. A key used with a count resolves through its plural
 * forms, so a base key with `_one`/`_other` variants counts as defined.
 */
const SRC_ROOT = fileURLToPath(new URL('../', import.meta.url));

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== '__e2e__') files.push(...sourceFiles(path));
    } else if (['.ts', '.tsx'].includes(extname(entry.name)) && !entry.name.includes('.test.')) {
      files.push(path);
    }
  }
  return files;
}

const KEY_PATTERNS = [
  /\b(?:t|i18n\.t)\(\s*['"`]([a-zA-Z][a-zA-Z0-9_.]+)['"`]/g,
  /\b(?:labelKey|titleKey|messageKey|operatorKey|descriptionKey|helpKey)\s*:\s*['"`]([a-zA-Z][a-zA-Z0-9_.]+)['"`]/g,
];

function usedKeys(): Map<string, string[]> {
  const used = new Map<string, string[]>();
  for (const file of sourceFiles(SRC_ROOT)) {
    const text = readFileSync(file, 'utf8');
    for (const pattern of KEY_PATTERNS) {
      for (const match of text.matchAll(pattern)) {
        const key = match[1];
        if (!key.includes('.')) continue;
        const where = file.slice(SRC_ROOT.length);
        const list = used.get(key) ?? [];
        if (!list.includes(where)) list.push(where);
        used.set(key, list);
      }
    }
  }
  return used;
}

function resolves(flat: Map<string, string>, key: string): boolean {
  if (flat.has(key)) return true;
  // Pluralised keys are stored only as their `_one`/`_other` forms and are always called with a count.
  if (flat.has(`${key}_one`) && flat.has(`${key}_other`)) return true;
  // A key that names a whole branch (for example `moduleHelp.<module>.sections`, read back with
  // `returnObjects`) resolves to the entries under it.
  for (const defined of flat.keys()) if (defined.startsWith(`${key}.`)) return true;
  return false;
}

describe('keys used by the screens', () => {
  it('resolves every key the screens ask for, in both languages', () => {
    const used = usedKeys();
    assert.ok(used.size > 500, `the scan only found ${used.size} keys: it is not reading the screens`);
    for (const locale of LOCALES) {
      const flat = dictionaries.get(locale)!;
      const missing = [...used.entries()]
        .filter(([key]) => !resolves(flat, key))
        .map(([key, files]) => `${key} (used in ${files.join(', ')})`);
      assert.deepEqual(missing, [], `keys used by a screen but missing in ${locale}`);
    }
  });

  it('keeps the dashboard action labels that once rendered raw', () => {
    // Regression: DashboardPage links asked for these two keys while neither locale defined them, so the
    // home screen showed the key names themselves. Their wording mirrors the sibling keys that already
    // existed: `salida.shareWhatsApp` for the share link and `loading.editEntry` for the edit link.
    assert.equal(dictionaries.get('pt-BR')!.get('reports.shareWhatsApp'), 'Compartilhar por WhatsApp');
    assert.equal(dictionaries.get('es')!.get('reports.shareWhatsApp'), 'Compartir por WhatsApp');
    assert.equal(dictionaries.get('pt-BR')!.get('loading.edit'), 'Editar');
    assert.equal(dictionaries.get('es')!.get('loading.edit'), 'Editar');
  });
});
