/**
 * La foto del mensaje, con un presupuesto de tiempo.
 *
 * Antes se hacía `await fetch(url)` pelado: en una conexión lenta eso no falla, deja el botón girando para siempre; y
 * cuando la red corta, el rechazo se tragaba y quedaba indistinguible de "este mensaje no tiene fotos". Acotar la
 * lectura convierte los dos casos en lo que son: una foto que no llegó, que el operario puede reintentar.
 */
export const PHOTO_FETCH_TIMEOUT_MS = 20_000;

export interface ReadPhotoResult {
  file: File | null;
  /** `true` cuando había una URL y no se pudo traer: el que llama decide no compartir. */
  failed: boolean;
}

/**
 * Trae una foto y la envuelve en un `File`, o dice que no llegó.
 *
 * `missing` -- una foto sin URL -- no cuenta como fallo de red: es un dato roto en el servidor y también impide
 * mandar la evidencia, así que se informa igual como fallo.
 */
export async function readPhotoFile(args: {
  url: string | null | undefined;
  name: string;
  fallbackType?: string | null;
}): Promise<ReadPhotoResult> {
  const url = args.url;
  if (!url) return { file: null, failed: true };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PHOTO_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return { file: null, failed: true };
    const blob = await response.blob();
    const type = args.fallbackType || blob.type || 'image/jpeg';
    const extension =
      type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : type === 'image/heic' ? 'heic' : type === 'image/heif' ? 'heif' : 'jpg';
    return {
      file: new File([blob], `${args.name}.${extension}`, { type }),
      failed: false,
    };
  } catch {
    // Timeout, red caída o cuerpo ilegible: la foto no llegó, y eso se informa.
    return { file: null, failed: true };
  } finally {
    clearTimeout(timer);
  }
}
