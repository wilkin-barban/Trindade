import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { CloudOff, PackageCheck, RefreshCw, Smartphone, Truck } from 'lucide-react';
import { api } from '../../api/client';
import { Button } from '../ui/button';
import { AeroResultDialog } from '../../pages/massas/AeroResultDialog';
import type { AeroSyncFeedback } from '../../lib/aero-feedback';
import { receiptsSyncFeedback } from '../../lib/aero-feedback';
import {
  aeroSettingsReady,
  loadAeroSettings,
  parseAeroCallback,
  readAeroMovements,
  resolveAeroCallback,
} from '../../lib/aero-integration';
import { confirmAeroMovementsFromTicket, triggerAeroMovementsSync } from '../../lib/aero-mirror';
import { useAeroDeviceGate } from '../../contexts/DeviceContext';
import { clearAeroBridgePending } from '../../lib/aero-watchdog';
import { repairErpText } from '../../lib/aero-text';
import { fetchAeroVaultSettings } from '../../lib/aero-vault';
import { aeroReceiptsAuditEvent, postAeroAuditEvent } from '../../lib/aero-audit';
import { aeroEndpoint, aeroSafeEndpointLabel } from '../../lib/aero-integration';
import { aeroBridgeErrorMessage, aeroMissingSetupMessage, aeroTicketErrorMessage, withAeroBridgeVersionWarning } from '../../lib/aero-truthful-feedback';
import {
  clearAeroReportsMovementsAttempt,
  loadAeroReportsMovementsAttempt,
  saveAeroReportsMovementsAttempt,
} from '../../lib/aero-pending-attempt';
import { formatDateLabel } from '../../lib/date';
import { readReportReceiptsDay, type ReportReceiptsDay } from '../../lib/receipts';

interface ReceiptsSectionProps {
  /** The report's day. The section answers that day, even if it is not today. */
  date: string;
  readOnly?: boolean;
  hideHeader?: boolean;
  refetchKey?: number;
  onSynced?: () => void;
}

/**
 * Recebimento, as the ERP answered it.
 *
 * The section is read-only everywhere: the seats belong to Aero32 and Trindade only copies what the bridge
 * brought. It never estimates and never hides a state -- an empty day, a day nobody synced and a missing
 * mirror table are three different sentences, because they mean three different things to the operator.
 *
 * The sync runs the same bridge the launch screen runs, and comes back here instead of to the launches: the
 * callback URL the shortcut is handed is this page's own route, so the operator never loses the report they
 * were filing. The snapshot is stored whole; what this screen counts is only its lens, the supplies.
 */
