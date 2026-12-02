import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { readApkVersionCode } from './app.apk-version.js';
import {
  PreparedReleaseSchema,
  type LatestReleaseResponse,
  type PreparedRelease,
} from './app.schema.js';

export const TRINDADE_APK_DOWNLOAD_URL =
  'https://trindademasas.duckdns.org/api/app/download-apk';

export const FALLBACK_UPSTREAM_APK_URL =
  'https://github.com/wilkin-barban/Trindade/releases/download/v0.8.12/trindade-0.8.12.apk';

/**
 * The signed APK this project ships.
 *
 * Releases are not published to GitHub while the plant is still testing them, so the file lives next to the
 * backend and is served from disk. Resolving it from this module and not from `process.cwd()` keeps the same
 * path in `tsx` (src/modules/app) and in the image (dist/modules/app), three levels below `packages/backend`.
 */
export const LOCAL_APK_FILENAME = 'trindade-0.8.13.apk';

/**
 * The internal build the file on disk carries.
 *
 * `versionName` alone cannot distinguish two rebuilds of the same public version, and APK size is a
 * weak accident of compression. The app compares this number when the public version is unchanged;
 * `versionCode` stays out of the public release notes, but the update endpoint has to expose the
 * identity the installed client needs to make the decision.
 *
 * 7016 replaced 7015 while `versionName` stayed 0.7.4: the 0.7.4 binary Relatório shipped in did not redraw the
 * operators that arrive through the ERP mirror, and the public version could not move for a fix. An installed
 * 7015 compares this number, sees it went up and updates itself; anything lower would leave it silently stale.
 *
 * 7017 replaced 7016 the same day for the other half of that fix: the detail refreshed its day on resume and
 * wrote a failed read over it, so the screen could turn into "nothing was launched today" because the network
 * blinked. A build number is never reused -- 7016 is already installed somewhere -- so this correction gets its
 * own, and an installed 7016 updates exactly as 7015 did.
 *
 * 7018 replaced 7017 for the Massas screen: coming back to it refreshed the day and not the plant's mirror, so a
 * launch whose seat was already in the ERP kept offering Editar until the app was restarted. Same rule, third
 * time: the number goes up, the assets of `v0.7.4` are replaced, and a phone running 7017 sees the update.
 *
 * 0.7.5 is the first public version raised since 0.7.3, and it is raised for one reason: `RELEASES_URL` is
 * compiled into the APK, so the Perfil screen of every installed 7018 still opens the repository the project
 * left, which no longer resolves. No server-side change can reach a string that lives inside a signed binary;
 * only a new binary can. The build number keeps its own monotonically rising series (7019), so a phone running
 * 7018 compares it, sees it went up and updates, while the public version is what tells everyone else that this
 * is a release of its own rather than another replacement of 0.7.4.
 */
export const LOCAL_APK_BUILD_NUMBER = 8021;

const LOCAL_APK_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'apk',
  LOCAL_APK_FILENAME,
);

/**
 * The directory the served binaries live in, and where a preparation writes the new one.
 *
 * It is resolved from this module for the same reason the shipped binary is: `tsx` serves from `src/modules/app` and
 * the image from `dist/modules/app`, both three levels below `packages/backend`, so `process.cwd()` would disagree
 * with itself between the two.
 */
const APK_DIRECTORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'apk');

/** The sidecar that records what the last preparation stored. */
export const PREPARED_RELEASE_FILENAME = 'prepared-release.json';

let apkDirectory: string = APK_DIRECTORY;

/** A test points the preparation at a directory of its own; `null` restores the shipped one. */
export function setApkDirectoryForTest(next: string | null): void {
  apkDirectory = next ?? APK_DIRECTORY;
}

let localApkPath: string | null = LOCAL_APK_PATH;

/** A test decides whether a local APK is in play; the default is the file the project ships. */
export function setLocalApkPathForTest(next: string | null): void {
  localApkPath = next;
}

/** The APK on disk, with the size the page reports, or nothing when it is not there yet. */
function localApk(): { path: string; size: number; modifiedAt: string } | null {
  if (!localApkPath) return null;
  try {
    const stat = statSync(localApkPath);
    if (!stat.isFile() || stat.size === 0) return null;
    return { path: localApkPath, size: stat.size, modifiedAt: stat.mtime.toISOString() };
  } catch {
    return null;
  }
}

