import { describe, it } from 'node:test';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * La elección del `versionCode` de un tag, ensayada sobre el texto real del workflow.
 *
 * El caso no publica nada: el bloque que se ejecuta sólo decide un número y lo imprime. Sirve para separar dos
 * canales que hasta ahora se confundían -- el artefacto del tag público y el build que el canal interno sirve -- y
 * para fijar qué sigue siendo fallo cerrado cuando el pin de piloto y el binario commiteado se contradicen.
 *
 * Un test que copiara la lógica del workflow no probaría nada: se leería a sí mismo. Por eso el bloque se extrae del
 * YAML, y si alguien lo cambia el ensayo lo sigue.
 */
const workflow = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../../../.github/workflows/android-release.yml'),
  'utf8',
);

function block(from: string, to: string): string {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => line.includes(from));
  const end = lines.findIndex((line) => line.includes(to));
  assert.ok(start > -1 && end > start, `the workflow must still carry the block from "${from}" to "${to}"`);
  return lines
    .slice(start, end + 1)
    .map((line) => line.replace(/^ {10}/, ''))
    .join('\n');
}

/** El bloque que decide el código: el piso de producción y el pin de piloto, nada más. */
const selection = block('production_build="${PRODUCTION_BUILD_NUMBER:-}"', "printf 'Tag %s -> versionName");

/** La fórmula del tag, leída del workflow para no duplicarla. */
const formulaLine = workflow
  .split('\n')
  .map((line) => line.trim())
  .find((line) => line.startsWith('version_code=$(( major * 1000000'));

function codeFor(versionName: string): number {
  const [major, minor, patch] = versionName.split('.').map(Number);
  assert.ok(formulaLine, 'the workflow still encodes the versionCode from the tag');
  const formula = formulaLine.replace('version_code={{{', '')
    .replace('}}}', '')
    .replace('version_code=$((', '')
    .replace('))', '');
  return Number(
    // eslint-disable-next-line no-new-func
    new Function('major', 'minor', 'patch', `return ${formula}`)(major, minor, patch),
  );
}

type Run = { status: number; stdout: string; stderr: string };

function runSelection(fixture: { production?: string; pin?: string | null; withApk?: boolean; withSidecar?: boolean }): Run {
  const root = mkdtempSync(path.join(tmpdir(), 'trindade-release-'));
  const apkDir = path.join(root, 'packages/backend/apk');
  mkdirSync(apkDir, { recursive: true });

  const versionName = '0.8.14';
  if (fixture.withApk !== false && fixture.pin) {
    writeFileSync(path.join(apkDir, `trindade-${versionName}.apk`), 'fixture apk');
    if (fixture.withSidecar !== false) {
      writeFileSync(path.join(apkDir, `trindade-${versionName}.apk.sha256`), 'fixture  trindade-0.8.14.apk\n');
    }
  }
  if (fixture.pin) writeFileSync(path.join(apkDir, `trindade-${versionName}.build`), fixture.pin);

  const script = [
    'set -euo pipefail',
    "tag_name='v0.8.14'",
    `version_name='${versionName}'`,
    `version_code=${codeFor(versionName)}`,
    selection,
  ].join('\n');

  try {
    const stdout = execFileSync('bash', ['-c', script], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PRODUCTION_BUILD_NUMBER: fixture.production ?? '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const failed = error as { status?: number; stdout?: string; stderr?: string };
    return { status: failed.status ?? 1, stdout: failed.stdout ?? '', stderr: failed.stderr ?? '' };
  }
}

function chosen(run: Run): number {
  assert.equal(run.status, 0, `the block must accept this fixture: ${run.stderr}`);
  const match = /versionCode (\d+)/.exec(run.stdout);
  assert.ok(match, 'the block still reports the code it chose');
  return Number(match[1]);
}

describe('the release workflow picks one versionCode per artifact', () => {
  it('uses the tag floor when production says nothing and no pilot is pinned', () => {
    assert.equal(chosen(runSelection({})), codeFor('0.8.14'));
  });

  it('follows production above the tag floor, because phones already run that build', () => {
    assert.equal(chosen(runSelection({ production: '8029' })), 8029);
  });

  it('keeps the tag pinned to the tested binary when the pin sits above the floor', () => {
    assert.equal(chosen(runSelection({ pin: '8029\n' })), 8029);
  });

  it('still fails closed when the pin is below what production serves', () => {
    // El caso real de hoy: pin 8025, canal 8029. El tag no puede publicar 8025 encima de un canal que ya sirve 8029.
    const run = runSelection({ production: '8029', pin: '8025\n' });
    assert.notEqual(run.status, 0, 'the tag must be refused');
    assert.match(run.stderr, /at or above the required floor/);
  });

  it('still fails closed on a pin that is not a positive build number', () => {
    for (const pin of ['0\n', 'abc\n', '\n', '-3\n']) {
      const run = runSelection({ pin });
      assert.notEqual(run.status, 0, `pin ${JSON.stringify(pin)} must be refused`);
    }
  });

  it('still fails closed when a pin arrives without its binary or its checksum', () => {
    assert.match(runSelection({ pin: '8029\n', withApk: false }).stderr, /needs its committed APK and checksum/);
    assert.match(runSelection({ pin: '8029\n', withSidecar: false }).stderr, /needs its committed APK and checksum/);
  });

  it('decides a number and nothing else: the block cannot publish', () => {
    // Si alguien metiera una publicación en el bloque de selección, este ensayo dejaría de ser reversible.
    for (const verb of ['gh release', 'git tag', 'git push', 'curl ', 'docker']) {
      assert.ok(!selection.includes(verb), `the selection block must not ${verb}`);
    }
  });

  it('keeps the checks that must stay fail-closed after the build', () => {
    // Estos no se relajan: firma, procedencia del binario, igualdad de versionCode y checksum del APK commiteado.
    for (const required of [
      'aapt2" dump badging',
      "versionCode='$VERSION_CODE'",
      'apksigner" verify --verbose --print-certs',
      'sha256sum -c',
      'The committed binary does not carry versionCode',
    ]) {
      assert.ok(workflow.includes(required), `the workflow must still check: ${required}`);
    }
  });
});
