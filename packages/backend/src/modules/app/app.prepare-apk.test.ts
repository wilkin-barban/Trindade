import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { buildTestApp, type TestFixtures } from '../../test-helper.js';
import {
  PREPARED_RELEASE_FILENAME,
  TRINDADE_APK_DOWNLOAD_URL,
  resetReleaseCache,
  setApkDirectoryForTest,
  setLocalApkPathForTest,
  setReleaseFetcherForTest,
} from './app.service.js';

const REPOSITORY_APK_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'apk',
);

/**
 * El contrato del canal interno, escrito como lo publica el CI y no importado del servicio: lo que se comprueba es
 * que la preparación lee *ese* release, con *esos* nombres de asset. El doble de GitHub sólo contesta estas URLs, así
 * que preguntar por `releases/latest` falla aquí en vez de sorprender en producción.
 */
const CHANNEL_URL = 'https://api.github.com/repos/wilkin-barban/Trindade/releases/tags/internal';
const APK_ASSET = 'trindade.apk';
const CHECKSUM_ASSET = 'trindade.apk.sha256';
const BUILD_ASSET = 'build.json';
const APK_ASSET_URL = 'https://github.test/channel/trindade.apk';
const CHECKSUM_ASSET_URL = 'https://github.test/channel/trindade.apk.sha256';
const BUILD_ASSET_URL = 'https://github.test/channel/build.json';

interface ChannelRelease {
  /** Los bytes que el canal publica como `trindade.apk`; su `versionCode` es el build que el archivo dice ser. */
  apk: Buffer;
  /** El `version` que `build.json` anuncia, con la `v` que escribe el CI. */
  version: string;
  /** El `buildNumber` que `build.json` anuncia. */
  buildNumber: number;
}

/** El release que el canal publica: `v0.8.13`, build 8021, el que `aapt2 dump badging` informa en el asset. */
const CHANNEL_RELEASE: ChannelRelease = {
  apk: readFileSync(path.join(REPOSITORY_APK_DIR, 'trindade-0.8.13.apk')),
  version: 'v0.8.13',
  buildNumber: 8021,
};

/** Lo que una preparación anterior dejó servido: `v0.8.6`, build 8011, menor que el del canal. */
const PREVIOUS_RELEASE: ChannelRelease = {
  apk: readFileSync(path.join(REPOSITORY_APK_DIR, 'trindade-0.8.6.apk')),
  version: 'v0.8.6',
  buildNumber: 8011,
};

/** Un build más viejo que lo servido: el que la guardia de no degradación tiene que rechazar. */
const OLDER_RELEASE: ChannelRelease = {
  apk: readFileSync(path.join(REPOSITORY_APK_DIR, 'trindade-0.8.12.apk')),
  version: 'v0.8.12',
  buildNumber: 8017,
};

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Lo que el CI escribe en `build.json` para el release que publica. */
function buildMetadata(release: ChannelRelease): Record<string, unknown> {
  return {
    version: release.version,
    buildNumber: release.buildNumber,
    sha256: sha256(release.apk),
    size: release.apk.length,
  };
}

interface ChannelDoubleOptions {
  /** Sustituye la respuesta del canal: el tag no existe, o la red no llega. */
  channel?: () => Response;
  /** Omite uno de los tres assets, como un canal que no publicó todo. */
  omit?: string;
  /** Sustituye el contenido del asset `.sha256` (el formato de `sha256sum`). */
  checksum?: string;
  /** Sustituye el contenido del asset `build.json`. */
  build?: string;
  /** Las URLs pedidas, en orden, para afirmar de qué canal se leyó y qué no se descargó. */
  requested?: string[];
}

/**
 * Un GitHub doble del canal interno y de sus tres assets.
 *
 * El release contesta sólo en la URL del tag `internal`, y los assets sólo en las URLs que `browser_download_url`
 * publica: si la preparación cambia de fuente, o inventa una URL, el caso falla en vez de pasar por casualidad.
 */
