import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { readApkVersionCode } from './app.apk-version.js';
import { resolvePublicAppOrigin, trindadeApkDownloadUrl } from './app.urls.js';
import {
  PreparedReleaseSchema,
  type LatestReleaseResponse,
  type PreparedRelease,
} from './app.schema.js';

export const FALLBACK_UPSTREAM_APK_URL =
  'https://github.com/wilkin-barban/Trindade/releases/download/v0.8.12/trindade-0.8.12.apk';

/**
 * The signed APK this project ships.
 *
 * Releases are not published to GitHub while the plant is still testing them, so the file lives next to the
 * backend and is served from disk. Resolving it from this module and not from `process.cwd()` keeps the same
 * path in `tsx` (src/modules/app) and in the image (dist/modules/app), three levels below `packages/backend`.
 */
export const LOCAL_APK_FILENAME = 'trindade-0.8.14.apk';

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
export const LOCAL_APK_BUILD_NUMBER = 8029;

const LOCAL_APK_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'apk',
  LOCAL_APK_FILENAME,
);

/**
 * La carpeta que la imagen empaqueta: el binario que viaja con ella vive acá, y de acá sale el valor por defecto de
 * la carpeta de lo preparado.
 *
 * Se resuelve desde este módulo por la misma razón que el binario empaquetado: `tsx` sirve desde `src/modules/app` y
 * la imagen desde `dist/modules/app`, los dos tres niveles debajo de `packages/backend`, así que `process.cwd()` no la
 * puede desmentir.
 */
const APK_DIRECTORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'apk');

/** The sidecar the previous preparation wrote, still read as the lower-precedence announcement. */
export const PREPARED_RELEASE_FILENAME = 'prepared-release.json';

/**
 * El nombre del anuncio de un build: `prepared-<buildNumber>.json`.
 *
 * Un archivo por build, y no uno solo que cada preparación pisa: es la forma que tiene el lector de no depender del
 * último que escribió, porque el anuncio de un build menor no puede ocupar el nombre del mayor.
 */
export function preparedMarkerFileName(buildNumber: number): string {
  return `prepared-${buildNumber}.json`;
}

/**
 * Un anuncio por build, y sólo uno.
 *
 * La forma del nombre es la que separa un marcador del sidecar heredado, que también empieza con `prepared-`: sin los
 * dígitos entre el prefijo y la extensión no es el anuncio de ningún build, y se lee por la otra fuente.
 */
const PREPARED_MARKER_PATTERN = /^prepared-(\d+)\.json$/;

/**
 * El cerrojo que serializa las preparaciones en el directorio servido.
 *
 * Nombre fijo y oculto en el mismo directorio donde se escribe, porque lo que hay que ordenar es el directorio: dos
 * preparaciones del mismo binario -- dos pestañas, dos procesos, dos administradores -- hacían trabajo doble y se
 * pisaban el anuncio. El cerrojo las ordena antes de escribir, así que la segunda contesta `APK_PREPARE_BUSY` y no toca
 * nada.
 *
 * No es de lo que depende la corrección. Un cerrojo se puede vencer -- una preparación que tarda más de dos minutos se
 * toma por abandonada --, y el intercalado que importaba no lo arregla el cerrojo sino la regla de publicación: un
 * binario publicado no se borra en ningún camino de error, así que ningún proceso puede retirar el archivo que otro
 * está anunciando. El cerrojo sólo evita el trabajo doble y contesta BUSY.
 */
export const PREPARE_LOCK_FILENAME = '.trindade-apk.prepare.lock';

let preparedDirectoryOverride: string | null = null;

/**
 * La variable que decide dónde viven los anuncios y los APK preparados.
 *
 * Van a una carpeta propia y no al lado del binario empaquetado porque el de la imagen se rehace en cada despliegue:
 * lo preparado se perdería con él. En producción la carpeta es un volumen -- compose la monta y apunta esta variable
 * ahí --, y sin la variable el valor por defecto sirve para una instalación local.
 */
const PREPARED_APK_DIR_ENV = 'PREPARED_APK_DIR';

function configuredPreparedDirectory(): string {
  const configured = process.env[PREPARED_APK_DIR_ENV]?.trim();
  return configured ? path.resolve(configured) : path.join(APK_DIRECTORY, 'prepared');
}

let localApkPath: string | null = LOCAL_APK_PATH;

/** A test points the preparation at a directory of its own; `null` restores `PREPARED_APK_DIR` and its default. */
export function setApkDirectoryForTest(next: string | null): void {
  preparedDirectoryOverride = next;
}

/**
 * La carpeta de lo preparado: `PREPARED_APK_DIR`, o `<carpeta del empaquetado>/prepared` cuando no está definida.
 *
 * No es la carpeta del binario empaquetado a propósito. La de la imagen se rehace en cada despliegue, y lo preparado
 * tiene que sobrevivirle: con un volumen, un anuncio de 8022 sigue ahí cuando la imagen sube un 8023, y por eso
 * `servedApk` compara los números en vez de preferir la fuente.
 */
function preparedDirectory(): string {
  return preparedDirectoryOverride ?? configuredPreparedDirectory();
}

/** A test decides whether a local APK is in play; the default is the file the project ships. */
export function setLocalApkPathForTest(next: string | null): void {
  localApkPath = next;
}

/**
 * The rename the commit is made of.
 *
 * It is a seam for one reason: the guarantee is that a failure at the *announcement* rename leaves the previous
 * release served -- the binary that was published stays on disk, unannounced, and the announcement keeps naming the
 * file it already named --, and that failure cannot be produced with permissions because the two files share a
 * directory. A test replaces this to fail exactly there; production always renames.
 */
let renameFile: (from: string, to: string) => void = renameSync;

export function setRenameFileForTest(next: ((from: string, to: string) => void) | null): void {
  renameFile = next ?? renameSync;
}

/**
 * The removal the cleanup is made of.
 *
 * It is a seam for the same reason as the rename: the sentence that names a leftover file only exists for the case where
 * the cleanup cannot remove it, and that failure cannot be produced with permissions -- the directory has to stay
 * writable for the writes that come before it. A test replaces this to fail exactly at the cleanup; production always
 * unlinks.
 *
 * La retención de lo preparado borra por acá también. Un `unlink` que falla es justamente lo que prueba que un fallo de
 * la poda no cambia la respuesta de la preparación: el binario y su anuncio ya están publicados cuando la poda empieza.
 *
 * The cleanup only ever removes names this attempt created: the two staging files and its own lock. A published binary
 * is never on that list, because publishing is irreversible here -- another preparation may already be announcing the
 * very file this attempt would remove.
 */
let unlinkFile: (filePath: string) => void = unlinkSync;

export function setUnlinkFileForTest(next: ((filePath: string) => void) | null): void {
  unlinkFile = next ?? unlinkSync;
}

/**
 * El link con el que el binario se publica, sin reemplazar lo que ya está.
 *
 * Es un seam por la misma razón que el rename: un caso tiene que observar el instante exacto en que el destino
 * aparece -- y comprobar que el archivo que ya estaba servido sigue intacto justo ahí --, y eso no se puede producir
 * desde afuera. Producción siempre linkea.
 */
let linkFile: (existingPath: string, newPath: string) => void = linkSync;

export function setLinkFileForTest(next: ((existingPath: string, newPath: string) => void) | null): void {
  linkFile = next ?? linkSync;
}

/**
 * El sufijo único del nombre de staging.
 *
 * Es un seam por la misma razón que los anteriores: la garantía es que un temporal ajeno con el nombre que este intento
 * elegiría no se pisa ni se borra, y un nombre aleatorio de verdad no colisiona nunca. Un caso fija el sufijo para
 * forzar la colisión; producción siempre usa el pid y ocho bytes al azar.
 */
function defaultStagingSuffix(): string {
  return `${process.pid}-${randomBytes(8).toString('hex')}`;
}

let stagingSuffix: () => string = defaultStagingSuffix;

export function setStagingSuffixForTest(next: (() => string) | null): void {
  stagingSuffix = next ?? defaultStagingSuffix;
}

