import { api } from '../api/client';
import { readPhotoFile } from './photo-files';
import { openWhatsAppText, type ShareOutcome } from './whatsapp';

/**
 * What the operator does with a report once it is saved: read the message, send it, print it, fix it.
 *
 * The text is the server's, not this client's: `GET /reports/:id/export` builds the same message the group
 * receives, and the screen, the PDF and the share sheet all show that one text. A second copy of the format here
 * would drift the moment the server's sections change, which is the drift the export endpoint exists to prevent.
 */

/** One stored photo, as the report's projection hands it out. */
export interface ReportSharePhoto {
  id: number;
  mime_type?: string | null;
  url?: string | null;
  publicUrl?: string | null;
}

/**
 * The message the plant sends for one report.
 *
 * `captions` pide el cuerpo sin la lista de enlaces de las fotos. Se usa cuando las imágenes viajan con el texto
 * como pie: una lista de URLs dentro del pie hace que WhatsApp muestre una vista previa del dominio y la imagen
 * deja de ser el mensaje, que es exactamente lo que pasaba al compartir un relatório desde el iPhone.
 */
export async function fetchReportExportText(reportId: number, options: { captions?: boolean } = {}): Promise<string> {
  const suffix = options.captions ? '?captions=1' : '';
  const data = await api.get<{ text: string }>(`/reports/${reportId}/export${suffix}`);
  return data.text;
}

/**
 * Las fotos del relatório como archivos, y cuántas no llegaron.
 *
 * Antes una foto ilegible se dejaba afuera en silencio y el mensaje salía sin ella; ahora el fallo se cuenta y el
 * que llama decide no compartir el mensaje incompleto.
 */
export async function reportPhotoFiles(
  photos: readonly ReportSharePhoto[],
): Promise<{ files: File[]; failed: number }> {
  const files: File[] = [];
  let failed = 0;
  for (const photo of photos) {
    const result = await readPhotoFile({ url: photo.publicUrl || photo.url, name: `relatorio-${photo.id}` });
    if (result.file) files.push(result.file);
    else failed += 1;
  }
  return { files, failed };
}

/**
 * Hands the message to the phone's share sheet, with the photos when they came along.
 *
 * Files are offered only when the browser says it can carry them; without file support the outcome is
 * `files-unsupported` so the screen warns and offers copying the summary explicitly. A phone without a sheet
 * falls back to copying the message -- the same ladder the salida module uses.
 */
export async function shareReportMessage(args: {
  text: string;
  photos?: readonly File[];
  /** Fotos del relatório que no se pudieron leer: con una caída no se comparte el mensaje incompleto. */
  failedPhotos?: number;
  /** Seam para las pruebas: abrir el enlace de WhatsApp cuando no hay hoja ni portapapeles. */
  open?: (url: string) => unknown;
}): Promise<ShareOutcome> {
  const photos = args.photos ?? [];
  const navigatorLike = (globalThis as { navigator?: Navigator }).navigator;

  // La evidencia no llegó: ni hoja sin fotos ni salto a WhatsApp. La pantalla lo explica y deja reintentar.
  if ((args.failedPhotos ?? 0) > 0) return 'photos-failed';

  if (photos.length > 0) {
    const data: ShareData = { text: args.text, files: [...photos] };
    const canShare =
      typeof navigatorLike?.share === 'function' &&
      typeof navigatorLike.canShare === 'function' &&
      navigatorLike.canShare(data);
    // Sin soporte para adjuntos no se manda el relatório incompleto: la pantalla avisa que las fotos no viajan y
    // ofrece copiar el resumen.
    if (!canShare) return 'files-unsupported';
    {
      try {
        await navigatorLike.share(data);
        return 'shared';
      } catch (error) {
        const name = (error as { name?: string } | null)?.name;
        if (name === 'AbortError') return 'cancelled';
        // La hoja se abrió y falló después de entregar los archivos: volver a compartir el texto abre una
        // SEGUNDA hoja y el mensaje llega partido -- la foto en una burbuja y el texto con vista previa en otra.
        // Ante la duda no se comparte dos veces: quien llama ofrece copiar.
        return 'uncertain';
      }
    }
  }

  if (typeof navigatorLike?.share === 'function') {
    try {
      await navigatorLike.share({ text: args.text });
      return 'shared';
    } catch (error) {
      return (error as { name?: string } | null)?.name === 'AbortError' ? 'cancelled' : 'uncertain';
    }
  }
  if (navigatorLike?.clipboard) {
    try {
      await navigatorLike.clipboard.writeText(args.text);
      return 'copied';
    } catch {
      return 'failed';
    }
  }
  return openWhatsAppText(args.text, args.open) ? 'whatsapp' : 'failed';
}

/**
 * The PDF the operator sends to the group, built from the same text the message shows.
 *
 * The report is laid out in a hidden node and printed by the same generator the schedule uses, so both documents
 * share one typography and one page rule instead of two implementations that slowly disagree.
 */
export async function exportReportPdf(reportId: number): Promise<void> {
  const text = await fetchReportExportText(reportId);
  const tempDiv = document.createElement('div');
  tempDiv.id = `report-pdf-text-${reportId}`;
  tempDiv.style.position = 'absolute';
  tempDiv.style.left = '-9999px';
  tempDiv.style.top = '-9999px';
  tempDiv.style.width = '450px';
  tempDiv.style.padding = '20px';
  tempDiv.style.backgroundColor = '#f9fafb';
  tempDiv.style.fontFamily = 'monospace';
  tempDiv.style.fontSize = '12px';
  tempDiv.style.whiteSpace = 'pre-wrap';
  tempDiv.style.color = '#1f2937';
  tempDiv.style.lineHeight = '1.6';
  tempDiv.innerText = text;

  document.body.appendChild(tempDiv);
  try {
    const { exportPdf } = await import('./exportPdf');
    await exportPdf(tempDiv.id, `relatorio-${reportId}`);
  } finally {
    tempDiv.remove();
  }
}