interface PreparedApk {
  path: string;
  release: PreparedRelease;
}

/**
 * The release the last preparation stored, or `null` when there is none.
 *
 * The sidecar is only trusted while the file it describes is the file on disk: an announcement that names a version
 * and a size the download cannot produce is worse than the constants, because it would make every installed phone
 * poll for a build nobody can fetch. A sidecar that does not parse, names a file that is not there, or disagrees
 * with its size is ignored, and the shipped constants answer as they always did.
 */
function preparedApk(): PreparedApk | null {
  const sidecarPath = path.join(apkDirectory, PREPARED_RELEASE_FILENAME);

  let release: PreparedRelease;
  try {
    release = PreparedReleaseSchema.parse(JSON.parse(readFileSync(sidecarPath, 'utf8')));
  } catch {
    return null;
  }

  const apkPath = path.join(apkDirectory, release.fileName);
  try {
    const stat = statSync(apkPath);
    if (!stat.isFile() || stat.size !== release.size) return null;
  } catch {
    return null;
  }

  return { path: apkPath, release };
}

/**
 * The release a client is told about.
 *
 * The sidecar is read first, before the cache and before the shipped file: a preparation has to be visible on the
 * next request, not fifteen minutes later. Both fallbacks stay exactly as they were, so a deployment that never
 * prepares anything keeps answering what it always answered.
 */
function preparedReleaseResponse(): LatestReleaseResponse | null {
  const prepared = preparedApk();
  if (!prepared) return null;

  return {
    version: prepared.release.version,
    apkUrl: TRINDADE_APK_DOWNLOAD_URL,
    apkName: 'trindade.apk',
    apkSize: prepared.release.size,
    buildNumber: prepared.release.buildNumber,
    publishedAt: prepared.release.preparedAt,
    webUrl: FALLBACK_RELEASE.webUrl,
  };
}

export const FALLBACK_RELEASE: LatestReleaseResponse = {
  version: 'v0.8.13',
  apkUrl: TRINDADE_APK_DOWNLOAD_URL,
  apkName: 'trindade.apk',
  apkSize: null,
  buildNumber: LOCAL_APK_BUILD_NUMBER,
  publishedAt: null,
  webUrl: 'https://trindademasas.duckdns.org',
};

export const GITHUB_LATEST_RELEASE_URL =
  'https://api.github.com/repos/wilkin-barban/Trindade/releases/latest';

export const RELEASE_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutos en memoria

interface CachedRelease {
  data: LatestReleaseResponse;
  upstreamApkUrl: string;
  expiresAt: number;
}

let cachedRelease: CachedRelease | null = null;
let testFetcher: typeof fetch | null = null;

export function setReleaseFetcherForTest(fetcher: typeof fetch | null): void {
  testFetcher = fetcher;
}

export function resetReleaseCache(): void {
  cachedRelease = null;
}

interface RawGitHubAsset {
  name?: string;
  browser_download_url?: string;
  size?: number;
}

interface RawGitHubRelease {
  tag_name?: string;
  name?: string;
  published_at?: string;
  assets?: RawGitHubAsset[];
}

export async function getLatestRelease(options: { forceRefresh?: boolean } = {}): Promise<LatestReleaseResponse> {
  const prepared = preparedReleaseResponse();
  if (prepared) return prepared;

  const now = Date.now();
  if (cachedRelease && !options.forceRefresh && now < cachedRelease.expiresAt) {
    return cachedRelease.data;
  }

  // The file the project ships wins over the release feed: there is no published release to ask about, and a
  // phone that downloads an older binary because GitHub still answers v0.5.1 is the failure this avoids.
  const local = localApk();
  if (local) {
    return {
      ...FALLBACK_RELEASE,
      apkSize: local.size,
      publishedAt: local.modifiedAt,
    };
  }

  const fetcher = testFetcher ?? fetch;

  try {
    const res = await fetcher(GITHUB_LATEST_RELEASE_URL, {
      headers: {
        Accept: 'application/vnd.github.v3+json',
        'User-Agent': 'Trindade-Backend',
      },
    });

    if (!res.ok) {
      if (cachedRelease) return cachedRelease.data;
      return FALLBACK_RELEASE;
    }

    const payload = (await res.json()) as RawGitHubRelease;
    const tagName = payload.tag_name?.trim() || FALLBACK_RELEASE.version;
    const cleanTag = tagName.replace(/^v/, '');

    const apkAsset = payload.assets?.find(
      (a) => typeof a.name === 'string' && a.name.toLowerCase().endsWith('.apk'),
    );

    const upstreamApkUrl =
      apkAsset?.browser_download_url ||
      `https://github.com/wilkin-barban/Trindade/releases/download/${tagName}/trindade-${cleanTag}.apk`;

    const apkSize = typeof apkAsset?.size === 'number' ? apkAsset.size : null;
    const publishedAt = payload.published_at || null;

    const releaseData: LatestReleaseResponse = {
      version: tagName,
      apkUrl: TRINDADE_APK_DOWNLOAD_URL,
      apkName: 'trindade.apk',
      apkSize,
      buildNumber: null,
      publishedAt,
      webUrl: 'https://trindademasas.duckdns.org',
    };

    cachedRelease = {
      data: releaseData,
      upstreamApkUrl,
      expiresAt: now + RELEASE_CACHE_TTL_MS,
    };

    return releaseData;
  } catch {
    if (cachedRelease) return cachedRelease.data;
    return FALLBACK_RELEASE;
  }
}

