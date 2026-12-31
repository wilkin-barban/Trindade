import { describe, it, before, after, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { buildTestApp, type TestFixtures } from '../../test-helper.js';
import { readApkVersionCode } from './app.apk-version.js';
import {
  PREPARED_RELEASE_FILENAME,
  PREPARE_LOCK_FILENAME,
  preparedMarkerFileName,
  resetReleaseCache,
  setApkDirectoryForTest,
  setLocalApkPathForTest,
  setReleaseFetcherForTest,
  setRenameFileForTest,
  setUnlinkFileForTest,
  setLinkFileForTest,
  setStagingSuffixForTest,
  setWriteStagedBytesForTest,
} from './app.service.js';
import { trindadeApkDownloadUrl } from './app.urls.js';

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

/** El release que el canal publica: `v0.8.14`, build 8029, el que `aapt2 dump badging` informa en el asset. */
const CHANNEL_RELEASE: ChannelRelease = {
  apk: readFileSync(path.join(REPOSITORY_APK_DIR, 'trindade-0.8.14.apk')),
  version: 'v0.8.14',
  buildNumber: 8029,
};

/**
 * El nombre que la preparación le da al binario del canal: la versión, el build **y** el hash entero del contenido.
 *
 * El build está adentro a propósito: es lo que hace que preparar un release nuevo no escriba encima del archivo que
 * los teléfonos están bajando en ese momento. El hash del contenido es lo que hace que preparar **el mismo build dos
 * veces** sólo pueda sobrescribir un archivo con los mismos bytes, y no uno que declare el mismo build con otro
 * contenido. El hash va completo y no como prefijo: con ocho caracteres hexadecimales dos binarios distintos podían
 * compartir destino, y el que llegaba segundo pisaba el archivo que los teléfonos estaban bajando.
 */
const CHANNEL_FILE_NAME = `trindade-0.8.14-8029-${sha256(CHANNEL_RELEASE.apk)}.apk`;

/** El tamaño del registro que cierra el ZIP de un APK, que en estos binarios está al final y sin comentario. */
const END_OF_CENTRAL_DIRECTORY_SIZE = 22;
const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;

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

/**
 * Un APK válido **distinto** que declara el mismo `versionCode`.
 *
 * Se le agrega un comentario al ZIP: los bytes cambian, el manifiesto no, y `readApkVersionCode` lo sigue leyendo --
 * que es lo que hace que sea «otro binario con el mismo `buildNumber`» y no bytes que ningún teléfono podría
 * instalar. Es la forma realista del caso: dos builds distintos publicados con el mismo número.
 */
function withArchiveComment(apk: Buffer, comment: string): Buffer {
  const end = apk.length - END_OF_CENTRAL_DIRECTORY_SIZE;
  assert.strictEqual(
    apk.readUInt32LE(end),
    END_OF_CENTRAL_DIRECTORY_SIGNATURE,
    'the repository APK does not end with an end of central directory record',
  );
  assert.strictEqual(apk.readUInt16LE(end + 20), 0, 'the repository APK already carries an archive comment');

  const commentBytes = Buffer.from(comment, 'utf8');
  const updated = Buffer.from(apk);
  updated.writeUInt16LE(commentBytes.length, end + 20);
  return Buffer.concat([updated, commentBytes]);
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

/**
 * Every directory this file creates, so the run leaves nothing behind.
 *
 * `after()` used to remove only the latest one, and each case creates its own: a full run leaked dozens of
 * directories with their APKs into the system temp, enough to exhaust a quota and fail unrelated suites.
 */
const createdApkDirs: string[] = [];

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
    setRenameFileForTest(null);
    setUnlinkFileForTest(null);
    setLinkFileForTest(null);
    setStagingSuffixForTest(null);
    setWriteStagedBytesForTest(null);
    resetReleaseCache();
    await app.close();
    closeDatabases();
  });

  beforeEach(() => {
    resetReleaseCache();
    setReleaseFetcherForTest(null);
    // Un caso que inyecta el fallo del sidecar no puede dejarlo instalado para el siguiente.
    setRenameFileForTest(null);
    setUnlinkFileForTest(null);
    setLinkFileForTest(null);
    setStagingSuffixForTest(null);
    setWriteStagedBytesForTest(null);
    // La preparación escribe al lado del binario servido, así que cada caso tiene su propio directorio: un fallo que
    // haya escrito algo tiene que verse aquí y en ningún lado cerca del repositorio.
    apkDir = mkdtempSync(path.join(tmpdir(), 'trindade-prepared-'));
    createdApkDirs.push(apkDir);
    setApkDirectoryForTest(apkDir);
    // Sin binario empaquetado en juego: estos casos contestan desde el canal o desde el sidecar.
    setLocalApkPathForTest(null);
  });

  after(() => {
    for (const dir of createdApkDirs) rmSync(dir, { recursive: true, force: true });
    createdApkDirs.length = 0;
  });

  /** Los archivos que un caso dejó, para afirmar «nada se reemplazó» en vez de suponerlo. */
  function entries(): string[] {
    return existsSync(apkDir) ? readdirSync(apkDir).sort() : [];
  }

  /**
   * Los temporales que quedaron en el directorio, con el nombre que tenga el staging de este intento.
   *
   * El nombre es único por corrida, así que un caso no puede saberlo de antemano: lo que se afirma es que no quedó
   * ninguno, no cómo se llamaba el que no quedó.
   */
  function stagingLeftovers(): string[] {
    return entries().filter((name) => name.includes('.part'));
  }

  /**
   * El directorio entero: los nombres y los bytes de cada archivo.
   *
   * Es la afirmación que un caso de fallo necesita. «Nada se reemplazó» no se comprueba mirando si el binario
   * anterior sigue nombrado: el par servido puede quedar nombrado y con otros bytes, y eso también es un reemplazo.
   */
  function snapshot(): Map<string, Buffer> {
    return new Map(entries().map((name) => [name, readFileSync(path.join(apkDir, name))]));
  }

  /**
   * El anuncio heredado: el único archivo que la preparación anterior pisaba.
   *
   * Después de este cambio una preparación ya no lo escribe -- cada build deja el suyo --, así que acá sólo se lee y se
   * siembra como el estado que una instalación vieja todavía tiene en el directorio.
   */
  function sidecarPath(): string {
    return path.join(apkDir, PREPARED_RELEASE_FILENAME);
  }

  /**
   * El anuncio de un build: `prepared-<buildNumber>.json`.
   *
   * Es el punto de commit de una preparación desde que el anuncio dejó de ser un único archivo que se pisa: el de 8029
   * y el de 8030 son dos archivos distintos, y por eso un anuncio tardío del menor no puede tapar al mayor.
   */
  function markerPath(buildNumber: number): string {
    return path.join(apkDir, preparedMarkerFileName(buildNumber));
  }

  function lockPath(): string {
    return path.join(apkDir, PREPARE_LOCK_FILENAME);
  }

  /**
   * Deja servido el release que una preparación anterior guardó, para comparar contra bytes reales.
   *
   * El nombre no lleva el hash del contenido a propósito: es el que dejó un sidecar escrito antes de que el nombre
   * cargara el hash, y ese es justamente el caso en el que preparar el mismo build con otros bytes podía pisar el
   * archivo servido.
   */
  function seedServed(release: ChannelRelease): { fileName: string; sidecar: Record<string, unknown> } {
    const fileName = `trindade-${release.version.replace(/^v/i, '')}-${release.buildNumber}.apk`;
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
    assert.strictEqual(body.version, 'v0.8.14');
    assert.strictEqual(body.buildNumber, 8029);
    assert.strictEqual(body.fileName, CHANNEL_FILE_NAME);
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
    // El anuncio es el marcador del build preparado: `prepared-<build>.json`, no el archivo heredado.
    assert.deepStrictEqual(JSON.parse(readFileSync(markerPath(body.buildNumber), 'utf8')), body);
    // El heredado que sembró el caso sigue con lo suyo: una preparación nueva no lo reescribe.
    assert.deepStrictEqual(
      JSON.parse(readFileSync(sidecarPath(), 'utf8')),
      served.sidecar,
      'a new preparation overwrote the legacy announcement',
    );
    assert.deepStrictEqual(stagingLeftovers(), []);
    // Preparar agrega: el binario anterior sigue en disco, sólo deja de ser el que se anuncia.
    assert.deepStrictEqual(readFileSync(path.join(apkDir, served.fileName)), PREVIOUS_RELEASE.apk);

    const release = await app.inject({ method: 'GET', url: '/api/app/latest-release' });
    assert.strictEqual(release.statusCode, 200);
    const announced = JSON.parse(release.body);
    assert.strictEqual(announced.version, 'v0.8.14');
    assert.strictEqual(announced.buildNumber, 8029);
    assert.strictEqual(announced.apkSize, CHANNEL_RELEASE.apk.length);
    assert.strictEqual(announced.apkUrl, trindadeApkDownloadUrl());
    assert.strictEqual(announced.apkName, 'trindade.apk');
    assert.strictEqual(announced.publishedAt, body.preparedAt);

    const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
    assert.strictEqual(download.statusCode, 200);
    assert.deepStrictEqual(download.rawPayload, CHANNEL_RELEASE.apk);
  });

  it('writes the new binary under a name that carries its build, without replacing the served file', async () => {
    // El binario nuevo no se llama como el que se está sirviendo: mientras se escribe, un teléfono que baja el
    // archivo sigue bajando el release anterior entero, no una mezcla.
    const served = seedServed(PREVIOUS_RELEASE);
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));

    /** Lo que había en el directorio en el instante exacto en que el binario nuevo se hizo visible. */
    const observed: {
      commit?: { target: string; servedBytes: Buffer; servedSidecar: unknown };
    } = {};
    setLinkFileForTest((from, to) => {
      if (to.endsWith('.apk')) {
        observed.commit = {
          target: to,
          servedBytes: readFileSync(path.join(apkDir, served.fileName)),
          servedSidecar: JSON.parse(readFileSync(sidecarPath(), 'utf8')),
        };
      }
      linkSync(from, to);
    });

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 200, response.body);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.fileName, CHANNEL_FILE_NAME);
    assert.notStrictEqual(body.fileName, served.fileName);

    const commit = observed.commit;
    assert.ok(commit, 'the binary was never committed');
    assert.strictEqual(commit.target, path.join(apkDir, CHANNEL_FILE_NAME));
    // En ese instante lo servido seguía siendo el par anterior, byte por byte y anuncio por anuncio.
    assert.deepStrictEqual(commit.servedBytes, PREVIOUS_RELEASE.apk);
    assert.deepStrictEqual(commit.servedSidecar, served.sidecar);

    // Y después del commit el binario anterior sigue en disco, sin haber sido escrito encima.
    assert.deepStrictEqual(readFileSync(path.join(apkDir, served.fileName)), PREVIOUS_RELEASE.apk);
    assert.deepStrictEqual(stagingLeftovers(), []);
  });

  it('leaves the published binary on disk, unannounced, and keeps serving the previous release', async () => {
    // Publicar es irreversible: el binario entra con `link` y ningún camino de error lo borra. Si el anuncio no entra,
    // el archivo queda -- y no se anuncia --, así que lo servido sigue siendo el release anterior, entero, porque
    // `/latest-release` y `/download-apk` resuelven por el sidecar.
    const served = seedServed(PREVIOUS_RELEASE);
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));
    setRenameFileForTest((from, to) => {
      if (to === markerPath(CHANNEL_RELEASE.buildNumber)) throw new Error('EACCES: permission denied, rename the announcement');
      renameSync(from, to);
    });

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_WRITE_FAILED');
    assert.ok(body.message.length > 0, 'the refusal carried no sentence');

    // El binario se publicó antes de que el anuncio fallara, y quedó: retirarlo sería borrar un archivo publicado.
    assert.deepStrictEqual(readFileSync(path.join(apkDir, CHANNEL_FILE_NAME)), CHANNEL_RELEASE.apk);
    assert.ok(
      body.message.includes(CHANNEL_FILE_NAME),
      `the sentence does not name the binary that stayed: ${body.message}`,
    );
    // Y lo dice con esas palabras: el archivo quedó, no se anunció, la versión servida no cambió, se puede reintentar.
    assert.match(body.message, /on disk/i, `the sentence does not say the file stayed: ${body.message}`);
    assert.match(
      body.message,
      /not announced/i,
      `the sentence does not say it was not announced: ${body.message}`,
    );
    assert.match(
      body.message,
      /did not change/i,
      `the sentence does not say the served version did not change: ${body.message}`,
    );
    assert.match(body.message, /try again/i, `the sentence does not say a retry is possible: ${body.message}`);
    // Lo que se pierde también se dice: un fallo puede dejar un huérfano acotado en el directorio servido.
    // Ni «huérfano» ni «borralo»: el archivo puede ser justo el que otra preparación anuncia, y mandarlo a borrar
    // retiraría el binario que los teléfonos están descargando.
    assert.match(
      body.message,
      /unannounced by this attempt/i,
      `the sentence does not say what the file is: ${body.message}`,
    );
    assert.doesNotMatch(body.message, /orphan/i);
    assert.doesNotMatch(body.message, /remove it from the folder/i);

    // El anuncio es el anterior, byte por byte, y el binario que nombra sigue intacto.
    assert.deepStrictEqual(JSON.parse(readFileSync(sidecarPath(), 'utf8')), served.sidecar);
    assert.deepStrictEqual(readFileSync(path.join(apkDir, served.fileName)), PREVIOUS_RELEASE.apk);

    const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
    assert.strictEqual(download.statusCode, 200);
    assert.deepStrictEqual(download.rawPayload, PREVIOUS_RELEASE.apk);

    const release = await app.inject({ method: 'GET', url: '/api/app/latest-release' });
    const announced = JSON.parse(release.body);
    assert.strictEqual(announced.version, PREVIOUS_RELEASE.version);
    assert.strictEqual(announced.buildNumber, PREVIOUS_RELEASE.buildNumber);
    assert.strictEqual(announced.apkSize, PREVIOUS_RELEASE.apk.length);

    // Ni temporales ni cerrojo: quedan el binario que se publicó, el par servido y nada más.
    assert.deepStrictEqual(stagingLeftovers(), []);
    assert.ok(!existsSync(lockPath()), 'the lock stayed behind');
    assert.deepStrictEqual(
      entries(),
      [PREPARED_RELEASE_FILENAME, CHANNEL_FILE_NAME, served.fileName].sort(),
    );
  });

  /** Una preparación cuyo anuncio falla, con el binario ya publicado. */
  async function prepareWithSidecarFailure() {
    seedServed(PREVIOUS_RELEASE);
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));
    setRenameFileForTest((from, to) => {
      if (to === markerPath(CHANNEL_RELEASE.buildNumber)) throw new Error('EACCES: permission denied, rename the announcement');
      renameSync(from, to);
    });
    const response = await prepare(app, adminToken);
    return { statusCode: response.statusCode, body: JSON.parse(response.body) };
  }

  /**
   * La preparación llega al anuncio cuando otra ya anunció un build mayor.
   *
   * Se simula en el rename del anuncio, que es el instante exacto en que el control se repite: el marcador que
   * aparece es el de la otra preparación, con un build mayor, y el nuestro no puede retrocederlo.
   */
  async function prepareSupersededAtAnnounce() {
    seedServed(PREVIOUS_RELEASE);
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));
    // El intercalado ocurre mientras esta preparación publica: la otra anuncia un build mayor con el binario ya en
    // su sitio, y cuando ésta llega al anuncio el control repetido la detiene. La otra escribe **su** marcador, no el
    // heredado: desde este cambio el anuncio de un build es su propio archivo.
    setLinkFileForTest((from, to) => {
      linkSync(from, to);
      writeFileSync(
        markerPath(CHANNEL_RELEASE.buildNumber + 1),
        `${JSON.stringify(
          {
            version: 'v0.9.9',
            buildNumber: CHANNEL_RELEASE.buildNumber + 1,
            fileName: CHANNEL_FILE_NAME,
            sha256: createHash('sha256').update(CHANNEL_RELEASE.apk).digest('hex'),
            size: CHANNEL_RELEASE.apk.length,
            preparedAt: new Date().toISOString(),
          },
          null,
          2,
        )}\n`,
      );
    });
    const response = await prepare(app, adminToken);
    return { statusCode: response.statusCode, body: JSON.parse(response.body) };
  }

  it('does not tell the operator to delete a binary another preparation may be announcing', async () => {
    // La frase anterior decía que el binario quedaba huérfano y había que borrarlo a mano. En el intercalado real
    // otra preparación ya lo anunció: seguir esa indicación retiraría el archivo que los teléfonos descargan.
    const { body } = await prepareWithSidecarFailure();
    assert.match(body.message, /Do not delete it by hand/i);
    assert.doesNotMatch(body.message, /has to be removed by hand\.$/i);
  });

  it('refuses to announce a build that another preparation already superseded', async () => {
    // Entre la verificación del build y el anuncio, otra preparación pudo anunciar uno mayor. Anunciar el nuestro
    // retrocedería la versión que los teléfonos ven, así que el binario se queda y el anuncio no se escribe.
    const { body, statusCode } = await prepareSupersededAtAnnounce();
    assert.strictEqual(statusCode, 502);
    assert.strictEqual(body.code, 'APK_RELEASE_NOT_NEWER');
    assert.match(body.message, /was announced while this preparation ran/i);
  });

  it('keeps the binary another preparation already announced when this attempt fails to write its sidecar', async () => {
    // El intercalado que el verificador reprodujo: A publica el destino, B -- con el cerrojo de A vencido -- publica
    // **su** sidecar para ese mismo binario, y A falla al escribir el suyo. La causa no era el cerrojo: era que A
    // borraba un binario publicado. Publicar es irreversible, así que A no lo toca y el anuncio de B sigue en pie.
    seedServed(PREVIOUS_RELEASE);
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));

    /** El anuncio que B escribió, con su propia marca: es el que tiene que sobrevivir al fallo de A. */
    const announcedByB = {
      version: CHANNEL_RELEASE.version,
      buildNumber: CHANNEL_RELEASE.buildNumber,
      fileName: CHANNEL_FILE_NAME,
      sha256: sha256(CHANNEL_RELEASE.apk),
      size: CHANNEL_RELEASE.apk.length,
      preparedAt: '2026-12-01T00:00:00.000Z',
    };
    let bAnnounced = false;

    setLinkFileForTest((from, to) => {
      linkSync(from, to);
      if (to !== path.join(apkDir, CHANNEL_FILE_NAME)) return;
      // B encuentra el cerrojo de A con más de dos minutos, lo da por abandonado, toma el suyo y publica su anuncio del
      // binario que A acaba de dejar en el directorio.
      const longAgo = new Date(Date.now() - 3 * 60 * 1000);
      utimesSync(lockPath(), longAgo, longAgo);
      unlinkSync(lockPath());
      writeFileSync(lockPath(), 'b-token\n');
      writeFileSync(markerPath(CHANNEL_RELEASE.buildNumber), JSON.stringify(announcedByB));
      unlinkSync(lockPath());
      bAnnounced = true;
    });

    // B ya publicó su anuncio -- lo escribió como lo escribe una preparación que llega al commit --, así que el único
    // rename del anuncio que queda es el de A, y es el que falla.
    setRenameFileForTest((from, to) => {
      assert.ok(bAnnounced, 'B was supposed to announce before A committed its sidecar');
      if (to === markerPath(CHANNEL_RELEASE.buildNumber)) throw new Error('EACCES: permission denied, rename the announcement');
      renameSync(from, to);
    });

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502, response.body);
    assert.ok(bAnnounced, `the interleaving never happened: ${response.body}`);
    assert.strictEqual(JSON.parse(response.body).code, 'APK_WRITE_FAILED');

    // El destino sigue: es el archivo que B está anunciando, y borrarlo dejaría su anuncio apuntando a la nada.
    assert.deepStrictEqual(readFileSync(path.join(apkDir, CHANNEL_FILE_NAME)), CHANNEL_RELEASE.apk);

    // Y el marcador de B sigue anunciando y descargando ese mismo binario.
    assert.deepStrictEqual(JSON.parse(readFileSync(markerPath(CHANNEL_RELEASE.buildNumber), 'utf8')), announcedByB);

    const release = await app.inject({ method: 'GET', url: '/api/app/latest-release' });
    const announced = JSON.parse(release.body);
    assert.strictEqual(announced.version, CHANNEL_RELEASE.version);
    assert.strictEqual(announced.buildNumber, CHANNEL_RELEASE.buildNumber);
    assert.strictEqual(announced.apkSize, CHANNEL_RELEASE.apk.length);
    assert.strictEqual(announced.publishedAt, announcedByB.preparedAt);

    const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
    assert.strictEqual(download.statusCode, 200);
    assert.deepStrictEqual(download.rawPayload, CHANNEL_RELEASE.apk);

    assert.deepStrictEqual(stagingLeftovers(), []);
    assert.ok(!existsSync(lockPath()), 'a lock stayed behind');
  });

  it('announces the release on a retry without rewriting or removing the binary it already published', async () => {
    // Reintentar converge: el nombre ya lleva el hash de estos bytes, así que el segundo intento encuentra el destino
    // publicado, no lo reescribe -- mismo inodo, misma fecha -- y sólo escribe el anuncio que faltaba.
    seedServed(PREVIOUS_RELEASE);
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));
    setRenameFileForTest((from, to) => {
      if (to === markerPath(CHANNEL_RELEASE.buildNumber)) throw new Error('EACCES: permission denied, rename the announcement');
      renameSync(from, to);
    });

    const failed = await prepare(app, adminToken);
    assert.strictEqual(failed.statusCode, 502, failed.body);

    const targetPath = path.join(apkDir, CHANNEL_FILE_NAME);
    const published = statSync(targetPath);

    // El anuncio sigue siendo el anterior: es lo que hace que lo servido no haya cambiado.
    const before = JSON.parse((await app.inject({ method: 'GET', url: '/api/app/latest-release' })).body);
    assert.strictEqual(before.buildNumber, PREVIOUS_RELEASE.buildNumber);

    setRenameFileForTest(null);
    const retried = await prepare(app, adminToken);

    assert.strictEqual(retried.statusCode, 200, retried.body);
    const body = JSON.parse(retried.body);
    assert.strictEqual(body.fileName, CHANNEL_FILE_NAME);
    assert.strictEqual(body.buildNumber, CHANNEL_RELEASE.buildNumber);

    // El mismo archivo, no uno nuevo con los mismos bytes: ni se borró ni se reescribió.
    const after = statSync(targetPath);
    assert.strictEqual(after.ino, published.ino, 'the published binary was replaced by the retry');
    assert.strictEqual(after.mtimeMs, published.mtimeMs, 'the published binary was rewritten by the retry');
    assert.deepStrictEqual(readFileSync(targetPath), CHANNEL_RELEASE.apk);

    // Y ahora sí se anuncia y se descarga el build nuevo, con el directorio sin temporales.
    assert.deepStrictEqual(JSON.parse(readFileSync(markerPath(body.buildNumber), 'utf8')), body);
    const announced = JSON.parse((await app.inject({ method: 'GET', url: '/api/app/latest-release' })).body);
    assert.strictEqual(announced.version, CHANNEL_RELEASE.version);
    assert.strictEqual(announced.buildNumber, CHANNEL_RELEASE.buildNumber);
    const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
    assert.strictEqual(download.statusCode, 200);
    assert.deepStrictEqual(download.rawPayload, CHANNEL_RELEASE.apk);
    assert.deepStrictEqual(stagingLeftovers(), []);
  });

  it('leaves the announced release exactly as it was when the same build is prepared twice and the sidecar fails', async () => {
    // Preparar el mismo release otra vez: el nombre del preparado es el mismo y ya lleva estos bytes, así que el
    // segundo intento no escribe el binario. Si el anuncio falla, el par que la primera preparación dejó servido queda
    // nombre por nombre y byte por byte: el segundo intento no tiene nada que publicar y no toca lo publicado.
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));

    const first = await prepare(app, adminToken);

    assert.strictEqual(first.statusCode, 200, first.body);
    assert.strictEqual(JSON.parse(first.body).fileName, CHANNEL_FILE_NAME);

    // Lo que queda servido después de la primera preparación: nombres, bytes, anuncio y descarga.
    const before = snapshot();
    assert.ok(before.has(CHANNEL_FILE_NAME), 'the first preparation did not store the binary');
    const announcedBefore = JSON.parse((await app.inject({ method: 'GET', url: '/api/app/latest-release' })).body);
    const downloadedBefore = (await app.inject({ method: 'GET', url: '/api/app/download-apk' })).rawPayload;

    setRenameFileForTest((from, to) => {
      if (to === markerPath(CHANNEL_RELEASE.buildNumber)) throw new Error('EACCES: permission denied, rename the announcement');
      renameSync(from, to);
    });

    const second = await prepare(app, adminToken);

    assert.strictEqual(second.statusCode, 502);
    assert.strictEqual(JSON.parse(second.body).code, 'APK_WRITE_FAILED');

    // El directorio entero quedó como estaba: los mismos nombres, los mismos bytes.
    assert.deepStrictEqual(entries(), [...before.keys()].sort());
    for (const [name, bytes] of before) {
      assert.deepStrictEqual(readFileSync(path.join(apkDir, name)), bytes, `${name} changed`);
    }

    // Y lo que se anuncia y se sirve sigue siendo el binario que la primera preparación dejó.
    const announcedAfter = JSON.parse((await app.inject({ method: 'GET', url: '/api/app/latest-release' })).body);
    assert.deepStrictEqual(announcedAfter, announcedBefore);

    const downloadedAfter = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
    assert.strictEqual(downloadedAfter.statusCode, 200);
    assert.deepStrictEqual(downloadedAfter.rawPayload, downloadedBefore);
  });

  it('keeps the served announcement and download when another binary of the same build fails to announce', async () => {
    // Dos APK **válidos** que declaran el mismo build. El nombre lleva el hash del contenido, así que el que llega del
    // canal escribe un archivo distinto y no toca el que los teléfonos están bajando; si el anuncio no entra, el
    // anuncio y la descarga quedan idénticos al estado inicial. El binario nuevo sí queda: publicar es irreversible, y
    // borrarlo sería retirar un archivo que otra preparación puede estar anunciando en este mismo instante.
    const servedApk = withArchiveComment(CHANNEL_RELEASE.apk, 'otro binario que declara el build 8029');
    assert.notDeepStrictEqual(servedApk, CHANNEL_RELEASE.apk, 'the two binaries have to differ');
    assert.strictEqual(
      readApkVersionCode(servedApk),
      CHANNEL_RELEASE.buildNumber,
      'the fabricated binary no longer declares the build it shares',
    );

    const served = seedServed({
      apk: servedApk,
      version: 'v0.8.14',
      buildNumber: CHANNEL_RELEASE.buildNumber,
    });
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));

    // El estado inicial: nombres, bytes, anuncio y descarga del binario que ya estaba servido.
    const before = snapshot();
    assert.ok(before.has(served.fileName), 'the served binary is not in the directory');
    assert.ok(!before.has(CHANNEL_FILE_NAME), 'the two binaries cannot share a name');
    const announcedBefore = JSON.parse((await app.inject({ method: 'GET', url: '/api/app/latest-release' })).body);
    assert.strictEqual(announcedBefore.version, 'v0.8.14');
    const downloadedBefore = (await app.inject({ method: 'GET', url: '/api/app/download-apk' })).rawPayload;
    assert.deepStrictEqual(downloadedBefore, servedApk);

    setRenameFileForTest((from, to) => {
      if (to === markerPath(CHANNEL_RELEASE.buildNumber)) throw new Error('EACCES: permission denied, rename the announcement');
      renameSync(from, to);
    });

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    assert.strictEqual(JSON.parse(response.body).code, 'APK_WRITE_FAILED');

    // Directorio: el binario nuevo quedó publicado y sin anunciar, y el binario servido sigue con sus bytes.
    assert.deepStrictEqual(readFileSync(path.join(apkDir, CHANNEL_FILE_NAME)), CHANNEL_RELEASE.apk);
    assert.deepStrictEqual(readFileSync(path.join(apkDir, served.fileName)), servedApk);
    assert.deepStrictEqual(JSON.parse(readFileSync(sidecarPath(), 'utf8')), served.sidecar);
    assert.deepStrictEqual(entries(), [PREPARED_RELEASE_FILENAME, CHANNEL_FILE_NAME, served.fileName].sort());

    // Anuncio: el mismo de antes, todavía nombrando el binario que se sigue sirviendo.
    const announcedAfter = JSON.parse((await app.inject({ method: 'GET', url: '/api/app/latest-release' })).body);
    assert.deepStrictEqual(announcedAfter, announcedBefore);

    // Descarga: los mismos bytes, no los del canal que no se pudo preparar.
    const downloadedAfter = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
    assert.strictEqual(downloadedAfter.statusCode, 200);
    assert.deepStrictEqual(downloadedAfter.rawPayload, downloadedBefore);
    assert.notDeepStrictEqual(downloadedAfter.rawPayload, CHANNEL_RELEASE.apk);
  });

  it('names the prepared binary with its whole hash, so two binaries of the same build never share a destination', async () => {
    // El sufijo era de ocho caracteres hexadecimales: dos binarios distintos que declararan el mismo build podían
    // coincidir y compartir destino, y el que llegaba segundo pisaba el archivo que los teléfonos estaban bajando. Con
    // el hash entero, compartir nombre exige compartir el sha256 -- los mismos bytes -- y la clase de colisión se va.
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 200, response.body);
    const body = JSON.parse(response.body);
    const digest = sha256(CHANNEL_RELEASE.apk);
    assert.strictEqual(digest.length, 64);

    assert.ok(
      body.fileName.includes(digest),
      `the name does not carry the whole hash: ${body.fileName}`,
    );
    assert.strictEqual(body.fileName, `trindade-0.8.14-8029-${digest}.apk`);
    assert.deepStrictEqual(entries(), [preparedMarkerFileName(CHANNEL_RELEASE.buildNumber), body.fileName].sort());
  });

  it('leaves staging files another run left behind exactly as they were when the preparation fails', async () => {
    // Los temporales llevan un nombre único por intento. Antes eran dos nombres fijos -- `<destino>.part` y
    // `prepared-release.json.part` --, así que un `.part` de otra corrida se sobrescribía y, en el fallo, la limpieza
    // se lo llevaba. El directorio tiene que quedar como estaba, y eso incluye lo que no escribió este intento.
    const foreignBytes = new Map([
      // El nombre fijo que dejaba la fórmula anterior: el binario a medio escribir por otra corrida.
      [
        `trindade-0.8.14-8029-${sha256(CHANNEL_RELEASE.apk).slice(0, 8)}.apk.part`,
        Buffer.from('un temporal de otra corrida'),
      ],
      // Y el del sidecar, por el mismo camino.
      [`${PREPARED_RELEASE_FILENAME}.part`, Buffer.from('el sidecar a medio escribir de otra corrida')],
    ]);
    for (const [name, bytes] of foreignBytes) writeFileSync(path.join(apkDir, name), bytes);

    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));
    setRenameFileForTest((from, to) => {
      if (to === markerPath(CHANNEL_RELEASE.buildNumber)) throw new Error('EACCES: permission denied, rename the announcement');
      renameSync(from, to);
    });

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_WRITE_FAILED');

    // Cada `.part` que ya estaba sigue con sus bytes, y la frase no lo nombra: este intento no lo escribió. Lo único
    // que el intento agregó es el binario que publicó antes de que el anuncio fallara.
    assert.deepStrictEqual(entries(), [...foreignBytes.keys(), CHANNEL_FILE_NAME].sort());
    assert.deepStrictEqual(readFileSync(path.join(apkDir, CHANNEL_FILE_NAME)), CHANNEL_RELEASE.apk);
    for (const [name, bytes] of foreignBytes) {
      assert.deepStrictEqual(readFileSync(path.join(apkDir, name)), bytes, `${name} was overwritten`);
      assert.ok(
        !body.message.includes(name),
        `the sentence names a file this attempt did not write, ${name}: ${body.message}`,
      );
    }
  });

  it('never overwrites a staging file another run left with the name this attempt would choose', async () => {
    // El temporal se abre con bandera exclusiva: si el nombre ya existe, la escritura falla en vez de pisar el archivo
    // de otra corrida. Se fuerza la colisión con el sufijo del seam -- un nombre aleatorio de verdad no colisiona -- y
    // el intento toma otro nombre: el ajeno no se toca, ni al escribir ni al limpiar.
    const foreignName = `.${CHANNEL_FILE_NAME}.part-colision`;
    const foreignBytes = Buffer.from('un temporal de otra corrida con el nombre que este intento eligiría');
    writeFileSync(path.join(apkDir, foreignName), foreignBytes);
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));
    let calls = 0;
    setStagingSuffixForTest(() => {
      calls += 1;
      return calls === 1 ? 'colision' : `libre-${calls}`;
    });

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 200, response.body);
    assert.strictEqual(JSON.parse(response.body).fileName, CHANNEL_FILE_NAME);
    assert.deepStrictEqual(
      readFileSync(path.join(apkDir, foreignName)),
      foreignBytes,
      'the staging file another run left was overwritten',
    );
    // El temporal propio se renombró; el ajeno sigue ahí, con su nombre y sus bytes.
    assert.deepStrictEqual(
      entries(),
      [preparedMarkerFileName(CHANNEL_RELEASE.buildNumber), CHANNEL_FILE_NAME, foreignName].sort(),
    );
  });

  it('refuses with APK_WRITE_FAILED and names the file when every staging name this attempt would choose is taken', async () => {
    // Ningún nombre libre: el intento se rechaza nombrando el archivo que ocupó el lugar, porque un temporal suelto en
    // el directorio servido es algo que el operario tiene que poder encontrar.
    const foreignName = `.${CHANNEL_FILE_NAME}.part-colision`;
    const foreignBytes = Buffer.from('un temporal de otra corrida que ningún intento puede tocar');
    writeFileSync(path.join(apkDir, foreignName), foreignBytes);
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));
    setStagingSuffixForTest(() => 'colision');

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_WRITE_FAILED');
    assert.ok(
      body.message.includes(foreignName),
      `the sentence does not name the taken file: ${body.message}`,
    );
    // El archivo ajeno sigue con sus bytes: no se pisó ni se llevó la limpieza.
    assert.deepStrictEqual(readFileSync(path.join(apkDir, foreignName)), foreignBytes);
    assert.deepStrictEqual(entries(), [foreignName]);
  });

  it('refuses to touch a file whose name announces a binary it does not carry', async () => {
    // Alguien puso otra cosa con el nombre de un binario. El nombre es lo que anuncia qué bajan los teléfonos: si se
    // reemplazara en silencio, el sidecar describiría un archivo que no es. Se rechaza nombrando el archivo, y el
    // archivo queda exactamente como estaba.
    const impostor = Buffer.from('esto no es el APK que el nombre declara');
    const targetPath = path.join(apkDir, CHANNEL_FILE_NAME);
    writeFileSync(targetPath, impostor);
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_TARGET_BUSY');
    assert.ok(
      body.message.includes(CHANNEL_FILE_NAME),
      `the sentence does not name the file: ${body.message}`,
    );

    assert.deepStrictEqual(readFileSync(targetPath), impostor, 'the foreign file was touched');
    assert.deepStrictEqual(entries(), [CHANNEL_FILE_NAME]);
    assert.ok(
      !existsSync(markerPath(CHANNEL_RELEASE.buildNumber)),
      'an announcement was written over a binary that is not the one it describes',
    );
  });

  it('keeps the destination untouched when it already carries the bytes its name announces', async () => {
    // Preparar el mismo build otra vez: el nombre ya describe estos bytes, así que no hay nada que escribir. El archivo
    // que los teléfonos están bajando no se reemplaza: se compara su hash y se sigue con el sidecar.
    const targetPath = path.join(apkDir, CHANNEL_FILE_NAME);
    writeFileSync(targetPath, CHANNEL_RELEASE.apk);
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));

    const before = statSync(targetPath);

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 200, response.body);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.fileName, CHANNEL_FILE_NAME);

    // El mismo archivo y no uno nuevo con los mismos bytes: un rename lo habría reemplazado por otro inodo.
    const after = statSync(targetPath);
    assert.strictEqual(after.ino, before.ino, 'the served binary was replaced');
    assert.strictEqual(after.mtimeMs, before.mtimeMs, 'the served binary was rewritten');
    assert.deepStrictEqual(readFileSync(targetPath), CHANNEL_RELEASE.apk);

    // El marcador sí se escribe: es el anuncio que hace que el binario pase a ser el servido.
    assert.deepStrictEqual(JSON.parse(readFileSync(markerPath(body.buildNumber), 'utf8')), body);
    assert.deepStrictEqual(entries(), [preparedMarkerFileName(CHANNEL_RELEASE.buildNumber), CHANNEL_FILE_NAME].sort());
    assert.deepStrictEqual(stagingLeftovers(), []);
  });

  it('keeps the binary this attempt published when the directory it created cannot be removed', async () => {
    // El directorio puede no existir: preparar es lo que lo crea. Un fallo ya no lo puede quitar si el binario llegó a
    // publicarse -- el archivo está adentro y no se borra --, así que el rechazo lo nombra en vez de dejarlo callado.
    const missingDir = path.join(apkDir, 'apk-que-no-existia');
    setApkDirectoryForTest(missingDir);
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));
    setRenameFileForTest((from, to) => {
      if (to === path.join(missingDir, preparedMarkerFileName(CHANNEL_RELEASE.buildNumber))) {
        throw new Error('EACCES: permission denied, rename the announcement');
      }
      renameSync(from, to);
    });

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_WRITE_FAILED');

    // El binario quedó en el directorio que este intento creó, y ni él ni el directorio se retiran.
    assert.deepStrictEqual(readFileSync(path.join(missingDir, CHANNEL_FILE_NAME)), CHANNEL_RELEASE.apk);
    assert.ok(existsSync(missingDir), 'the directory holding the published binary was removed');
    assert.ok(
      body.message.includes(path.basename(missingDir)),
      `the sentence does not name the directory that stayed behind: ${body.message}`,
    );
    assert.ok(
      !existsSync(path.join(missingDir, preparedMarkerFileName(CHANNEL_RELEASE.buildNumber))),
      'an announcement was written although the binary could not be announced',
    );
  });

  it('names the directory this attempt created when it could not remove it', async () => {
    // La limpieza no pudo borrar los residuos, así que el directorio nuevo tampoco se puede quitar: tiene que estar en
    // la frase, o queda una carpeta que nadie sabe que existe.
    const createdDir = path.join(apkDir, 'apk-con-residuo');
    setApkDirectoryForTest(createdDir);
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));
    setRenameFileForTest((from, to) => {
      if (to === path.join(createdDir, preparedMarkerFileName(CHANNEL_RELEASE.buildNumber))) {
        throw new Error('EACCES: permission denied, rename the announcement');
      }
      renameSync(from, to);
    });
    setUnlinkFileForTest(() => {
      throw new Error('EACCES: permission denied, unlink');
    });

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_WRITE_FAILED');
    assert.ok(
      body.message.includes(path.basename(createdDir)),
      `the sentence does not name the directory that stayed behind: ${body.message}`,
    );
    assert.ok(existsSync(createdDir), 'the test needs the directory to stay behind');
  });

  it('lets a legacy announcement win when its build is higher, because the rule is the number', async () => {
    // Antes el heredado perdía por su origen: un marcador de 8036 tapaba un heredado de 9001. La regla ahora es una
    // sola -- gana el build más alto que valide -- y por eso el heredado sigue sirviendo mientras sea el mayor.
    seedServed(PREVIOUS_RELEASE);
    const legacy = {
      version: 'v0.9.9',
      buildNumber: 9001,
      fileName: PREVIOUS_RELEASE.buildNumber === 9001 ? 'trindade-0.9.9.apk' : 'trindade-0.9.9.apk',
      sha256: createHash('sha256').update(PREVIOUS_RELEASE.apk).digest('hex'),
      size: PREVIOUS_RELEASE.apk.length,
      preparedAt: new Date().toISOString(),
    };
    writeFileSync(path.join(apkDir, legacy.fileName), PREVIOUS_RELEASE.apk);
    writeFileSync(sidecarPath(), `${JSON.stringify(legacy, null, 2)}\n`);
    writeFileSync(path.join(apkDir, 'prepared-8036.json'), `${JSON.stringify({
      version: 'v0.8.14',
      buildNumber: 8036,
      fileName: CHANNEL_FILE_NAME,
      sha256: createHash('sha256').update(CHANNEL_RELEASE.apk).digest('hex'),
      size: CHANNEL_RELEASE.apk.length,
      preparedAt: new Date().toISOString(),
    }, null, 2)}\n`);
    writeFileSync(path.join(apkDir, CHANNEL_FILE_NAME), CHANNEL_RELEASE.apk);

    const response = await app.inject({ method: 'GET', url: '/api/app/latest-release' });

    assert.strictEqual(JSON.parse(response.body).buildNumber, 9001);
  });

  it('prepares the same build twice without leaving a second copy behind', async () => {
    // El caso exitoso del mismo build: el nombre no cambia, así que el segundo intento reescribe el mismo archivo con
    // los mismos bytes y el directorio no gana copias ni pierde el anuncio.
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));

    const first = await prepare(app, adminToken);
    assert.strictEqual(first.statusCode, 200, first.body);

    const second = await prepare(app, adminToken);
    assert.strictEqual(second.statusCode, 200, second.body);
    assert.strictEqual(JSON.parse(second.body).fileName, CHANNEL_FILE_NAME);

    assert.deepStrictEqual(entries(), [preparedMarkerFileName(CHANNEL_RELEASE.buildNumber), CHANNEL_FILE_NAME].sort());
    assert.deepStrictEqual(readFileSync(path.join(apkDir, CHANNEL_FILE_NAME)), CHANNEL_RELEASE.apk);

    const announced = JSON.parse((await app.inject({ method: 'GET', url: '/api/app/latest-release' })).body);
    assert.strictEqual(announced.buildNumber, 8029);
    assert.strictEqual(announced.apkSize, CHANNEL_RELEASE.apk.length);

    const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
    assert.strictEqual(download.statusCode, 200);
    assert.deepStrictEqual(download.rawPayload, CHANNEL_RELEASE.apk);
  });

  it('names the file that stayed behind when the cleanup cannot remove it', async () => {
    // Un residuo silencioso es peor que un error explícito: si la limpieza no puede borrar lo que escribió, la frase
    // tiene que nombrarlo, porque un archivo suelto en el directorio servido es algo que el operario tiene que quitar a
    // mano antes de volver a preparar.
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));
    setRenameFileForTest((from, to) => {
      if (to === markerPath(CHANNEL_RELEASE.buildNumber)) throw new Error('EACCES: permission denied, rename the announcement');
      renameSync(from, to);
    });
    setUnlinkFileForTest(() => {
      throw new Error('EACCES: permission denied, unlink');
    });

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_WRITE_FAILED');

    // Lo que de verdad quedó: el binario que este intento publicó, su temporal y el del anuncio, todos con el nombre
    // único que este intento les puso. Cada uno tiene que estar en la frase, y el anuncio anterior no.
    const residues = entries().filter(
      (name) => name !== preparedMarkerFileName(CHANNEL_RELEASE.buildNumber) && name !== PREPARED_RELEASE_FILENAME,
    );
    assert.ok(residues.length > 0, 'the test needs the cleanup to leave something behind');
    assert.ok(residues.includes(CHANNEL_FILE_NAME), `the kept binary is missing: ${residues.join(', ')}`);
    const staging = residues.filter((name) => name !== CHANNEL_FILE_NAME && name !== PREPARE_LOCK_FILENAME);
    assert.ok(staging.length > 0, `no staging file stayed behind: ${residues.join(', ')}`);
    // Un temporal de esta corrida: el nombre lo hace único, y por eso el residuo se puede nombrar sin confundirlo con
    // el de ninguna otra. El cerrojo queda afuera de esta comprobación a propósito: no es un temporal con nombre único
    // sino un nombre fijo, y cuando no se puede liberar es un residuo más -- el bucle de abajo exige que la frase lo
    // nombre.
    for (const name of staging) {
      assert.match(name, /\.part-\d+-[0-9a-f]+$/, `the staging name is not unique to this run: ${name}`);
    }
    for (const residue of residues) {
      assert.ok(
        body.message.includes(residue),
        `the sentence does not name the file that stayed behind, ${residue}: ${body.message}`,
      );
    }
    assert.ok(
      !body.message.includes(`${preparedMarkerFileName(CHANNEL_RELEASE.buildNumber)} `),
      `the sentence names the served announcement, which was not written: ${body.message}`,
    );
  });

  it('refuses a build.json that announces a different build than the APK carries', async () => {
    // build.json dice 8031 y el APK que describe es el 8036: anunciarlo dejaría teléfonos sin actualizar.
    const served = seedServed(PREVIOUS_RELEASE);
    setReleaseFetcherForTest(channelDouble({ ...CHANNEL_RELEASE, buildNumber: 8031 }));

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_BUILD_DISAGREES');
    assert.ok(body.message.length > 0, 'the refusal carried no sentence');

    assertServedUntouched(served);
    assert.ok(
      !existsSync(path.join(apkDir, CHANNEL_FILE_NAME)),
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
    assert.deepStrictEqual(stagingLeftovers(), []);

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
    assert.ok(!existsSync(path.join(apkDir, CHANNEL_FILE_NAME)));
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
    // Sin sidecar, lo servido es el build de las constantes (8036) y el canal publica el 8017: prepararlo degradaría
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
  it('refuses with APK_PREPARE_BUSY and touches nothing while another preparation holds the lock', async () => {
    // Dos preparaciones del mismo binario sobre el mismo directorio hacían trabajo doble: la primera publicaba el
    // destino y la segunda encontraba esos mismos bytes. El cerrojo las ordena para que la segunda ni mire el canal, y
    // sigue sirviendo para eso y para contestar BUSY -- la corrección del intercalado ya no depende de él: ningún
    // proceso borra un binario publicado, así que una segunda preparación no puede retirar el archivo de la primera.
    const served = seedServed(PREVIOUS_RELEASE);
    const requested: string[] = [];
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE, { requested }));
    const foreignLock = 'un cerrojo que otra preparación acaba de tomar';
    writeFileSync(lockPath(), foreignLock);

    const before = snapshot();
    assert.ok(before.has(PREPARE_LOCK_FILENAME), 'the test needs the foreign lock in the directory');

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_PREPARE_BUSY');
    assert.match(
      body.message,
      /wait.*try again/i,
      `the refusal does not say what to do next: ${body.message}`,
    );

    // El directorio quedó intacto: los mismos nombres y los mismos bytes, el cerrojo ajeno incluido.
    assert.deepStrictEqual(entries(), [...before.keys()].sort());
    for (const [name, bytes] of before) {
      assert.deepStrictEqual(readFileSync(path.join(apkDir, name)), bytes, `${name} changed`);
    }
    assert.strictEqual(readFileSync(lockPath(), 'utf8'), foreignLock, 'the foreign lock was touched');

    // Y lo servido sigue siendo lo que estaba: el binario y su anuncio, byte por byte.
    assert.deepStrictEqual(readFileSync(path.join(apkDir, served.fileName)), PREVIOUS_RELEASE.apk);
    assert.deepStrictEqual(JSON.parse(readFileSync(sidecarPath(), 'utf8')), served.sidecar);

    // La preparación ni empezó: el canal no se consultó, así que no hubo descarga que hacer.
    assert.deepStrictEqual(requested, []);
  });

  it('still refuses while the lock is younger than two minutes', async () => {
    // El límite del abandono: un cerrojo de minuto y medio es de una preparación que puede estar bajando 11 MB. Si se
    // lo tomara por abandonado, dos preparaciones volverían a intercalarse justo cuando una está tardando.
    writeFileSync(lockPath(), 'un cerrojo de una preparación que sigue en curso');
    const ninetySecondsAgo = new Date(Date.now() - 90 * 1000);
    utimesSync(lockPath(), ninetySecondsAgo, ninetySecondsAgo);
    const requested: string[] = [];
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE, { requested }));
    const before = snapshot();

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    assert.strictEqual(JSON.parse(response.body).code, 'APK_PREPARE_BUSY');
    assert.deepStrictEqual(requested, []);
    assert.deepStrictEqual(entries(), [...before.keys()].sort());
    for (const [name, bytes] of before) {
      assert.deepStrictEqual(readFileSync(path.join(apkDir, name)), bytes, `${name} changed`);
    }
  });

  it('takes an abandoned lock as free, replaces it and prepares the release', async () => {
    // Un cerrojo de hace más de dos minutos es de una corrida que murió a mitad de la escritura. Bloquear para siempre
    // -- o hasta que alguien lo borre a mano -- dejaría la preparación inutilizable, así que se lo reemplaza.
    writeFileSync(lockPath(), 'un cerrojo que dejó una corrida que ya no existe');
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
    utimesSync(lockPath(), tenMinutesAgo, tenMinutesAgo);
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));

    // Lo que el directorio tiene en el instante en que el binario se publica: el cerrojo de este intento, no el viejo.
    const observed: { held?: string } = {};
    setLinkFileForTest((from, to) => {
      if (to.endsWith('.apk')) observed.held = readFileSync(lockPath(), 'utf8');
      linkSync(from, to);
    });

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 200, response.body);
    assert.strictEqual(JSON.parse(response.body).fileName, CHANNEL_FILE_NAME);

    assert.ok(observed.held !== undefined, 'the binary was never committed, so the lock was never observed');
    assert.notStrictEqual(
      observed.held,
      'un cerrojo que dejó una corrida que ya no existe',
      'the abandoned lock was not replaced',
    );
    assert.ok((observed.held ?? '').length > 0, 'this attempt held an empty lock');

    // Y se libera al terminar: el directorio queda con el binario y su anuncio, y sin cerrojo.
    assert.deepStrictEqual(entries(), [preparedMarkerFileName(CHANNEL_RELEASE.buildNumber), CHANNEL_FILE_NAME].sort());
    assert.ok(!existsSync(lockPath()), 'the lock stayed behind');
  });

  it('releases the lock on success and on every rejection', async (t) => {
    // El cerrojo se libera en un `finally`: un rechazo que lo deje tomado bloquea la próxima preparación hasta que
    // expire, y el operario no tiene forma de saber por qué. Y no alcanza con «no quedó»: hay que ver que estaba
    // tomado **durante** la preparación, o el caso pasa sin probar nada.
    function assertReleased(after: string): void {
      assert.ok(!existsSync(lockPath()), `the lock stayed behind after ${after}`);
    }

    /** Un doble del canal que apunta si el cerrojo estaba tomado en el instante en que se lo consultó. */
    function channelWatchingTheLock(): { fetcher: typeof fetch; seen: { taken?: boolean } } {
      const seen: { taken?: boolean } = {};
      const inner = channelDouble(CHANNEL_RELEASE);
      const fetcher = (async (input: string | URL | Request) => {
        if (seen.taken === undefined) seen.taken = existsSync(lockPath());
        return inner(input as RequestInfo);
      }) as unknown as typeof fetch;
      return { fetcher, seen };
    }

    await t.test('después de preparar el release', async () => {
      const { fetcher, seen } = channelWatchingTheLock();
      setReleaseFetcherForTest(fetcher);

      const response = await prepare(app, adminToken);

      assert.strictEqual(response.statusCode, 200, response.body);
      assert.strictEqual(seen.taken, true, 'the preparation asked the channel without taking the lock');
      assertReleased('a successful preparation');

      // El directorio se puede volver a preparar: la segunda no contesta BUSY.
      const second = await prepare(app, adminToken);
      assert.strictEqual(second.statusCode, 200, second.body);
      assertReleased('the second preparation');
    });

    await t.test('después de un canal inalcanzable', async () => {
      const seen: { taken?: boolean } = {};
      setReleaseFetcherForTest(async () => {
        if (seen.taken === undefined) seen.taken = existsSync(lockPath());
        throw new Error('Network offline');
      });

      const response = await prepare(app, adminToken);

      assert.strictEqual(JSON.parse(response.body).code, 'APK_CHANNEL_UNREACHABLE');
      assert.strictEqual(seen.taken, true, 'the preparation asked the channel without taking the lock');
      assertReleased('an unreachable channel');
    });

    await t.test('después de un fallo de escritura', async () => {
      // El rechazo más profundo: el binario se escribió y el sidecar no se pudo publicar.
      const { fetcher, seen } = channelWatchingTheLock();
      setReleaseFetcherForTest(fetcher);
      setRenameFileForTest((from, to) => {
        if (to === markerPath(CHANNEL_RELEASE.buildNumber)) throw new Error('EACCES: permission denied, rename the announcement');
        renameSync(from, to);
      });

      const response = await prepare(app, adminToken);

      assert.strictEqual(JSON.parse(response.body).code, 'APK_WRITE_FAILED');
      assert.strictEqual(seen.taken, true, 'the preparation asked the channel without taking the lock');
      assertReleased('a write failure');
    });

    await t.test('después de un destino ocupado', async () => {
      setRenameFileForTest(null);
      writeFileSync(path.join(apkDir, CHANNEL_FILE_NAME), Buffer.from('esto no es el APK que el nombre declara'));
      const { fetcher, seen } = channelWatchingTheLock();
      setReleaseFetcherForTest(fetcher);

      const response = await prepare(app, adminToken);

      assert.strictEqual(JSON.parse(response.body).code, 'APK_TARGET_BUSY');
      assert.strictEqual(seen.taken, true, 'the preparation asked the channel without taking the lock');
      assertReleased('a busy destination');
    });
  });

  it('removes the staging file it created when the write fails halfway', async () => {
    // `writeFileSync` con `wx` puede crear el archivo y fallar a mitad: la limpieza conocería el nombre del temporal
    // sólo si la escritura volvió. Abrir con descriptor, escribir y cerrar deja el nombre conocido desde antes, así que
    // un archivo a medio escribir no se queda en el directorio servido.
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));
    setWriteStagedBytesForTest((fd, bytes) => {
      writeSync(fd, bytes, 0, Math.min(16, bytes.length));
      throw new Error('ENOSPC: no space left on device, write');
    });

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_WRITE_FAILED');
    assert.ok(
      body.message.includes('ENOSPC'),
      `the refusal does not carry the cause of the write failure: ${body.message}`,
    );

    // Ni el temporal a medio escribir ni nada más: el directorio queda como estaba, y sin cerrojo.
    assert.deepStrictEqual(stagingLeftovers(), []);
    assert.deepStrictEqual(entries(), []);
  });

  it('names the staging file it could not remove after a half write', async () => {
    // Si el temporal a medio escribir no se puede borrar, su nombre tiene que viajar con el rechazo: queda en el
    // directorio servido y el operario es el único que puede sacarlo.
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));
    setWriteStagedBytesForTest(() => {
      throw new Error('EIO: i/o error, write');
    });
    setUnlinkFileForTest(() => {
      throw new Error('EACCES: permission denied, unlink');
    });

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_WRITE_FAILED');

    const staging = stagingLeftovers();
    assert.strictEqual(
      staging.length,
      1,
      `the test needs exactly one half-written staging file: ${staging.join(', ')}`,
    );
    assert.ok(
      body.message.includes(staging[0]),
      `the sentence does not name the file that stayed behind, ${staging[0]}: ${body.message}`,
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
    setRenameFileForTest(null);
    resetReleaseCache();
    await app.close();
    closeDatabases();
  });

  beforeEach(() => {
    resetReleaseCache();
    setRenameFileForTest(null);
    setReleaseFetcherForTest(async () => {
      throw new Error('the prepared release must be announced without asking GitHub');
    });
    setLocalApkPathForTest(null);
    setApkDirectoryForTest(null);
    apkDir = mkdtempSync(path.join(tmpdir(), 'trindade-prepared-'));
    createdApkDirs.push(apkDir);
    setApkDirectoryForTest(apkDir);
    preparedBytes = Buffer.from('PK\x03\x04prepared-binary');
  });

  after(() => {
    for (const dir of createdApkDirs) rmSync(dir, { recursive: true, force: true });
    createdApkDirs.length = 0;
  });

  function writePrepared(overrides: Record<string, unknown> = {}, diskBytes: Buffer = preparedBytes): void {
    const sidecar = {
      version: 'v0.9.0',
      buildNumber: 9001,
      fileName: 'trindade-0.9.0-9001.apk',
      sha256: sha256(preparedBytes),
      size: preparedBytes.length,
      preparedAt: '2026-11-20T09:30:00.000Z',
      ...overrides,
    };
    // Los bytes son los del archivo entero; lo que un caso varía es lo que el sidecar afirma sobre ellos, o el archivo
    // que quedó en disco bajo el nombre que el sidecar describe.
    writeFileSync(path.join(apkDir, String(sidecar.fileName)), diskBytes);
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
    assert.strictEqual(body.apkUrl, trindadeApkDownloadUrl());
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
    assert.strictEqual(body.version, 'v0.8.14');
    assert.strictEqual(body.buildNumber, 8029);
  });

  it('ignores a sidecar whose file on disk is not the size it describes', async () => {
    writePrepared({ size: preparedBytes.length + 1 });

    const response = await app.inject({ method: 'GET', url: '/api/app/latest-release' });

    assert.strictEqual(response.statusCode, 200);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.version, 'v0.8.14');
    assert.strictEqual(body.buildNumber, 8029);
  });

  it('ignores a sidecar whose file on disk does not carry the hash it describes', async (t) => {
    // Mismo tamaño, otro archivo: el tamaño no dice qué se está sirviendo. El sidecar describe el binario anterior,
    // así que anunciarlo con estos bytes le daría a cada teléfono un build que el archivo desmiente.
    const impostor = Buffer.alloc(preparedBytes.length, 0x41);
    assert.strictEqual(impostor.length, preparedBytes.length);
    assert.notDeepStrictEqual(impostor, preparedBytes);
    writePrepared({}, impostor);

    // El binario empaquetado, para comprobar que la descarga también vuelve a él y no al archivo impostado.
    const shipped = Buffer.from('PK\x03\x04shipped-binary');
    const shippedPath = path.join(apkDir, 'shipped-trindade.apk');
    writeFileSync(shippedPath, shipped);
    setLocalApkPathForTest(shippedPath);
    t.after(() => setLocalApkPathForTest(null));

    const response = await app.inject({ method: 'GET', url: '/api/app/latest-release' });

    assert.strictEqual(response.statusCode, 200);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.version, 'v0.8.14');
    assert.strictEqual(body.buildNumber, 8029);
    assert.strictEqual(body.apkSize, shipped.length);

    const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });

    assert.strictEqual(download.statusCode, 200);
    assert.deepStrictEqual(download.rawPayload, shipped);
    assert.notDeepStrictEqual(download.rawPayload, impostor);
  });
});