/** The APK on disk, with the size the page reports, or nothing when it is not there yet. */
function localApk(): { path: string; size: number; modifiedAt: string; modifiedMs: number } | null {
  if (!localApkPath) return null;
  try {
    const stat = statSync(localApkPath);
    if (!stat.isFile() || stat.size === 0) return null;
    return {
      path: localApkPath,
      size: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      modifiedMs: stat.mtimeMs,
    };
  } catch {
    return null;
  }
}

interface ServedApk {
  path: string;
  release: PreparedRelease;
  /**
   * Los bytes que ya se verificaron contra su hash, o `null` cuando es el binario empaquetado.
   *
   * Un anuncio se cree contra sus bytes -- tamaño y SHA-256 --, así que la descarga entrega ese mismo buffer y no
   * vuelve a leer el archivo. El empaquetado no necesita esa verificación: su hash se calcula para describirlo y sus
   * bytes se leen al descargar.
   */
  bytes: Buffer | null;
}

/**
 * The release a preparation stored that the server announces, or `null` when there is none.
 *
 * El anuncio dejó de ser un archivo único. Cada preparación escribe `prepared-<buildNumber>.json`, así que el
 * directorio puede tener varios y **gana el build más alto**, no el que se escribió último. Eso es lo que cierra la
 * carrera entre leer el anuncio y escribirlo: un anuncio tardío de un build menor no puede tapar al mayor, porque no
 * comparten nombre.
 *
 * La precedencia es por fuente y después por número dentro de la fuente:
 *
 * 1. los marcadores `prepared-<build>.json`, del build más alto al más bajo, y gana el primero que valide;
 * 2. el `prepared-release.json` heredado, que una instalación anterior todavía puede tener y que las preparaciones
 *    nuevas ya no escriben.
 *
 * El binario empaquetado no es una tercera fuente de este lector: entra como un candidato más en `servedApk`, que
 * compara su número con el del anuncio ganador.
 *
 * Un anuncio sólo se cree mientras el archivo que describe sea el que está en disco: uno que no parsea, nombra un
 * archivo que no está, discrepa en el tamaño, o describe bytes cuyo SHA-256 no es el que declara, se ignora y se pasa
 * al siguiente. Anunciar algo que la descarga no puede entregar dejaría a cada teléfono esperando una actualización
 * que no existe.
 *
 * El hash se comprueba y no sólo el tamaño porque el tamaño no es una identidad: otro archivo de la misma longitud se
 * anunciaría con el build del que reemplazó. Se calcula sobre los bytes que se leen, así que la ruta de descarga
 * entrega el mismo buffer que se verificó en vez de leer el archivo otra vez.
 *
 * El nombre del marcador y el `buildNumber` que lleva adentro tienen que decir lo mismo: el archivo se llama por el
 * build que anuncia, y uno que se contradice no es un anuncio que este servidor pueda ordenar. Se exige al leer, no
 * se corrige.
 */
function preparedApk(): ServedApk | null {
  const directory = preparedDirectory();
  // Una sola regla para todas las fuentes: gana el build **más alto** que valide, venga de un marcador o del
  // heredado. Antes el heredado perdía por su origen y no por su número, así que un heredado con un build mayor
  // quedaba tapado por un marcador menor.
  //
  // Sólo se validan los bytes del candidato que gana: hashear once megabytes en cada consulta -- y este endpoint lo
  // consulta cada teléfono al abrir -- no puede ser el precio de ordenar una lista. El heredado no lleva el build en
  // el nombre, así que se lee su metadata para conocer el número que propone, y sus bytes se validan recién si gana.
  const legacyPath = path.join(directory, PREPARED_RELEASE_FILENAME);
  const legacyBuild = readAnnouncedBuild(legacyPath);
  const candidates: Array<{ path: string; buildNumber: number | null }> = preparedMarkers(directory).map((marker) => ({
    path: marker.path,
    buildNumber: marker.buildNumber,
  }));
  if (legacyBuild !== null) candidates.push({ path: legacyPath, buildNumber: legacyBuild });

  candidates.sort((left, right) => (right.buildNumber ?? -1) - (left.buildNumber ?? -1));

  for (const candidate of candidates) {
    const prepared = readPreparedAnnouncement(candidate.path, candidate.buildNumber, directory);
    if (prepared) return prepared;
  }

  return null;
}

/**
 * El hash del binario empaquetado, cacheado por archivo.
 *
 * Se calcula una vez por archivo y no en cada consulta: `latest-release` lo pregunta cada teléfono al abrir, y hashear
 * once megabytes para responder una versión sería pagar el precio de la verificación en el camino más caliente. La
 * caché se invalida con la ruta, el tamaño y la fecha: un archivo que cambió deja de ser el mismo binario y se vuelve
 * a hashear. El que trae la imagen no cambia, así que en la práctica se hashea una vez por proceso.
 */
let packagedDigest: { path: string; size: number; modifiedMs: number; sha256: string } | null = null;

/**
 * El binario empaquetado en la imagen, descrito con la forma que la descarga y el anuncio ya conocen.
 *
 * Compite como un candidato más: su build es `LOCAL_APK_BUILD_NUMBER` y su hash se calcula del archivo. Así una
 * imagen que sube un 8023 no queda tapada por un anuncio de 8022 que sobrevivió en el volumen persistente.
 */
function packagedApk(): ServedApk | null {
  const local = localApk();
  if (!local) return null;

  const cached = packagedDigest;
  let sha256: string;
  if (cached && cached.path === local.path && cached.size === local.size && cached.modifiedMs === local.modifiedMs) {
    sha256 = cached.sha256;
  } else {
    try {
      sha256 = createHash('sha256').update(readFileSync(local.path)).digest('hex');
    } catch {
      // El archivo estaba hace un instante y ya no se puede leer: como si no estuviera.
      return null;
    }
    packagedDigest = { path: local.path, size: local.size, modifiedMs: local.modifiedMs, sha256 };
  }

  return {
    // Los bytes se leen al descargar: son los mismos que el hash acaba de describir, y no se guardan en memoria.
    path: local.path,
    bytes: null,
    release: {
      version: FALLBACK_RELEASE_VERSION,
      buildNumber: LOCAL_APK_BUILD_NUMBER,
      fileName: LOCAL_APK_FILENAME,
      sha256,
      size: local.size,
      preparedAt: local.modifiedAt,
    },
  };
}

/**
 * El binario que el servidor sirve: el build más alto entre lo preparado y lo empaquetado.
 *
 * Es la regla que el volumen persistente hizo necesaria. Sin ella, un anuncio de 8022 que sobrevive al despliegue que
 * sube un 8023 en la imagen seguiría siendo el que se sirve, y cada teléfono seguiría bajando el viejo para siempre.
 * Con ella, el que manda es el número -- y lo preparado y lo empaquetado son dos fuentes del mismo número, no dos
 * precedencias.
 *
 * En un empate gana lo preparado: es la preparación explícita del operario, y su anuncio es el que lleva la versión
 * que él eligió. Además, el empate es el caso normal de volver a preparar el mismo build que trae la imagen.
 */
function servedApk(): ServedApk | null {
  const prepared = preparedApk();
  const packaged = packagedApk();

  if (!prepared) return packaged;
  if (!packaged) return prepared;

  return packaged.release.buildNumber > prepared.release.buildNumber ? packaged : prepared;
}

/**
 * El build que anuncia un archivo de anuncio, sin validar sus bytes.
 *
 * Es la lectura barata que permite ordenar candidatos sin hashear el APK de cada uno. Un anuncio ilegible no
 * propone número y queda fuera de la lista.
 */
function readAnnouncedBuild(announcementPath: string): number | null {
  return readAnnouncement(announcementPath)?.buildNumber ?? null;
}

/** El anuncio que un archivo de anuncio lleva adentro, o `null` cuando no es un anuncio que este servidor pueda leer. */
function readAnnouncement(announcementPath: string): PreparedRelease | null {
  try {
    return PreparedReleaseSchema.parse(JSON.parse(readFileSync(announcementPath, 'utf8')));
  } catch {
    return null;
  }
}

/**
 * Los marcadores del directorio, del build más alto al más bajo.
 *
 * Se leen los nombres y no el contenido para ordenar: el nombre ya lleva el build, y leer un archivo para decidir en qué
 * orden leerlo sería dos veces el mismo trabajo. El contenido sigue decidiendo si el anuncio vale -- lo hace
 * `readPreparedAnnouncement` --, y un nombre que no se corresponde con su contenido no se acepta.
 */