export async function downloadApkBinary(): Promise<{ buffer: Buffer; filename: string } | null> {
  // The prepared release wins, exactly as it does for the announcement: the two routes have to agree on which file
  // the version describes, or a phone compares one build and installs another.
  const prepared = preparedApk();
  if (prepared) {
    try {
      return { buffer: readFileSync(prepared.path), filename: prepared.release.fileName };
    } catch {
      // The file was there a moment ago: fall through to the shipped binary instead of failing the download.
    }
  }

  const local = localApk();
  if (local) {
    try {
      return { buffer: readFileSync(local.path), filename: LOCAL_APK_FILENAME };
    } catch {
      // The file was there a moment ago: fall through to the release feed instead of failing the download.
    }
  }

  const release = await getLatestRelease();
  const upstreamUrl = cachedRelease?.upstreamApkUrl || FALLBACK_UPSTREAM_APK_URL;
  const fetcher = testFetcher ?? fetch;

  try {
    const res = await fetcher(upstreamUrl, {
      headers: {
        'User-Agent': 'Trindade-Backend',
      },
    });

    if (!res.ok) return null;
    const arrayBuffer = await res.arrayBuffer();
    return {
      buffer: Buffer.from(arrayBuffer),
      filename: release.apkName || 'trindade.apk',
    };
  } catch {
    return null;
  }
}

/**
 * Why a preparation did not happen.
 *
 * The code travels with the sentence because the screen that shows it is translated: the web maps each code to its
 * own phrase, and a client that does not know one still has the sentence to fall back on.
 */
export type PrepareApkFailureCode =
  // Los tres que nombran el canal interno: la preparación dejó de leer `releases/latest` y ahora lee un release de
  // tag fijo, así que un fallo tiene que decir si el canal no está, le falta un asset o desmiente a su propio APK.
  | 'APK_CHANNEL_UNREACHABLE'
  | 'APK_CHANNEL_INCOMPLETE'
  | 'APK_BUILD_DISAGREES'
  // Los de siempre, que siguen viajando al contrato y a la pantalla que los traduce.
  | 'APK_CHECKSUM_MISSING'
  | 'APK_CHECKSUM_MISMATCH'
  | 'APK_VERSION_CODE_UNREADABLE'
  | 'APK_RELEASE_NOT_NEWER'
  | 'APK_WRITE_FAILED'
  // Los del feed anterior: la preparación ya no los emite -- el canal los reemplazó por los tres primeros -- pero se
  // conservan porque un cliente que todavía los conoce tiene que poder traducirlos, y el contrato no cambia de forma.
  | 'APK_RELEASE_UNREACHABLE'
  | 'APK_ASSET_MISSING';

export type PrepareApkOutcome =
  | { ok: true; release: PreparedRelease }
  | { ok: false; code: PrepareApkFailureCode; message: string };

function prepareFailed(code: PrepareApkFailureCode, message: string): PrepareApkOutcome {
  return { ok: false, code, message };
}

