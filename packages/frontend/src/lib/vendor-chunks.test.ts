import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('schedule PDF loads the PDF writer only on demand', () => {
  const schedule = source('./schedule-pdf.ts');
  assert.doesNotMatch(schedule, /import\s*\{[^}]*exportPdf[^}]*\}\s*from\s*['"]\.\/exportPdf['"]/);
  assert.match(schedule, /import\(['"]\.\/exportPdf['"]\)/);
});

test('React and the router are assigned to a stable vendor chunk', () => {
  const config = source('../../vite.config.ts');
  assert.match(config, /['"]?vendor['"]?\s*:\s*\[[^\]]*['"]react['"][^\]]*['"]react-dom['"][^\]]*['"]react-router-dom['"]/s);
});