function preparedMarkers(directory: string): Array<{ path: string; buildNumber: number }> {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    // Sin directorio no hay anuncio: el camino de siempre -- el binario empaquetado, el feed o las constantes -- sigue.
    return [];
  }

  return names
    .map((name) => {
      const match = PREPARED_MARKER_PATTERN.exec(name);
      if (!match) return null;
      const buildNumber = Number(match[1]);
      if (!Number.isSafeInteger(buildNumber) || buildNumber <= 0) return null;
      return { path: path.join(directory, name), buildNumber };
    })
    .filter((marker): marker is { path: string; buildNumber: number } => marker !== null)
    .sort((a, b) => b.buildNumber - a.buildNumber);
}

/**
 * Un anuncio concreto, o `null` cuando el archivo que describe no es el que está en disco.
 *
 * `expectedBuild` es el build que el **nombre** del marcador anuncia: un marcador que dice llamarse 8022 y adentro
 * declara 8021 no se acepta, porque entonces el orden del directorio y lo que se sirve serían dos verdades distintas.
 * El sidecar heredado no tiene build en el nombre, así que pasa `null`.
 */
function readPreparedAnnouncement(
  announcementPath: string,
  expectedBuild: number | null,
  directory: string,
): ServedApk | null {
  const release = readAnnouncement(announcementPath);
  if (!release) return null;

  if (expectedBuild !== null && release.buildNumber !== expectedBuild) return null;

  const apkPath = path.join(directory, release.fileName);
  let bytes: Buffer;
  try {
    const stat = statSync(apkPath);
    if (!stat.isFile() || stat.size !== release.size) return null;
    bytes = readFileSync(apkPath);
  } catch {
    return null;
  }

  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== release.sha256.toLowerCase()) return null;

  return { path: apkPath, release, bytes };
}

/**
 * Cuántos builds preparados se conservan, además del anunciado.
 *
 * Cinco es la ventana con la que el operario puede volver atrás sin tocar el volumen. Se puede mover con
 * `PREPARED_KEEP`; la poda sólo mira este número y la edad.
 */
const PREPARED_KEEP_ENV = 'PREPARED_KEEP';
const DEFAULT_PREPARED_KEEP = 5;

/**
 * Los días que sobrevive un build preparado que ya no está entre los conservados.
 *
 * La edad se mide por el `mtime` del marcador y no por el `preparedAt` que lleva adentro: lo que importa es cuándo
 * llegó al disco que se está podando. Un volumen restaurado conserva fechas de escritura, no la fecha que un archivo
 * dice de sí mismo.
 */
const PREPARED_MAX_AGE_DAYS_ENV = 'PREPARED_MAX_AGE_DAYS';
const DEFAULT_PREPARED_MAX_AGE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * El sufijo con el que la versión anterior del código nombraba sus temporales: `<destino>.part`.
 *
 * Era un nombre fijo -- el del archivo que el temporal iba a reemplazar -- y hoy cada intento escribe el suyo,
 * `.<destino>.part-<pid>-<aleatorio>`, para no pisar el de otra corrida. Los del nombre viejo no los usa nadie: el
 * código que los escribía ya no corre en la imagen. Pero tampoco se borran por el hecho de existir: un despliegue no
 * es atómico y una corrida anterior puede estar escribiendo todavía, así que se miden con la misma edad que el resto
 * de la poda. Un día de sobra para que eso deje de ser posible.
 */
const LEGACY_STAGING_SUFFIX = '.part';

/**
 * El informe de una poda: los nombres que se fueron y los que se quedaron.
 *
 * Nombres y no rutas: la poda sólo actúa dentro de la carpeta de lo preparado, y el informe se lee sin repetir el
 * volumen en cada línea. Lo que se borra se escribe además en el log, una línea por nombre: nada se borra en silencio.
 */
export interface PreparedPruneReport {
  borrados: string[];
  conservados: string[];
  /**
   * Los temporales de la fórmula anterior que se fueron, un subconjunto de `borrados`.
   *
   * El log dice por qué se fue cada nombre, y un build que sobra y un temporal olvidado no sobran por lo mismo: el
   * primero quedó fuera de la ventana de rollback, el segundo lo dejó un código que ya no escribe con ese nombre.
   */
  temporales: string[];
}

/**
 * Un entero no negativo de una variable de entorno, o el valor por defecto.
 *
 * Un valor que no es un entero -- vacío, `"cinco"`, negativo -- no puede decidir cuántos builds se conservan: apagaría
 * la retención o la dejaría sin ventana según el caso. Se usa el valor por defecto y se sigue, porque la poda es
 * mantenimiento y no un camino de la preparación.
 */
function countFromEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

/** Si un archivo tiene más días que la ventana de la poda, medido por su `mtime`. */
function isOlderThan(filePath: string, cutoffMs: number): boolean {
  try {
    return statSync(filePath).mtimeMs < cutoffMs;
  } catch {
    // Desapareció entre el listado y la pregunta: no hay nada que borrar ni que conservar.
    return false;
  }
}

interface PreparedMarkerFile {
  /** El nombre del marcador en el directorio, `prepared-<buildNumber>.json`. */
  name: string;
  path: string;
  buildNumber: number;
  /**
   * El binario que el marcador nombra, o `null` cuando no parsea.
   *
   * Un marcador ilegible sigue siendo un archivo del directorio -- y uno viejo se va --, pero no nombra nada: no puede
   * proteger ni condenar un binario.
   */
  fileName: string | null;
}

/**
 * Los marcadores del directorio, con el binario que cada uno nombra.
 *
 * Se camina el directorio una vez y se lee cada marcador: la poda necesita saber qué archivo nombra cada uno para no
 * borrar el de otro, y esa respuesta no está en el nombre del marcador.
 */
function preparedMarkerFiles(directory: string, names: string[]): PreparedMarkerFile[] {
  const markers: PreparedMarkerFile[] = [];
  for (const name of names) {
    const match = PREPARED_MARKER_PATTERN.exec(name);
    if (!match) continue;
    const buildNumber = Number(match[1]);
    if (!Number.isSafeInteger(buildNumber) || buildNumber <= 0) continue;
    const markerPath = path.join(directory, name);
    markers.push({
      name,
      path: markerPath,
      buildNumber,
      fileName: readAnnouncement(markerPath)?.fileName ?? null,
    });
  }
  return markers;
}

/**
 * La retención de la carpeta de lo preparado: qué se queda y qué se borra.
 *
 * Lo que se conserva son tres cosas y ninguna es opcional:
 *
 * 1. **el build anunciado**, que es el que el servidor está entregando: borrarlo dejaría a los teléfonos pidiendo un
 *    archivo que ya no está, o haría retroceder lo servido al binario empaquetado;
 * 2. **los `PREPARED_KEEP` builds preparados más nuevos** (5 por defecto), que son la ventana de rollback del operario;
 * 3. **cualquier binario que un marcador conservado nombre**, aunque su propio marcador se vaya: el nombre lleva el
 *    hash del contenido y dos builds distintos pueden compartir archivo.
 *
 * Del resto sólo se borra lo que tiene más de `PREPARED_MAX_AGE_DAYS` días (30 por defecto). La edad y el número son
 * dos filtros distintos: un marcador joven que quedó fuera de la ventana no se borra, y uno viejo que sobra sí, junto
 * con su binario -- medido por la fecha del marcador, que es la de la preparación.
 *
 * Los binarios huérfanos -- sin marcador que los nombre, restos de preparaciones que fallaron en el anuncio -- se borran
 * por su propia edad: no hay marcador que diga cuándo llegaron.
 *
 * Los temporales de la fórmula anterior -- los `.part` de nombre fijo que nadie va a terminar de escribir -- también se
 * van por edad, y son lo único que la poda borra sin que un build lo explique: existen porque una preparación murió a
 * mitad de camino, y el código nuevo ni los lee ni los reutiliza.
 *
 * La poda no se defiende archivo por archivo: un `unlink` que falla se propaga y lo registra quien llama, que es también
 * quien garantiza que ese fallo no cambie la respuesta de la preparación. Nada se borra en silencio: cada nombre que se
 * va queda en el log.
 */