function channelDouble(release: ChannelRelease, options: ChannelDoubleOptions = {}): typeof fetch {
  const assets = [
    { name: APK_ASSET, browser_download_url: APK_ASSET_URL, size: release.apk.length },
    { name: CHECKSUM_ASSET, browser_download_url: CHECKSUM_ASSET_URL, size: 96 },
    { name: BUILD_ASSET, browser_download_url: BUILD_ASSET_URL, size: 160 },
  ].filter((asset) => asset.name !== options.omit);

  const checksumText = options.checksum ?? `${sha256(release.apk)}  ${APK_ASSET}\n`;
  const buildText = options.build ?? JSON.stringify(buildMetadata(release));

  return (async (input: string | URL | Request) => {
    const url = String(input);
    options.requested?.push(url);

    if (url === CHANNEL_URL) {
      if (options.channel) return options.channel();
      return new Response(JSON.stringify({ tag_name: 'internal', prerelease: true, assets }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === APK_ASSET_URL) {
      // Una vista plana de los bytes: `Response` no acepta un `Buffer` como cuerpo en los tipos de Node.
      return new Response(new Uint8Array(release.apk), { status: 200 });
    }
    if (url === CHECKSUM_ASSET_URL) return new Response(checksumText, { status: 200 });
    if (url === BUILD_ASSET_URL) return new Response(buildText, { status: 200 });

    throw new Error(`the preparation asked for an unexpected URL: ${url}`);
  }) as unknown as typeof fetch;
}

async function loginAs(app: FastifyInstance, username: string, password: string): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
  return JSON.parse(res.body).token;
}

function prepare(app: FastifyInstance, token?: string) {
  return app.inject({
    method: 'POST',
    url: '/api/app/prepare-apk',
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

describe('App Routes - POST /api/app/prepare-apk', () => {
  let app: FastifyInstance;
  let closeDatabases: () => void;
  let fixtures: TestFixtures;
  let adminToken: string;
  let workerToken: string;
  let apkDir: string;

  before(async () => {
    const built = await buildTestApp();
    closeDatabases = () => built.db.close();
    app = built.app;
    fixtures = built.fixtures;
    adminToken = await loginAs(app, fixtures.admin.username, fixtures.admin.password);
    workerToken = await loginAs(app, fixtures.worker.username, fixtures.worker.password);
  });

  after(async () => {
    setReleaseFetcherForTest(null);
    setApkDirectoryForTest(null);
    resetReleaseCache();
    await app.close();
    closeDatabases();
  });

  beforeEach(() => {
    resetReleaseCache();
    setReleaseFetcherForTest(null);
    // La preparación escribe al lado del binario servido, así que cada caso tiene su propio directorio: un fallo que
    // haya escrito algo tiene que verse aquí y en ningún lado cerca del repositorio.
    apkDir = mkdtempSync(path.join(tmpdir(), 'trindade-prepared-'));
    setApkDirectoryForTest(apkDir);
    // Sin binario empaquetado en juego: estos casos contestan desde el canal o desde el sidecar.
    setLocalApkPathForTest(null);
  });

  after(() => {
    if (apkDir) rmSync(apkDir, { recursive: true, force: true });
  });

  /** Los archivos que un caso dejó, para afirmar «nada se reemplazó» en vez de suponerlo. */
  function entries(): string[] {
    return existsSync(apkDir) ? readdirSync(apkDir).sort() : [];
  }

  function sidecarPath(): string {
    return path.join(apkDir, PREPARED_RELEASE_FILENAME);
  }

  /** Deja servido el release que una preparación anterior guardó, para comparar contra bytes reales. */
  function seedServed(release: ChannelRelease): { fileName: string; sidecar: Record<string, unknown> } {
    const fileName = `trindade-${release.version.replace(/^v/i, '')}.apk`;
    const sidecar = {
      version: release.version,
      buildNumber: release.buildNumber,
      fileName,
      sha256: sha256(release.apk),
      size: release.apk.length,
      preparedAt: '2026-11-01T10:00:00.000Z',
    };
    writeFileSync(path.join(apkDir, fileName), release.apk);
    writeFileSync(sidecarPath(), JSON.stringify(sidecar));
    resetReleaseCache();
    return { fileName, sidecar };
  }

  /** El binario y el sidecar que ya estaban servidos siguen siendo exactamente los mismos. */
  function assertServedUntouched(served: { fileName: string; sidecar: Record<string, unknown> }): void {
    assert.deepStrictEqual(readFileSync(path.join(apkDir, served.fileName)), PREVIOUS_RELEASE.apk);
    assert.deepStrictEqual(JSON.parse(readFileSync(sidecarPath(), 'utf8')), served.sidecar);
    assert.deepStrictEqual(entries(), [PREPARED_RELEASE_FILENAME, served.fileName].sort());
  }

  it('refuses anyone who is not an administrator, and writes nothing', async () => {
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));

    const asWorker = await prepare(app, workerToken);
    assert.strictEqual(asWorker.statusCode, 403);

    const anonymous = await prepare(app);
    assert.strictEqual(anonymous.statusCode, 401);

    assert.deepStrictEqual(entries(), []);
  });

  it('reads the internal channel, verifies the three assets and stores what build.json describes', async () => {
    const served = seedServed(PREVIOUS_RELEASE);
    const requested: string[] = [];
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE, { requested }));

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 200, response.body);
    const body = JSON.parse(response.body);
    // El tag del canal siempre se llama `internal`: la versión que se anuncia sale de `build.json`.
    assert.strictEqual(body.version, 'v0.8.13');
    assert.strictEqual(body.buildNumber, 8021);
    assert.strictEqual(body.fileName, 'trindade-0.8.13.apk');
    assert.strictEqual(body.sha256, sha256(CHANNEL_RELEASE.apk));
    assert.strictEqual(body.size, CHANNEL_RELEASE.apk.length);
    assert.ok(!Number.isNaN(Date.parse(body.preparedAt)), 'preparedAt is not a date');

    // Se leyó el canal del tag fijo y se bajaron los tres assets que publica.
    assert.strictEqual(requested[0], CHANNEL_URL);
    assert.deepStrictEqual(
      new Set(requested),
      new Set([CHANNEL_URL, APK_ASSET_URL, CHECKSUM_ASSET_URL, BUILD_ASSET_URL]),
    );

    assert.deepStrictEqual(readFileSync(path.join(apkDir, body.fileName)), CHANNEL_RELEASE.apk);
    assert.deepStrictEqual(JSON.parse(readFileSync(sidecarPath(), 'utf8')), body);
    assert.deepStrictEqual(entries().filter((name) => name.endsWith('.part')), []);
    // Preparar agrega: el binario anterior sigue en disco, sólo deja de ser el que se anuncia.
    assert.deepStrictEqual(readFileSync(path.join(apkDir, served.fileName)), PREVIOUS_RELEASE.apk);

    const release = await app.inject({ method: 'GET', url: '/api/app/latest-release' });
    assert.strictEqual(release.statusCode, 200);
    const announced = JSON.parse(release.body);
    assert.strictEqual(announced.version, 'v0.8.13');
    assert.strictEqual(announced.buildNumber, 8021);
    assert.strictEqual(announced.apkSize, CHANNEL_RELEASE.apk.length);
    assert.strictEqual(announced.apkUrl, TRINDADE_APK_DOWNLOAD_URL);
    assert.strictEqual(announced.apkName, 'trindade.apk');
    assert.strictEqual(announced.publishedAt, body.preparedAt);

    const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
    assert.strictEqual(download.statusCode, 200);
    assert.deepStrictEqual(download.rawPayload, CHANNEL_RELEASE.apk);
  });

  it('refuses a build.json that announces a different build than the APK carries', async () => {
    // build.json dice 8023 y el APK que describe es el 8021: anunciarlo dejaría teléfonos sin actualizar.
    const served = seedServed(PREVIOUS_RELEASE);
    setReleaseFetcherForTest(channelDouble({ ...CHANNEL_RELEASE, buildNumber: 8023 }));

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_BUILD_DISAGREES');
    assert.ok(body.message.length > 0, 'the refusal carried no sentence');

    assertServedUntouched(served);
    assert.ok(
      !existsSync(path.join(apkDir, 'trindade-0.8.13.apk')),
      'the binary the channel published was written although its build disagreed',
    );
  });

  it('refuses when the published .sha256 does not describe the downloaded APK', async () => {
    const served = seedServed(PREVIOUS_RELEASE);
    setReleaseFetcherForTest(
      channelDouble(CHANNEL_RELEASE, { checksum: `${'0'.repeat(64)}  ${APK_ASSET}\n` }),
    );

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_CHECKSUM_MISMATCH');
    assert.ok(body.message.length > 0, 'the refusal carried no sentence');

    assertServedUntouched(served);
    assert.deepStrictEqual(entries().filter((name) => name.endsWith('.part')), []);

    // La descarga sigue sirviendo lo que ya estaba: el rechazo no deja el servidor sin binario.
    const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
    assert.deepStrictEqual(download.rawPayload, PREVIOUS_RELEASE.apk);
  });

  it('refuses when build.json carries a hash the downloaded APK does not have', async () => {
    // El asset `.sha256` describe el archivo; `build.json` no. Las dos verificaciones son obligatorias.
    const served = seedServed(PREVIOUS_RELEASE);
    const build = JSON.stringify({ ...buildMetadata(CHANNEL_RELEASE), sha256: '1'.repeat(64) });
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE, { build }));

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_CHECKSUM_MISMATCH');
    assertServedUntouched(served);
    assert.ok(!existsSync(path.join(apkDir, 'trindade-0.8.13.apk')));
  });

  it('refuses an incomplete channel, whichever of the three assets is missing', async (t) => {
    for (const missing of [APK_ASSET, CHECKSUM_ASSET, BUILD_ASSET]) {
      await t.test(`sin ${missing}`, async () => {
        setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE, { omit: missing }));

        const response = await prepare(app, adminToken);

        assert.strictEqual(response.statusCode, 502);
        const body = JSON.parse(response.body);
        assert.strictEqual(body.code, 'APK_CHANNEL_INCOMPLETE');
        assert.ok(
          body.message.includes(missing),
          `the sentence does not name the missing asset: ${body.message}`,
        );
        assert.deepStrictEqual(entries(), []);
      });
    }
  });

  it('refuses a channel it cannot reach, without writing anything', async (t) => {
    await t.test('el release del tag internal no existe', async () => {
      setReleaseFetcherForTest(
        channelDouble(CHANNEL_RELEASE, {
          channel: () => new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 }),
        }),
      );

      const response = await prepare(app, adminToken);

      assert.strictEqual(response.statusCode, 502);
      const body = JSON.parse(response.body);
      assert.strictEqual(body.code, 'APK_CHANNEL_UNREACHABLE');
      assert.ok(body.message.length > 0);
      assert.deepStrictEqual(entries(), []);
    });

    await t.test('la red del servidor no llega a GitHub', async () => {
      setReleaseFetcherForTest(async () => {
        throw new Error('Network offline');
      });

      const response = await prepare(app, adminToken);

      assert.strictEqual(response.statusCode, 502);
      const body = JSON.parse(response.body);
      assert.strictEqual(body.code, 'APK_CHANNEL_UNREACHABLE');
      assert.ok(body.message.length > 0);
      assert.deepStrictEqual(entries(), []);
    });
  });

  it('refuses a channel build older than the one already served', async () => {
    // Sin sidecar, lo servido es el build de las constantes (8021) y el canal publica el 8017: prepararlo degradaría
    // el binario que ya tienen los teléfonos.
    setReleaseFetcherForTest(channelDouble(OLDER_RELEASE));

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_RELEASE_NOT_NEWER');
    assert.ok(body.message.length > 0);
    assert.deepStrictEqual(entries(), []);
  });

  it('refuses a build.json this server cannot trust', async (t) => {
    await t.test('no es JSON', async () => {
      setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE, { build: 'not json at all' }));

      const response = await prepare(app, adminToken);

      assert.strictEqual(response.statusCode, 502);
      assert.strictEqual(JSON.parse(response.body).code, 'APK_CHANNEL_INCOMPLETE');
      assert.deepStrictEqual(entries(), []);
    });

    await t.test('la versión no puede nombrar un archivo', async () => {
      // La versión sale de `build.json` y termina unida a una ruta junto a los binarios servidos: una que traiga `..`
      // se rechaza antes de bajar el APK, y no se normaliza en algo que casualmente sea seguro.
      const requested: string[] = [];
      setReleaseFetcherForTest(
        channelDouble({ ...CHANNEL_RELEASE, version: 'v../../prepared-traversal-probe' }, { requested }),
      );

      const response = await prepare(app, adminToken);

      assert.strictEqual(response.statusCode, 502);
      assert.strictEqual(JSON.parse(response.body).code, 'APK_CHANNEL_INCOMPLETE');
      assert.ok(
        !requested.includes(APK_ASSET_URL),
        'the APK was downloaded for a version that cannot name a file',
      );
      assert.deepStrictEqual(entries(), []);
      assert.ok(
        !existsSync(path.join(tmpdir(), 'prepared-traversal-probe.apk')),
        'a build.json version wrote outside the APK directory',
      );
    });
  });

  it('refuses a .sha256 asset that carries no digest at all', async () => {
    // El código de siempre para el asset que existe pero no verifica nada: sin hash no hay preparación.
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE, { checksum: 'trindade.apk\n' }));

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_CHECKSUM_MISSING');
    assert.deepStrictEqual(entries(), []);
  });

  it('refuses when an asset the channel announces cannot be downloaded', async () => {
    // El asset está en el release pero ya no se puede bajar: para el operario es el canal que no entrega, y nada se
    // escribe. Se comprueba sobre el APK, que es el que decide el éxito.
    const served = seedServed(PREVIOUS_RELEASE);
    const channel = channelDouble(CHANNEL_RELEASE);
    setReleaseFetcherForTest((async (input: string | URL | Request) => {
      if (String(input) === APK_ASSET_URL) return new Response('gone', { status: 404 });
      return channel(input as RequestInfo);
    }) as unknown as typeof fetch);

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_CHANNEL_UNREACHABLE');
    assert.ok(body.message.includes(APK_ASSET), `the sentence does not name the asset: ${body.message}`);
    assertServedUntouched(served);
  });

  it('refuses when the versionCode cannot be read out of the downloaded APK', async () => {
    // Bytes cuyo hash coincide pero que no son un APK: el hash prueba qué llegó, y el binario todavía tiene que
    // nombrar su build antes de reemplazar lo servido.
    const notAnApk = Buffer.from('PK\x03\x04this is not a manifest');
    setReleaseFetcherForTest(channelDouble({ apk: notAnApk, version: 'v0.9.0', buildNumber: 9001 }));

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_VERSION_CODE_UNREADABLE');
    assert.deepStrictEqual(entries(), []);
  });
});

