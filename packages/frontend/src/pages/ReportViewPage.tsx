import { useEffect, useState } from 'react';
import { useParams, useNavigate, useSearchParams, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CheckSquare, FileText, LucideArrowLeft, LucideSend, LucidePencil, LucideImage, LucideFileDown, Moon, Square, Sunset, Thermometer } from 'lucide-react';
import { api, apiUrl } from '../api/client';
import { Button, buttonVariants } from '../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { LoadingSpinner } from '../components/ui/loading-spinner';
import { ExportPreview } from '../components/reports/ExportPreview';
import { ReceiptsSection } from '../components/reports/ReceiptsSection';
import { ShareCard } from '../components/reports/ShareCard';
import { exportReportPdf, fetchReportExportText, reportPhotoFiles, shareReportMessage } from '../lib/report-share';
import { MassasReportSection } from '../components/reports/MassasReportSection';
import { SalidaReportSection } from '../components/reports/SalidaReportSection';
import { ERP_RECEIPT_CATEGORY_ID, usesErpReceipts } from '../lib/receipts';
import { saoPauloToday } from '../lib/date';

// ---- Types ----

interface ReportDetail {
  id: number;
  turno: 'tarde' | 'noite';
  report_date: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
  user: {
    id: number;
    display_name: string;
  };
  isActive?: boolean;
  readOnly?: boolean;
  canEdit?: boolean;
  canDeactivate?: boolean;
  canDelete?: boolean;
  items: ReportItemDetail[];
  temperatures: ReportTemperatureDetail[];
}

interface ReportItemDetail {
  task_id: number;
  task_name: string;
  task_name_es?: string;
  task_type: string;
  category_id: number;
  category_name: string;
  category_name_es?: string;
  checked: boolean;
  selectedProducts?: string[];
}

interface ReportTemperatureDetail {
  location: string;
  location_es?: string;
  value: number;
}



interface ReportPhoto {
  id: number;
  report_id: number;
  file_path: string;
  file_size: number;
  mime_type: string;
  created_at: string;
  url?: string;
  publicUrl?: string;
}

// ---- Helpers ----

function formatDate(dateStr: string, _locale?: string): string {
  const [y, m, d] = dateStr.split('-');
  return `${d}/${m}/${y}`;
}