export function prunePreparedApks(): PreparedPruneReport {
  const directory = preparedDirectory();
  const keep = countFromEnv(PREPARED_KEEP_ENV, DEFAULT_PREPARED_KEEP);
  const maxAgeDays = countFromEnv(PREPARED_MAX_AGE_DAYS_ENV, DEFAULT_PREPARED_MAX_AGE_DAYS);
  const cutoff = Date.now() - maxAgeDays * DAY_MS;

  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    // Sin carpeta no hay nada que podar: una instalación que nunca preparó nada no tiene volumen.
    return { borrados: [], conservados: [], temporales: [] };
  }

  const markers = preparedMarkerFiles(directory, names);
  // Lo servido se vuelve a resolver acá y no se recibe del llamador: el que decide qué se sirve es el lector, no lo
  // que una preparación creía haber anunciado. Entre anunciar y podar pudo cambiar -- un cerrojo vencido deja a otra
  // corrida trabajar en paralelo --, y lo que no se puede tocar es el archivo que la próxima consulta va a entregar.
  const served = servedApk();
  const servedFileName =
    served && path.resolve(path.dirname(served.path)) === path.resolve(directory) ? path.basename(served.path) : null;

  // La ventana es por número de build: los `keep` más nuevos. El anunciado entra aparte porque puede ser el más viejo
  // del directorio -- los builds más altos pueden tener marcador y no validar --, y borrarlo sería retirar lo que se
  // está sirviendo.
  const kept = new Set<string>();
  for (const marker of [...markers].sort((left, right) => right.buildNumber - left.buildNumber).slice(0, keep)) {
    kept.add(marker.name);
  }
  for (const marker of markers) {
    if (served !== null && marker.buildNumber === served.release.buildNumber) kept.add(marker.name);
  }

  const surviving: PreparedMarkerFile[] = [];
  const expired: PreparedMarkerFile[] = [];
  for (const marker of markers) {
    if (kept.has(marker.name) || !isOlderThan(marker.path, cutoff)) surviving.push(marker);
    else expired.push(marker);
  }

  const borrados: string[] = [];
  const conservados: string[] = [];
  for (const marker of surviving) conservados.push(marker.name);

  for (const marker of expired) {
    unlinkFile(marker.path);
    borrados.push(marker.name);
  }

  const protectedNames = new Set<string>();
  if (servedFileName !== null) protectedNames.add(servedFileName);
  for (const marker of surviving) {
    if (marker.fileName !== null) protectedNames.add(marker.fileName);
  }

  // El binario de un marcador que se fue se va con él, salvo que un marcador conservado lo nombre.
  const expiredBinaries = new Set<string>();
  for (const marker of expired) {
    if (marker.fileName === null || protectedNames.has(marker.fileName)) continue;
    expiredBinaries.add(marker.fileName);
  }
  for (const fileName of expiredBinaries) {
    const binaryPath = path.join(directory, fileName);
    if (!existsSync(binaryPath)) continue;
    unlinkFile(binaryPath);
    borrados.push(fileName);
  }

  // Los huérfanos se miden por su propia edad: no hay marcador que diga cuándo llegaron.
  const namedByMarker = new Set<string>();
  for (const marker of markers) {
    if (marker.fileName !== null) namedByMarker.add(marker.fileName);
  }
  for (const name of names) {
    if (!name.toLowerCase().endsWith('.apk')) continue;
    if (protectedNames.has(name)) {
      conservados.push(name);
      continue;
    }
    // Ya lo decidió la edad de su marcador, que es la de la preparación que lo trajo.
    if (namedByMarker.has(name)) continue;
    const binaryPath = path.join(directory, name);
    if (!isOlderThan(binaryPath, cutoff)) {
      conservados.push(name);
      continue;
    }
    unlinkFile(binaryPath);
    borrados.push(name);
  }

  // Los temporales del nombre viejo: `<destino>.part`, fijo, con los bytes de una preparación que no llegó a
  // publicar. El código nuevo no los va a usar ni los va a borrar por su cuenta, así que se quedaban en el volumen
  // hasta que alguien los buscara a mano. Se miden por su propia edad, como los huérfanos: no hay marcador que diga
  // cuándo llegaron. Un `.part` de hoy sí podría ser de una corrida viva -- un despliegue no es atómico --, y por eso
  // el filtro es la edad y no el nombre.
  const temporales: string[] = [];
  for (const name of names) {
    if (!name.endsWith(LEGACY_STAGING_SUFFIX)) continue;
    const partPath = path.join(directory, name);
    if (!isOlderThan(partPath, cutoff)) {
      conservados.push(name);
      continue;
    }
    unlinkFile(partPath);
    borrados.push(name);
    temporales.push(name);
  }

  return { borrados, conservados, temporales };
}

/**
 * La retención de lo preparado, al terminar una preparación exitosa.
 *
 * Corre con el cerrojo del directorio tomado -- ninguna otra preparación está escribiendo acá mientras borra -- y
 * corre **después** de que la preparación publicó y anunció. Eso es lo que hace que un fallo de la poda no pueda
 * cambiar la respuesta: el binario ya está publicado y anunciado, y un volumen que crece es un problema de disco, no
 * un fallo de entrega. Se registra y se sigue; la próxima preparación vuelve a intentarlo.
 *
 * Una línea por archivo borrado, con su nombre: la poda no borra en silencio. Si no hay nada que borrar no se escribe
 * nada, para que el log de una preparación normal siga siendo el de siempre.
 */
function prunePreparedAfterPreparation(prepared: PreparedRelease): void {
  try {
    const report = prunePreparedApks();
    if (report.borrados.length === 0) return;

    const keep = countFromEnv(PREPARED_KEEP_ENV, DEFAULT_PREPARED_KEEP);
    const maxAgeDays = countFromEnv(PREPARED_MAX_AGE_DAYS_ENV, DEFAULT_PREPARED_MAX_AGE_DAYS);
    const scratch = new Set(report.temporales);
    for (const name of report.borrados) {
      // Un temporal no sobra por la ventana de rollback: sobra porque la preparación que lo escribió murió antes de
      // publicarlo, y el nombre que usa hoy el código es otro. La línea tiene que decir cuál de las dos cosas pasó.
      console.info(
        scratch.has(name)
          ? `[app] The prepared APK retention removed ${name}: it is a scratch file of the previous naming, older than ${maxAgeDays} days, and no preparation is writing it any more.`
          : `[app] The prepared APK retention removed ${name}: it is neither the announced build nor one of the ${keep} newest prepared builds, and it is older than ${maxAgeDays} days.`,
      );
    }
  } catch (err) {
    console.warn(
      `[app] The prepared APK retention failed after ${prepared.fileName} was published and announced (${describe(err)}). The preparation succeeded and the release is served; what the retention did not finish stays in the directory and the next preparation retries.`,
    );
  }
}

/**
 * La release que se le anuncia a un cliente.
 *
 * Se resuelve primero -- antes de la caché del feed -- porque lo servido es lo que el servidor tiene: una preparación
 * tiene que verse en la consulta siguiente, no quince minutos después, y un anuncio de un build menor no puede tapar
 * al binario que la imagen trae. Los dos fallbacks de siempre quedan igual, así que un despliegue que nunca prepara
 * nada sigue contestando lo que siempre contestó.
 */
function servedReleaseResponse(): LatestReleaseResponse | null {
  const served = servedApk();
  if (!served) return null;

  return {
    version: served.release.version,
    apkUrl: trindadeApkDownloadUrl(),
    apkName: 'trindade.apk',
    apkSize: served.release.size,
    buildNumber: served.release.buildNumber,
    publishedAt: served.release.preparedAt,
    webUrl: resolvePublicAppOrigin(),
  };
}

export const FALLBACK_RELEASE_VERSION = 'v0.8.14';