/**
 * El anuncio es monótono: el directorio guarda un marcador por build y gana el más alto.
 *
 * Antes el anuncio era un solo archivo, `prepared-release.json`, que cada preparación pisaba. La carrera entre leer ese
 * archivo y renombrarlo lo decidía el último que escribía: una preparación que anunciaba un build menor después de otra
 * que había anunciado uno mayor dejaba servido el menor, y los teléfonos que ya tenían el mayor dejaban de actualizarse.
 * Con un marcador por build el lector no depende del último que escribió, así que un anuncio tardío de un build viejo ya
 * no puede tapar al mayor.
 */
describe('App Routes - the announcement is monotone and the highest valid build wins', () => {
  let app: FastifyInstance;
  let closeDatabases: () => void;
  let apkDir: string;
  let adminToken: string;

  const LOW_BUILD = 8029;
  const HIGH_BUILD = 8030;
  /** Un build por encima de los dos anteriores, para el marcador que no valida. */
  const SKIPPED_BUILD = 8031;
  const LOW_BYTES = Buffer.from('PK\x03\x04marker-binary-8036');
  const HIGH_BYTES = Buffer.from('PK\x03\x04marker-binary-8030');

  before(async () => {
    const built = await buildTestApp();
    closeDatabases = () => built.db.close();
    app = built.app;
    adminToken = await loginAs(app, built.fixtures.admin.username, built.fixtures.admin.password);
  });

  after(async () => {
    setApkDirectoryForTest(null);
    setLocalApkPathForTest(null);
    setReleaseFetcherForTest(null);
    resetReleaseCache();
    await app.close();
    closeDatabases();
    for (const dir of createdApkDirs) rmSync(dir, { recursive: true, force: true });
    createdApkDirs.length = 0;
  });

  beforeEach(() => {
    resetReleaseCache();
    // Sin binario empaquetado y con GitHub inalcanzable: lo único que puede contestar es un anuncio del directorio.
    setLocalApkPathForTest(null);
    setReleaseFetcherForTest(async () => {
      throw new Error('the announcement must be answered without asking GitHub');
    });
    freshDirectory();
  });

  /** Un directorio nuevo para un subcaso, que comparte el `beforeEach` con los demás. */
  function freshDirectory(): void {
    apkDir = mkdtempSync(path.join(tmpdir(), 'trindade-markers-'));
    createdApkDirs.push(apkDir);
    setApkDirectoryForTest(apkDir);
  }

  function entries(): string[] {
    return existsSync(apkDir) ? readdirSync(apkDir).sort() : [];
  }

  function snapshot(): Map<string, Buffer> {
    return new Map(entries().map((name) => [name, readFileSync(path.join(apkDir, name))]));
  }

  interface AnnouncementOptions {
    version?: string;
    bytes?: Buffer;
    /** `false` deja el marcador nombrando un archivo que no está. */
    writeBinary?: boolean;
    /** Fuerza el hash que el marcador declara, para un archivo que no lleva esos bytes. */
    sha256?: string;
    preparedAt?: string;
    /** El directorio del anuncio, para un caso que lo escribe en `PREPARED_APK_DIR` y no en el del fixture. */
    directory?: string;
  }

  interface Announcement {
    release: Record<string, unknown>;
    markerPath: string;
    binaryPath: string;
  }

  /**
   * Un anuncio tal como lo deja una preparación: el binario servido y su marcador `prepared-<build>.json`.
   *
   * Es un fixture, no una preparación: el lector sólo comprueba que el archivo exista, tenga el tamaño que el marcador
   * declara y su sha256 coincida. Escribirlo a mano deja variar exactamente una de esas tres cosas por caso.
   */
  function writeAnnouncement(buildNumber: number, options: AnnouncementOptions = {}): Announcement {
    const version = options.version ?? `v0.8.${buildNumber - 8000}`;
    const bytes = options.bytes ?? Buffer.from(`PK\x03\x04marker-binary-${buildNumber}`);
    const directory = options.directory ?? apkDir;
    const cleanVersion = version.replace(/^v/i, '');
    const release = {
      version,
      buildNumber,
      fileName: `trindade-${cleanVersion}-${buildNumber}-${sha256(bytes)}.apk`,
      sha256: options.sha256 ?? sha256(bytes),
      size: bytes.length,
      preparedAt: options.preparedAt ?? '2026-11-20T09:30:00.000Z',
    };
    const binaryPath = path.join(directory, release.fileName);
    if (options.writeBinary !== false) writeFileSync(binaryPath, bytes);
    const markerFilePath = path.join(directory, preparedMarkerFileName(buildNumber));
    writeFileSync(markerFilePath, `${JSON.stringify(release, null, 2)}\n`);
    // El anuncio es lo primero que lee `getLatestRelease`, pero la caché del feed también puede contestar.
    resetReleaseCache();
    return { release, markerPath: markerFilePath, binaryPath };
  }

  /** El anuncio heredado: el único archivo que la preparación anterior escribía. */
  function writeLegacyAnnouncement(buildNumber: number, bytes: Buffer, version = 'v0.8.14'): void {
    const fileName = `trindade-${version.replace(/^v/i, '')}-${buildNumber}.apk`;
    writeFileSync(path.join(apkDir, fileName), bytes);
    writeFileSync(
      path.join(apkDir, PREPARED_RELEASE_FILENAME),
      JSON.stringify({
        version,
        buildNumber,
        fileName,
        sha256: sha256(bytes),
        size: bytes.length,
        preparedAt: '2026-11-01T10:00:00.000Z',
      }),
    );
    resetReleaseCache();
  }

  async function announced(): Promise<Record<string, unknown>> {
    const response = await app.inject({ method: 'GET', url: '/api/app/latest-release' });
    assert.strictEqual(response.statusCode, 200);
    return JSON.parse(response.body);
  }

  it('announces and serves the highest build when the directory holds two markers', async () => {
    // El caso base del diseño: dos preparaciones dejaron su anuncio y el que manda es el build más alto, no el último
    // archivo que alguien escribió.
    writeAnnouncement(LOW_BUILD, { version: 'v0.8.14', bytes: LOW_BYTES, preparedAt: '2026-11-20T09:00:00.000Z' });
    writeAnnouncement(HIGH_BUILD, { version: 'v0.8.14', bytes: HIGH_BYTES, preparedAt: '2026-11-21T09:00:00.000Z' });

    const body = await announced();
    assert.strictEqual(body.version, 'v0.8.14');
    assert.strictEqual(body.buildNumber, HIGH_BUILD);
    assert.strictEqual(body.apkSize, HIGH_BYTES.length);
    assert.strictEqual(body.publishedAt, '2026-11-21T09:00:00.000Z');

    const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
    assert.strictEqual(download.statusCode, 200);
    assert.deepStrictEqual(download.rawPayload, HIGH_BYTES);
  });

  it('keeps announcing the highest build when a marker for an older build is written afterwards', async () => {
    // El caso del verificador: la carrera entre leer el anuncio y renombrarlo. Con un solo archivo, el último que
    // escribía era el que se servía, así que un anuncio tardío del 8029 tapaba al 8030 y los teléfonos que ya tenían el
    // 8030 dejaban de actualizarse. Ahora son dos archivos: el del build menor no puede tapar al mayor.
    writeAnnouncement(HIGH_BUILD, { version: 'v0.8.14', bytes: HIGH_BYTES });
    writeAnnouncement(LOW_BUILD, { version: 'v0.8.14', bytes: LOW_BYTES });

    const body = await announced();
    assert.strictEqual(body.version, 'v0.8.14');
    assert.strictEqual(body.buildNumber, HIGH_BUILD);

    const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
    assert.strictEqual(download.statusCode, 200);
    assert.deepStrictEqual(download.rawPayload, HIGH_BYTES);
  });

  it('skips a marker whose binary does not validate, and serves the next highest', async (t) => {
    // Un marcador que nombra un archivo inexistente, o uno cuyos bytes no llevan el hash que declara, no es un anuncio:
    // se salta y gana el siguiente. Lo que no se puede hacer es contestar el build que el marcador afirma, porque ese
    // binario no se puede entregar.
    await t.test('el archivo no está', async () => {
      freshDirectory();
      const skipped = writeAnnouncement(SKIPPED_BUILD, {
        version: 'v0.8.15',
        bytes: Buffer.from('PK\x03\x04marker-binary-8031'),
        writeBinary: false,
      });
      writeAnnouncement(HIGH_BUILD, { version: 'v0.8.14', bytes: HIGH_BYTES });

      const body = await announced();
      assert.strictEqual(body.buildNumber, HIGH_BUILD);
      assert.strictEqual(body.version, 'v0.8.14');
      assert.ok(!existsSync(skipped.binaryPath), 'the test needs the skipped marker to name a missing file');

      const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
      assert.strictEqual(download.statusCode, 200);
      assert.deepStrictEqual(download.rawPayload, HIGH_BYTES);
    });

    await t.test('el archivo no lleva el hash que el marcador anuncia', async () => {
      freshDirectory();
      writeAnnouncement(SKIPPED_BUILD, {
        version: 'v0.8.15',
        bytes: Buffer.from('PK\x03\x04marker-binary-8031'),
        sha256: sha256(Buffer.from('PK\x03\x04otros-bytes')),
      });
      writeAnnouncement(HIGH_BUILD, { version: 'v0.8.14', bytes: HIGH_BYTES });

      const body = await announced();
      assert.strictEqual(body.buildNumber, HIGH_BUILD);
      assert.strictEqual(body.apkSize, HIGH_BYTES.length);

      const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
      assert.strictEqual(download.statusCode, 200);
      assert.deepStrictEqual(download.rawPayload, HIGH_BYTES);
    });

    await t.test('el marcador declara un build distinto del que su nombre anuncia', async () => {
      // El nombre es lo que ordena el directorio y el contenido lo que se sirve: un marcador que se contradice a sí
      // mismo no se acepta, porque aceptarlo dejaría el orden y lo anunciado en dos verdades distintas.
      freshDirectory();
      const lying = writeAnnouncement(SKIPPED_BUILD, {
        version: 'v0.8.15',
        bytes: Buffer.from('PK\x03\x04marker-binary-8031'),
      });
      writeFileSync(
        lying.markerPath,
        JSON.stringify({ ...lying.release, buildNumber: HIGH_BUILD }),
      );
      writeAnnouncement(HIGH_BUILD, { version: 'v0.8.14', bytes: HIGH_BYTES });

      const body = await announced();
      assert.strictEqual(body.buildNumber, HIGH_BUILD);
      assert.strictEqual(body.apkSize, HIGH_BYTES.length);
    });
  });

  it('prepares a greater build over an older marker and keeps the older announcement', async () => {
    // La preparación no borra el anuncio anterior: publicar es irreversible y el archivo viejo puede ser el que
    // alguien está bajando. El build nuevo gana por número, no por haber borrado al que estaba.
    const older = writeAnnouncement(PREVIOUS_RELEASE.buildNumber, {
      version: PREVIOUS_RELEASE.version,
      bytes: PREVIOUS_RELEASE.apk,
    });
    const olderMarkerBytes = readFileSync(older.markerPath);
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 200, response.body);
    assert.strictEqual(JSON.parse(response.body).buildNumber, CHANNEL_RELEASE.buildNumber);

    // El anuncio viejo sigue con sus bytes: preparar uno nuevo no reescribe ni borra el de antes.
    assert.deepStrictEqual(readFileSync(older.markerPath), olderMarkerBytes, 'the older marker was rewritten');
    assert.deepStrictEqual(readFileSync(older.binaryPath), PREVIOUS_RELEASE.apk);
    assert.ok(
      existsSync(path.join(apkDir, preparedMarkerFileName(CHANNEL_RELEASE.buildNumber))),
      'the new build left no announcement',
    );

    const body = await announced();
    assert.strictEqual(body.buildNumber, CHANNEL_RELEASE.buildNumber);
    assert.strictEqual(body.apkSize, CHANNEL_RELEASE.apk.length);

    const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
    assert.strictEqual(download.statusCode, 200);
    assert.deepStrictEqual(download.rawPayload, CHANNEL_RELEASE.apk);
  });

  it('still answers the legacy prepared-release.json when no marker exists', async () => {
    // Compatibilidad: una instalación que ya tenía el anuncio anterior sigue contestando exactamente lo mismo.
    const legacyBytes = Buffer.from('PK\x03\x04legacy-prepared');
    writeLegacyAnnouncement(9001, legacyBytes);

    const body = await announced();
    assert.strictEqual(body.version, 'v0.8.14');
    assert.strictEqual(body.buildNumber, 9001);
    assert.strictEqual(body.apkSize, legacyBytes.length);
    assert.strictEqual(body.publishedAt, '2026-11-01T10:00:00.000Z');

    const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
    assert.strictEqual(download.statusCode, 200);
    assert.deepStrictEqual(download.rawPayload, legacyBytes);
  });

  it('announces the marker when its build is higher than the legacy one', async () => {
    // El otro sentido de la misma regla: 9001 en el marcador y 8036 en el heredado anuncia 9001. Sin este caso, el
    // test sólo probaba que el heredado podía ganar, no que la comparación fuera simétrica.
    writeFileSync(
      path.join(apkDir, 'prepared-9001.json'),
      `${JSON.stringify(
        {
          version: 'v0.9.9',
          buildNumber: 9001,
          fileName: 'trindade-0.9.9-9001.apk',
          sha256: createHash('sha256').update(CHANNEL_RELEASE.apk).digest('hex'),
          size: CHANNEL_RELEASE.apk.length,
          preparedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
    );
    writeFileSync(path.join(apkDir, 'trindade-0.9.9-9001.apk'), CHANNEL_RELEASE.apk);
    writeFileSync(
      path.join(apkDir, 'prepared-release.json'),
      `${JSON.stringify(
        {
          version: 'v0.8.14',
          buildNumber: 8036,
          fileName: CHANNEL_FILE_NAME,
          sha256: createHash('sha256').update(CHANNEL_RELEASE.apk).digest('hex'),
          size: CHANNEL_RELEASE.apk.length,
          preparedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
    );
    writeFileSync(path.join(apkDir, CHANNEL_FILE_NAME), CHANNEL_RELEASE.apk);
    resetReleaseCache();

    const response = await app.inject({ method: 'GET', url: '/api/app/latest-release' });

    assert.strictEqual(JSON.parse(response.body).buildNumber, 9001);
  });

  it('gives the highest build the announcement, whatever source it comes from', async () => {
    // La precedencia es por número, no por origen: un marcador de 8036 y un heredado de 9001 anuncian 9001, y al
    // revés también. Cualquier otra regla obliga a explicar por qué un build mayor pierde.
    const legacy = {
      version: 'v0.9.9',
      buildNumber: 9001,
      fileName: 'trindade-0.9.9.apk',
      sha256: createHash('sha256').update(PREVIOUS_RELEASE.apk).digest('hex'),
      size: PREVIOUS_RELEASE.apk.length,
      preparedAt: new Date().toISOString(),
    };
    writeFileSync(path.join(apkDir, legacy.fileName), PREVIOUS_RELEASE.apk);
    writeFileSync(path.join(apkDir, 'prepared-release.json'), `${JSON.stringify(legacy, null, 2)}\n`);
    writeFileSync(
      path.join(apkDir, 'prepared-8036.json'),
      `${JSON.stringify(
        {
          version: 'v0.8.14',
          buildNumber: 8036,
          fileName: CHANNEL_FILE_NAME,
          sha256: createHash('sha256').update(CHANNEL_RELEASE.apk).digest('hex'),
          size: CHANNEL_RELEASE.apk.length,
          preparedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
    );
    writeFileSync(path.join(apkDir, CHANNEL_FILE_NAME), CHANNEL_RELEASE.apk);
    resetReleaseCache();

    const response = await app.inject({ method: 'GET', url: '/api/app/latest-release' });

    assert.strictEqual(JSON.parse(response.body).buildNumber, 9001);
  });

  it('refuses to prepare when a greater build is already announced, and writes nothing', async () => {
    // Anunciar el 8036 con el 8030 ya servido degradaría el binario que los teléfonos tienen: se rechaza antes de
    // escribir el marcador, con el código y la frase que ya existen, y el directorio queda como estaba.
    writeAnnouncement(HIGH_BUILD, { version: 'v0.8.14', bytes: HIGH_BYTES });
    const before = snapshot();
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));

    const response = await prepare(app, adminToken);

    assert.strictEqual(response.statusCode, 502, response.body);
    const body = JSON.parse(response.body);
    assert.strictEqual(body.code, 'APK_RELEASE_NOT_NEWER');
    assert.ok(body.message.includes(String(HIGH_BUILD)), `the sentence does not name the served build: ${body.message}`);
    assert.match(body.message, /already served/i, `the sentence does not say it is already served: ${body.message}`);

    // Nada nuevo: los mismos nombres y los mismos bytes, sin el marcador del build que se intentó preparar.
    assert.deepStrictEqual(entries(), [...before.keys()].sort());
    for (const [name, bytes] of before) {
      assert.deepStrictEqual(readFileSync(path.join(apkDir, name)), bytes, `${name} changed`);
    }
    assert.ok(
      !existsSync(path.join(apkDir, preparedMarkerFileName(CHANNEL_RELEASE.buildNumber))),
      'an announcement was written although the preparation was refused',
    );

    // Y lo servido sigue siendo el build mayor, no el que el canal traía.
    const announcedAfter = await announced();
    assert.strictEqual(announcedAfter.buildNumber, HIGH_BUILD);
    assert.strictEqual(announcedAfter.apkSize, HIGH_BYTES.length);
  });

  /**
   * El binario empaquetado en la imagen compite por número, y lo preparado vive en su propia carpeta.
   *
   * Con un volumen persistente, un anuncio de 8030 sobrevive al despliegue que sube un 8031 en la imagen. Si lo
   * preparado ganara siempre, los teléfonos seguirían bajando el 8030 viejo para siempre. Y al revés: un preparado
   * que quedó de un despliegue anterior no puede ganarle a un empaquetado mayor. Por eso lo que decide es el build
   * más alto que valide, venga de la carpeta que venga.
   *
   * La carpeta es lo otro que se juega: lo preparado deja de escribirse al lado del binario empaquetado -- que vive
   * en la imagen y se pierde en cada despliegue -- y pasa a `PREPARED_APK_DIR`.
   */
  describe('el empaquetado compite por número y lo preparado tiene su carpeta', () => {
    const PACKAGED_FILE_NAME = 'trindade-0.8.14.apk';
    let imageDir: string;
    let packagedApkPath: string;
    let packagedBytes: Buffer;

    beforeEach(() => {
      // El binario empaquetado en la imagen: el 8036 de siempre, en su propio directorio de «imagen».
      imageDir = mkdtempSync(path.join(tmpdir(), 'trindade-image-'));
      createdApkDirs.push(imageDir);
      packagedBytes = CHANNEL_RELEASE.apk;
      packagedApkPath = path.join(imageDir, PACKAGED_FILE_NAME);
      writeFileSync(packagedApkPath, packagedBytes);
      setLocalApkPathForTest(packagedApkPath);
    });

    afterEach(() => {
      setLocalApkPathForTest(null);
      delete process.env.PREPARED_APK_DIR;
      resetReleaseCache();
    });

    /** Los archivos de un directorio cualquiera, para afirmar dónde escribió y dónde no. */
    function entriesIn(directory: string): string[] {
      return existsSync(directory) ? readdirSync(directory).sort() : [];
    }

    async function downloaded(): Promise<Buffer> {
      const response = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
      assert.strictEqual(response.statusCode, 200);
      return response.rawPayload;
    }

    it('serves the packaged binary when nothing is prepared', async () => {
      // Lo de siempre: sin anuncio, el archivo de la imagen es lo que se sirve, con su tamaño.
      const body = await announced();

      assert.strictEqual(body.version, 'v0.8.14');
      assert.strictEqual(body.buildNumber, 8029);
      assert.strictEqual(body.apkSize, packagedBytes.length);
      assert.deepStrictEqual(await downloaded(), packagedBytes);
      assert.deepStrictEqual(entries(), [], 'a preparation wrote into the prepared directory');
    });

    it('serves the prepared build when it is higher than the packaged one', async () => {
      // 8030 preparado sobre un empaquetado 8036: gana el preparado y se sirven sus bytes, no los de la imagen.
      writeAnnouncement(HIGH_BUILD, { version: 'v0.8.14', bytes: HIGH_BYTES });

      const body = await announced();

      assert.strictEqual(body.buildNumber, HIGH_BUILD);
      assert.strictEqual(body.version, 'v0.8.14');
      assert.strictEqual(body.apkSize, HIGH_BYTES.length);
      assert.deepStrictEqual(await downloaded(), HIGH_BYTES);
    });

    it('keeps serving the packaged build when the prepared announcement is older', async () => {
      // El marcador de 8011 sobrevive al despliegue que subió el 8036 en la imagen. Si lo preparado ganara por estar
      // preparado, el teléfono seguiría bajando el 8011; gana el build más alto.
      writeAnnouncement(PREVIOUS_RELEASE.buildNumber, {
        version: PREVIOUS_RELEASE.version,
        bytes: PREVIOUS_RELEASE.apk,
      });

      const body = await announced();

      assert.strictEqual(body.version, 'v0.8.14');
      assert.strictEqual(body.buildNumber, 8029);
      assert.strictEqual(body.apkSize, packagedBytes.length);
      const download = await downloaded();
      assert.deepStrictEqual(download, packagedBytes);
      assert.notDeepStrictEqual(download, PREVIOUS_RELEASE.apk);
    });

    it('reads and writes the preparation in PREPARED_APK_DIR, never next to the packaged binary', async () => {
      // La carpeta de lo preparado la decide `PREPARED_APK_DIR`, no el directorio del binario empaquetado: el de la
      // imagen se rehace en cada despliegue, y lo preparado tiene que sobrevivirle.
      const announcedDir = mkdtempSync(path.join(tmpdir(), 'trindade-announced-'));
      createdApkDirs.push(announcedDir);
      // Sin el override del fixture: el directorio lo dice la variable.
      setApkDirectoryForTest(null);
      process.env.PREPARED_APK_DIR = announcedDir;
      writeAnnouncement(HIGH_BUILD, {
        version: 'v0.8.14',
        bytes: HIGH_BYTES,
        directory: announcedDir,
      });

      const announcedBody = await announced();

      // Se leyó de la variable: el anuncio que vive ahí es el que se sirve.
      assert.strictEqual(announcedBody.buildNumber, HIGH_BUILD);
      assert.strictEqual(announcedBody.apkSize, HIGH_BYTES.length);
      assert.deepStrictEqual(await downloaded(), HIGH_BYTES);
      // Y el binario empaquetado sigue solo, con sus bytes, en su carpeta.
      assert.deepStrictEqual(entriesIn(imageDir), [PACKAGED_FILE_NAME]);
      assert.deepStrictEqual(readFileSync(packagedApkPath), packagedBytes);

      // Una preparación escribe en la variable y nada al lado del binario de la imagen.
      const preparedDir = mkdtempSync(path.join(tmpdir(), 'trindade-prepared-env-'));
      createdApkDirs.push(preparedDir);
      process.env.PREPARED_APK_DIR = preparedDir;
      setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));

      const response = await prepare(app, adminToken);

      assert.strictEqual(response.statusCode, 200, response.body);
      const release = JSON.parse(response.body);
      assert.deepStrictEqual(readFileSync(path.join(preparedDir, release.fileName)), CHANNEL_RELEASE.apk);
      assert.deepStrictEqual(
        JSON.parse(readFileSync(path.join(preparedDir, preparedMarkerFileName(release.buildNumber)), 'utf8')),
        release,
      );
      assert.deepStrictEqual(entriesIn(imageDir), [PACKAGED_FILE_NAME], 'a preparation wrote next to the packaged binary');
      assert.deepStrictEqual(readFileSync(packagedApkPath), packagedBytes);
      // El anuncio que estaba en la otra carpeta no se tocó: lo preparado vive en la suya.
      assert.strictEqual(entriesIn(announcedDir).length, 2);
    });
  });
});

/**
 * La retención de lo preparado.
 *
 * El volumen guarda un APK por build y nada los borraba: once megabytes por preparación, acumulados para siempre. Lo
 * que se prueba acá es la regla que decide qué sobrevive -- el build anunciado, los más nuevos, y lo que un marcador
 * conservado todavía nombre -- y la que decide qué se va: lo que sobra y tiene más de treinta días, medidos por el
 * `mtime` del marcador, no por lo que diga el JSON.
 */
describe('App Routes - la retención de los APK preparados', () => {
  let app: FastifyInstance;
  let closeDatabases: () => void;
  let adminToken: string;
  let apkDir: string;

  const DAY_MS = 24 * 60 * 60 * 1000;

  before(async () => {
    const built = await buildTestApp();
    closeDatabases = () => built.db.close();
    app = built.app;
    adminToken = await loginAs(app, built.fixtures.admin.username, built.fixtures.admin.password);
  });

  after(async () => {
    setApkDirectoryForTest(null);
    setLocalApkPathForTest(null);
    setReleaseFetcherForTest(null);
    setUnlinkFileForTest(null);
    delete process.env.PREPARED_KEEP;
    delete process.env.PREPARED_MAX_AGE_DAYS;
    resetReleaseCache();
    await app.close();
    closeDatabases();
    for (const dir of createdApkDirs) rmSync(dir, { recursive: true, force: true });
    createdApkDirs.length = 0;
  });

  beforeEach(() => {
    resetReleaseCache();
    setUnlinkFileForTest(null);
    // La retención se mide por el `mtime`, así que cada caso fija su propia antigüedad y sus propios límites.
    delete process.env.PREPARED_KEEP;
    delete process.env.PREPARED_MAX_AGE_DAYS;
    // Sin binario empaquetado: en esta carpeta lo único que compite es lo preparado.
    setLocalApkPathForTest(null);
    apkDir = mkdtempSync(path.join(tmpdir(), 'trindade-retention-'));
    createdApkDirs.push(apkDir);
    setApkDirectoryForTest(apkDir);
    setReleaseFetcherForTest(channelDouble(CHANNEL_RELEASE));
  });

  function entries(): string[] {
    return existsSync(apkDir) ? readdirSync(apkDir).sort() : [];
  }

  interface PreparedBuild {
    markerName: string;
    markerPath: string;
    binaryName: string;
  }

  /**
   * Un build que una preparación anterior dejó en el volumen: su marcador y, salvo que el caso diga otra cosa, su
   * binario.
   *
   * `fileName` deja que un marcador nombre un archivo ajeno -- el nombre lleva el hash del contenido y dos builds
   * distintos pueden compartir archivo --, y `writeBinary: false` deja un marcador que no valida.
   */
  function writePreparedBuild(
    buildNumber: number,
    options: { bytes?: Buffer; fileName?: string; writeBinary?: boolean } = {},
  ): PreparedBuild {
    const bytes = options.bytes ?? Buffer.from(`PK\x03\x04retention-binary-${buildNumber}`);
    const version = `v0.8.${buildNumber - 8000}`;
    const binaryName =
      options.fileName ?? `trindade-${version.replace(/^v/i, '')}-${buildNumber}-${sha256(bytes)}.apk`;
    const markerName = preparedMarkerFileName(buildNumber);
    const binaryPath = path.join(apkDir, binaryName);
    if (options.writeBinary !== false) writeFileSync(binaryPath, bytes);
    const markerPath = path.join(apkDir, markerName);
    writeFileSync(
      markerPath,
      `${JSON.stringify(
        {
          version,
          buildNumber,
          fileName: binaryName,
          sha256: sha256(bytes),
          size: bytes.length,
          preparedAt: '2026-11-01T10:00:00.000Z',
        },
        null,
        2,
      )}\n`,
    );
    resetReleaseCache();
    return { markerName, markerPath, binaryName };
  }

  /** Envejece archivos del volumen: la edad de la poda es la del sistema de archivos. */
  function age(days: number, filePaths: string[]): void {
    const when = new Date(Date.now() - days * DAY_MS);
    for (const filePath of filePaths) utimesSync(filePath, when, when);
  }

  async function prepareOk(): Promise<Record<string, unknown>> {
    const response = await prepare(app, adminToken);
    assert.strictEqual(response.statusCode, 200, response.body);
    return JSON.parse(response.body) as Record<string, unknown>;
  }

  /**
   * Las líneas que la preparación escribe en el log.
   *
   * La poda no borra en silencio: cada archivo que se va tiene su línea. Y un fallo de la poda, que no puede cambiar la
   * respuesta, tiene que poder verse en algún lado.
   */
  function captureLogs(): { lines: string[]; restore: () => void } {
    const lines: string[] = [];
    const originalInfo = console.info;
    const originalWarn = console.warn;
    const record = (...args: unknown[]): void => {
      lines.push(args.map((arg) => String(arg)).join(' '));
    };
    console.info = record;
    console.warn = record;
    return {
      lines,
      restore: () => {
        console.info = originalInfo;
        console.warn = originalWarn;
      },
    };
  }

  it('keeps the five newest markers and the announced one, even when it is the oldest', async () => {
    // El anunciado es el 8036 que esta preparación escribe: los builds más altos tienen marcador pero no un binario
    // que valide, así que lo servido es el 8036 aunque sea el más viejo del directorio. La ventana de cinco se queda
    // con los 8037..8033; el anunciado no puede caer con ellos.
    process.env.PREPARED_KEEP = '5';
    const unvalidated = [8030, 8031, 8032, 8033, 8034, 8035, 8036, 8037].map((buildNumber) =>
      writePreparedBuild(buildNumber, { writeBinary: false }),
    );
    age(40, unvalidated.map((marker) => marker.markerPath));

    const release = await prepareOk();

    assert.strictEqual(release.buildNumber, CHANNEL_RELEASE.buildNumber);
    const left = entries();
    for (const buildNumber of [8033, 8034, 8035, 8036, 8037]) {
      assert.ok(left.includes(preparedMarkerFileName(buildNumber)), `marker ${buildNumber} was pruned`);
    }
    assert.ok(
      left.includes(preparedMarkerFileName(CHANNEL_RELEASE.buildNumber)),
      'the announced marker, the oldest of the directory, was pruned',
    );
    for (const buildNumber of [8030, 8031, 8032]) {
      assert.ok(!left.includes(preparedMarkerFileName(buildNumber)), `marker ${buildNumber} was kept`);
    }
    // Lo anunciado sigue siendo el 8036: la poda no se llevó lo que se está sirviendo.
    const announced = await app.inject({ method: 'GET', url: '/api/app/latest-release' });
    assert.strictEqual(JSON.parse(announced.body).buildNumber, CHANNEL_RELEASE.buildNumber);
  });

  it('removes an old marker that is not announced, together with its binary', async () => {
    const stale = writePreparedBuild(8010);
    const young = [8011, 8012, 8013, 8014].map((buildNumber) => writePreparedBuild(buildNumber));
    // Sólo el 8010 es viejo: queda fuera de la ventana de cinco y además pasó los treinta días.
    age(40, [stale.markerPath]);

    const logs = captureLogs();
    let release: Record<string, unknown>;
    try {
      release = await prepareOk();
    } finally {
      logs.restore();
    }

    assert.strictEqual(release.buildNumber, CHANNEL_RELEASE.buildNumber);
    const left = entries();
    assert.ok(!left.includes(stale.markerName), 'the old marker stayed');
    assert.ok(!left.includes(stale.binaryName), 'the binary of the old marker stayed');
    for (const marker of young) {
      assert.ok(left.includes(marker.markerName), `young marker ${marker.markerName} was pruned`);
      assert.ok(left.includes(marker.binaryName), `binary of young marker ${marker.binaryName} was pruned`);
    }
    // Una línea por archivo borrado, con su nombre: la poda no borra en silencio.
    assert.ok(
      logs.lines.some((line) => line.includes(stale.markerName)),
      `no log line named ${stale.markerName}: ${JSON.stringify(logs.lines)}`,
    );
    assert.ok(
      logs.lines.some((line) => line.includes(stale.binaryName)),
      `no log line named ${stale.binaryName}: ${JSON.stringify(logs.lines)}`,
    );
  });

  it('never removes a binary a kept marker names, even when its own marker goes', async () => {
    // Dos builds pueden nombrar el mismo archivo. El marcador del 8010 es viejo y sobra; el del 8011 también. Pero el
    // archivo del 8010 es el que la preparación anuncia -- comparte nombre con el binario del 8036 --, así que se
    // queda aunque su marcador se vaya. El binario del 8011, que nadie más nombra, se va con el suyo.
    const shared = writePreparedBuild(8010, {
      bytes: CHANNEL_RELEASE.apk,
      fileName: CHANNEL_FILE_NAME,
      writeBinary: false,
    });
    const other = writePreparedBuild(8011);
    const young = [8012, 8013, 8014, 8015].map((buildNumber) => writePreparedBuild(buildNumber));
    age(40, [shared.markerPath, other.markerPath]);

    const release = await prepareOk();

    assert.strictEqual(release.buildNumber, CHANNEL_RELEASE.buildNumber);
    const left = entries();
    assert.ok(!left.includes(shared.markerName), 'the old marker stayed');
    assert.ok(!left.includes(other.markerName), 'the other old marker stayed');
    assert.ok(left.includes(shared.binaryName), 'a binary a kept marker names was pruned');
    assert.deepStrictEqual(readFileSync(path.join(apkDir, shared.binaryName)), CHANNEL_RELEASE.apk);
    assert.ok(!left.includes(other.binaryName), 'the binary of the other old marker stayed');
    for (const marker of young) {
      assert.ok(left.includes(marker.markerName), `young marker ${marker.markerName} was pruned`);
    }
    // Y lo que se sirve sigue siendo el binario compartido, entero.
    const download = await app.inject({ method: 'GET', url: '/api/app/download-apk' });
    assert.strictEqual(download.statusCode, 200);
    assert.deepStrictEqual(download.rawPayload, CHANNEL_RELEASE.apk);
  });

  it('keeps a young marker that is not announced, because age is the other filter', async () => {
    // Dos marcadores caen fuera de la ventana de cinco -- el 8010 y el 8011 -- y la edad los separa: el viejo se va,
    // el joven se queda. La edad es el otro filtro, no el único.
    const expired = writePreparedBuild(8010);
    const young = [8011, 8012, 8013, 8014, 8015].map((buildNumber) => writePreparedBuild(buildNumber));
    age(40, [expired.markerPath]);

    const release = await prepareOk();

    assert.strictEqual(release.buildNumber, CHANNEL_RELEASE.buildNumber);
    const left = entries();
    // El que sobraba y era viejo se fue, con su binario.
    assert.ok(!left.includes(expired.markerName), 'the old marker stayed');
    assert.ok(!left.includes(expired.binaryName), 'the old binary stayed');
    // El que sobraba y es joven se queda, con el suyo.
    for (const marker of young) {
      assert.ok(left.includes(marker.markerName), `young marker ${marker.markerName} was pruned`);
      assert.ok(left.includes(marker.binaryName), `young binary ${marker.binaryName} was pruned`);
    }
  });

  it('removes an old orphan binary and keeps a young one', async () => {
    // Un binario sin marcador es el resto de una preparación que falló en el anuncio. Se mide por su propia edad:
    // nadie puede decir cuándo se preparó si no hay un marcador que lo nombre.
    const oldOrphan = path.join(apkDir, 'trindade-0.8.14-8038-orphan.apk');
    const youngOrphan = path.join(apkDir, 'trindade-0.8.15-8039-orphan.apk');
    writeFileSync(oldOrphan, Buffer.from('PK\x03\x04orphan-old'));
    writeFileSync(youngOrphan, Buffer.from('PK\x03\x04orphan-young'));
    age(40, [oldOrphan]);

    const release = await prepareOk();

    assert.strictEqual(release.buildNumber, CHANNEL_RELEASE.buildNumber);
    const left = entries();
    assert.ok(!left.includes(path.basename(oldOrphan)), 'the old orphan stayed');
    assert.ok(left.includes(path.basename(youngOrphan)), 'the young orphan was pruned');
  });

  it('removes the fixed-name scratch files the previous naming left, and keeps a fresh one', async () => {
    // El temporal se llamaba `<destino>.part`, y `prepared-release.json.part` para el anuncio. Hoy cada intento
    // escribe con el suyo -- `.<destino>.part-<pid>-<aleatorio>` --, así que ni el código nuevo lo va a usar ni
    // lo va a borrar jamás: esos archivos se quedaban en el volumen hasta que alguien los buscara a mano. Un
    // `.part` de más de un día no lo está escribiendo nadie, y por eso la retención lo mide con la misma edad.
    const oldBinaryPart = path.join(apkDir, `${CHANNEL_FILE_NAME}.part`);
    const oldSidecarPart = path.join(apkDir, `${PREPARED_RELEASE_FILENAME}.part`);
    const youngPart = path.join(apkDir, `.${CHANNEL_FILE_NAME}.part-4242-abc123`);
    writeFileSync(oldBinaryPart, Buffer.from('el binario a medio escribir de la fórmula vieja'));
    writeFileSync(oldSidecarPart, Buffer.from('el anuncio a medio escribir de la fórmula vieja'));
    writeFileSync(youngPart, Buffer.from('el temporal de una corrida que todavía podría estar viva'));
    age(40, [oldBinaryPart, oldSidecarPart]);
    // Un build joven que la poda no tiene por qué tocar: es la prueba de que lo de siempre sigue igual.
    const kept = writePreparedBuild(8020);

    const logs = captureLogs();
    let release: Record<string, unknown>;
    try {
      release = await prepareOk();
    } finally {
      logs.restore();
    }

    assert.strictEqual(release.buildNumber, CHANNEL_RELEASE.buildNumber);
    const left = entries();
    assert.ok(!left.includes(path.basename(oldBinaryPart)), 'the old fixed-name scratch binary stayed');
    assert.ok(!left.includes(path.basename(oldSidecarPart)), 'the old fixed-name scratch announcement stayed');
    assert.ok(left.includes(path.basename(youngPart)), 'a scratch file younger than a day was pruned');
    assert.ok(left.includes(kept.markerName), `young marker ${kept.markerName} was pruned`);
    assert.ok(left.includes(kept.binaryName), `young binary ${kept.binaryName} was pruned`);
    assert.ok(left.includes(preparedMarkerFileName(CHANNEL_RELEASE.buildNumber)), 'the announcement is not there');
    assert.ok(left.includes(CHANNEL_FILE_NAME), 'the prepared binary is not there');
    // Una línea por archivo borrado, con su nombre y con el motivo que le corresponde: un temporal no sobra por
    // la ventana de builds, sobra porque nadie lo va a terminar de escribir.
    for (const name of [path.basename(oldBinaryPart), path.basename(oldSidecarPart)]) {
      assert.ok(
        logs.lines.some((line) => line.includes(name)),
        `no log line named ${name}: ${JSON.stringify(logs.lines)}`,
      );
    }
    assert.ok(
      logs.lines.some((line) => line.includes('scratch file')),
      `the scratch file was not named as such: ${JSON.stringify(logs.lines)}`,
    );
  });

  it('does not change the answer of a preparation when the retention fails', async () => {
    // Lo que falla es mantenimiento de disco, y ocurre después de que el binario está publicado y anunciado: la
    // respuesta no puede decir que la preparación falló. Se registra y se sigue.
    const stale = writePreparedBuild(8010);
    const young = [8011, 8012, 8013, 8014].map((buildNumber) => writePreparedBuild(buildNumber));
    age(40, [stale.markerPath]);
    setUnlinkFileForTest((filePath) => {
      // El temporal del staging y el cerrojo no son la poda: sólo falla el borrado de lo preparado.
      if (filePath.endsWith('.json') || filePath.endsWith('.apk')) {
        throw new Error('the volume refused to remove the prepared file');
      }
      unlinkSync(filePath);
    });

    const logs = captureLogs();
    let response;
    try {
      response = await prepare(app, adminToken);
    } finally {
      logs.restore();
    }

    assert.strictEqual(response.statusCode, 200, response.body);
    const release = JSON.parse(response.body) as Record<string, unknown>;
    assert.strictEqual(release.buildNumber, CHANNEL_RELEASE.buildNumber);
    assert.strictEqual(release.fileName, CHANNEL_FILE_NAME);
    // Lo publicado y anunciado está donde tiene que estar.
    const left = entries();
    assert.ok(left.includes(CHANNEL_FILE_NAME), 'the prepared binary is not there');
    assert.ok(left.includes(preparedMarkerFileName(CHANNEL_RELEASE.buildNumber)), 'the announcement is not there');
    // La poda falló y quedó registrado; el archivo que no se pudo borrar sigue en disco.
    assert.ok(left.includes(stale.markerName), 'a failed retention removed a file anyway');
    assert.ok(
      logs.lines.some((line) => line.includes('the volume refused to remove the prepared file')),
      `the retention failure was not logged: ${JSON.stringify(logs.lines)}`,
    );
    const announced = await app.inject({ method: 'GET', url: '/api/app/latest-release' });
    assert.strictEqual(JSON.parse(announced.body).buildNumber, CHANNEL_RELEASE.buildNumber);
    for (const marker of young) {
      assert.ok(left.includes(marker.markerName), `young marker ${marker.markerName} was pruned`);
    }
  });
});
