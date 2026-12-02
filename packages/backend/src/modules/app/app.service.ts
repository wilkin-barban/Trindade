import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
  | 'APK_RELEASE_UNREACHABLE'
  | 'APK_ASSET_MISSING'
  | 'APK_CHECKSUM_MISSING'
  | 'APK_CHECKSUM_MISMATCH'
  | 'APK_VERSION_CODE_UNREADABLE'
  | 'APK_RELEASE_NOT_NEWER'
  | 'APK_WRITE_FAILED';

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
 * Brings the latest GitHub release into the directory this server serves from.
 *
 * The order is the guarantee. The release feed is read, both assets are required -- without the published checksum
 * there is nothing to verify the download against -- and only then does anything touch the disk. The bytes land in
 * a `.part` file, the digest and the `versionCode` are checked on what actually arrived, and the rename is what
 * makes them the served release. Every failure path returns before that rename, so the binary and the sidecar that
 * describe the current release stay exactly as they were.
 *
 * `versionCode` is read from the downloaded binary rather than from the tag or a constant in this file: two builds
 * can share a public version, and the app decides whether to update by comparing this number.
 */
export async function prepareApk(): Promise<PrepareApkOutcome> {
  const fetcher = testFetcher ?? fetch;
  const feedHeaders = { Accept: 'application/vnd.github.v3+json', 'User-Agent': 'Trindade-Backend' };
  const assetHeaders = { 'User-Agent': 'Trindade-Backend' };

  let payload: RawGitHubRelease;
  try {
    const response = await fetcher(GITHUB_LATEST_RELEASE_URL, { headers: feedHeaders });
    if (!response.ok) {
      return prepareFailed(
        'APK_RELEASE_UNREACHABLE',
        `GitHub answered ${response.status} when asked for the latest release, so nothing was replaced. Try again when the server can reach GitHub.`,
      );
    }
    payload = (await response.json()) as RawGitHubRelease;
  } catch (err) {
    return prepareFailed(
      'APK_RELEASE_UNREACHABLE',
      `The latest release could not be read (${describe(err)}), so nothing was replaced. Check the network and try again.`,
    );
  }

  const tagName = payload.tag_name?.trim();
  if (!tagName) {
    return prepareFailed(
      'APK_RELEASE_UNREACHABLE',
      'The latest release does not name a version, so nothing was replaced. Publish the release with its tag and try again.',
    );
  }

  const version = tagName.replace(/^v/i, '');
  const fileName = `trindade-${version}.apk`;

  // The tag is upstream input, and it ends up joined into a path next to the served binaries. A version that cannot
  // name a file there -- a slash, a backslash, a traversal -- is refused before anything is downloaded, and not
  // normalised into something that happens to be safe.
  if (!/^[^/\\]+\.apk$/i.test(fileName)) {
    return prepareFailed(
      'APK_ASSET_MISSING',
      `Release ${tagName} does not name a version this server can store, so nothing was replaced. Fix the release tag and try again.`,
    );
  }

  const assets = payload.assets ?? [];

  const apkAsset =
    assets.find((asset) => asset.name === fileName) ??
    assets.find((asset) => typeof asset.name === 'string' && asset.name.toLowerCase().endsWith('.apk'));
  if (!apkAsset?.name || !apkAsset.browser_download_url) {
    return prepareFailed(
      'APK_ASSET_MISSING',
      `Release ${tagName} publishes no ${fileName} asset, so nothing was replaced. Attach the signed APK to the release and try again.`,
    );
  }

  // The sidecar is the asset next to the APK. Both spellings are accepted because the release publishes the one the
  // APK itself carries; the other is what the repository writes next to the shipped file.
  const checksumAsset =
    assets.find((asset) => asset.name === `${apkAsset.name}.sha256`) ??
    assets.find((asset) => asset.name === `${fileName}.sha256`);
  if (!checksumAsset?.browser_download_url) {
    return prepareFailed(
      'APK_ASSET_MISSING',
      `Release ${tagName} publishes no ${apkAsset.name}.sha256 asset, and without a checksum the download cannot be verified, so nothing was replaced.`,
    );
  }

  let bytes: Buffer;
  try {
    const response = await fetcher(apkAsset.browser_download_url, { headers: assetHeaders });
    if (!response.ok) {
      return prepareFailed(
        'APK_ASSET_MISSING',
        `The asset ${apkAsset.name} answered ${response.status}, so nothing was replaced. Check that the release asset is still published.`,
      );
    }
    bytes = Buffer.from(await response.arrayBuffer());
  } catch (err) {
    return prepareFailed(
      'APK_RELEASE_UNREACHABLE',
      `The asset ${apkAsset.name} could not be downloaded (${describe(err)}), so nothing was replaced. Try again when the server can reach GitHub.`,
    );
  }

  let checksumText: string;
  try {
    const response = await fetcher(checksumAsset.browser_download_url, { headers: assetHeaders });
    if (!response.ok) {
      return prepareFailed(
        'APK_ASSET_MISSING',
        `The asset ${checksumAsset.name} answered ${response.status}, so nothing was replaced. Check that the release asset is still published.`,
      );
    }
    checksumText = await response.text();
  } catch (err) {
    return prepareFailed(
      'APK_RELEASE_UNREACHABLE',
      `The asset ${checksumAsset.name} could not be downloaded (${describe(err)}), so nothing was replaced. Try again when the server can reach GitHub.`,
    );
  }

  const expected = extractSha256(checksumText);
  if (!expected) {
    return prepareFailed(
      'APK_CHECKSUM_MISSING',
      `The asset ${checksumAsset.name} carries no SHA-256 digest, so nothing was replaced. Publish it in the sha256sum format.`,
    );
  }

  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== expected) {
    return prepareFailed(
      'APK_CHECKSUM_MISMATCH',
      `The downloaded ${apkAsset.name} does not match the published checksum (expected ${expected}, got ${actual}), so nothing was replaced. The previous release is still the one served.`,
    );
  }

  const buildNumber = readApkVersionCode(bytes);
  if (buildNumber === null) {
    return prepareFailed(
      'APK_VERSION_CODE_UNREADABLE',
      `The downloaded ${apkAsset.name} does not carry a readable versionCode, so nothing was replaced. Rebuild the APK and publish it again.`,
    );
  }

  // Preparar reemplaza lo servido, así que un build **menor** lo degradaría: los teléfonos que ya tienen el nuevo
  // dejarían de actualizarse y una instalación nueva bajaría un binario viejo. Pasó de verdad con el release v0.8.13,
  // cuyo asset de GitHub es el 8018 original mientras producción servía el 8021. Un build igual se permite: es el
  // mismo binario y prepararlo otra vez no cambia nada.
  const served = preparedApk();
  const servedBuild = served?.release.buildNumber ?? LOCAL_APK_BUILD_NUMBER;
  if (buildNumber < servedBuild) {
    return prepareFailed(
      'APK_RELEASE_NOT_NEWER',
      `The latest release carries build ${buildNumber}, and build ${servedBuild} is already served, so nothing was replaced. Publish a newer build before preparing again.`,
    );
  }

  const prepared: PreparedRelease = {
    version: tagName,
    buildNumber,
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