/** The digest out of a `sha256sum` sidecar, which is the hash followed by the file name. */
function extractSha256(text: string): string | null {
  const match = text.match(/\b[0-9a-f]{64}\b/i);
  return match ? match[0].toLowerCase() : null;
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Removes a staging file the caller owns. Never touches a file that is being served. */
function removeQuietly(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch {
    // It was never written, or it is already gone: either way there is nothing to clean up.
  }
}

/**
 * El canal interno: el release que cada build publica bajo un tag fijo.
 *
 * El tag nunca cambia, así que no puede nombrar la versión -- la nombra `build.json`. Los tres assets tienen siempre
 * el mismo nombre, y eso es lo que permite exigirlos por nombre en vez de adivinarlos a partir del tag.
 */
export const GITHUB_INTERNAL_CHANNEL_URL =
  'https://api.github.com/repos/wilkin-barban/Trindade/releases/tags/internal';

const CHANNEL_APK_ASSET = 'trindade.apk';
const CHANNEL_CHECKSUM_ASSET = 'trindade.apk.sha256';
const CHANNEL_BUILD_ASSET = 'build.json';

/**
 * Lo que `build.json` anuncia del APK con el que viaja.
 *
 * Es entrada del canal, y se parsea con la misma desconfianza que antes recibía el tag: los campos de más se ignoran
 * porque el build puede agregarlos, y un campo que falta o está mal deja el canal incompleto en vez de anunciar un
 * release con `undefined` adentro. `size` se acepta pero no se usa: el tamaño que se anuncia y se guarda se mide
 * sobre los bytes que llegaron, nunca sobre una afirmación acerca de ellos.
 */
const ChannelBuildSchema = z.object({
  version: z.string().min(1),
  buildNumber: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
  size: z.number().int().nonnegative().optional(),
});

type ChannelBuild = z.infer<typeof ChannelBuildSchema>;

/** Un `build.json` que no describe un release deja el canal incompleto, igual que un asset que no está. */
function incompleteChannelBuild(): PrepareApkOutcome {
  return prepareFailed(
    'APK_CHANNEL_INCOMPLETE',
    `The channel's ${CHANNEL_BUILD_ASSET} does not announce a version, a build and a hash, so nothing was replaced. Fix the file the build publishes and try again.`,
  );
}

/** Un asset del canal, o el rechazo que este endpoint contesta cuando no llega. */
type ChannelAsset = { ok: true; body: Buffer } | { ok: false; outcome: PrepareApkOutcome };

/**
 * Baja un asset del canal.
 *
 * Una respuesta que no es 2xx y una conexión rota son el mismo hecho para el operario -- el canal no entregó lo que
 * anuncia -- así que las dos vuelven como `APK_CHANNEL_UNREACHABLE` con el asset nombrado en la frase.
 */
async function downloadChannelAsset(
  fetcher: typeof fetch,
  url: string,
  name: string,
): Promise<ChannelAsset> {
  try {
    const response = await fetcher(url, { headers: { 'User-Agent': 'Trindade-Backend' } });
    if (!response.ok) {
      return {
        ok: false,
        outcome: prepareFailed(
          'APK_CHANNEL_UNREACHABLE',
          `The channel asset ${name} answered ${response.status}, so nothing was replaced. Try again when the server can reach GitHub.`,
        ),
      };
    }
    return { ok: true, body: Buffer.from(await response.arrayBuffer()) };
  } catch (err) {
    return {
      ok: false,
      outcome: prepareFailed(
        'APK_CHANNEL_UNREACHABLE',
        `The channel asset ${name} could not be downloaded (${describe(err)}), so nothing was replaced. Try again when the server can reach GitHub.`,
      ),
    };
  }
}

/**
 * Brings the internal channel's release into the directory this server serves from.
 *
 * The channel is a release under a fixed tag that every build replaces, so the tag cannot name the version: what the
 * release carries is the identity. Three assets, always under the same names -- `trindade.apk`, its
 * `trindade.apk.sha256` sidecar and `build.json` -- are required, and `build.json` is what announces the version and
 * the build the binary carries.
 *
 * The order is the guarantee. Nothing touches the disk until the release has been read, the three assets are present,
 * `build.json` describes a version this server can store, and the bytes have passed both digests and the build number.
 * Then they land in a `.part` file and the rename is what makes them the served release, so every failure path leaves
 * the binary and the sidecar that describe the current release exactly as they were.
 *
 * Two hashes are verified and not one: the `.sha256` asset and the `sha256` inside `build.json` both have to describe
 * the file that arrived. And `versionCode` is read from the downloaded binary, then compared with the `buildNumber`
 * that `build.json` announces: the file is what a phone installs and compares, so announcing a build the APK does not
 * carry would leave every phone waiting for an update that does not exist.
 */
export async function prepareApk(): Promise<PrepareApkOutcome> {
  const fetcher = testFetcher ?? fetch;

  let payload: RawGitHubRelease;
  try {
    const response = await fetcher(GITHUB_INTERNAL_CHANNEL_URL, {
      headers: { Accept: 'application/vnd.github.v3+json', 'User-Agent': 'Trindade-Backend' },
    });
    if (!response.ok) {
      return prepareFailed(
        'APK_CHANNEL_UNREACHABLE',
        `The internal channel answered ${response.status}, so nothing was replaced. Publish the channel release and try again when the server can reach GitHub.`,
      );
    }
    payload = (await response.json()) as RawGitHubRelease;
  } catch (err) {
    return prepareFailed(
      'APK_CHANNEL_UNREACHABLE',
      `The internal channel could not be read (${describe(err)}), so nothing was replaced. Check the network and try again.`,
    );
  }

  const assets = payload.assets ?? [];
  const assetUrl = (name: string): string | null => {
    const asset = assets.find((candidate) => candidate.name === name);
    return asset?.browser_download_url ?? null;
  };

  const apkUrl = assetUrl(CHANNEL_APK_ASSET);
  const checksumUrl = assetUrl(CHANNEL_CHECKSUM_ASSET);
  const buildUrl = assetUrl(CHANNEL_BUILD_ASSET);
  if (!apkUrl || !checksumUrl || !buildUrl) {
    const missing = [
      apkUrl ? null : CHANNEL_APK_ASSET,
      checksumUrl ? null : CHANNEL_CHECKSUM_ASSET,
      buildUrl ? null : CHANNEL_BUILD_ASSET,
    ].filter((name): name is string => name !== null);

    return prepareFailed(
      'APK_CHANNEL_INCOMPLETE',
      `The internal channel does not publish ${missing.join(', ')}, so nothing was replaced. Run the build that uploads the three assets and try again.`,
    );
  }

  // `build.json` primero, y los dos assets chicos antes del de 11 MB: el archivo decide si vale la pena empezar la
  // descarga y si la versión que anuncia puede nombrar un archivo en este servidor.
  const buildAsset = await downloadChannelAsset(fetcher, buildUrl, CHANNEL_BUILD_ASSET);
  if (!buildAsset.ok) return buildAsset.outcome;

  let build: ChannelBuild;
  try {
    const parsed = ChannelBuildSchema.safeParse(JSON.parse(buildAsset.body.toString('utf8')));
    if (!parsed.success) return incompleteChannelBuild();
    build = parsed.data;
  } catch {
    // No es JSON: para el operario es el mismo hecho, el canal no describe un release.
    return incompleteChannelBuild();
  }

  const version = build.version.trim();
  const fileName = `trindade-${version.replace(/^v/i, '')}.apk`;

  // La versión sale de `build.json` y termina unida a una ruta junto a los binarios servidos. Una que no pueda nombrar
  // un archivo ahí -- una barra, una barra invertida, un `..` -- se rechaza antes de bajar el APK, y no se normaliza en
  // algo que casualmente sea seguro.
  if (!version.replace(/^v/i, '') || !/^[^/\\]+\.apk$/i.test(fileName)) {
    return prepareFailed(
      'APK_CHANNEL_INCOMPLETE',
      `The channel's ${CHANNEL_BUILD_ASSET} announces ${JSON.stringify(build.version)}, which does not name a version this server can store, so nothing was replaced. Fix the file the build publishes and try again.`,
    );
  }

  const checksumAsset = await downloadChannelAsset(fetcher, checksumUrl, CHANNEL_CHECKSUM_ASSET);
  if (!checksumAsset.ok) return checksumAsset.outcome;

  const apkAsset = await downloadChannelAsset(fetcher, apkUrl, CHANNEL_APK_ASSET);
  if (!apkAsset.ok) return apkAsset.outcome;

  const bytes = apkAsset.body;

  const publishedDigest = extractSha256(checksumAsset.body.toString('utf8'));
  if (!publishedDigest) {
    return prepareFailed(
      'APK_CHECKSUM_MISSING',
      `The asset ${CHANNEL_CHECKSUM_ASSET} carries no SHA-256 digest, so nothing was replaced. Publish it in the sha256sum format.`,
    );
  }

  const actual = createHash('sha256').update(bytes).digest('hex');

  // Dos verificaciones y no una: el asset `.sha256` y el `sha256` de `build.json` tienen que describir el archivo que
  // llegó. Cualquiera de las dos que no coincida -- y por eso también las dos entre sí -- es un archivo que el canal no
  // anuncia, y nada se reemplaza.
  const disagreeingHashes = [
    actual === publishedDigest ? null : CHANNEL_CHECKSUM_ASSET,
    actual === build.sha256.toLowerCase() ? null : CHANNEL_BUILD_ASSET,
  ].filter((name): name is string => name !== null);
  if (disagreeingHashes.length > 0) {
    return prepareFailed(
      'APK_CHECKSUM_MISMATCH',
      `The downloaded ${CHANNEL_APK_ASSET} does not match the hash ${disagreeingHashes.join(' and ')} publishes (got ${actual}), so nothing was replaced. The previous release is still the one served.`,
    );
  }

  const apkBuildNumber = readApkVersionCode(bytes);
  if (apkBuildNumber === null) {
    return prepareFailed(
      'APK_VERSION_CODE_UNREADABLE',
      `The downloaded ${CHANNEL_APK_ASSET} does not carry a readable versionCode, so nothing was replaced. Rebuild the APK and publish it again.`,
    );
  }

  // El archivo manda sobre lo que se anuncia. `build.json` es una promesa del CI y el `versionCode` es lo que el
  // teléfono compara: un release que anuncia el 8023 y trae el 8022 deja a todos esperando una actualización que no
  // existe.
  if (apkBuildNumber !== build.buildNumber) {
    return prepareFailed(
      'APK_BUILD_DISAGREES',
      `The channel's ${CHANNEL_BUILD_ASSET} announces build ${build.buildNumber}, and the ${CHANNEL_APK_ASSET} it carries is build ${apkBuildNumber}, so nothing was replaced. Publish the APK that ${CHANNEL_BUILD_ASSET} describes.`,
    );
  }

  // Preparar reemplaza lo servido, así que un build **menor** lo degradaría: los teléfonos que ya tienen el nuevo
  // dejarían de actualizarse y una instalación nueva bajaría un binario viejo. Pasó de verdad con v0.8.13, cuyo asset
  // publicado resultó ser el 8018 original mientras producción servía el 8021. Un build igual se permite: es el mismo
  // binario y prepararlo otra vez no cambia nada.
  const served = preparedApk();
  const servedBuild = served?.release.buildNumber ?? LOCAL_APK_BUILD_NUMBER;
  if (apkBuildNumber < servedBuild) {
    return prepareFailed(
      'APK_RELEASE_NOT_NEWER',
      `The internal channel carries build ${apkBuildNumber}, and build ${servedBuild} is already served, so nothing was replaced. Publish a newer build before preparing again.`,
    );
  }

  const prepared: PreparedRelease = {
    version,
    buildNumber: apkBuildNumber,
    fileName,
    sha256: actual,
    size: bytes.length,
    preparedAt: new Date().toISOString(),
  };

  const targetPath = path.join(apkDirectory, fileName);
  const partPath = `${targetPath}.part`;
  const sidecarPath = path.join(apkDirectory, PREPARED_RELEASE_FILENAME);
  const sidecarPartPath = `${sidecarPath}.part`;

  try {
    mkdirSync(apkDirectory, { recursive: true });
    // Both files are completed under a staging name before either becomes visible: the rename is the commit point,
    // and renaming the binary first keeps the sidecar pointing at a file that exists while it is being updated.
    writeFileSync(partPath, bytes);
    writeFileSync(sidecarPartPath, `${JSON.stringify(prepared, null, 2)}\n`);
    renameSync(partPath, targetPath);
    renameSync(sidecarPartPath, sidecarPath);
  } catch (err) {
    removeQuietly(partPath);
    removeQuietly(sidecarPartPath);
    return prepareFailed(
      'APK_WRITE_FAILED',
      `The ${fileName} could not be written to the APK directory (${describe(err)}), so nothing was replaced. Check the permissions of that directory.`,
    );
  }

  // Whatever the feed had announced is no longer what is served.
  cachedRelease = null;

  return { ok: true, release: prepared };
}