export function fallbackRelease(): LatestReleaseResponse {
  return {
    version: FALLBACK_RELEASE_VERSION,
    apkUrl: trindadeApkDownloadUrl(),
    apkName: 'trindade.apk',
    apkSize: null,
    buildNumber: LOCAL_APK_BUILD_NUMBER,
    publishedAt: null,
    webUrl: resolvePublicAppOrigin(),
  };
}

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
  // Lo servido -- lo preparado de mayor build o el binario de la imagen, el que gane -- se resuelve antes de la caché
  // del feed: el archivo que el servidor tiene gana sobre lo que GitHub todavía anuncie, que es lo que evita que un
  // teléfono baje un binario viejo porque el release publicado no se movió.
  const served = servedReleaseResponse();
  if (served) return served;

  const now = Date.now();
  if (cachedRelease && !options.forceRefresh && now < cachedRelease.expiresAt) {
    return cachedRelease.data;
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
      return fallbackRelease();
    }

    const payload = (await res.json()) as RawGitHubRelease;
    const tagName = payload.tag_name?.trim() || FALLBACK_RELEASE_VERSION;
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
      apkUrl: trindadeApkDownloadUrl(),
      apkName: 'trindade.apk',
      apkSize,
      buildNumber: null,
      publishedAt,
      webUrl: resolvePublicAppOrigin(),
    };

    cachedRelease = {
      data: releaseData,
      upstreamApkUrl,
      expiresAt: now + RELEASE_CACHE_TTL_MS,
    };

    return releaseData;
  } catch {
    if (cachedRelease) return cachedRelease.data;
    return fallbackRelease();
  }
}

export async function downloadApkBinary(): Promise<{ buffer: Buffer; filename: string } | null> {
  // La descarga resuelve por la misma regla que el anuncio -- el build más alto entre lo preparado y lo empaquetado
  // --: las dos rutas tienen que coincidir en qué archivo describe la versión, o un teléfono compara un build e
  // instala otro.
  const served = servedApk();
  if (served) {
    // El buffer que se verificó es el que se sirve: volver a leer el archivo abriría una ventana para que cambie
    // entre el hash y la descarga. El empaquetado no se verificó contra un anuncio -- su hash se calculó para
    // describirlo --, así que se lee acá.
    if (served.bytes) return { buffer: served.bytes, filename: served.release.fileName };
    try {
      return { buffer: readFileSync(served.path), filename: LOCAL_APK_FILENAME };
    } catch {
      // El archivo estaba hace un instante: se sigue con el feed en vez de fallar la descarga.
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
  // Un archivo con el nombre del binario que se iba a publicar ya está ahí y no lleva los bytes que su nombre anuncia:
  // lo puso alguien, no una preparación, y se rechaza sin tocarlo.
  | 'APK_TARGET_BUSY'
  // Otra preparación está en curso sobre el mismo directorio: la segunda no empieza, no toca nada y espera.
  | 'APK_PREPARE_BUSY'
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

/**
 * Removes a file this attempt owns, and answers with its name when it could not.
 *
 * Un archivo que no se puede borrar no se puede olvidar: queda en el directorio que el servidor entrega, y el operario
 * es el único que puede sacarlo. Por eso el nombre viaja con el rechazo en vez de perderse en un `catch` silencioso.
 * Un archivo que no está -- porque nunca se escribió o porque el rename ya lo movió -- no es un residuo.
 */
function removeOrKeep(filePath: string): string | null {
  if (!existsSync(filePath)) return null;
  try {
    unlinkFile(filePath);
    return null;
  } catch {
    return path.basename(filePath);
  }
}

/**
 * El nombre de staging de un archivo que este intento todavía no escribió.
 *
 * Lleva el pid y un valor aleatorio a propósito: un `.part` de otra corrida -- el proceso anterior que murió a mitad de
 * la escritura, o el de una preparación simultánea -- no se toca, y la limpieza sólo puede borrar lo que escribió este
 * intento. Con un nombre fijo, dos intentos compartían destino: el segundo sobrescribía el archivo ajeno y, si fallaba,
 * se lo llevaba en la limpieza.
 */
function stagingPathFor(targetPath: string): string {
  return path.join(path.dirname(targetPath), `.${path.basename(targetPath)}.part-${stagingSuffix()}`);
}

/** Cuántos nombres de staging se prueban antes de rechazar la preparación. */
const STAGING_ATTEMPTS = 5;

/** Todos los nombres que este intento probó ya estaban ocupados por archivos que no son suyos. */
class StagingNameBusy extends Error {
  constructor(readonly fileName: string) {
    super(`every staging name tried for ${fileName} was already taken`);
    this.name = 'StagingNameBusy';
  }
}

/** El destino apareció con otro contenido entre la comprobación y el link: nadie lo reemplaza. */
class TargetBusy extends Error {
  constructor(readonly fileName: string) {
    super(`${fileName} appeared with other bytes while it was being published`);
    this.name = 'TargetBusy';
  }
}

/**
 * La escritura completa sobre el descriptor que ya está abierto.
 *
 * `writeSync` puede escribir menos de lo pedido; un archivo a medio escribir es exactamente lo que la limpieza tiene
 * que poder nombrar, así que se insiste hasta que no quede nada del buffer en la mano.
 */
function writeWholeBuffer(fd: number, bytes: Buffer): void {
  let offset = 0;
  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset, bytes.length - offset);
    if (written <= 0) throw new Error(`the write stopped after ${offset} of ${bytes.length} bytes`);
    offset += written;
  }
}

let writeStagedBytes: (fd: number, bytes: Buffer) => void = writeWholeBuffer;

/**
 * La escritura de la que está hecha el temporal.
 *
 * Es un seam por la misma razón que los anteriores: un fallo a mitad de la escritura -- sin espacio, un `EIO`, un
 * proceso que muere -- deja el temporal creado con bytes incompletos, y ése es justo el caso que la limpieza tiene que
 * saber resolver. No se puede producir desde afuera. Un caso reemplaza la escritura para fallar exactamente ahí;
 * producción siempre escribe el buffer entero.
 */
export function setWriteStagedBytesForTest(next: ((fd: number, bytes: Buffer) => void) | null): void {
  writeStagedBytes = next ?? writeWholeBuffer;
}

/**
 * La escritura del temporal falló **después** de crear el archivo.
 *
 * `writeFileSync` con `wx` puede crear el temporal y fallar a mitad, y entonces la limpieza no conoce su nombre: el
 * llamador sólo se entera si la función vuelve. Abrir el descriptor primero deja el nombre conocido desde antes de
 * escribir, así que el archivo se puede borrar -- y si no se puede, `residue` lo nombra para que viaje con el rechazo.
 */
class StagingWriteFailed extends Error {
  constructor(
    readonly cause: string,
    readonly residue: string | null,
  ) {
    super(`the staging file could not be written: ${cause}`);
    this.name = 'StagingWriteFailed';
  }
}

/**
 * Se lanza cuando otra preparación anunció un build mayor mientras ésta trabajaba.
 *
 * El binario ya está publicado y se queda; lo que no se escribe es el anuncio, porque retroceder la versión que
 * los teléfonos ven es peor que dejar un huérfano. La frase viaja al operario con esa explicación.
 */
class AnnounceSuperseded extends Error {
  constructor(readonly sentence: string) {
    super(sentence);
    this.name = 'AnnounceSuperseded';
  }
}

/**
 * Escribe los bytes en un temporal que este intento crea, nunca en uno que ya exista.
 *
 * `wx` y no el modo por defecto: si el nombre ya existe, la apertura falla en vez de pisar lo que dejó otra corrida.
 * Una colisión cuesta otro nombre -- el archivo ajeno no se abre ni se borra -- y cuando no queda ninguno libre se
 * rechaza nombrando el que ocupó el lugar: un temporal suelto en el directorio servido es algo que el operario tiene
 * que poder encontrar.
 *
 * El descriptor se escribe y se cierra en un `finally`: un fallo a mitad de la escritura deja un archivo con bytes
 * incompletos que este intento conoce por nombre, y se lo lleva consigo antes de rechazar.
 */
function writeStaging(targetPath: string, bytes: Buffer): string {
  let busyName: string | null = null;
  for (let attempt = 0; attempt < STAGING_ATTEMPTS; attempt += 1) {
    const partPath = stagingPathFor(targetPath);

    let fd: number;
    try {
      fd = openSync(partPath, 'wx');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
        // No llegó a crearse nada: no hay archivo de este intento que borrar.
        throw new StagingWriteFailed(describe(err), null);
      }
      busyName = path.basename(partPath);
      continue;
    }

    let failure: string | null = null;
    try {
      writeStagedBytes(fd, bytes);
      fsyncSync(fd);
    } catch (err) {
      failure = describe(err);
    } finally {
      try {
        closeSync(fd);
      } catch (err) {
        failure ??= describe(err);
      }
    }

    if (failure === null) return partPath;

    // Un temporal a medio escribir no se queda en el directorio servido; si no se puede borrar, su nombre viaja.
    throw new StagingWriteFailed(failure, removeOrKeep(partPath));
  }
  throw new StagingNameBusy(busyName ?? path.basename(targetPath));
}