export function ReceiptsSection({
  date,
  readOnly = false,
  hideHeader = false,
  refetchKey,
  onSynced,
}: ReceiptsSectionProps) {
  const { t, i18n } = useTranslation();
  const { deviceLimited } = useAeroDeviceGate();
  const location = useLocation();
  const [day, setDay] = useState<ReportReceiptsDay | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [syncResult, setSyncResult] = useState<{
    feedback: AeroSyncFeedback;
    detail: string | null;
  } | null>(null);
  // The callback is consumed once: a re-render must not store the same day again, and a pull-to-refresh in
  // the factory must not replay a result the operator already read.
  const callbackHandled = useRef(false);
  /**
   * Why the bridge came back without the plant.
   *
   * A phone off the factory Wi-Fi answers with `aero_error`, not with a day: saying it here keeps the section
   * honest -- there is nothing to store and nothing to count -- and leaves the sync button where it was.
   */
  const [bridgeError, setBridgeError] = useState<{ message: string; hint: string | null; title?: string } | null>(null);

  const [settings, setSettings] = useState(() => loadAeroSettings());
  const canSync = !readOnly && aeroSettingsReady(settings) && !deviceLimited;

  // The vault is the only authority on whether the ERP password exists; the local settings only say where the
  // plant is and who launches. Without this read a fresh tab would keep the button off on a configured phone.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const vault = await fetchAeroVaultSettings();
        if (cancelled || !vault.configured) return;
        setSettings((current) => ({
          ...current,
          wsUrl: vault.wsUrl ?? current.wsUrl,
          username: vault.username ?? current.username,
          hasPassword: vault.hasPassword,
        }));
      } catch {
        // An unreadable vault leaves the section as it was; the report and its numbers are still readable.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const body = await api.get<unknown>(`/reports/receipts?date=${date}`);
      const parsed = readReportReceiptsDay(body);
      if (!parsed) {
        setDay(null);
        setError(true);
        return;
      }
      setDay(parsed);
    } catch {
      setDay(null);
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [date]);

  useEffect(() => {
    void load();
  }, [load, refetchKey]);

  /**
   * Closes the sync round trip: stores the snapshot the phone brought and counts this screen's lens.
   *
   * `insumos` comes from the mirror, which is the only place that knows the catalogue; counting here would
   * mean a second copy of the rule. A day with masas and no supplies answers zero, never "nothing happened".
   */
  const finishSync = useCallback(
    async (data: unknown, callback?: { attemptId?: string; bridgeVersion?: string }) => {
      const read = readAeroMovements(data);
      // The section stores the day and the log says so: without this line a journey's supply reading is
      // invisible, because the only thing that reached the log was the launch screen's read.
      const passport = {
        date,
        destinationUrl: aeroEndpoint(settings.wsUrl, 'movimentoitem'),
      };
      if (read.status === 'error') {
        void postAeroAuditEvent(
          aeroReceiptsAuditEvent({ ...passport, insumos: 0, error: read.message ?? 'aero_receipts_unreadable' }),
        );
        // La frase del ERP va al registro de auditoría, no a la pantalla: el operario lee una instrucción de
        // planta y el texto crudo (`PDO::prepare(): Argument #1 ($query) cannot be empty`) queda en el log,
        // que es donde sirve.
        setSyncResult({
          feedback: receiptsSyncFeedback({ status: 'error', count: 0 }),
          detail: aeroBridgeErrorMessage(
            {
              code: read.code ?? 'movements_unreadable',
              message: read.message ?? read.detail ?? null,
              endpoint: read.endpoint,
              httpStatus: read.httpStatus,
              side: read.side,
            },
            t,
            {
              subject: formatDateLabel(date),
              endpoint: aeroSafeEndpointLabel(settings.wsUrl, 'movimentoitem'),
            },
          ),
        });
        return;
      }

      try {
        const pending = loadAeroReportsMovementsAttempt();
        const attemptId = callback?.attemptId ?? pending?.attemptId;
        if (!attemptId || (pending && pending.attemptId !== attemptId)) {
          throw new Error('AERO_MOVEMENTS_ATTEMPT_NOT_FOUND');
        }
        const stored = await confirmAeroMovementsFromTicket(attemptId);
        clearAeroReportsMovementsAttempt();
        await load();
        onSynced?.();
        void postAeroAuditEvent(aeroReceiptsAuditEvent({ ...passport, insumos: stored.insumos }));
        setSyncResult({
          feedback: receiptsSyncFeedback({ status: 'ok', count: stored.insumos }),
          detail: withAeroBridgeVersionWarning('', callback, t) || null,
        });
      } catch {
        // The ERP answered and the backend would not store it: a different failure from an unreachable
        // plant, and one the log has to name or the day looks read and is gone.
        void postAeroAuditEvent(aeroReceiptsAuditEvent({ ...passport, insumos: 0, error: 'AERO_SNAPSHOT_REFUSED' }));
        setSyncResult({
          feedback: receiptsSyncFeedback({ status: 'error', count: 0 }),
          detail: t('massas.erp.storeFailedDetail', { count: read.movements.length }),
        });
      }
    },
    [date, load, onSynced, settings.wsUrl, t],
  );

  useEffect(() => {
    if (callbackHandled.current) return;
    void (async () => {
      const pending = loadAeroReportsMovementsAttempt();
      const parsed = await resolveAeroCallback(window.location.search, undefined, {
        expectedAttemptId: pending?.attemptId ?? null,
      });
      if (!parsed) return;
      if (parsed.kind === 'error') {
        // El teléfono volvió sin la planta: no hubo asientos, así que no hay espejo que tocar ni día vacío que
        // mostrar. El aviso dice qué revisar y el botón queda libre para el próximo intento.
        callbackHandled.current = true;
        window.history.replaceState({}, '', `${window.location.pathname}${window.location.hash}`);
        clearAeroBridgePending();
        setBridgeError({
          title: t(
            parsed.code === 'wifi_required' || parsed.code === 'erp_unreachable'
              ? 'massas.aero.wifiRequiredTitle'
              : 'massas.erp.syncErrorTitle',
          ),
          message: withAeroBridgeVersionWarning(
            aeroBridgeErrorMessage(parsed, t, {
              subject: formatDateLabel(date),
              endpoint: aeroSafeEndpointLabel(settings.wsUrl, 'movimentoitem'),
            }),
            parsed,
            t,
          ),
          hint: null,
        });
        return;
      }
      if (parsed.kind !== 'bridge' || parsed.action !== 'movimentos') return;
      callbackHandled.current = true;
      window.history.replaceState({}, '', `${window.location.pathname}${window.location.hash}`);
      clearAeroBridgePending();
      void finishSync(parsed.data, parsed);
    })();
  }, [date, finishSync, settings.wsUrl, t]);

  const handleSync = useCallback(() => {
    if (deviceLimited) {
      setBridgeError({ message: t('aeroDevice.actionBlocked'), hint: null });
      return;
    }
    // Sin red no se puede canjear el ticket: se dice acá y no se abre Scriptable para nada.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setBridgeError({ message: t('massas.aero.offline'), hint: null });
      return;
    }
    void triggerAeroMovementsSync(settings, {
      date,
      callbackPath: location.pathname,
      onAttempt: (attemptId) =>
        saveAeroReportsMovementsAttempt({
          action: 'movimentos',
          attemptId,
          startedAt: Date.now(),
          date,
        }),
      onError: (error) =>
        setBridgeError({
          message:
            error instanceof Error && error.message === 'aero_not_ready'
              ? (aeroMissingSetupMessage(settings, t) ?? t('massas.erp.needSetup'))
              : error instanceof Error && error.message === 'offline'
                ? t('massas.aero.offline')
                : aeroTicketErrorMessage(error, t, formatDateLabel(date)),
          hint: null,
        }),
    });
  }, [date, deviceLimited, location.pathname, settings, t]);

  const syncedAtLabel = useMemo(() => {
    if (!day?.syncedAt) return null;
    const parsed = new Date(day.syncedAt);
    if (Number.isNaN(parsed.getTime())) return null;
    return parsed.toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' });
  }, [day, i18n.language]);

  const title = t('reports.receiptsTitle');

  return (
    <div className="mb-6" data-testid="receipts-section">
      {hideHeader ? (
        <div className="mb-3 border-b border-gray-100 pb-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="flex items-center gap-2 text-sm font-semibold text-gray-800">
              <Truck className="h-4 w-4" />
              <span>{title}</span>
            </h4>
            {syncedAtLabel && (
              <span className="text-xs text-gray-500" data-testid="receipts-synced-at">
                {t('reports.receiptsSyncedAt', { time: syncedAtLabel })}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-gray-600" data-testid="receipts-subtitle">
            {t('reports.receiptsSubtitle')}
          </p>
        </div>
      ) : (
        <div className="mb-3 flex flex-col gap-2 border-b border-gray-200 pb-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h3 className="text-md font-semibold text-gray-800">{title}</h3>
            <p className="mt-1 text-xs text-gray-600" data-testid="receipts-subtitle">
              {t('reports.receiptsSubtitle')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {syncedAtLabel && (
              <span className="text-xs text-gray-500" data-testid="receipts-synced-at">
                {t('reports.receiptsSyncedAt', { time: syncedAtLabel })}
              </span>
            )}
            {!readOnly && (
              <div className="flex w-full items-center gap-2 sm:w-auto">
                <Button
                  type="button"
                  onClick={handleSync}
                  aria-describedby={deviceLimited ? 'aero-device-banner' : undefined}
                  disabled={!canSync}
                  className="min-h-[44px] flex-1 gap-2 text-xs font-semibold sm:flex-none"
                  data-testid="receipts-sync"
                >
                  <Smartphone className="h-4 w-4" />
                  {t('reports.receiptsSync')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void load()}
                  disabled={loading}
                  aria-label={t('reports.receiptsRefresh')}
                  className="min-h-[44px] w-11 shrink-0"
                  data-testid="receipts-refresh"
                >
                  <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
      {!readOnly && !canSync && (
        <p className="mb-3 text-xs text-amber-800" data-testid="receipts-sync-hint">
          {t('reports.receiptsSyncNotConfigured')}
        </p>
      )}

      {loading ? (
        <div
          className="flex items-center gap-2 rounded-lg border border-dashed border-gray-200 bg-gray-50 px-3 py-4 text-sm text-gray-500"
          data-testid="receipts-loading"
        >
          <RefreshCw className="h-4 w-4 animate-spin" />
          {t('reports.receiptsLoading')}
        </div>
      ) : error ? (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800"
          data-testid="receipts-error"
        >
          {t('reports.receiptsError')}
        </div>
      ) : day && !day.migrated ? (
        <div
          className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
          data-testid="receipts-unmigrated"
        >
          <CloudOff className="mt-0.5 h-4 w-4 shrink-0" />
          {t('reports.receiptsUnmigrated')}
        </div>
      ) : day && day.syncedAt === null ? (
        <div
          className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
          data-testid="receipts-pending"
        >
          <p className="flex items-center gap-2 font-semibold">
            <Truck className="h-4 w-4 shrink-0" />
            {t('reports.receiptsPending')}
          </p>
          <p className="mt-1">{t('reports.receiptsPendingHint')}</p>
          {!canSync && (
            <Link
              to="/massas-launch"
              className="mt-2 inline-flex min-h-[44px] items-center gap-1.5 font-semibold text-amber-900 underline underline-offset-2"
              data-testid="receipts-open-massas"
            >
              {t('reports.receiptsOpenMassas')}
            </Link>
          )}
        </div>
      ) : day && day.receipts.length === 0 ? (
        <div
          className="rounded-lg border border-dashed border-gray-200 bg-gray-50 px-3 py-4 text-sm text-gray-500"
          data-testid="receipts-empty"
        >
          {t('reports.receiptsEmpty')}
        </div>
      ) : (
        <ul className="space-y-1.5" data-testid="receipts-list">
          {day?.receipts.map((receipt) => (
            <li
              key={`${receipt.entLan}-${receipt.productCode}`}
              className="rounded-lg border border-gray-200 bg-white p-3"
              data-testid={`receipt-line-${receipt.entLan}-${receipt.productCode}`}
            >
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 text-sm font-semibold text-gray-900 break-words">
                  {repairErpText(receipt.productDesc)}
                </p>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-2 py-0.5 text-xs font-bold text-white tabular-nums">
                  <PackageCheck className="h-3 w-3" />
                  {t('reports.receiptsUnits', { quantity: receipt.quantity })}
                </span>
              </div>
              <p className="mt-1 text-xs text-gray-500 tabular-nums">
                {repairErpText(receipt.operatorName)}
              </p>
            </li>
          ))}
        </ul>
      )}

      <AeroResultDialog
        open={bridgeError !== null}
        tone="error"
        title={bridgeError?.title ?? t('massas.erp.syncErrorTitle')}
        message={bridgeError?.message ?? t('massas.aero.wifiRequired')}
        hint={bridgeError?.hint ?? null}
        onClose={() => setBridgeError(null)}
        testId="receipts-bridge-error-modal"
      />

      <AeroResultDialog
        open={syncResult !== null}
        tone={syncResult?.feedback.tone ?? 'ok'}
        title={t(syncResult?.feedback.titleKey ?? 'reports.receiptsSyncTitle')}
        message={t(syncResult?.feedback.messageKey ?? 'reports.receiptsSyncError', {
          count: syncResult?.feedback.count ?? 0,
        })}
        hint={syncResult?.detail ?? null}
        onClose={() => setSyncResult(null)}
        testId="receipts-sync-result-modal"
      />
    </div>
  );
}