describe('App Routes - the prepared release is what gets announced', () => {
  let app: FastifyInstance;
  let closeDatabases: () => void;
  let apkDir: string;
  let preparedBytes: Buffer;

  before(async () => {
    const built = await buildTestApp();
    closeDatabases = () => built.db.close();
    app = built.app;
  });

  after(async () => {
    setApkDirectoryForTest(null);
    resetReleaseCache();
    await app.close();
    closeDatabases();
  });

  beforeEach(() => {
    resetReleaseCache();
    setReleaseFetcherForTest(async () => {
      throw new Error('the prepared release must be announced without asking GitHub');
    });
    setLocalApkPathForTest(null);
    setApkDirectoryForTest(null);
    apkDir = mkdtempSync(path.join(tmpdir(), 'trindade-prepared-'));
    setApkDirectoryForTest(apkDir);
    preparedBytes = Buffer.from('PK\x03\x04prepared-binary');
  });

  after(() => {
    if (apkDir) rmSync(apkDir, { recursive: true, force: true });
  });

  function writePrepared(overrides: Record<string, unknown> = {}): void {
    const sidecar = {
      version: 'v0.9.0',
      buildNumber: 9001,
      fileName: 'trindade-0.9.0.apk',
      sha256: sha256(preparedBytes),
      size: preparedBytes.length,
      preparedAt: '2026-11-20T09:30:00.000Z',
      ...overrides,
    };
    // Los bytes son siempre el archivo entero: lo que un caso varía es lo que el sidecar afirma sobre ellos.
    writeFileSync(path.join(apkDir, String(sidecar.fileName)), preparedBytes);
    writeFileSync(path.join(apkDir, PREPARED_RELEASE_FILENAME), JSON.stringify(sidecar));
  }

  it('announces the version, the build and the size the sidecar carries', async () => {
    writePrepared();

    const response = await app.inject({ method: 'GET', url: '/api/app/latest-release' });

    assert.strictEqual(response.statusCode, 200);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.version, 'v0.9.0');
    assert.strictEqual(body.buildNumber, 9001);
    assert.strictEqual(body.apkSize, preparedBytes.length);
    assert.strictEqual(body.publishedAt, '2026-11-20T09:30:00.000Z');
    assert.strictEqual(body.apkUrl, TRINDADE_APK_DOWNLOAD_URL);
  });

  it('serves the prepared binary on the download route', async () => {
    writePrepared();

    const response = await app.inject({ method: 'GET', url: '/api/app/download-apk' });

    assert.strictEqual(response.statusCode, 200);
    assert.deepStrictEqual(response.rawPayload, preparedBytes);
  });

  it('falls back to the shipped constants when there is no sidecar', async () => {
    // Sin sidecar nada cambió: las constantes de esta build siguen contestando.
    const response = await app.inject({ method: 'GET', url: '/api/app/latest-release' });

    assert.strictEqual(response.statusCode, 200);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.version, 'v0.8.13');
    assert.strictEqual(body.buildNumber, 8021);
  });

  it('ignores a sidecar whose file on disk is not the size it describes', async () => {
    writePrepared({ size: preparedBytes.length + 1 });

    const response = await app.inject({ method: 'GET', url: '/api/app/latest-release' });

    assert.strictEqual(response.statusCode, 200);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.version, 'v0.8.13');
    assert.strictEqual(body.buildNumber, 8021);
  });
});