/** El hash del archivo que ya está en el directorio, para saber si es el binario que su nombre anuncia. */
function sha256Of(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** La frase de un destino ocupado por algo que no es el binario que su nombre anuncia. */
function targetBusyMessage(fileName: string): string {
  return `The APK directory already holds a ${fileName} that is not the binary its name announces, so nothing was replaced and that file was not touched. Remove it by hand before preparing again: the name is what tells every phone which build it is downloading.`;
}

/**
 * La frase que nombra lo que la limpieza no pudo borrar.
 *
 * Un residuo callado es peor que un error explícito: queda en el directorio servido y el operario es el único que
 * puede sacarlo. Un directorio que este intento creó y no pudo quitar es el caso extremo de lo mismo.
 */
function leftoversSentence(residues: string[], directory: string | null): string {
  const sentences: string[] = [];
  if (residues.length > 0) {
    const noun = residues.length === 1 ? 'the file' : 'the files';
    const subject = residues.length === 1 ? 'it' : 'they';
    const verb = residues.length === 1 ? 'has' : 'have';
    sentences.push(
      `The cleanup could not remove ${noun} ${residues.join(', ')}: ${subject} stayed behind in that directory, and ${subject} ${verb} to be removed by hand before preparing again.`,
    );
  }
  if (directory) {
    // El `cuándo` depende de qué quedó adentro: con residuos nombrados arriba se espera a sacarlos; sin residuos, lo
    // que la mantiene con vida es el binario que este mismo rechazo nombró, y la frase no puede remitir a una lista
    // que no está.
    const when =
      residues.length > 0 ? 'once the files above are gone' : 'once the binary above is gone';
    sentences.push(
      `The directory ${directory} was created by this preparation and could not be removed: it stayed behind, and it has to be removed by hand ${when}.`,
    );
  }
  return sentences.length > 0 ? ` ${sentences.join(' ')}` : '';
}

/**
 * La frase del fallo de escritura.
 *
 * Cuando la limpieza no pudo borrar lo que el intento escribió, o no pudo quitar el directorio que creó, la frase lo
 * nombra: un residuo callado en el directorio servido es peor que un error explícito, porque el operario no tiene
 * forma de enterarse de que está ahí.
 */
function writeFailedMessage(
  fileName: string,
  cause: string,
  residues: string[],
  directory: string | null,
): string {
  const base = `The ${fileName} could not be written to the APK directory (${cause}), so nothing was replaced.`;
  const leftovers = leftoversSentence(residues, directory);
  return leftovers ? `${base}${leftovers}` : `${base} Check the permissions of that directory.`;
}

/**
 * La frase del fallo del anuncio, con el binario ya publicado.
 *
 * Es el reverso de la regla de siempre y hay que leerla como tal: publicar es irreversible, así que el archivo quedó en
 * el directorio y **no** se anunció. Se dice con esas palabras porque el operario tiene que saber tres cosas: lo que se
 * sirve no cambió, el binario está, y puede reintentar -- el nombre ya lleva esos bytes, así que el reintento sólo
 * escribe el anuncio.
 *
 * Y se dice también lo que se pierde: un fallo puede dejar un huérfano en la carpeta servida. Es basura acotada -- un
 * archivo por versión, build y hash, y sólo el de un intento que falló en el último paso -- y es preferible a anunciar
 * algo ausente o a borrar un archivo que otra preparación puede estar anunciando en este mismo instante.
 */
function announcementFailedMessage(
  fileName: string,
  cause: string,
  residues: string[],
  directory: string | null,
): string {
  return `The ${fileName} is on disk, but its announcement could not be written (${cause}), so it was not announced: the version this server serves did not change, and /latest-release and /download-apk still answer the release that was already announced and served. The binary is not removed -- publishing it is irreversible here, because another preparation may already be announcing this same file -- so it stays in the APK directory, unannounced by this attempt. Try again: the name already carries these bytes, so a retry only has to write the announcement. Do not delete it by hand: another preparation may already be announcing this same file, and removing it would take the binary away from the phones that are downloading it.${leftoversSentence(residues, directory)}`;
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

/** Cuánto puede quedar tomado el cerrojo antes de considerarlo de una corrida que murió. */
const PREPARE_LOCK_STALENESS_MS = 2 * 60 * 1000;

/** Cuántas aperturas del cerrojo se intentan cuando el de adelante era viejo y este intento lo retiró. */
const PREPARE_LOCK_ATTEMPTS = 3;

interface PrepareLock {
  path: string;
  /** Lo que este intento escribió adentro: al liberar sólo se borra el cerrojo propio. */
  token: string;
  released: boolean;
}

type AcquirePrepareLock =
  | { ok: true; lock: PrepareLock; directoryCreated: boolean }
  | { ok: false; outcome: PrepareApkOutcome };

/** La frase del rechazo por otra preparación en curso: dice qué pasó y qué hacer. */
function prepareBusyMessage(): string {
  return `Another preparation is already running in the APK directory (${PREPARE_LOCK_FILENAME} is taken), so this one did not start and nothing was touched. Wait for it to finish and try again: a lock older than two minutes is taken as abandoned, so a preparation that died stops blocking on its own.`;
}

/** La edad del cerrojo, o `null` cuando ya no está. */
function lockAgeMs(lockPath: string): number | null {
  try {
    return Date.now() - statSync(lockPath).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Quita el directorio que este intento creó cuando el rechazo no llegó a usarlo.
 *
 * Un rechazo no puede dejar una carpeta nueva a medio usar entre los binarios servidos. `rmdir` falla con `ENOTEMPTY`
 * cuando hay algo adentro -- el cerrojo ajeno, por ejemplo -- y ahí no hay nada que hacer: el directorio no era de este
 * intento para vaciarlo.
 */
function dropCreatedDirectory(directory: string, directoryCreated: boolean): void {
  if (!directoryCreated) return;
  try {
    rmdirSync(directory);
  } catch {
    // Quedó algo adentro; no se toca.
  }
}

/**
 * Toma el cerrojo del directorio, o contesta por qué no.
 *
 * Se reclama antes de escribir, con bandera exclusiva: si el archivo ya existe, alguien más está preparando y este
 * intento ni empieza -- el directorio queda intacto y el canal no se consulta. Un cerrojo de más de dos minutos es de
 * una corrida que murió a mitad, así que se retira y se sigue: bloquear para siempre dejaría la preparación
 * inutilizable hasta que alguien borre un archivo a mano.
 *
 * El token va adentro del archivo porque una preparación puede durar más que la ventana de abandono: al liberar sólo se
 * borra el cerrojo que este intento escribió, nunca el de la corrida que lo reemplazó.
 */
function acquirePrepareLock(): AcquirePrepareLock {
  const directory = preparedDirectory();
  const directoryExisted = existsSync(directory);
  let directoryCreated = false;
  if (!directoryExisted) {
    try {
      directoryCreated = mkdirSync(directory, { recursive: true }) !== undefined;
    } catch (err) {
      return {
        ok: false,
        outcome: prepareFailed(
          'APK_WRITE_FAILED',
          `The APK directory could not be created (${describe(err)}), so nothing was prepared. Check that the server can write next to the files it serves.`,
        ),
      };
    }
  }

  const lockPath = path.join(directory, PREPARE_LOCK_FILENAME);
  const token = `${process.pid}-${randomBytes(8).toString('hex')}`;
  let abandoned = false;

  for (let attempt = 0; attempt < PREPARE_LOCK_ATTEMPTS; attempt += 1) {
    let fd: number;
    try {
      fd = openSync(lockPath, 'wx');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
        dropCreatedDirectory(directory, directoryCreated);
        return {
          ok: false,
          outcome: prepareFailed(
            'APK_WRITE_FAILED',
            `The preparation lock could not be written to the APK directory (${describe(err)}), so nothing was prepared. Check that the server can create files next to the APK it serves.`,
          ),
        };
      }

      const age = lockAgeMs(lockPath);
      // Se fue entre la apertura y el `stat`: el próximo intento decide con el cerrojo que encuentre.
      if (age === null) continue;
      if (age <= PREPARE_LOCK_STALENESS_MS) {
        dropCreatedDirectory(directory, directoryCreated);
        return { ok: false, outcome: prepareFailed('APK_PREPARE_BUSY', prepareBusyMessage()) };
      }

      // Cerrojo abandonado: se retira y se vuelve a intentar. Si otra corrida se adelantó, el `wx` de arriba lo dice.
      try {
        unlinkFile(lockPath);
      } catch {
        // Otro proceso lo retiró antes: el reintento resuelve con el cerrojo que haya ahora.
      }
      abandoned = true;
      continue;
    }

    let failure: string | null = null;
    try {
      writeWholeBuffer(fd, Buffer.from(`${token}\n`));
      fsyncSync(fd);
    } catch (err) {
      failure = describe(err);
    } finally {
      try {
        closeSync(fd);
      } catch (err) {
        failure ??= describe(err);
      }
    }

    if (failure !== null) {
      // Un cerrojo vacío o a medio escribir no puede quedar tomado: no lleva el token de nadie. Si no se puede borrar,
      // su nombre viaja con el rechazo, porque bloquea la próxima preparación hasta que expire.
      const keptLock = removeOrKeep(lockPath);
      dropCreatedDirectory(directory, directoryCreated);
      const leftover = keptLock
        ? ` The lock ${keptLock} stayed behind and has to be removed by hand: until it is older than two minutes it is taken as a preparation in progress.`
        : '';
      return {
        ok: false,
        outcome: prepareFailed(
          'APK_WRITE_FAILED',
          `The preparation lock could not be written to the APK directory (${failure}), so nothing was prepared.${leftover} Check that the server can create files next to the APK it serves.`,
        ),
      };
    }

    if (abandoned) {
      console.warn(
        `[app] A preparation lock older than two minutes in ${directory} was taken as abandoned and replaced by this preparation.`,
      );
    }

    return { ok: true, lock: { path: lockPath, token, released: false }, directoryCreated };
  }

  // Se retiró un cerrojo viejo y, en cada reintento, otra corrida llegó primero: la segunda no pisa a la primera.
  dropCreatedDirectory(directory, directoryCreated);
  return { ok: false, outcome: prepareFailed('APK_PREPARE_BUSY', prepareBusyMessage()) };
}

/**
 * Suelta el cerrojo que este intento tomó, y devuelve el nombre que quedó cuando no pudo.
 *
 * Un cerrojo que no se puede borrar es un residuo como cualquier otro -- bloquea la próxima preparación hasta que
 * expire --, así que su nombre tiene que poder viajar con el rechazo. El `finally` de la preparación lo vuelve a
 * llamar sin efecto: la bandera `released` hace que la segunda vez no haya nada que soltar.
 */
function releasePrepareLock(lock: PrepareLock): string | null {
  if (lock.released) return null;
  lock.released = true;

  try {
    if (readFileSync(lock.path, 'utf8').trim() !== lock.token) return null;
  } catch {
    // Ya no está: no hay nada que soltar, y lo que haya en su lugar no es de este intento.
    return null;
  }

  return removeOrKeep(lock.path);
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
 * Then they land in a staging file whose name belongs to this attempt, the binary is published with a link that does
 * not replace what is there, and the rename of the build's own marker is what announces it -- so every failure path
 * leaves the announcement that describes the current release exactly as it was, and a staging file another run left
 * behind is never touched.
 *
 * El anuncio es un marcador por build -- `prepared-<buildNumber>.json` -- y no un archivo que se pisa: lo que el
 * lector sirve es el build más alto que valide, así que un anuncio tardío de un build menor no puede tapar al mayor.
 * El `prepared-release.json` heredado sigue leyéndose -- entra en la misma comparación por número, no por origen --
 * y una preparación nueva no lo escribe.
 *
 * Publicar es irreversible y el anuncio es lo que cambia. Un binario publicado no se borra en ningún camino de error:
 * puede ser el que el marcador de otra preparación está anunciando en este mismo instante, y borrarlo sería retirar de
 * debajo de los teléfonos un archivo que otro proceso ya dio por servido. Si el anuncio no entra, el archivo queda en
 * el directorio y no se anuncia -- lo servido sigue siendo lo anterior, porque las dos rutas resuelven por el anuncio
 * de mayor build --, y el rechazo lo dice. Reintentar converge: el nombre ya lleva el hash de esos bytes, así que el
 * destino está y sólo falta el anuncio. Lo que se pierde es basura acotada: un huérfano por versión, build y hash, y
 * sólo del intento que falló en el último paso.
 *
 * Two hashes are verified and not one: the `.sha256` asset and the `sha256` inside `build.json` both have to describe
 * the file that arrived. And `versionCode` is read from the downloaded binary, then compared with the `buildNumber`
 * that `build.json` announces: the file is what a phone installs and compares, so announcing a build the APK does not
 * carry would leave every phone waiting for an update that does not exist.
 *
 * El directorio se serializa con un cerrojo: dos preparaciones del mismo binario a la vez hacían trabajo doble. Desde
 * acá la segunda no empieza y contesta `APK_PREPARE_BUSY`. La corrección del intercalado no depende de él -- un cerrojo
 * puede vencer, y lo que impide que una preparación borre el archivo de otra es que publicar sea irreversible --, así
 * que el cerrojo se queda por lo que sí resuelve: el trabajo doble y una respuesta clara.
 */
export async function prepareApk(): Promise<PrepareApkOutcome> {
  const acquired = acquirePrepareLock();
  if (!acquired.ok) return acquired.outcome;

  try {
    return await prepareLockedRelease(acquired.lock, acquired.directoryCreated);
  } finally {
    const kept = releasePrepareLock(acquired.lock);
    if (kept) {
      console.warn(
        `[app] The preparation lock ${kept} could not be removed: every preparation will find it taken until it is older than two minutes, when it is taken as abandoned.`,
      );
    }
  }
}

/** La preparación propiamente dicha, con el cerrojo del directorio ya tomado. */
async function prepareLockedRelease(lock: PrepareLock, directoryCreatedByLock: boolean): Promise<PrepareApkOutcome> {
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
  const cleanVersion = version.replace(/^v/i, '');
  // El nombre lleva el build **y** el hash del contenido. El build hace que preparar un release nuevo no escriba encima
  // del archivo que se está sirviendo. El hash hace que preparar *el mismo build* dos veces sólo pueda sobrescribir un
  // archivo con los mismos bytes: dos binarios distintos que declaren el mismo `buildNumber` ya no comparten nombre, así
  // que uno no puede ocupar el lugar del que los teléfonos están bajando.
  //
  // El hash se conoce después de verificar los bytes, y el prefijo se valida antes de bajar el APK: la versión sale de
  // `build.json` y termina unida a una ruta, así que una que no pueda nombrar un archivo se rechaza sin descargar nada.
  const fileNamePrefix = `trindade-${cleanVersion}-${build.buildNumber}`;

  if (!cleanVersion || !/^[^/\\]+\.apk$/i.test(`${fileNamePrefix}-${'0'.repeat(64)}.apk`)) {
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

  // El hash **entero**, no un prefijo, y por eso el nombre que se escribe sólo puede coincidir con otro cuyos bytes
  // sean éstos: compartir nombre exige un sha256 igual, no los primeros ocho caracteres hexadecimales. Con el prefijo,
  // dos binarios distintos del mismo build podían compartir destino y el segundo pisaba el archivo que los teléfonos
  // estaban bajando; con el hash completo, esa clase de colisión desaparece, y preparar el mismo build otra vez sólo
  // reescribe el archivo con los mismos bytes.
  const fileName = `${fileNamePrefix}-${actual}.apk`;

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
  //
  // El servido se compara contra el build más alto entre el anuncio y el binario de la imagen: preparar el 8022 sobre
  // una imagen que trae el 8023 no degrada nada, pero se rechaza igual porque lo que se va a servir sigue siendo el
  // 8023. La frase nombra ese build, que es el que el operario tiene que superar.
  const served = servedApk();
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

  const directory = preparedDirectory();
  const targetPath = path.join(directory, fileName);
  // El anuncio de este build es su propio archivo: `prepared-<buildNumber>.json`. Es lo que hace monótono al anuncio
  // -- escribir el de 8021 no puede pisar el de 8022, porque no comparten nombre -- y por eso una preparación nueva ya
  // no escribe el `prepared-release.json` heredado, que se sigue leyendo y compite por número como cualquier otro.
  const announcementPath = path.join(directory, preparedMarkerFileName(prepared.buildNumber));
  const announcementBytes = Buffer.from(`${JSON.stringify(prepared, null, 2)}\n`);

  // El directorio lo creó el cerrojo cuando no estaba: es el único que puede quitarlo en un rechazo, y sólo si quedó
  // vacío. Con el cerrojo tomado no hay otra preparación escribiendo acá.
  const directoryCreated = directoryCreatedByLock;

  let partPath: string | null = null;
  let announcementPartPath: string | null = null;
  /**
   * El binario ya está en el directorio con los bytes que su nombre anuncia -- lo haya publicado este intento o no.
   *
   * Es lo único que separa un fallo «no se reemplazó nada» de un fallo «el archivo quedó y no se anunció», y es lo
   * que impide que la limpieza toque un binario publicado.
   */
  let binaryInPlace = false;

  try {
    // Un destino que ya existe puede ser este mismo binario -- el nombre lleva el hash entero, así que compartir nombre
    // exige compartir bytes -- o algo que alguien puso con ese nombre. Se compara antes de escribir nada: lo ajeno no se
    // toca, ni se reemplaza ni se borra.
    const targetExists = existsSync(targetPath);
    if (targetExists) {
      if (sha256Of(readFileSync(targetPath)) !== actual) {
        return prepareFailed('APK_TARGET_BUSY', targetBusyMessage(fileName));
      }
      // Mismo contenido: el binario ya está publicado y no hay nada que escribir. Falta sólo el anuncio.
      binaryInPlace = true;
    } else {
      // Los dos archivos se completan bajo un nombre de staging que nadie más usa antes de que ninguno sea visible.
      partPath = writeStaging(targetPath, bytes);
    }

    announcementPartPath = writeStaging(announcementPath, announcementBytes);

    if (partPath) {
      // Publicar sin reemplazo: `link` falla con `EEXIST` si el destino apareció en el medio, así que el archivo que
      // los teléfonos están bajando no puede ser pisado. Después se quita el nombre de staging, que es otro nombre para
      // los mismos bytes.
      try {
        linkFile(partPath, targetPath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'EEXIST') throw err;
        // Si sus bytes son los de su nombre, ya está publicado y el anuncio es lo único que falta; si no, es ajeno.
        if (sha256Of(readFileSync(targetPath)) !== actual) throw new TargetBusy(fileName);
      }
      // Publicado: desde acá el binario no vuelve atrás, ni con este intento ni con su limpieza.
      binaryInPlace = true;
      unlinkFile(partPath);
    }

    // El rename del marcador es el punto de commit del anuncio: hasta acá lo servido sigue siendo el release
    // anterior. Última pregunta antes de anunciar: entre la verificación y este punto, otra preparación pudo anunciar
    // un build mayor -- o el empaquetado puede serlo --. Anunciar el nuestro retrocedería la versión que los teléfonos
    // ven, así que el binario se queda y el anuncio no se escribe. Es una cortesía con el operario, no la garantía: la
    // garantía es que el lector se queda con el build más alto, así que un marcador menor que llegue tarde tampoco
    // puede tapar al mayor.
    const announced = servedApk();
    const announcedBuild = announced?.release.buildNumber ?? LOCAL_APK_BUILD_NUMBER;
    if (prepared.buildNumber < announcedBuild) {
      const kept = removeOrKeep(announcementPartPath);
      throw new AnnounceSuperseded(
        `Build ${announcedBuild} was announced while this preparation ran, and build ${prepared.buildNumber} is older, so this release was not announced. The version this server serves did not change.` +
          (kept ? ` The announcement ${kept} stayed behind and has to be removed by hand.` : ''),
      );
    }
    renameFile(announcementPartPath, announcementPath);
  } catch (err) {
    const residues: string[] = [];
    const cleanUp = (filePath: string | null): void => {
      if (!filePath) return;
      const kept = removeOrKeep(filePath);
      if (kept) residues.push(kept);
    };

    // Se borra sólo lo que este intento creó con un nombre suyo: sus dos staging. **Nunca el destino**: publicar es
    // irreversible y un binario publicado puede ser el que el marcador de otra preparación esté anunciando en este
    // mismo instante. Borrarlo sería retirar de debajo de los teléfonos el archivo que otro proceso ya dio por servido.
    cleanUp(partPath);
    cleanUp(announcementPartPath);

    // El cerrojo se suelta antes de intentar quitar el directorio -- adentro está el archivo que lo toma --, y si no se
    // puede soltar su nombre viaja con el rechazo: bloquea la próxima preparación hasta que expire.
    const lockKept = releasePrepareLock(lock);
    if (lockKept) residues.push(lockKept);

    // El directorio se quita sólo si lo creó este intento y quedó vacío: `rmdir` falla con `ENOTEMPTY` cuando todavía
    // hay algo adentro -- el binario publicado, por ejemplo --, y un directorio que ya estaba no se toca nunca.
    let directoryKept: string | null = null;
    if (directoryCreated && existsSync(directory)) {
      try {
        rmdirSync(directory);
      } catch {
        directoryKept = path.basename(directory);
      }
    }

    if (err instanceof TargetBusy) {
      return prepareFailed(
        'APK_TARGET_BUSY',
        `${targetBusyMessage(fileName)}${leftoversSentence(residues, directoryKept)}`,
      );
    }

    // Otra preparación anunció un build mayor mientras ésta trabajaba: el binario se queda y el anuncio no se
    // escribe. La causa se devuelve como «no es más nuevo», que es exactamente lo que le pasó a este intento.
    if (err instanceof AnnounceSuperseded) {
      return prepareFailed(
        'APK_RELEASE_NOT_NEWER',
        `${err.sentence}${leftoversSentence(residues, directoryKept)}`,
      );
    }

    // El binario quedó publicado y el anuncio no entró: eso es lo que hay que decir, sea cual sea el paso del anuncio
    // que falló -- escribirlo o commitearlo. Y no se toca el binario.
    if (binaryInPlace) {
      return prepareFailed(
        'APK_WRITE_FAILED',
        announcementFailedMessage(fileName, describe(err), residues, directoryKept),
      );
    }

    if (err instanceof StagingWriteFailed) {
      // El temporal a medio escribir lo borró el propio intento; si no pudo, su nombre encabeza los residuos.
      const staged = err.residue ? [err.residue, ...residues] : residues;
      return prepareFailed('APK_WRITE_FAILED', writeFailedMessage(fileName, err.cause, staged, directoryKept));
    }

    if (err instanceof StagingNameBusy) {
      return prepareFailed(
        'APK_WRITE_FAILED',
        `The ${fileName} could not be written to the APK directory because every staging name this preparation tried is already taken (${err.fileName} among them), so nothing was replaced. Those files do not belong to this preparation and were not touched: remove them by hand, or wait for the other preparation to finish, and try again.${leftoversSentence(residues, directoryKept)}`,
      );
    }

    return prepareFailed(
      'APK_WRITE_FAILED',
      writeFailedMessage(fileName, describe(err), residues, directoryKept),
    );
  }

  // Whatever the feed had announced is no longer what is served.
  cachedRelease = null;

  // La retención va antes de soltar el cerrojo y después de anunciar: lo que se sirve ya está decidido, así que un
  // fallo de la poda se registra y no cambia esta respuesta (`prunePreparedAfterPreparation`).
  prunePreparedAfterPreparation(prepared);

  return { ok: true, release: prepared };
}
