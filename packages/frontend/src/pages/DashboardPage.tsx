import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../contexts/AuthContext';
import { isSalidaVisible } from '../lib/salida';
import { shareOrCopy } from '../lib/whatsapp';
import { activeScheduleLink } from '../lib/active-schedule-link';
import { Card, CardContent } from '../components/ui/card';
import { LoadingSpinner } from '../components/ui/loading-spinner';
import { ModuleHelpModal } from '../components/ui/ModuleHelpModal';
import { InlineMessage } from '../components/ui/inline-message';
import { formatLocalizedDate } from '../lib/date';

interface DashboardSummary {
  reportsToday: number;
  schedulesTomorrow: number;
  activeScheduleDate: string;
  activeScheduleBatchDate: string | null;
  activeScheduleCount: number;
  activeUsers: number;
  reportsTotal: number;
  schedulesTotal: number;
  latestReportId: number | null;
  /** Lo decide el servidor: dueño o administrador del reporte de hoy. */
  latestReportCanEdit: boolean;
  /** Lo mismo para el lote de carga que la tarjeta del cronograma muestra. */
  activeScheduleCanEdit: boolean;
  higieneDone: number;
  higieneTotal: number;
  recepcionDone: number;
  recepcionSynced: boolean;
}

interface SummaryCardProps {
  /** Acciones de la tarjeta; si existen, la tarjeta no se envuelve en un enlace. */
  actions?: React.ReactNode;
  title: string;
  value: React.ReactNode;
  icon: React.ReactNode;
  /** The card's single door, when it has one. Never combined with links inside `value`. */
  to?: string;
  testId?: string;
}

/**
 * One card of the dashboard, with at most one way in.
 *
 * A card that wraps its body in a link and then carries another link inside is a link inside a link: the
 * browser flattens the anchors and the inner one stops being its own target, which is how the masas card used
 * to hand the same destination to "Ver historial" as to the card itself. So a card is either a single door --
 * `to` -- or a plain surface whose body holds the two doors it needs, and never both.
 */
function SummaryCard({ title, value, icon, to, testId, actions }: SummaryCardProps) {
  const body = (
    <CardContent className="pt-6">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-gray-500">{title}</p>
          <div className="mt-1">{value}</div>
        </div>
        <span className="text-3xl" aria-hidden="true">{icon}</span>
      </div>
    </CardContent>
  );

  // Con acciones adentro la tarjeta deja de ser un enlace: un ancla dentro de otra la gana el navegador y el
  // toque termina en el destino equivocado.
  if (to && !actions) {
    return (
      <Card className="border transition-all duration-200 hover:scale-[1.02] hover:border-gray-300 hover:shadow-md" data-testid={testId}>
        <Link to={to} className="block no-underline">
          {body}
        </Link>
      </Card>
    );
  }

  return (
    <Card data-testid={testId}>
      {to ? (
        <Link to={to} className="block no-underline">
          {body}
        </Link>
      ) : (
        body
      )}
      {actions && (
        <div className="flex flex-wrap items-center gap-3 px-6 pb-4">
          {actions}
        </div>
      )}
    </Card>
  );
}

/** One count of the summary panel: a name and its number, at the same size, one per line. */
function SummaryRow({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm" data-testid={testId}>
      <span className="text-gray-600">{label}</span>
      <span className="font-semibold tabular-nums text-gray-900">{value}</span>
    </div>
  );
}

