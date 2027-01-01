import { useEffect, useMemo, useState, useCallback, type FormEvent } from 'react';
import { useParams, useNavigate, useLocation, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LucideArrowLeft, LucideTrash2, LucideUpload, LucideImage, Moon, Sunset } from 'lucide-react';
import { api, apiUrl, ApiClientError } from '../api/client';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { LoadingSpinner } from '../components/ui/loading-spinner';
import {
  BoxTypeList,
  CategorySection,
  type CategoryType,
  type FormState,
} from '../components/reports/CategorySection';
import { toggleBoxType } from '../lib/report-box-types';
import { reportItems } from '../lib/report-items';
import { changedReportSections, type ReportSections } from '../lib/report-update';
import { readReportProducts, type ReportProducts } from '../lib/report-products';
import { visibleReportCategories } from '../lib/report-categories';
import { ReceiptsSection } from '../components/reports/ReceiptsSection';
import { ReportProgress } from '../components/reports/ReportProgress';
import { ERP_RECEIPT_CATEGORY_ID, usesErpReceipts } from '../lib/receipts';
import { MessageDialog } from '../components/ui/message-dialog';
import { useKeyedIdempotencyIntents, useKeyedSyncGuards, useSyncGuard } from '../lib/use-submission-guard';

interface ReportDetail {
  id: number;
  turno: 'tarde' | 'noite';
  report_date: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
  items: { task_id: number; checked: boolean; task_type: string; selectedProducts?: string[] }[];
  temperatures: { location: string; readingIndex?: number; value: number }[];
  readOnly?: boolean;
  canEdit?: boolean;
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

interface PendingPhoto {
  id: string;
  file: File;
  previewUrl: string;
}

const MAX_PHOTOS = 5;
const MAX_PHOTO_SIZE = 5 * 1024 * 1024;
// An iPhone camera writes HEIC/HEIF, and the backend stores both since schema revision 12: refusing them here
// would turn a photo the server accepts into an "invalid format" the operator cannot explain.
const ALLOWED_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

import { saoPauloToday } from '../lib/date.js';

function isEditWindowExpired(reportDate: string): boolean {
  const now = new Date();
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(now);
  const year = parts.find(p => p.type === 'year')?.value || '';
  const month = parts.find(p => p.type === 'month')?.value || '';
  const day = parts.find(p => p.type === 'day')?.value || '';
  const todayStr = `${year}-${month}-${day}`; // "YYYY-MM-DD"
  const [y, m, d] = todayStr.split('-').map(Number);
  const todayDate = new Date(Date.UTC(y, m - 1, d));
  todayDate.setUTCDate(todayDate.getUTCDate() - 1);
  const yYesterday = todayDate.getUTCFullYear();
  const mYesterday = String(todayDate.getUTCMonth() + 1).padStart(2, '0');
  const dYesterday = String(todayDate.getUTCDate()).padStart(2, '0');
  const yesterdayStr = `${yYesterday}-${mYesterday}-${dYesterday}`;
  return reportDate < yesterdayStr;
}

function buildReportTemperatures(
  categories: readonly CategoryType[],
  temperatures: FormState['temperatures'],
): ReportSections['temperatures'] {
  return categories
    .flatMap((category) => category.tasks)
    .filter((task) => task.task_type === 'temperature')
    .flatMap((task) =>
      Array.from({ length: task.temperature_readings }, (_, index) => ({
        location: task.name_pt,
        readingIndex: index + 1,
        value: Number(temperatures[task.id]?.[index]),
      })),
    );
}

export function ReportEditPage() {
  const { t, i18n } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { hash } = useLocation();

  const [report, setReport] = useState<ReportDetail | null>(null);
  const [categories, setCategories] = useState<CategoryType[]>([]);
  // The list the form draws. `categories` stays raw because the payload is built from it: a report that already
  // answered the Quadrada task keeps that row when it is saved again, even though the question is not asked here.
  const visibleCategories = useMemo(() => visibleReportCategories(categories), [categories]);
  // The offer the server keeps; null means it could not be read, and the product blocks say so.
  const [products, setProducts] = useState<ReportProducts | null>(null);
  const [turno, setTurno] = useState<'tarde' | 'noite'>('tarde');
  const [notes, setNotes] = useState('');
  const [form, setForm] = useState<FormState>({
    items: {},
    temperatures: {},
    selectedProducts: {},
  });
  const [initialSections, setInitialSections] = useState<ReportSections | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const submitGuard = useSyncGuard();
  const photoIntents = useKeyedIdempotencyIntents();
  const photoGuards = useKeyedSyncGuards();
  const [error, setError] = useState('');
  // Lo que responde el guardado va en una ventana; el error de carga, en la pantalla.
  const [actionMessage, setActionMessage] = useState('');
  const [actionTitle, setActionTitle] = useState('');
  const [readOnly, setReadOnly] = useState(false);
  const [canManagePhotos, setCanManagePhotos] = useState(false);

  // Photo state
  const [photos, setPhotos] = useState<ReportPhoto[]>([]);
  const [uploading, setUploading] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const [pendingPhotos, setPendingPhotos] = useState<PendingPhoto[]>([]);

  useEffect(() => {
    if (error) {
      const timer = setTimeout(() => setError(''), 10000);
      return () => clearTimeout(timer);
    }
  }, [error]);

  useEffect(() => {
    if (photoError) {
      const timer = setTimeout(() => setPhotoError(''), 10000);
      return () => clearTimeout(timer);
    }
  }, [photoError]);

  useEffect(() => () => {
    pendingPhotos.forEach((photo) => URL.revokeObjectURL(photo.previewUrl));
  }, [pendingPhotos]);

  // ---- Fetch report + reference data ----
  useEffect(() => {
    if (!id) return;
    let cancelled = false;

    async function load() {
      try {
        const [reportData, catData, photosData, productData] = await Promise.all([
          api.get<{ report: ReportDetail }>(`/reports/${id}`),
          api.get<{ categories: CategoryType[] }>('/reports/categories'),
          api.get<{ photos: ReportPhoto[] }>(`/reports/${id}/photos`),
          // Asked on its own: an offer the server could not give leaves the product blocks saying so, and
          // does not take the report the operator came to read down with it.
          api.get<unknown>('/reports/products').catch(() => null),
        ]);

        if (cancelled) return;

        const r = reportData.report;
        setReport(r);
        setCategories(catData.categories);
        setProducts(readReportProducts(productData));
        setTurno(r.turno);
        setNotes(r.notes ?? '');
        setPhotos(photosData.photos);

        setReadOnly(r.readOnly ?? !r.canEdit);
        // Día del reporte contra hoy en la planta: es lo que decide si la evidencia se puede tocar.
        setCanManagePhotos(r.report_date === saoPauloToday());

        // Parse report data into FormState
        const items: Record<number, boolean> = {};
        const temperatures: Record<number, string[]> = {};
        const selectedProducts: Record<number, string[]> = {};

        for (const item of r.items) {
          items[item.task_id] = item.checked;
          if (item.selectedProducts) {
            selectedProducts[item.task_id] = item.selectedProducts;
          }
        }

        for (const temp of r.temperatures) {
          // Match temperature by location name to task ID
          const task = catData.categories
            .flatMap((c) => c.tasks)
            .find((t) => t.name_pt === temp.location);
          if (task) {
            const readings = temperatures[task.id] ?? [];
            readings[(temp.readingIndex ?? 1) - 1] = String(temp.value);
            temperatures[task.id] = readings;
          }
        }

        const loadedForm: FormState = { items, temperatures, selectedProducts };
        setForm(loadedForm);
        setInitialSections({
          turno: r.turno,
          notes: r.notes?.trim() || null,
          items: reportItems(catData.categories, loadedForm),
          temperatures: buildReportTemperatures(catData.categories, loadedForm.temperatures),
        });
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : t('reports.loadError'));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => { cancelled = true; };
  }, [id, t]);



  useEffect(() => {
    if (!loading && report && hash === '#report-photos') {
      document.getElementById('report-photos')?.scrollIntoView?.({ block: 'start' });
    }
  }, [loading, report, hash]);

  // ---- Form handlers (only active when not read-only) ----
  const handleItemChange = useCallback(
    (taskId: number, checked: boolean) => {
      if (readOnly) return;
      setForm((prev) => ({
        ...prev,
        items: { ...prev.items, [taskId]: checked },
      }));
    },
    [readOnly]
  );

  /** Same rule as the generator's, from `lib/report-box-types.ts`: both screens build the same body. */
  const handleBoxTypeChange = useCallback(
    (categoryId: number, enabled: boolean) => {
      if (readOnly) return;
      const tasks = categories.filter((category) => category.id === categoryId).flatMap((category) => category.tasks);
      setForm((prev) => toggleBoxType(prev, tasks, categoryId, enabled));
    },
    [categories, readOnly],
  );

  const handleSelectedProductsChange = useCallback(
    (taskId: number, products: string[]) => {
      if (readOnly) return;
      setForm((prev) => ({
        ...prev,
        items: { ...prev.items, [taskId]: products.length > 0 },
        selectedProducts: { ...prev.selectedProducts, [taskId]: products },
      }));
    },
    [readOnly]
  );

  const handleTemperatureChange = useCallback(
    (taskId: number, readingIndex: number, value: string) => {
      if (readOnly) return;
      setForm((prev) => ({
        ...prev,
        temperatures: {
          ...prev.temperatures,
          [taskId]: Array.from({ length: Math.max(readingIndex, prev.temperatures[taskId]?.length ?? 0) }, (_, index) =>
            index === readingIndex - 1 ? value : (prev.temperatures[taskId]?.[index] ?? '')
          ),
        },
      }));
    },
    [readOnly]
  );





  // ---- Photo handlers ----
  async function handlePhotoSelection(files: FileList | null) {
    if (!id || !canManagePhotos || uploading || !files) return;
    setPhotoError('');
    const selected = Array.from(files);
    if (photos.length + pendingPhotos.length + selected.length > MAX_PHOTOS) {
      setPhotoError(t('reports.photoCountError', { max: MAX_PHOTOS }));
      return;
    }

    const validFiles: File[] = [];
    for (const file of selected) {
      if (file.size > MAX_PHOTO_SIZE) {
        setPhotoError(t('reports.photoSizeError'));
        continue;
      }
      if (!ALLOWED_PHOTO_TYPES.includes(file.type)) {
        setPhotoError(t('reports.photoTypeError'));
        continue;
      }
      validFiles.push(file);
    }
    if (validFiles.length === 0) return;

    // El formulario de otro autor no tiene Guardar. La foto de hoy va por su propia ruta,
    // sin intentar editar el reporte ni dejar la evidencia en una cola que nunca se enviará.
    if (readOnly) {
      setUploading(true);
      try {
        for (const file of validFiles) {
          await uploadPhoto({
            id: `${file.name}-${file.size}-${file.lastModified}`,
            file,
            previewUrl: '',
          });
        }
      } catch (err) {
        setPhotoError(err instanceof ApiClientError ? err.message : t('reports.photoUploadError'));
      } finally {
        setUploading(false);
      }
      return;
    }

    const pending = validFiles.map((file) => ({
      id: `${file.name}-${file.lastModified}-${crypto.randomUUID()}`,
      file,
      previewUrl: URL.createObjectURL(file),
    }));
    setPendingPhotos((prev) => [...prev, ...pending]);
  }

  async function uploadPhoto(pendingPhoto: PendingPhoto) {
    const formData = new FormData();
    formData.append('file', pendingPhoto.file);
    const intent = photoIntents(`report-photo:${pendingPhoto.id}`);
    const result = await api.upload<{ photo: ReportPhoto }>(`/reports/${id}/photos`, formData, false, intent.headersFor({
      reportId: id,
      name: pendingPhoto.file.name,
      size: pendingPhoto.file.size,
      lastModified: pendingPhoto.file.lastModified,
    }));
    intent.succeed();
    setPhotos((prev) => [result.photo, ...prev]);
  }

  function removePendingPhoto(photoId: string) {
    setPendingPhotos((prev) => {
      const removed = prev.find((photo) => photo.id === photoId);
      if (removed) URL.revokeObjectURL(removed.previewUrl);
      return prev.filter((photo) => photo.id !== photoId);
    });
  }

  async function uploadPendingPhotos() {
    if (!id || pendingPhotos.length === 0) return;
    setUploading(true);
    try {
      for (const pendingPhoto of pendingPhotos) {
        await uploadPhoto(pendingPhoto);
      }
      pendingPhotos.forEach((photo) => URL.revokeObjectURL(photo.previewUrl));
      setPendingPhotos([]);
    } finally {
      setUploading(false);
    }
  }

  async function handlePhotoDelete(photoId: number) {
    if (!canManagePhotos || readOnly) return;
    const guard = photoGuards(`report-photo-delete:${photoId}`);
    if (!guard.tryAcquire()) return;
    setPhotoError('');

    try {
      await api.del(`/reports/photos/${photoId}`);
      setPhotos((prev) => prev.filter((p) => p.id !== photoId));
    } catch (err: any) {
      setPhotoError(err instanceof ApiClientError ? err.message : t('reports.photoDeleteError'));
    } finally {
      guard.release();
    }
  }

  // ---- Submit ----
  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (readOnly) return;
    if (!submitGuard.tryAcquire()) return;
    setError('');
    setSubmitting(true);

    // Find all active temperature tasks
    const activeTempTasks = categories
      .flatMap((c) => c.tasks)
      .filter((t) => t.task_type === 'temperature');

    const hasMissingTemp = activeTempTasks.some((task) => {
      return Array.from({ length: task.temperature_readings }, (_, index) => form.temperatures[task.id]?.[index])
        .some((value) => value === undefined || value === null || String(value).trim() === '');
    });

    if (hasMissingTemp || activeTempTasks.length === 0) {
      setActionTitle(t('reports.actionSaveFailedReport'));
      setActionMessage(t('reports.temperaturesRequired'));
      setSubmitting(false);
      submitGuard.release();
      return;
    }

    const temperatures = buildReportTemperatures(categories, form.temperatures);

    // Build items: one row per task that is not a temperature, marked or not, so that leaving a task unmarked
    // records the answer instead of deleting its row. The rule is `lib/report-items.ts`'s, shared with the
    // generator.
    const items = reportItems(categories, form);

    const currentSections: ReportSections = {
      turno,
      notes: notes.trim() || null,
      items,
      temperatures,
    };
    const patchBody = changedReportSections(initialSections ?? currentSections, currentSections);

    try {
      await api.patch<{ report: { id: number } }>(`/reports/${id}`, patchBody);
      await uploadPendingPhotos();
      navigate(`/reports/${id}`);
    } catch (err) {
      const message = err instanceof ApiClientError ? err.message : t('reports.updateError');
      setActionTitle(t('reports.actionSaveFailedReport'));
      setActionMessage(message);
      if (pendingPhotos.length > 0) setPhotoError(message);
    } finally {
      setSubmitting(false);
      submitGuard.release();
    }
  }

  // ---- Loading state ----
  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <LoadingSpinner />
      </div>
    );
  }

  if (error && !report) {
    return (
      <div className="p-4 text-red-700 bg-red-50 border border-red-200 rounded-lg">
        <p>{error}</p>
        <Link to="/reports/history" className="text-sm text-blue-600 hover:underline mt-2 inline-block">
          ← {t('reports.backToHistory')}
        </Link>
      </div>
    );
  }

  if (!report) {
    return (
      <div className="p-4 text-red-700 bg-red-50 border border-red-200 rounded-lg">
        <p>{t('reports.notFound')}</p>
        <Link to="/reports/history" className="text-sm text-blue-600 hover:underline mt-2 inline-block">
          ← {t('reports.backToHistory')}
        </Link>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto">
      <div className="flex items-center gap-3 mb-4">
        <Link
          to={`/reports/${id}`}
          className="inline-flex h-11 w-11 items-center justify-center rounded text-gray-500 hover:bg-gray-50 hover:text-gray-700"
          aria-label={t('reports.backToHistory')}
          data-testid="report-edit-back"
        >
          <LucideArrowLeft className="h-5 w-5" />
        </Link>
        <div>
          <h2 className="text-xl font-bold text-gray-800">{t('reports.editTitle')}</h2>
          <p className="text-sm text-gray-500">{t('reports.editDesc')}</p>
        </div>
      </div>

      {readOnly && (
        <div className="mb-4 p-3 text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-md">
          {t(canManagePhotos ? 'reports.readOnly' : 'reports.editWindowExpired')}
        </div>
      )}

      <MessageDialog
        open={actionMessage !== ''}
        title={actionTitle}
        message={actionMessage}
        onClose={() => {
          setActionMessage('');
          setActionTitle('');
        }}
        testId="report-edit-action-message"
      />

      <form onSubmit={handleSubmit} data-testid="report-edit-form" className="pb-[var(--save-bar-clearance)] sm:pb-0">
        {/* Turno selector */}
        <Card className="mb-6">
          <CardHeader className="pb-3">
            <CardTitle>{t('reports.turnoLabel')}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex gap-4">
              <label className={`flex min-h-[44px] items-center gap-2 ${readOnly ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}>
                <input
                  type="radio"
                  name="turno"
                  value="tarde"
                  checked={turno === 'tarde'}
                  onChange={() => !readOnly && setTurno('tarde')}
                  disabled={readOnly}
                  className="h-4 w-4 text-blue-600 focus:ring-blue-500"
                  data-testid="turno-selector-tarde"
                />
                <span className="inline-flex items-center gap-1.5 text-sm text-gray-700"><Sunset className="h-4 w-4 text-amber-600" aria-hidden="true" />{t('reports.turnoTarde')}</span>
              </label>
              <label className={`flex min-h-[44px] items-center gap-2 ${readOnly ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}>
                <input
                  type="radio"
                  name="turno"
                  value="noite"
                  checked={turno === 'noite'}
                  onChange={() => !readOnly && setTurno('noite')}
                  disabled={readOnly}
                  className="h-4 w-4 text-blue-600 focus:ring-blue-500"
                  data-testid="turno-selector-noite"
                />
                <span className="inline-flex items-center gap-1.5 text-sm text-gray-700"><Moon className="h-4 w-4 text-indigo-600" aria-hidden="true" />{t('reports.turnoNoite')}</span>
              </label>
            </div>
          </CardContent>
        </Card>

        <ReportProgress categories={visibleCategories} form={form} />

        {/* Category sections */}
        {visibleCategories.filter((cat) => !cat.parent_category_id).map((cat) => (
          <Card key={cat.id} className="mb-6">
            <CardContent className="pt-6">
              {cat.id === ERP_RECEIPT_CATEGORY_ID && usesErpReceipts(report?.report_date ?? '') ? (
                // Un reporte del día del corte en adelante lee el espejo. Uno anterior conserva sus propias
                // marcas editables: guardar el reporte reescribe sus items, y perderlas sería borrarle la
                // historia a un turno que ya se mandó. El espejo reemplaza el checklist de Recebimento, no
                // las categorías que cuelgan de ella: esas siguen siendo respuestas de este reporte.
                <>
                  <ReceiptsSection date={report?.report_date ?? ''} readOnly />
                  <BoxTypeList
                    childrenCategories={visibleCategories.filter((child) => child.parent_category_id === cat.id)}
                    products={products}
                    form={form}
                    onItemChange={handleItemChange}
                    onTemperatureChange={handleTemperatureChange}
                    onSelectedProductsChange={handleSelectedProductsChange}
                    disabledBoxTypeIds={form.disabledBoxTypeIds}
                    onBoxTypeChange={handleBoxTypeChange}
                    readOnly={readOnly}
                  />
                </>
              ) : (
                <CategorySection
                  category={cat}
                  children={visibleCategories.filter((child) => child.parent_category_id === cat.id)}
                  products={products}
                  form={form}
                  onItemChange={handleItemChange}
                  onTemperatureChange={handleTemperatureChange}
                  onSelectedProductsChange={handleSelectedProductsChange}
                  disabledBoxTypeIds={form.disabledBoxTypeIds}
                  onBoxTypeChange={handleBoxTypeChange}
                  readOnly={readOnly}
                />
              )}
            </CardContent>
          </Card>
        ))}

        {/* Notes */}
        <Card className="mb-6">
          <CardHeader className="pb-3">
            <CardTitle>{t('reports.notesLabel')}</CardTitle>
          </CardHeader>
          <CardContent>
            <textarea
              aria-label={t('reports.notesLabel')}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              disabled={readOnly}
              className="min-h-[44px] w-full rounded-lg border border-gray-300 px-3 py-2 text-base sm:text-sm shadow-sm placeholder:text-gray-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:border-blue-500 resize-y disabled:bg-gray-100 disabled:cursor-not-allowed"
              placeholder={t('reports.notesPlaceholder')}
              data-testid="notes-textarea"
            />
          </CardContent>
        </Card>

        {/* Photo gallery + upload */}
        <Card id="report-photos" className="mb-6 scroll-mt-4">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2">
              <LucideImage className="h-4 w-4" />
              {t('reports.photosSection')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {photos.length > 0 ? (
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 mb-3">
                {photos.map((photo) => (
                  <div key={photo.id} className="relative group aspect-square rounded-md overflow-hidden border border-gray-200">
                    <img
                      src={apiUrl(photo.publicUrl ?? photo.url ?? `/reports/photos/${photo.id}`)}
                      alt={`Photo ${photo.id}`}
                      className="w-full h-full object-cover"
                      loading="lazy"
                    />
                    {canManagePhotos && !readOnly && (
                      <button
                        type="button"
                        onClick={() => handlePhotoDelete(photo.id)}
                        className="absolute right-1 top-1 inline-flex h-11 w-11 items-start justify-end rounded-full opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100"
                        title={t('ui.delete')}
                        aria-label={t('ui.delete')}
                        data-testid="delete-existing-photo-btn"
                      >
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-red-500 text-white">
                          <LucideTrash2 className="h-3 w-3" />
                        </span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-gray-400 mb-3">{t('reports.photosEmpty')}</p>
            )}

            {/* Las fotos son del turno: cualquier cuenta con sesión documenta un reporte de hoy, lo haya escrito
                o no. La ventana de edición del formulario no manda acá, y el pasado queda cerrado. */}
            {canManagePhotos && (
              <div className="space-y-3">
                <p className="text-sm text-gray-500">
                  {t('reports.photoHelp', { count: photos.length + pendingPhotos.length, max: MAX_PHOTOS })}
                </p>
                {pendingPhotos.length > 0 && (
                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                    {pendingPhotos.map((photo) => (
                      <div key={photo.id} className="relative aspect-square rounded-md overflow-hidden border border-gray-200">
                        <img src={photo.previewUrl} alt={photo.file.name} className="w-full h-full object-cover" />
                        <button
                          type="button"
                          onClick={() => removePendingPhoto(photo.id)}
                          className="absolute right-1 top-1 inline-flex h-11 w-11 items-start justify-end rounded-full"
                          title={t('reports.photoRemove')}
                          aria-label={t('reports.photoRemove')}
                          data-testid="remove-pending-photo-btn"
                        >
                          <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-red-500 text-white">
                            <LucideTrash2 className="h-3 w-3" />
                          </span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <label
                    className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg text-sm font-medium transition-colors px-3 text-xs border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 ${
                      uploading || photos.length + pendingPhotos.length >= MAX_PHOTOS ? 'pointer-events-none opacity-50' : 'cursor-pointer'
                    }`}
                  >
                    <LucideUpload className="h-4 w-4" />
                    {uploading ? t('reports.photoUploading') : t('reports.photoUploadLabel')}
                    <input
                      type="file"
                      multiple
                      accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                      className="hidden"
                      disabled={uploading || photos.length + pendingPhotos.length >= MAX_PHOTOS}
                      onChange={(e) => {
                        void handlePhotoSelection(e.target.files);
                        e.target.value = '';
                      }}
                      data-testid="report-photo-input"
                    />
                  </label>
                  {uploading && <LoadingSpinner className="h-4 w-4" />}
                </div>
              </div>
            )}

            {photoError && (
              <p className="mt-2 text-sm text-red-600">{photoError}</p>
            )}
          </CardContent>
        </Card>

        {error && (
          <div className="mb-4 p-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-md">
            {error}
          </div>
        )}

        {!readOnly && (
          <div
            className="fixed inset-x-0 bottom-[var(--daily-nav-height)] z-10 flex justify-end gap-3 border-t border-gray-200 bg-white/95 px-4 py-3 backdrop-blur sm:static sm:mb-8 sm:mt-4 sm:border-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none"
            data-testid="report-save-bar"
          >
            <Button type="button" variant="outline" onClick={() => navigate(`/reports/${id}`)}>
              {t('ui.cancel')}
            </Button>
            <Button type="submit" disabled={submitting || uploading} size="lg" data-testid="update-report-btn">
              {submitting || uploading ? t('reports.updating') : t('reports.updateReport')}
            </Button>
          </div>
        )}
      </form>
    </div>
  );
}