function formatDateTime(dateStr: string, locale: string = 'pt-BR'): string {
  let formatted = dateStr.replace(' ', 'T');
  if (!formatted.endsWith('Z') && !formatted.includes('+') && !/T.*-\d{2}/.test(formatted)) {
    formatted += 'Z';
  }
  const d = new Date(formatted);
  return d.toLocaleString(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// ---- Component ----

export function ReportViewPage() {
  const { t, i18n } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [report, setReport] = useState<ReportDetail | null>(null);
  const [photos, setPhotos] = useState<ReportPhoto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showExport, setShowExport] = useState(false);
  const [pdfLoading, setPdfLoading] = useState(false);
  // The card an operator sees after saving, or when they ask to share: the message, not the form.
  const [params, setParams] = useSearchParams();
  // Dos puertas a la misma tarjeta: el reporte recién guardado (`saved=1`) y el que se abre desde el histórico
  // (`share=1`), que es de solo lectura y vuelve al historial.
  const fromHistory = params.get('share') === '1';
  const showingShare = params.get('saved') === '1' || fromHistory;
  const [shareText, setShareText] = useState('');
  const [shareLoading, setShareLoading] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [shareFallbackText, setShareFallbackText] = useState<string | null>(null);

  useEffect(() => {
    if (error) {
      const timer = setTimeout(() => setError(''), 10000);
      return () => clearTimeout(timer);
    }
  }, [error]);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;

    async function load() {
      try {
        const [reportData, photosData] = await Promise.all([
          api.get<{ report: ReportDetail }>(`/reports/${id}`),
          api.get<{ photos: ReportPhoto[] }>(`/reports/${id}/photos`),
        ]);
        if (!cancelled) {
          setReport(reportData.report);
          setPhotos(photosData.photos);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : t('reports.loadError')
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [id, t]);

  // The card's text is loaded when the card is shown: after a save, or when the operator asks to share.
  useEffect(() => {
    if (!showingShare || !report) return;
    let cancelled = false;
    setShareLoading(true);
    setShareError(null);
    void (async () => {
      try {
        const text = await fetchReportExportText(report.id);
        if (!cancelled) setShareText(text);
      } catch (err) {
        if (!cancelled) setShareError(err instanceof Error ? err.message : t('reports.exportError'));
      } finally {
        if (!cancelled) setShareLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showingShare, report, t]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <LoadingSpinner />
      </div>
    );
  }

  if (error || !report) {
    return (
      <div className="p-4 text-red-700 bg-red-50 border border-red-200 rounded-lg">
        <p className="font-medium">{t('reports.loadError')}</p>
        <p className="text-sm mt-1">{error || t('reports.notFound')}</p>
        <Link
          to="/reports/history"
          className="inline-block mt-3 text-sm text-blue-600 hover:underline"
        >
          ← {t('reports.backToHistory')}
        </Link>
      </div>
    );
  }
  /**
   * The PDF and the message come from one place: `lib/report-share`, which the card uses too. The page keeps its
   * own buttons for the reading view, and both paths print the same document.
   */
  async function handleExportPdf() {
    if (!report) return;
    setPdfLoading(true);
    try {
      await exportReportPdf(report.id);
    } catch (err: any) {
      setError(err.message || t('reports.exportError'));
    } finally {
      setPdfLoading(false);
    }
  }

  async function handleShareReport() {
    if (!report) return;
    setSharing(true);
    setShareNote(null);
    setShareFallbackText(null);
    try {
      const { files, failed } = await reportPhotoFiles(photos);
      const message = await fetchReportExportText(report.id);
      const outcome = await shareReportMessage({
        text: message,
        photos: files,
        failedPhotos: failed,
      });
      // La foto no llegó: no se abrió nada y la pantalla lo dice, con el botón listo para reintentar.
      if (outcome === 'photos-failed') {
        setShareNote(t('share.photosFailed'));
        return;
      }
      // Las fotos están cargadas pero el dispositivo no las puede adjuntar: nunca se cae en silencio al texto
      // solo. Se avisa que las fotos no viajan y se ofrece copiar el resumen con una acción explícita.
      if (outcome === 'files-unsupported') {
        setShareFallbackText(message);
        setShareNote(t('share.filesUnsupported'));
        return;
      }
      // Cada salida dice lo que pasó: la hoja nativa no avisa nada, pero la copia y el enlace sí, y un botón sin
      // efecto -- el defecto que el dueño reportó -- es peor que uno que cuenta por dónde salió el mensaje.
      if (outcome === 'copied') setShareNote(t('reports.shareCopied'));
      else if (outcome === 'whatsapp') setShareNote(t('reports.shareWhatsAppOpened'));
      else if (outcome === 'uncertain') {
        setShareFallbackText(message);
        setShareNote(t('reports.shareUncertain'));
      } else if (outcome === 'failed') setShareNote(t('salida.shareFailed'));
    } catch (error) {
      // Una foto que no se pudo leer, una promesa rechazada: se dice, no se traga.
      setShareNote(error instanceof Error ? error.message : t('reports.exportError'));
    } finally {
      setSharing(false);
    }
  }

  async function handleCopyShareFallback() {
    if (!shareFallbackText) return;
    const clipboard = navigator.clipboard;
    if (!clipboard) {
      setShareNote(t('salida.shareFailed'));
      return;
    }
    try {
      await clipboard.writeText(shareFallbackText);
      setShareNote(t('reports.shareCopied'));
    } catch {
      setShareNote(t('salida.shareFailed'));
    }
  }

  async function handleShareCardPdf() {
    if (!report) return;
    setPrinting(true);
    setShareNote(null);
    try {
      await exportReportPdf(report.id);
    } catch (err) {
      setShareNote(err instanceof Error ? err.message : t('reports.exportError'));
    } finally {
      setPrinting(false);
    }
  }

  const isSpanish = i18n.language?.startsWith('es');

  // Group items by category
  const itemsByCategory = new Map<
    string,
    { categoryId: number | null; displayCatName: string; items: ReportItemDetail[] }
  >();
  for (const item of report.items) {
    const ptCat = item.category_name || 'Geral';
    const esCat = item.category_name_es || ptCat;
    const catKey = ptCat; // stable key
    const displayCatName = isSpanish ? esCat : ptCat;

    const group = itemsByCategory.get(catKey) ?? { categoryId: item.category_id ?? null, displayCatName, items: [] };
    group.items.push(item);
    itemsByCategory.set(catKey, group);
  }

  // Recebimento stops being a list of ticks: from the cutover day on, the day's supplies come from the
  // mirror and the stored ticks are not shown, or they would contradict the text that was exported.
  const erpReceipts = usesErpReceipts(report.report_date);

  // The saved report opens as the message it becomes. The reading view is one tap away (Editar), and the card
  // itself only needs the text, the photos and the four decisions. The history opens the same card as a read-only
  // view: no Editar, and the way back is the history.
  if (showingShare && report) {
    const turno = report.turno === 'tarde' ? t('reports.turnoTarde') : t('reports.turnoNoite');
    const today = saoPauloToday();
    const canEditToday = Boolean(report.canEdit) && report.report_date === today;
    return (
      <div className="mx-auto w-full max-w-2xl space-y-3 p-4">
        {fromHistory && (
          <Link
            to="/loading/reports-history"
            className="inline-flex min-h-11 items-center gap-2 rounded px-2 text-sm font-medium text-gray-600 hover:bg-gray-50"
            data-testid="report-share-back"
          >
            <LucideArrowLeft className="h-4 w-4" />
            {t('reports.backToHistory')}
          </Link>
        )}
        <ShareCard
          title={`${
            fromHistory ? t('reports.reportDetail') : t('reports.savedTitle')
          } — ${t('reports.turnoLabel')} ${turno}`}
          subtitle={`${formatDate(report.report_date, i18n.language)} · ${report.user?.display_name ?? ''}`}
          text={shareText}
          photos={photos}
          loading={shareLoading}
          error={shareError}
          note={shareNote}
          sharing={sharing}
          printing={printing}
          onShare={() => void handleShareReport()}
          {...(shareFallbackText ? { onCopy: () => void handleCopyShareFallback() } : {})}
          onPdf={() => void handleShareCardPdf()}
          {...(fromHistory
            ? {
                ...(canEditToday ? { onEdit: () => navigate(`/reports/${report.id}/edit`) } : {}),
                onClose: () => navigate('/loading/reports-history'),
              }
            : {
                onEdit: () => navigate(`/reports/${report.id}/edit`),
                onClose: () => navigate('/reports'),
              })}
        />
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto" data-testid="report-detail">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <Link
          to="/reports/history"
          className="inline-flex min-h-[44px] items-center gap-1 text-sm text-gray-500 hover:text-gray-700"
        >
          <LucideArrowLeft className="h-4 w-4" />
          {t('reports.backToHistory')}
        </Link>
      </div>

      {report.temperatures.length === 0 && (
        <div className="mb-4 p-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-md">
          {t('reports.temperaturesRequired')}
        </div>
      )}

      <h2 className="text-xl font-bold text-gray-800 mb-1">
        {t('reports.reportDetail')}
      </h2>
      <p className="text-sm text-gray-500 mb-6">
        {formatDate(report.report_date, i18n.language)} — {report.turno === 'tarde' ? <span className="inline-flex items-center gap-1.5 align-middle"><Sunset className="h-4 w-4 text-amber-600" aria-hidden="true" />{t('reports.turnoTarde')}</span> : <span className="inline-flex items-center gap-1.5 align-middle"><Moon className="h-4 w-4 text-indigo-600" aria-hidden="true" />{t('reports.turnoNoite')}</span>}
      </p>

      {/* Items by category */}
      {Array.from(itemsByCategory.entries()).map(([catKey, group]) => {
        // Recebimento is printed once, from the mirror, below every other group: a report made after the
        // cutover stores no rows for it, so the group may not even exist.
        if (group.categoryId === ERP_RECEIPT_CATEGORY_ID && erpReceipts) return null;
        return (
        <Card key={catKey} className="mb-4">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold text-gray-700">
              {group.displayCatName}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1">
              {group.items.map((item) => {
                const displayName = isSpanish && item.task_name_es ? item.task_name_es : item.task_name;
                const hasSelectedProducts = item.selectedProducts && item.selectedProducts.length > 0;
                return (
                  <li
                    key={item.task_id}
                    className="py-1 border-b border-gray-50 last:border-0"
                  >
                    <div className="flex items-center gap-2 text-sm">
                      <span
                        className={`flex-shrink-0 ${
                          item.checked ? 'text-green-600' : 'text-gray-300'
                        }`}
                      >
                        {item.checked ? <CheckSquare className="h-5 w-5" aria-hidden="true" /> : <Square className="h-5 w-5" aria-hidden="true" />}
                      </span>
                      <span
                        className={
                          item.checked ? 'text-gray-800' : 'text-gray-400'
                        }
                      >
                        {displayName}
                      </span>
                    </div>
                    {item.checked && hasSelectedProducts && (
                      <ul className="pl-6 mt-1 space-y-0.5 list-disc text-xs text-gray-500">
                        {item.selectedProducts!.map((prod) => (
                          <li key={prod}>{prod}</li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
        );
      })}

      {erpReceipts && (
        <Card className="mb-4" data-testid="report-receipts-card">
          <CardContent className="pt-6">
            <ReceiptsSection date={report.report_date} readOnly />
          </CardContent>
        </Card>
      )}

      {/* Temperatures */}
      {report.temperatures.length > 0 && (
        <Card className="mb-4">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold text-gray-700">
              <span className="inline-flex items-center gap-1.5"><Thermometer className="h-4 w-4" aria-hidden="true" />{t('reports.temperaturesSection')}</span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1">
              {report.temperatures.map((t, i) => {
                const displayLocation = isSpanish && t.location_es ? t.location_es : t.location;
                return (
                  <li key={i} className="text-sm text-gray-700">
                    {displayLocation}: <span className="font-medium">{t.value}°C</span>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      )}

      <Card className="mb-4" data-testid="report-massas-card">
        <CardContent className="pt-6">
          <MassasReportSection date={report.report_date} />
        </CardContent>
      </Card>

      {/* The day's exits, for the same date the report covers: their own card, so two records never read as one. */}
      <SalidaReportSection date={report.report_date} />



      {/* Notes */}
      {report.notes && (
        <Card className="mb-4">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold text-gray-700">
              <span className="inline-flex items-center gap-1.5"><FileText className="h-4 w-4" aria-hidden="true" />{t('reports.notesLabel')}</span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-gray-700 whitespace-pre-wrap">
              {report.notes}
            </p>
          </CardContent>
        </Card>
      )}

      {/* Photos Gallery */}
      <Card className="mb-4">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-semibold text-gray-700 flex items-center gap-2">
            <LucideImage className="h-4 w-4" />
            {t('reports.photosSection')}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {photos.length === 0 ? (
            <p className="text-sm text-gray-400">{t('reports.photosEmpty')}</p>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
              {photos.map((photo) => {
                const imgUrl = apiUrl(photo.publicUrl ?? photo.url ?? `/reports/photos/${photo.id}`);
                return (
                  <a
                    key={photo.id}
                    href={imgUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block aspect-square rounded-md overflow-hidden border border-gray-200 hover:border-blue-400 transition-colors"
                  >
                    <img
                      src={imgUrl}
                      alt={`Photo ${photo.id}`}
                      className="w-full h-full object-cover"
                      loading="lazy"
                    />
                  </a>
                );
              })}
            </div>
          )}
          {report.report_date === saoPauloToday() && (report.readOnly ?? !report.canEdit) && (
            <Link
              to={`/reports/${report.id}/edit#report-photos`}
              className={buttonVariants({ variant: 'outline', size: 'sm', className: 'mt-3' })}
              data-testid="report-add-photo-link"
            >
              {t('reports.photoUploadLabel')}
            </Link>
          )}
        </CardContent>
      </Card>

      {/* Meta info */}
      <Card className="mb-6">
        <CardContent className="pt-4">
          <div className="text-xs text-gray-400 space-y-1">
            <p>
              {t('reports.createdBy')}: {report.user.display_name}
            </p>
            <p>
              {t('reports.createdAt')}: {formatDateTime(report.created_at, i18n.language)}
            </p>
            {report.updated_at !== report.created_at && (
              <p>
                {t('reports.updatedAt')}: {formatDateTime(report.updated_at, i18n.language)}
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Action buttons */}
      <div className="flex flex-row w-full sm:w-auto justify-end gap-2 mb-8">
        {report.canEdit && (
          <Link to={`/reports/${report.id}/edit`} className="flex-1 sm:flex-initial">
            <Button
              variant="outline"
              className="w-full h-11 px-2 sm:px-6 text-xs sm:text-base gap-1 sm:gap-2"
              data-testid="edit-report-btn"
            >
              <LucidePencil className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              {t('reports.editTitle')}
            </Button>
          </Link>
        )}
        <Button
          onClick={handleExportPdf}
          disabled={pdfLoading || report.temperatures.length === 0}
          className="flex-1 sm:flex-initial h-11 px-2 sm:px-6 text-xs sm:text-base gap-1 sm:gap-2"
          data-testid="export-pdf-btn"
        >
          <LucideFileDown className={`h-3.5 w-3.5 sm:h-4 sm:w-4 ${pdfLoading ? 'animate-spin' : ''}`} />
          {t('reports.exportPdf')}
        </Button>
        <Button
          onClick={() => setShowExport(true)}
          disabled={report.temperatures.length === 0}
          className="flex-1 sm:flex-initial h-11 px-2 sm:px-6 text-xs sm:text-base gap-1 sm:gap-2"
          data-testid="export-whatsapp-btn"
        >
          <LucideSend className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
          {t('reports.exportWhatsApp')}
        </Button>
      </div>

      {/* Export Preview Dialog */}
      <ExportPreview
        reportId={report.id}
        open={showExport}
        onClose={() => setShowExport(false)}
      />
    </div>
  );
}