export function DashboardPage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [shareNote, setShareNote] = useState('');

  /**
   * Sends the active schedule's own text: the batch date the summary carries is what the export takes,
   * and the message it renders is the one that announces the day the card is showing.
   */
  async function handleShareActiveSchedule() {
    const batchDate = summary?.activeScheduleBatchDate;
    if (!batchDate) return;
    setShareNote('');
    try {
      const data = await api.get<{ text: string }>(`/loading/export?date=${batchDate}`);
      const outcome = await shareOrCopy(data.text);
      if (outcome === 'copied') setShareNote(t('loading.shareCopied'));
      else if (outcome === 'failed') setShareNote(t('loading.shareUnavailable'));
    } catch {
      setShareNote(t('loading.exportError'));
    }
  }

  // One decision, one place: which day the card opens and what it calls that door. The rule and the
  // reason it takes the batch date live in the pure module, with its own tests.
  const scheduleLink = activeScheduleLink(summary);

  useEffect(() => {
    let cancelled = false;

    async function fetchSummary() {
      try {
        const data = await api.get<DashboardSummary>('/dashboard/summary');
        if (!cancelled) {
          setSummary(data);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : t('dashboard.loadingError')
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    fetchSummary();

    return () => {
      cancelled = true;
    };
  }, [t]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <LoadingSpinner />
      </div>
    );
  }

  if (error) {
    return (
      <InlineMessage tone="error" className="p-4">
        <p className="font-medium">{t('dashboard.loadingError')}</p>
        <p className="mt-1">{error}</p>
      </InlineMessage>
    );
  }

  return (
    <div>
      <div className="mb-4 flex items-center justify-between gap-2">
        <h3 className="min-w-0 text-lg font-semibold text-gray-800">
          {t('dashboard.overview')}
        </h3>
        <div className="shrink-0">
          <ModuleHelpModal
            title={t('moduleHelp.dashboard.title')}
            subtitle={t('moduleHelp.dashboard.subtitle')}
            description={t('moduleHelp.dashboard.description')}
            sections={t('moduleHelp.dashboard.sections', { returnObjects: true }) as any}
          />
        </div>
      </div>

      {/* Siete tarjetas para quien está en la beta de Salida y seis para el resto, en el orden del teléfono:
          lo que se hace hoy, el cronograma que corre, las masas, la salida, las dos calculadoras y la app que
          se comparte. Y tres columnas en escritorio, no cinco: seis tarjetas en una grilla de cinco dejan una
          sola huérfana en la segunda fila. */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <SummaryCard
          title={t('dashboard.reportsToday')}
          testId="dashboard-card-reports"
          value={
            summary ? (
              <div className="space-y-0.5 text-xs font-medium text-gray-700 sm:text-sm">
                <div>{t('dashboard.higieneCount', { done: summary.higieneDone })}</div>
                <div>{t('dashboard.recepcionCount', { done: summary.recepcionDone })}</div>
              </div>
            ) : (
              <span className="text-3xl font-bold text-blue-600">--</span>
            )
          }
          icon="📋"
          // La tarjeta abre la tarjeta de compartir del último reporte, que es lo que se hace con él; sin
          // reporte, la lista. El detalle completo sigue a un clic adentro de esa vista.
          to={summary?.latestReportId ? `/reports/${summary.latestReportId}?share=1` : '/reports'}
          actions={
            summary?.latestReportId ? (
              <>
                <Link
                  to={`/reports/${summary.latestReportId}?share=1`}
                  className="text-xs text-green-700 hover:underline"
                  data-testid="dashboard-report-share"
                >
                  {t('reports.shareWhatsApp')}
                </Link>
                {summary.latestReportCanEdit && (
                  <Link
                    to={`/reports/${summary.latestReportId}/edit`}
                    className="text-xs text-blue-600 hover:underline"
                    data-testid="dashboard-report-edit"
                  >
                    {t('reports.editTitle')}
                  </Link>
                )}
              </>
            ) : null
          }
        />
        <SummaryCard
          title={t('dashboard.activeSchedule')}
          testId="dashboard-card-schedule"
          value={
            <div className="space-y-1">
              <span className="text-3xl font-bold text-green-600">{summary?.activeScheduleCount ?? 0}</span>
              <div className="text-xs text-gray-500" data-testid="active-schedule-date">
                {summary?.activeScheduleDate ? formatLocalizedDate(summary.activeScheduleDate, i18n.language) : ''}
              </div>
              {/*
                The way into the schedule and the way to send it, both on the card: the batch date is the one
                the export takes, and the summary carries it so this link does not have to work it out.
              */}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Link
                  to={
                    summary?.activeScheduleBatchDate
                      ? `/loading?share=1&date=${summary.activeScheduleBatchDate}`
                      : scheduleLink.to
                  }
                  className="text-xs text-blue-600 hover:underline"
                  data-testid="view-active-schedule"
                >
                  {t(scheduleLink.labelKey)}
                </Link>
                <button
                  type="button"
                  onClick={handleShareActiveSchedule}
                  disabled={!summary?.activeScheduleBatchDate}
                  className="text-xs text-green-700 hover:underline disabled:text-gray-400 disabled:no-underline"
                  data-testid="share-active-schedule"
                >
                  {t('dashboard.shareSchedule')}
                </button>
              </div>
              {shareNote && (
                <div className="text-xs text-gray-500" data-testid="active-schedule-share-note">
                  {shareNote}
                </div>
              )}
            </div>
          }
          icon="🚛"
          actions={
            summary?.activeScheduleBatchDate ? (
              <>
                <Link
                  to={`/loading?share=1&date=${summary.activeScheduleBatchDate}`}
                  className="text-xs text-green-700 hover:underline"
                  data-testid="dashboard-share-active-schedule"
                >
                  {t('dashboard.shareSchedule')}
                </Link>
                {summary.activeScheduleCanEdit && (
                  <Link
                    to={`/loading/edit?date=${summary.activeScheduleBatchDate}`}
                    className="text-xs text-blue-600 hover:underline"
                    data-testid="dashboard-active-schedule-edit"
                  >
                    {t('loading.edit')}
                  </Link>
                )}
              </>
            ) : null
          }
        />
        {/* Las masas: la tarjeta no es un enlace porque tiene dos puertas. Envolverla en una y dejar la del
            histórico adentro era un ancla dentro de otra, y el navegador se queda con la de afuera. */}
        <SummaryCard
          title={t('dashboard.massasLaunch')}
          testId="dashboard-card-massas"
          value={
            <div className="space-y-1">
              <span className="text-sm text-gray-500">{t('dashboard.massasLaunchHint')}</span>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Link
                  to="/massas-launch"
                  className="text-xs font-medium text-amber-700 hover:underline"
                  data-testid="dashboard-massas-launch"
                >
                  {t('dashboard.massasLaunchNow')}
                </Link>
                <Link
                  to="/massas-history"
                  className="text-xs font-medium text-amber-700 hover:underline"
                  data-testid="dashboard-massas-history"
                >
                  {t('dashboard.massasHistory')}
                </Link>
              </div>
            </div>
          }
          icon="🍝"
        />
        {/* La salida, para cualquier cuenta con sesión. Como la de masas, no es un enlace sino una superficie con
            dos puertas -- lanzar e histórico --, porque envolverla en un ancla y dejar la otra adentro deja el ancla
            interna sin destino propio. */}
        {isSalidaVisible(user) && (
          <SummaryCard
            title={t('nav.salida')}
            testId="dashboard-card-salida"
            value={
              <div className="space-y-1">
                <span className="text-sm text-gray-500">{t('dashboard.salidaHint')}</span>
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <Link
                    to="/salida"
                    className="text-xs font-medium text-rose-700 hover:underline"
                    data-testid="dashboard-salida-launch"
                  >
                    {t('dashboard.salidaNow')}
                  </Link>
                  <Link
                    to="/salida-history"
                    className="text-xs font-medium text-rose-700 hover:underline"
                    data-testid="dashboard-salida-history"
                  >
                    {t('dashboard.salidaHistory')}
                  </Link>
                </div>
              </div>
            }
            icon={
              <span
                className="flex h-11 w-11 items-center justify-center rounded-xl bg-rose-100 text-xl"
              >
                📤
              </span>
            }
          />
        )}
        <SummaryCard
          title={t('dashboard.stock')}
          testId="dashboard-card-stock"
          value={<span className="text-sm text-gray-500">{t('dashboard.stockHint')}</span>}
          icon="📦"
          to="/stock-calculator"
        />
        <SummaryCard
          title={t('dashboard.assai')}
          testId="dashboard-card-assai"
          value={<span className="text-sm text-gray-500">{t('dashboard.assaiHint')}</span>}
          icon="🧮"
          to="/assai-calculator"
        />
        {/* La puerta de Compartir App: el trabajo de dejar la app en el teléfono del que entra, que en la web
            solo vivía en el menú lateral. Reemplaza a la tarjeta del histórico de contagem, que se alcanza
            desde la calculadora, que es donde se trabaja. */}
        <SummaryCard
          title={t('dashboard.shareApp')}
          testId="dashboard-card-share-app"
          value={<span className="text-sm text-gray-500">{t('dashboard.shareAppHint')}</span>}
          icon="📲"
          to="/compartir"
        />
      </div>

      {/* Un panel con todas las cuentas, en vez de una tarjeta por número: los tres totales y los dos pares de
          tareas son lo que se lee, no puertas a otro lado, y una tercera parte de la pantalla para cinco
          números era lo que hacía este panel más largo que el trabajo que anuncia. */}
      <Card className="mt-4" data-testid="dashboard-summary">
        <CardContent className="space-y-3 pt-6">
          <h4 className="text-sm font-semibold text-gray-800">{t('dashboard.summaryTitle')}</h4>
          <SummaryRow
            label={t('dashboard.schedulesTotal')}
            value={String(summary?.schedulesTotal ?? 0)}
            testId="dashboard-summary-schedules"
          />
          <SummaryRow
            label={t('dashboard.reportsTotal')}
            value={String(summary?.reportsTotal ?? 0)}
            testId="dashboard-summary-reports"
          />
          <SummaryRow
            label={t('dashboard.activeUsers')}
            value={String(summary?.activeUsers ?? 0)}
            testId="dashboard-summary-users"
          />
          <SummaryRow
            label={t('dashboard.higieneLabel')}
            value={t('dashboard.taskProgress', { done: summary?.higieneDone ?? 0, total: summary?.higieneTotal ?? 0 })}
            testId="dashboard-summary-higiene"
          />
          {/* La recepción se cuenta por mercadería distinta del espejo del ERP; sin sincronización se dice eso,
              porque un 0 se lee como «no llegó nada» cuando en realidad nadie miró. */}
          <SummaryRow
            label={t('dashboard.recepcionLabel')}
            value={
              summary?.recepcionSynced
                ? t('dashboard.goodsProgress', { done: summary.recepcionDone })
                : t('dashboard.recepcionNotSynced')
            }
            testId="dashboard-summary-recepcion"
          />
        </CardContent>
      </Card>

      {/* Deferred modules notice */}
      <div className="mt-8 p-6 bg-white rounded-lg shadow-sm border border-dashed border-gray-300">
        <p className="text-gray-400 text-center text-sm">
          {t('dashboard.deferredNotice')}
        </p>
      </div>
    </div>
  );
}
