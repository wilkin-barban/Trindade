import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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

/** The committed release, used as the bytes of the "new" release so `versionCode` is read from a real APK. */
const SHIPPED_APK = readFileSync(path.join(REPOSITORY_APK_DIR, 'trindade-0.8.13.apk'));

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The SHA-256 sidecar asset, in the `sha256sum` format the release publishes. */
function sha256AssetSuffix(bytes: Buffer, name: string): string {
  return `${sha256(bytes)}  ${name}\n`;
}

interface PrepareFetcherOptions {
  /** What the `.sha256` asset answers; defaults to the digest of `apk`. */
  checksum?: (apk: Buffer) => string;
  /** Whether the release publishes the `.sha256` asset at all. */
  withChecksumAsset?: boolean;
}

/**
 * A GitHub double for the two request the preparation makes: the release feed and the two asset downloads.
 *
 * The URLs are the ones the release actually publishes, so a change in how the service reads `browser_download_url`
 * fails here instead of in production.
 */
function githubDouble(apk: Buffer, options: PrepareFetcherOptions = {}): typeof fetch {
  const version = '0.9.0';
  const apkName = `trindade-${version}.apk`;
  const assets = [
    { name: apkName, browser_download_url: 'https://github.test/apk', size: apk.length },
    {
      name: `${apkName}.sha256`,
      browser_download_url: 'https://github.test/apk.sha256',
      size: 96,
    },
  ];

  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('releases/latest')) {
      return new Response(
        JSON.stringify({
          tag_name: `v${version}`,
          published_at: '2026-11-14T12:00:00Z',
          assets: options.withChecksumAsset === false ? assets.slice(0, 1) : assets,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url === 'https://github.test/apk') {
      // A copy as a plain view: `Response` in the Node typings does not accept a `Buffer` as a body, and the bytes
      // are what matters here, not the type they arrived in.
      return new Response(new Uint8Array(apk), { status: 200 });
    }
    if (url === 'https://github.test/apk.sha256') {
      return new Response(options.checksum ? options.checksum(apk) : sha256AssetSuffix(apk, apkName), {
        status: 200,
      });
    }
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
    // The preparation writes next to the served binary, so every case gets a directory of its own: a failure that
    // wrote anything has to be visible here and nowhere near the repository.
    apkDir = mkdtempSync(path.join(tmpdir(), 'trindade-prepared-'));
    setApkDirectoryForTest(apkDir);
    // No shipped binary in play: these cases answer from the release feed or from the sidecar only.
    setLocalApkPathForTest(null);
  });

  after(() => {
    if (apkDir) rmSync(apkDir, { recursive: true, force: true });
  });

  /** The files a case left behind, so "nothing was replaced" is asserted rather than assumed. */
  function entries(): string[] {
    return existsSync(apkDir) ? readdirSync(apkDir).sort() : [];
  }

  function sidecarPath(): string {
    return path.join(apkDir, PREPARED_RELEASE_FILENAME);
  }

  it('refuses anyone who is not an administrator, and writes nothing', async () => {
    setReleaseFetcherForTest(githubDouble(SHIPPED_APK));

    const asWorker = await prepare(app, workerToken);
    assert.strictEqual(asWorker.statusCode, 403);

    const anonymous = await prepare(app);
    assert.strictEqual(anonymous.statusCode, 401);

    assert.deepStrictEqual(entries(), []);
  });

  it('downloads, verifies and stores the release, and announces what it stored', async () => {
    setReleaseFetcherForTest(githubDouble(SHIPPED_APK));

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 200, response.body);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.version, 'v0.9.0');
    // Read out of the binary that was just downloaded: the build number is not taken from the tag or a constant.
    assert.strictEqual(body.buildNumber, 8021);
    assert.strictEqual(body.fileName, 'trindade-0.9.0.apk');
    assert.strictEqual(body.sha256, sha256(SHIPPED_APK));
    assert.strictEqual(body.size, SHIPPED_APK.length);
    assert.ok(!Number.isNaN(Date.parse(body.preparedAt)), 'preparedAt is not a date');

    assert.deepStrictEqual(readFileSync(path.join(apkDir, 'trindade-0.9.0.apk')), SHIPPED_APK);
    assert.deepStrictEqual(JSON.parse(readFileSync(sidecarPath(), 'utf8')), body);
    assert.deepStrictEqual(entries().filter((name) => name.endsWith('.part')), []);

    const release = await app.inject({ method: 'GET', url: '/api/app/latest-release' });
    assert.strictEqual(release.statusCode, 200);
    const announced = JSON.parse(release.body);
    assert.strictEqual(announced.version, 'v0.9.0');
    assert.strictEqual(announced.buildNumber, 8021);
    assert.strictEqual(announced.apkSize, SHIPPED_APK.length);
    assert.strictEqual(announced.apkUrl, TRINDADE_APK_DOWNLOAD_URL);
    assert.strictEqual(announced.apkName, 'trindade.apk');
    assert.strictEqual(announced.publishedAt, body.preparedAt);

    const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
    assert.strictEqual(download.statusCode, 200);
    assert.deepStrictEqual(download.rawPayload, SHIPPED_APK);
  });

  it('refuses to prepare a release older than the one already served', async () => {
    // El asset del release v0.8.13 es el 8018 original. Si lo servido ya es un build mayor, prepararlo lo
    // degradaría: una instalación nueva bajaría un binario viejo y un teléfono actualizado dejaría de ver el nuevo.
    const servedBytes = Buffer.from('PK\x03\x04served-binary');
    const served = {
      version: 'v0.9.9',
      buildNumber: 9001,
      fileName: 'trindade-0.9.9.apk',
      sha256: createHash('sha256').update(servedBytes).digest('hex'),
      size: servedBytes.length,
      preparedAt: '2026-11-20T09:30:00.000Z',
    };
    writeFileSync(path.join(apkDir, served.fileName), servedBytes);
    writeFileSync(path.join(apkDir, PREPARED_RELEASE_FILENAME), JSON.stringify(served));
    resetReleaseCache();

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    assert.strictEqual(JSON.parse(response.body).code, 'APK_RELEASE_NOT_NEWER');
  });

  it('leaves the previous binary and sidecar untouched when the hash does not match', async () => {
    const previousBytes = Buffer.from('PK\x03\x04the-binary-that-was-already-served');
    const previousSidecar = {
      version: 'v0.8.13',
      buildNumber: 8021,
      fileName: 'trindade-0.8.13.apk',
      sha256: sha256(previousBytes),
      size: previousBytes.length,
      preparedAt: '2026-11-01T10:00:00.000Z',
    };
    writeFileSync(path.join(apkDir, previousSidecar.fileName), previousBytes);
    writeFileSync(sidecarPath(), JSON.stringify(previousSidecar));
    setReleaseFetcherForTest(githubDouble(SHIPPED_APK, { checksum: () => `${'0'.repeat(64)}  trindade-0.9.0.apk\n` }));

    const response = await prepare(app, adminToken);

    assert.notStrictEqual(response.statusCode, 500);
    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_CHECKSUM_MISMATCH');
    assert.ok(body.message.length > 0, 'the refusal carried no sentence');

    // Neither the served bytes nor the sidecar that describes them moved, and the download still serves the old one.
    assert.deepStrictEqual(readFileSync(path.join(apkDir, previousSidecar.fileName)), previousBytes);
    assert.deepStrictEqual(JSON.parse(readFileSync(sidecarPath(), 'utf8')), previousSidecar);
    assert.deepStrictEqual(entries(), [PREPARED_RELEASE_FILENAME, previousSidecar.fileName].sort());

    const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
    assert.deepStrictEqual(download.rawPayload, previousBytes);
  });

  it('refuses a release that publishes no .sha256 asset: nothing can be verified without one', async () => {
    setReleaseFetcherForTest(githubDouble(SHIPPED_APK, { withChecksumAsset: false }));

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_ASSET_MISSING');
    assert.ok(body.message.length > 0);
    assert.deepStrictEqual(entries(), []);
  });

  it('refuses when the versionCode cannot be read out of the downloaded binary', async () => {
    // Bytes that carry a matching checksum but are not an APK: the hash proves what arrived, and the binary still
    // has to name its build before it replaces the served one.
    const notAnApk = Buffer.from('PK\x03\x04this is not a manifest');
    setReleaseFetcherForTest(githubDouble(notAnApk));

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_VERSION_CODE_UNREADABLE');
    assert.deepStrictEqual(entries(), []);
  });

  it('answers an actionable sentence when GitHub cannot be reached', async () => {
    setReleaseFetcherForTest(async () => {
      throw new Error('Network offline');
    });

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_RELEASE_UNREACHABLE');
    assert.ok(body.message.length > 0);
    assert.deepStrictEqual(entries(), []);
  });

  it('refuses a tag that would name a file outside the APK directory', async () => {
    // The tag comes from the release feed and ends up joined into a path, so it is checked before the assets are
    // even requested: a version carrying `..` must not be a way to write anywhere but next to the served binaries.
    const requested: string[] = [];
    setReleaseFetcherForTest((async (input: string | URL | Request) => {
      requested.push(String(input));
      return new Response(
        JSON.stringify({
          tag_name: 'v../../prepared-traversal-probe',
          assets: [
            {
              name: 'trindade-../../prepared-traversal-probe.apk',
              browser_download_url: 'https://github.test/apk',
              size: 16,
            },
            {
              name: 'trindade-../../prepared-traversal-probe.apk.sha256',
              browser_download_url: 'https://github.test/apk.sha256',
              size: 96,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch);

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    assert.strictEqual(JSON.parse(response.body).code, 'APK_ASSET_MISSING');
    assert.strictEqual(requested.length, 1, 'the assets were requested for a tag that cannot name a file');
    assert.deepStrictEqual(entries(), []);
    assert.ok(
      !existsSync(path.join(tmpdir(), 'prepared-traversal-probe.apk')),
      'a release tag wrote outside the APK directory',
    );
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
    mkdirSync(apkDir, { recursive: true });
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
    // The bytes are always the whole file: what a test varies is what the sidecar claims about them.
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
    // Without the sidecar nothing changed: the constants of this build still answer.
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
