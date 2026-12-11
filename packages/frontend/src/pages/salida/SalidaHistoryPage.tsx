import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ClipboardX, RefreshCw } from 'lucide-react';
import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { Button } from '../../components/ui/button';
import { LoadingSpinner } from '../../components/ui/loading-spinner';
import { HistoryDayPanel, type HistoryDay } from '../../components/ui/HistoryDayPanel';
import { ModuleHelpModal, type HelpSection } from '../../components/ui/ModuleHelpModal';
import { SalidaBlockFilter, SalidaMovementCard } from '../../components/salida/SalidaMovementCard';
import { SalidaWhatsAppShare } from '../../components/salida/SalidaWhatsAppShare';
import { MessageDialog } from '../../components/ui/message-dialog';
import { ConfirmDialog } from '../../components/ui/confirm-dialog';
import { aeroSettingsReady, type AeroSettings } from '../../lib/aero-integration';
import { fetchAeroVaultSettings } from '../../lib/aero-vault';
import { lastSyncLabel, readAeroMovementsSnapshot, triggerAeroMovementsSync } from '../../lib/aero-mirror';
import { SalidaReportSection, type SalidaReportDay } from '../../components/reports/SalidaReportSection';
import { salidaOffersDelete, salidaOffersResend, salidaOutboxIsOwed } from '../../lib/salida';
import {
  SalidaSuccessDialog,
  type SalidaErpOutcome,
} from '../../components/salida/SalidaSuccessDialog';
import { formatDateLabel, saoPauloDaysAgo, saoPauloToday } from '../../lib/date';
import {
  aeroBridgeCallbackFor,
  buildAeroBridgeTriggerUrl,
  buildAeroMovementsSnapshot,
  readAeroMovements,
  resolveAeroCallback,
} from '../../lib/aero-integration';
import { readAeroBatchResult } from '../../lib/aero-feedback';
import { markAeroBridgePending } from '../../lib/aero-watchdog';
import { aeroAttemptDate, clearAeroPendingAttempt, loadAeroPendingAttempt, reserveSalidaAttempt, saveAeroPendingAttempt } from '../../lib/aero-pending-attempt';
import { aeroAttemptHeaders, newAeroAttempt, postAeroAuditEvent } from '../../lib/aero-audit';
import { requestAeroBridgeTicket } from '../../lib/aero-vault';
import {
  SALIDA_TICKET_REFUSED,
  buildSalidaPayloads,
  buildSalidaTrips,
  clearSalidaLastMovement,
  clearSalidaOutbox,
  filterSessionMovements,
  isSalidaReadOnly,
  readSalidaLastMovement,
  readSalidaOutbox,
  recordSalidaErpResult,
  salidaActionableErrorMessage,
  salidaBatchToDialogOutcome,
  salidaBatchToErpStatus,
  salidaDaySummaryText,
  salidaErpOnlySeats,
  salidaPhotoFiles,
  salidaReadRequestedEvent,
  salidaReadResultEvent,
  salidaSummaryText,
  salidaSyncRequestedEvent,
  salidaSyncResultEvent,
  salidaTimeLabel,
  shareSalida,
  writeSalidaLastMovement,
  writeSalidaOutbox,
  type SalidaBlock,
  type SalidaMovement,
  type SalidaErpOnlySeat,
  type SalidaOutbox,
} from '../../lib/salida';

function hasConfirmedSalidaPriorTrip(
  movement: Pick<SalidaMovement, 'erp'> | null | undefined,
  queued: SalidaOutbox | null | undefined,
): boolean {
  return (
    movement?.erp?.status === 'partial' ||
    movement?.erp?.status === 'sent' ||
    queued?.retryState === 'ready'
  );
}

function nextSalidaOutboxOnFailure(
  queued: SalidaOutbox,
  retryState: 'ready' | 'review' | undefined,
): SalidaOutbox {
  return {
    movementId: queued.movementId,
    date: queued.date,
    trips: queued.trips,
    startedAt: queued.startedAt,
    ...(retryState !== undefined ? { retryState } : {}),
  };
}

/** One day of the history, as `GET /api/salida/history` serves it. */
// A movements read from Salida must never replace or consume Massas' pending bridge attempt.
const SALIDA_MOVEMENTS_ATTEMPT_KEY = 'trindade.aero.salida-movimentos-attempt.v1';
const salidaMovementsStorage = {
  getItem: () => localStorage.getItem(SALIDA_MOVEMENTS_ATTEMPT_KEY),
  setItem: (_key: string, value: string) => localStorage.setItem(SALIDA_MOVEMENTS_ATTEMPT_KEY, value),
  removeItem: () => localStorage.removeItem(SALIDA_MOVEMENTS_ATTEMPT_KEY),
};

export interface SalidaHistoryDay {
  date: string;
  total_units: number;
  movements: SalidaMovement[];
}

/**
 * The history of the exits: read-only, by day and by block, with the company's answer next to each card.
 *
 * One thing this screen is allowed to do and does: `Reenviar ao ERP`, which only a movement the ERP never
 * confirmed offers. The day's ERP read is not here -- it belongs to the report -- and nothing edits or deletes: an
 * exit that reached Trindade is a record.
 */
function useOptionalAuth() {
  try {
    return useAuth();
  } catch {
    return { user: null };
  }
}

export function SalidaHistoryPage() {
  const { t } = useTranslation();
  const { user } = useOptionalAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();

  const today = useMemo(() => saoPauloToday(), []);
  const [days, setDays] = useState<{ loading: boolean; failed: boolean; list: SalidaHistoryDay[] }>({
    loading: true,
    failed: false,
    list: [],
  });
  const [block, setBlock] = useState<SalidaBlock | 'all'>('all');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [resendingId, setResendingId] = useState<number | null>(null);
  const [outbox, setOutbox] = useState<SalidaOutbox | null>(null);
  /** The dialog the return of a resend shows, the same one the launch screen shows. */
  const [success, setSuccess] = useState<{
    movement: SalidaMovement | null;
    erp: SalidaErpOutcome;
    message: string | null;
  } | null>(null);

  const SALIDA_PHONE_STORAGE_KEY = 'trindade.salida.whatsapp-phone.v1';
  const [phone, setPhoneState] = useState<string>(() => {
    try {
      return localStorage.getItem(SALIDA_PHONE_STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [copyNote, setCopyNote] = useState('');

  const setPhone = useCallback((val: string) => {
    setPhoneState(val);
    try {
      localStorage.setItem(SALIDA_PHONE_STORAGE_KEY, val);
    } catch {
      /* storage blocked */
    }
  }, []);

  const asked = params.get('date');
  const isRealPastOrToday = (candidate: string | null | undefined): candidate is string => {
    if (!candidate || !/^\d{4}-\d{2}-\d{2}$/.test(candidate)) return false;
    if (candidate > today) return false;
    const [y, m, d] = candidate.split('-').map(Number);
    if (y < 2000 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    const parsed = new Date(Date.UTC(y, m - 1, d));
    return parsed.getUTCFullYear() === y && parsed.getUTCMonth() === m - 1 && parsed.getUTCDate() === d;
  };

  const date = isRealPastOrToday(asked) ? asked : today;
  const isReadOnly = isSalidaReadOnly(date, today);

  // El sync del espejo es del día de hoy y no escribe en Trindade: lee las salidas que el ERP registró -- las de
  // otros operarios incluidas -- y el bloque del Relatório las muestra. El pasado se queda con el share solo.
  const [erpSyncing, setErpSyncing] = useState(false);
  const erpSyncStarting = useRef(false);
  const processingMovements = useRef<string | null>(null);
  const [erpNote, setErpNote] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);
  const [erpRefetchKey, setErpRefetchKey] = useState(0);
  const [erpOnly, setErpOnly] = useState<{ date: string; seats: SalidaErpOnlySeat[] } | null>(null);
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);

  useEffect(() => {
    let active = true;
    setErpOnly(null);
    void api.get<unknown>(`/salida/erp-only?date=${date}`).then((body) => {
      if (active) setErpOnly({ date, seats: salidaErpOnlySeats(body, date) });
    }).catch(() => {
      if (active) setErpOnly(null);
    });
    return () => { active = false; };
  }, [date, erpRefetchKey, historyRefreshKey]);
  // El día que leyó la sección del ERP, para sumarlo al mensaje sin pedirlo dos veces.
  const [erpDay, setErpDay] = useState<SalidaReportDay | null>(null);
  // La última lectura del espejo de ese día, como la muestra el Histórico de Masas.
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [erpSnapshotCount, setErpSnapshotCount] = useState<number>(0);

  const loadLastSync = useCallback(async (targetDate: string) => {
    try {
      const body = await api.get<unknown>(`/integration/aero/movements?date=${targetDate}`);
      const snapshot = readAeroMovementsSnapshot(body);
      setLastSync(snapshot?.syncedAt ?? null);
      setErpSnapshotCount(snapshot?.movements.length ?? 0);
    } catch {
      // Sin lectura no hay hora que mostrar: el botón sigue ofreciendo la sincronización.
      setLastSync(null);
      setErpSnapshotCount(0);
    }
  }, []);

  const handleSyncErp = useCallback(async () => {
    if (erpSyncing || erpSyncStarting.current) return;
    if (!navigator.locks) {
      setErpNote({ tone: 'error', message: t('salida.erpSyncLockUnavailable') });
      return;
    }
    erpSyncStarting.current = true;
    setErpSyncing(true);
    setErpNote(null);
    const armed = { attempt: null as { action: 'movimentos'; attemptId: string; startedAt: number; date: string } | null };
    try {
      const vault = await fetchAeroVaultSettings();
      if (!vault.configured) {
        setErpNote({ tone: 'error', message: t('salida.erpSyncUnavailable') });
        return;
      }
      const settings: AeroSettings = {
        wsUrl: vault.wsUrl ?? '',
        username: vault.username ?? '',
        hasPassword: vault.hasPassword,
        syncEnabled: true,
        lastSyncAt: null,
      };
      if (!aeroSettingsReady(settings)) {
        setErpNote({ tone: 'error', message: t('salida.erpSyncUnavailable') });
        return;
      }
      // Reserve the shared attempt while holding the same lock used by this page's callback.
      await navigator.locks.request('trindade:salida-movimentos', async () => {
        const pending = loadAeroPendingAttempt('movimentos', salidaMovementsStorage);
        if (pending && (pending.action !== 'movimentos' || Date.now() - pending.startedAt < 10 * 60 * 1000)) {
          setErpNote({ tone: 'error', message: t('salida.erpCheckError') });
          return;
        }
        if (pending) clearAeroPendingAttempt(salidaMovementsStorage, 'movimentos');
        const attempt = { action: 'movimentos' as const, ...newAeroAttempt(), date };
        armed.attempt = attempt;
        saveAeroPendingAttempt(attempt, salidaMovementsStorage);
        void postAeroAuditEvent(salidaReadRequestedEvent({ date, attempt }));
        const fired = await triggerAeroMovementsSync(settings, {
          date,
          callbackPath: `${location.pathname}?date=${date}&movimentos_attempt=${encodeURIComponent(attempt.attemptId)}`,
          includeExits: true,
        });
        if (!fired && loadAeroPendingAttempt('movimentos', salidaMovementsStorage)?.attemptId === attempt.attemptId) {
          clearAeroPendingAttempt(salidaMovementsStorage, 'movimentos');
          void postAeroAuditEvent(salidaReadResultEvent({ date, attempt, seats: null, error: 'bridge_not_started' }));
        }
        if (!fired) setErpNote({ tone: 'error', message: t('salida.erpCheckError') });
      });
    } catch {
      if (armed.attempt && loadAeroPendingAttempt('movimentos', salidaMovementsStorage)?.attemptId === armed.attempt.attemptId) {
        clearAeroPendingAttempt(salidaMovementsStorage, 'movimentos');
        void postAeroAuditEvent(salidaReadResultEvent({ date, attempt: armed.attempt, seats: null, error: 'bridge_not_started' }));
      }
      setErpNote({ tone: 'error', message: t('salida.erpCheckError') });
    } finally {
      erpSyncStarting.current = false;
      setErpSyncing(false);
      setErpRefetchKey((key) => key + 1);
      await loadLastSync(date);
    }
  }, [date, erpSyncing, loadLastSync, location.pathname, t]);

  const labels = useMemo<Record<SalidaBlock, string>>(
    () => ({
      embalagens: t('salida.blocks.embalagens'),
      bobinas: t('salida.blocks.bobinas'),
      'materia-prima': t('salida.blocks.materia-prima'),
    }),
    [t],
  );

  const load = useCallback(async () => {
    setHistoryRefreshKey((key) => key + 1);
    try {
      const body = await api.get<{ days?: SalidaHistoryDay[] }>('/salida/history');
      if (!Array.isArray(body?.days)) throw new Error(t('salida.historyLoadError'));
      const list = body.days;
      setDays({ loading: false, failed: false, list });
    } catch (error) {
      // A day list that could not be read is said once; the screen keeps whatever it already had instead of
      // turning the whole history into an error page.
      setDays((current) => ({ loading: false, failed: true, list: current.list }));
      setNotice({
        type: 'error',
        message: error instanceof Error ? error.message : t('salida.historyLoadError'),
      });
    }
  }, [t]);

  useEffect(() => {
    void load();
    setOutbox(readSalidaOutbox());
  }, [load]);

  const day = useMemo(
    () => days.list.find((candidate) => candidate.date === date) ?? null,
    [days.list, date],
  );

  const chips = useMemo<HistoryDay[]>(() => {
    const listed = days.list
      .filter((entry) => entry.date <= today)
      .map((entry) => ({ date: entry.date, units: entry.total_units }));
    if (listed.some((entry) => entry.date === today)) return listed;
    return [{ date: today, units: null }, ...listed];
  }, [days.list, today]);

  // El día muestra los movimientos de la cuenta cuando la API devuelve los de varios operarios. El
  // Administrador es la excepción: tiene que ver y reenviar lo de todos, así que filtrarlo a él dejaba su rama
  // de `salidaOffersResend` inalcanzable y el mensaje del día sin las bajas ajenas.
  const dayMovements = useMemo(() => {
    const raw = day?.movements ?? [];
    if (user?.role === 'Administrador') return [...raw];
    return filterSessionMovements(raw, user?.username);
  }, [day, user?.username, user?.role]);

  /**
   * Retirar un borrador que el ERP no confirmó.
   *
   * La confirmación es un paso propio y el resultado se dice en su ventana: la lista cambia debajo, y una franja
   * dentro de ella se lee como parte del día que se está mirando.
   */
  const [deleteTarget, setDeleteTarget] = useState<SalidaMovement | null>(null);
  const [noticeDialog, setNoticeDialog] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);

  const confirmDeleteMovement = useCallback(async () => {
    const target = deleteTarget;
    if (!target) return;
    setDeleteTarget(null);
    try {
      await api.del(`/salida/${target.id}`);
      // Lo que el teléfono debía por ese movimiento se retira con él: si el outbox quedaba, la pantalla seguía
      // anunciando un pendiente de envío que ya no existe.
      clearSalidaOutbox(undefined, target.id);
      setOutbox(readSalidaOutbox());
      if (readSalidaLastMovement()?.id === target.id) clearSalidaLastMovement();
      setNoticeDialog({ tone: 'success', message: t('salida.deleteDone', 'Movimento excluído.') });
      await load();
      setErpRefetchKey((key) => key + 1);
    } catch (error) {
      setNoticeDialog({
        tone: 'error',
        message: error instanceof Error ? error.message : t('salida.deleteFailed', 'Não foi possível excluir o movimento.'),
      });
    }
  }, [deleteTarget, load, t]);

  // Only a successful, unfiltered read of the queued date can settle the local queue.
  useEffect(() => {
    if (!outbox || days.loading || days.failed) return;
    const queuedDay = days.list.find((entry) => entry.date === outbox.date);
    // A missing date in the aggregate is not a day-specific answer. A movement-level ERP verdict
    // also cannot settle individual trips still recorded in the queue.
    if (!queuedDay || !Array.isArray(queuedDay.movements)) return;
    if (queuedDay.movements.some((movement) => movement.id === outbox.movementId)) return;
    const stored = readSalidaOutbox(undefined, outbox.movementId);
    if (stored?.startedAt !== outbox.startedAt) return;
    clearSalidaOutbox(undefined, outbox.movementId);
    setOutbox(readSalidaOutbox());
    if (readSalidaLastMovement()?.id === outbox.movementId) clearSalidaLastMovement();
  }, [outbox, days]);

  const visibleMovements = useMemo(() => {
    if (block === 'all') return dayMovements;
    return dayMovements.filter((movement) => movement.items.some((item) => item.block === block));
  }, [dayMovements, block]);

  const setDate = (next: string) => {
    setParams(next === today ? {} : { date: next }, { replace: true });
  };

  // The shortcut returns either a resend verdict or the day's ERP movements.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const params = new URLSearchParams(location.search);
      const storedMovements = params.get('aero_action') === 'movimentos' && params.get('aero_result') === 'stored';
      const movementAttemptIds = params.getAll('movimentos_attempt');
      const storedAttemptId = movementAttemptIds.length === 1 ? movementAttemptIds[0] : null;
      if (storedMovements && (!storedAttemptId || loadAeroPendingAttempt('movimentos', salidaMovementsStorage)?.attemptId !== storedAttemptId)) {
        setParams({ date }, { replace: true });
        return;
      }
      const callback = await resolveAeroCallback(location.search, {
        get: <T,>(path: string) => api.get<T>(storedMovements ? `${path}&attemptId=${encodeURIComponent(storedAttemptId!)}` : path),
      });
      if (!callback || cancelled) return;

      const answered = params.get('date');
      let answeredDate = isRealPastOrToday(answered) ? answered : date;

      if (callback.kind === 'bridge' && callback.action === 'movimentos') {
        const attemptId = storedAttemptId;
        if (attemptId && processingMovements.current === attemptId) return;
        if (!navigator.locks) {
          setErpNote({ tone: 'error', message: t('salida.erpSyncLockUnavailable') });
          setParams({ date: answeredDate }, { replace: true });
          return;
        }
        processingMovements.current = attemptId;
        await navigator.locks.request('trindade:salida-movimentos', async () => {
          const attempt = loadAeroPendingAttempt('movimentos', salidaMovementsStorage);
          if (!attempt || !attemptId || attempt.attemptId !== attemptId) {
            setParams({ date: answeredDate }, { replace: true });
            return;
          }
          const requestedDate = aeroAttemptDate(attempt, answeredDate);
          const read = readAeroMovements(callback.data);
          if (!isRealPastOrToday(requestedDate) || read.status === 'error' || read.movements.some((movement) => movement.entryDate !== requestedDate)) {
            const detail = read.status === 'error' ? read.message : null;
            setErpNote({ tone: 'error', message: detail || t('salida.erpCheckError') });
            void postAeroAuditEvent(salidaReadResultEvent({ date: requestedDate, attempt, seats: null, error: detail || 'movements_unreadable' }));
          } else {
            answeredDate = requestedDate;
            let saved = false;
            try {
              await api.post('/integration/aero/movements', buildAeroMovementsSnapshot(answeredDate, read.movements), { headers: aeroAttemptHeaders(attempt) });
              saved = true;
            } catch {
              void postAeroAuditEvent(salidaReadResultEvent({ date: answeredDate, attempt, seats: read.movements.length, stored: 0, error: 'snapshot_store_failed' }));
              setErpNote({ tone: 'error', message: t('salida.erpSyncSaveFailed') });
            }
            if (saved) {
              void postAeroAuditEvent(salidaReadResultEvent({ date: answeredDate, attempt, seats: read.movements.length }));
              await loadLastSync(answeredDate);
              setErpRefetchKey((key) => key + 1);
              setErpNote({ tone: 'success', message: t('salida.erpSyncSuccess', { count: read.movements.length }) });
              setParams({ date: answeredDate }, { replace: true });
            }
          }
          // A failed save requires a fresh ERP read; replaying an old response could overwrite a newer snapshot.
          if (loadAeroPendingAttempt('movimentos', salidaMovementsStorage)?.attemptId === attemptId) {
            clearAeroPendingAttempt(salidaMovementsStorage, 'movimentos');
          }
        });
      } else if (callback.kind === 'bridge' && callback.action === 'saida') {
        // A resend comes back here, not to the launch screen: same dialog, same trail, same attempt.
        const attempt = loadAeroPendingAttempt('saida');
        if (!attempt || params.get('saida_attempt') !== attempt.attemptId) {
          setParams({ date: answeredDate }, { replace: true });
          return;
        }
        clearAeroPendingAttempt(undefined, 'saida');

        const lastMovement = readSalidaLastMovement();
        const queued = lastMovement ? readSalidaOutbox(undefined, lastMovement.id) : null;
        const expectedTripPayloads =
          queued?.currentTripPayloads ??
          queued?.trips[0]?.payloads.length ??
          lastMovement?.expectedPayloads ??
          lastMovement?.items.length ??
          1;

        const batchResult = readAeroBatchResult(callback.data, expectedTripPayloads);
        const isComplete =
          batchResult.state === 'complete' ||
          (batchResult.state === 'legacy' && batchResult.ok === batchResult.total);
        const hasRemainingTrips = Boolean(queued && queued.trips.length > 1);
        const priorTripConfirmed = hasConfirmedSalidaPriorTrip(lastMovement, queued);

        const baseOutcome = salidaBatchToDialogOutcome(batchResult.state, batchResult.ok, batchResult.total);
        const erpOutcome = isComplete && hasRemainingTrips ? 'partial' : baseOutcome;
        const baseStatus = salidaBatchToErpStatus(batchResult.state, batchResult.ok, batchResult.total);
        const erpStatus =
          isComplete && hasRemainingTrips
            ? 'partial'
            : baseStatus === 'failed' && priorTripConfirmed
              ? 'partial'
              : baseStatus;

        const movementId = lastMovement?.id ?? queued?.movementId;
        let verdictRefusedOutsideToday = false;
        if (movementId) {
          const recorded = await recordSalidaErpResult(
            movementId,
            { status: erpStatus, message: batchResult.message },
            attempt,
          );
          verdictRefusedOutsideToday = recorded.refusal === 'outside_today';
        }

        if (isComplete) {
          void postAeroAuditEvent(
            salidaSyncResultEvent({ attempt, outcome: 'ok', message: batchResult.message }),
          );
        } else {
          const errorCode =
            batchResult.message ??
            (batchResult.state === 'unreadable'
              ? 'bridge_unreadable'
              : batchResult.state === 'partial'
                ? 'batch_partial'
                : 'batch_failed');
          void postAeroAuditEvent(
            salidaSyncResultEvent({
              attempt,
              outcome: 'error',
              error: errorCode,
              message: batchResult.message,
            }),
          );
        }

        if (verdictRefusedOutsideToday) {
          // El veredicto no quedó en Trindade porque el movimiento es de otro día: la ventana de éxito diría que sí.
          // El operario lee el rechazo con lo que tiene que hacer -- mirar la fecha de la baja, no reenviarla.
          setNotice({ type: 'error', message: t('salida.erpResultOutsideToday') });
        } else {
          setSuccess({ movement: lastMovement, erp: erpOutcome, message: batchResult.message });
        }
        if (isComplete) {
          if (hasRemainingTrips && queued) {
            const remainingTrips = queued.trips.slice(1);
            writeSalidaOutbox({ ...queued, trips: remainingTrips, currentTripPayloads: undefined, retryState: 'ready' });
            setOutbox(readSalidaOutbox());
          } else {
            if (queued) clearSalidaOutbox(undefined, queued.movementId);
            clearSalidaLastMovement();
            setOutbox(readSalidaOutbox());
          }
        } else {
          // Only partial or unreadable bridge responses need manual reconciliation; a clean ok=0 rejection keeps resend enabled.
          if (queued) {
            const needsReview = batchResult.state === 'partial' || batchResult.state === 'unreadable';
            const nextRetryState = needsReview ? 'review' : priorTripConfirmed ? 'ready' : undefined;
            writeSalidaOutbox(nextSalidaOutboxOnFailure(queued, nextRetryState));
          }
          setOutbox(readSalidaOutbox());
        }
        void load();
      } else if (callback.kind === 'error') {
        // The phone came back without the plant. Only a resend can be owed an answer now: reading the day's exits
        // is the report's job, not this history's.
        const syncAttempt = loadAeroPendingAttempt('saida');
        if (syncAttempt && params.get('saida_attempt') === syncAttempt.attemptId) {
          clearAeroPendingAttempt(undefined, 'saida');
          const lastMovement = readSalidaLastMovement();
          const movementId = lastMovement?.id;
          const queued = movementId ? readSalidaOutbox(undefined, movementId) : null;
          const priorTripConfirmed = hasConfirmedSalidaPriorTrip(lastMovement, queued);
          if (queued) {
            writeSalidaOutbox(
              nextSalidaOutboxOnFailure(queued, priorTripConfirmed ? 'ready' : undefined),
            );
          }
          let verdictRefusedOutsideToday = false;
          if (movementId) {
            const recorded = await recordSalidaErpResult(
              movementId,
              {
                status: priorTripConfirmed ? 'partial' : 'failed',
                message: callback.message || callback.code,
              },
              syncAttempt,
            );
            verdictRefusedOutsideToday = recorded.refusal === 'outside_today';
          }
          void postAeroAuditEvent(
            salidaSyncResultEvent({
              attempt: syncAttempt,
              outcome: 'error',
              error: callback.code,
              message: callback.message,
            }),
          );
          setNotice({
            type: 'error',
            message: verdictRefusedOutsideToday
              ? t('salida.erpResultOutsideToday')
              : salidaActionableErrorMessage(callback.code, callback.message, t),
          });
          setOutbox(readSalidaOutbox());
        } else if (params.has('movimentos_attempt')) {
          if (!navigator.locks) {
            setErpNote({ tone: 'error', message: t('salida.erpSyncLockUnavailable') });
          } else {
            await navigator.locks.request('trindade:salida-movimentos', () => {
              const attempt = loadAeroPendingAttempt('movimentos', salidaMovementsStorage);
              if (attempt && storedAttemptId === attempt.attemptId) {
                clearAeroPendingAttempt(salidaMovementsStorage, 'movimentos');
                const requestedDate = aeroAttemptDate(attempt, answeredDate);
                if (isRealPastOrToday(requestedDate)) answeredDate = requestedDate;
                void postAeroAuditEvent(salidaReadResultEvent({ date: requestedDate, attempt, seats: null, error: callback.code, message: callback.message }));
                setErpNote({ tone: 'error', message: salidaActionableErrorMessage(callback.code, callback.message, t) });
              }
            });
          }
        }
      }

      setParams({ date: answeredDate }, { replace: true });
      processingMovements.current = null;
    })();

    return () => {
      cancelled = true;
    };
  }, [location.search, date, load, loadLastSync, setParams, t]);

  /**
   * Rebuilds the trip of a movement the ERP never confirmed.
   *
   * The payloads are built from the movement itself, not from the catalogue: the product names that left are the
   * ones the record kept, and a catalogue that changed since then must not rewrite the exit.
   */
  /** ¿Queda un viaje guardado que todavía debe un documento? Es lo que hace ofrecer el reenvío de una baja `sent`. */
  const owesTrip = (target: SalidaMovement): boolean => {
    const queued = readSalidaOutbox(undefined, target.id);
    return Boolean(queued && salidaOutboxIsOwed(queued, [target]));
  };

  const resendToErp = async (movement: SalidaMovement) => {
    if (isReadOnly) return;
    // La tarjeta ya no dibuja el botón de una baja ajena; esto es la misma regla del lado de la acción, porque
    // esconder un botón no autoriza el viaje que llegue igual.
    if (!salidaOffersResend(movement, user?.username, Boolean(user?.role === 'Administrador'), owesTrip(movement))) {
      setNotice({ type: 'error', message: t('salida.notOwner') });
      return;
    }
    setResendingId(movement.id);
    setNotice(null);
    try {
      const products = movement.items.map((item) => ({
        code: item.product_code,
        name: item.product_name,
        block: item.block,
      }));
      const payloads = buildSalidaPayloads(
        movement.items.map((item) => ({ code: item.product_code, quantity: item.quantity })),
        { date: movement.movement_date, username: movement.username, products },
      );
      const saved = readSalidaOutbox(undefined, movement.id);
      if (saved && !salidaOutboxIsOwed(saved, [movement])) {
        // Antes este return no decía nada: el operario pulsaba «Reenviar» y el botón no hacía nada visible.
        setNotice({ type: 'error', message: t('salida.resendNotOwed') });
        return;
      }
      const trips = saved?.trips ?? buildSalidaTrips(payloads);
      if (trips.length === 0) {
        setNotice({ type: 'error', message: t('salida.erpCheckError') });
        return;
      }

      // The trips are written down first: if the vault refuses to arm the first one, what is owed is still
      // there for the next press instead of being forgotten by a failed attempt.
      const queue = saved ?? {
        movementId: movement.id,
        date: movement.movement_date,
        trips,
        startedAt: new Date().toISOString(),
      };
      writeSalidaOutbox(queue);
      setOutbox(readSalidaOutbox());

      const trip = trips[0]!;
      const tripRef = { index: 1, total: trips.length };
      const attempt = newAeroAttempt();
      if (!await reserveSalidaAttempt({ action: 'saida', ...attempt, date: movement.movement_date })) {
        setNotice({ type: 'error', message: t('salida.resendBusy') });
        return;
      }
      let ticket: { ticket: string; ticketUrl: string } | null = null;
      try {
        ticket = await requestAeroBridgeTicket({
          action: 'saida',
          payloads: trip.payloads,
          // El ticket de una baja nunca llevó el id en la observación, así que hasta ahora no había guarda de
          // propiedad en el camino que escribe al ERP. Se declara acá.
          movementIds: [movement.id],
          callbackPath: aeroBridgeCallbackFor('saida', `/salida-history?date=${date}&saida_attempt=${encodeURIComponent(attempt.attemptId)}`),
        });
      } catch (err) {
        if (loadAeroPendingAttempt('saida')?.attemptId === attempt.attemptId) clearAeroPendingAttempt(undefined, 'saida');
        // Nothing left the page and nothing is owed a result: one requested line carries the refusal.
        void postAeroAuditEvent(
          salidaSyncRequestedEvent({
            payloads: trip.payloads,
            trip: tripRef,
            error: SALIDA_TICKET_REFUSED,
            note: `trip ${tripRef.index}/${tripRef.total} · batch ${trip.payloads.length} not sent`,
          }),
        );
        setNotice({
          type: 'error',
          message: salidaActionableErrorMessage(SALIDA_TICKET_REFUSED, err instanceof Error ? err.message : null, t),
        });
        return;
      }

      // Same shape as a launch: the attempt is stored before leaving, so the answer can be paired with the
      // request it belongs to when the shortcut comes back to a fresh document.
      if (loadAeroPendingAttempt('saida')?.attemptId !== attempt.attemptId) {
        setNotice({ type: 'error', message: t('salida.resendBusy') });
        return;
      }
      void postAeroAuditEvent(salidaSyncRequestedEvent({ payloads: trip.payloads, trip: tripRef, attempt }));

      writeSalidaOutbox({ ...queue, currentTripPayloads: trip.payloads.length });
      setOutbox(readSalidaOutbox());
      // The movement travels with the session: the dialog the return shows is drawn from it.
      writeSalidaLastMovement({ ...movement, expectedPayloads: trip.payloads.length });
      markAeroBridgePending({ action: 'saida', date: movement.movement_date });
      window.location.href = buildAeroBridgeTriggerUrl({ ticket: ticket.ticket, ticketUrl: ticket.ticketUrl });
    } catch (err) {
      setNotice({
        type: 'error',
        message: salidaActionableErrorMessage('error', err instanceof Error ? err.message : null, t),
      });
    } finally {
      setResendingId(null);
    }
  };

  const reportShareOutcome = (outcome: Awaited<ReturnType<typeof shareSalida>>) => {
    if (outcome === 'copied' || outcome === 'shared') {
      setNotice({ type: 'success', message: t('salida.copiedSummary') });
    } else if (outcome === 'failed') {
      setNotice({ type: 'error', message: t('salida.shareFailed') });
    }
  };

  const shareMovement = async (movement: SalidaMovement) => {
    setNotice(null);
    const text = salidaSummaryText(movement, labels);
    // The movement's own photos travel with the message; a photo that cannot be fetched is left out rather
    // than failing the share.
    const photos = await salidaPhotoFiles(movement.photos);
    reportShareOutcome(await shareSalida({ text, photos, phone }));
  };

  useEffect(() => {
    void loadLastSync(date);
    setErpDay(null);
  }, [date, loadLastSync]);

  // Un día puede tener datos sólo del ERP: operarios y productos que Trindade no lanzó pero que el grupo tiene
  // que leer. "Sem saídas para compartilhar" es para el día sin nada, no para el que el ERP sí registró.
  const hasShareableData =
    visibleMovements.length > 0 ||
    (erpDay?.operators ?? []).some((operator) => operator.products.some((product) => product.units > 0)) ||
    // Un asiento que el ERP registró a mano también hace que el día tenga algo que leer, aunque Trindade no
    // tenga ni una baja de ese día.
    (erpOnly?.date === date && erpOnly.seats.length > 0);

  const previewMessage = useMemo(() => {
    const erpOperators = erpDay?.operators ?? [];
    if (!hasShareableData) return '';
    return salidaDaySummaryText(visibleMovements, {
      date,
      erpOperators,
      erpMovementsCount: erpSnapshotCount > 0 ? erpSnapshotCount : erpDay?.movementCount,
      labels: {
        title: t('salida.dayShareTitle'),
        movements: t('salida.dayShareMovements'),
        total: t('salida.totalUnits'),
        operator: t('salida.operatorLabel'),
        blocks: {
          embalagens: t('salida.blocks.embalagens'),
          bobinas: t('salida.blocks.bobinas'),
          'materia-prima': t('salida.blocks.materia-prima'),
        },
        status: {
          reconciled: t('salida.reconciled'),
          partial: t('salida.erpPartial'),
          pending: t('salida.erpPending'),
        },
      },
    });
  }, [visibleMovements, erpDay, hasShareableData, date, t, erpSnapshotCount]);

  const handleOpenWhatsApp = async () => {
    if (!hasShareableData) return;
    setNotice(null);
    setCopyNote('');
    const photos = (await Promise.all(visibleMovements.map((movement) => salidaPhotoFiles(movement.photos)))).flat();
    const outcome = await shareSalida({ text: previewMessage, photos, phone });
    if (outcome === 'copied' || outcome === 'shared') {
      setCopyNote(t('salida.copiedSummary'));
      setNotice({ type: 'success', message: t('salida.copiedSummary') });
    } else if (outcome === 'failed') {
      setCopyNote(t('salida.shareFailed'));
      setNotice({ type: 'error', message: t('salida.shareFailed') });
    }
  };

  if (days.loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <LoadingSpinner />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4 pb-12 sm:space-y-6">
      <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
        <div
          data-testid="salida-history-header"
          className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"
        >
          <div className="min-w-0">
            <div className="flex items-center justify-between gap-2">
              <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">{t('salida.historyTitle')}</h1>
              <div className="shrink-0" data-testid="salida-history-help">
                <ModuleHelpModal
                  title={t('moduleHelp.salidaHistory.title')}
                  subtitle={t('moduleHelp.salidaHistory.subtitle')}
                  description={t('moduleHelp.salidaHistory.description')}
                  sections={t('moduleHelp.salidaHistory.sections', { returnObjects: true }) as unknown as HelpSection[]}
                />
              </div>
            </div>
            <p className="mt-1 text-sm text-gray-500">{t('salida.historySubtitle')}</p>
          </div>
          <div className="flex w-full items-center gap-2 sm:w-auto sm:shrink-0">
            <Link
              to="/salida"
              className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-gray-300 bg-white px-3 text-xs font-semibold text-gray-700 transition-colors hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 sm:h-10"
              data-testid="salida-history-launch"
            >
              <ArrowLeft className="h-4 w-4 shrink-0" />
              <span className="sm:hidden">{t('salida.launchShort')}</span>
              <span className="hidden sm:inline">{t('salida.launch')}</span>
            </Link>
          </div>
        </div>
      </div>

      <MessageDialog
        open={notice !== null}
        tone={notice?.type === 'success' ? 'success' : 'error'}
        message={notice?.message ?? ''}
        onClose={() => setNotice(null)}
        testId="salida-history-notice"
      />

      <div className="space-y-3 rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
        <HistoryDayPanel
          id="salida-history-date"
          label={t('salida.dayLabel')}
          value={date}
          onChange={setDate}
          min={chips.length > 0 ? chips[chips.length - 1]!.date : saoPauloDaysAgo(30)}
          max={today}
          testIdPrefix="salida-history"
          groupLabel={t('salida.historyDaysLabel')}
          days={chips}
          failed={days.failed}
          failedMessage={t('salida.historyDaysUnavailable')}
        />

        {/* El pasado no se opera: debajo del selector de fecha queda únicamente el bloque de compartir. Todos
            estos controles son del día de hoy, que es el que se lanza y se corrige. */}
        {!isReadOnly && (
          <>
            {/* Filtros y sync en la misma fila de la tarjeta del día: el espejo es parte de la fecha que se
                está mirando, no un bloque aparte debajo de las tarjetas. En 390 px la fila se apila. */}
            <div
              data-testid="salida-history-actions"
              className="flex flex-col gap-2 border-t border-gray-100 pt-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <SalidaBlockFilter value={block} onChange={setBlock} />
              {/* El mismo botón que el Histórico de Masas: ámbar, compacto y en su fila. */}
              <div
                className="flex flex-wrap items-center gap-2"
                data-testid="salida-history-erp-sync-row"
              >
                <button
                  type="button"
                  onClick={() => void handleSyncErp()}
                  disabled={erpSyncing}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-amber-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-amber-700 disabled:opacity-50"
                  data-testid="salida-history-erp-sync"
                >
                  <RefreshCw className={`h-4 w-4 shrink-0 ${erpSyncing ? 'animate-spin' : ''}`} />
                  {t('massas.syncHeader.action', 'Sincronizar com ERP')}
                </button>
                {erpSyncing && (
                  <span
                    role="status"
                    className="text-[11px] text-gray-500"
                    data-testid="salida-history-erp-progress"
                  >
                    {t('salida.erpSyncRequested')}
                  </span>
                )}
                {/* La hora de la última lectura del espejo: dice si lo que se lee es de esta mañana. */}
                <span className="text-xs text-gray-500" data-testid="salida-last-sync">
                  {t('massas.syncHeader.lastSync', 'Último sync:')}{' '}
                  <span className="font-semibold tabular-nums text-gray-700">
                    {lastSyncLabel(lastSync)}
                  </span>
                </span>
              </div>
            </div>

          </>
        )}

      </div>

      {erpOnly?.date === date && erpOnly.seats.length > 0 && (
        <section className="rounded-xl border border-amber-200 bg-amber-50 p-4 sm:p-6" data-testid="salida-erp-only">
          <h2 className="font-semibold text-gray-900">{t('salida.erpOnlyTitle')}</h2>
          <p className="mt-1 text-sm text-gray-600">{t('salida.erpOnlyReadOnly')}</p>
          <ul className="mt-3 space-y-2">
            {erpOnly.seats.map((seat, index) => (
              <li key={`${seat.ent_lan}-${index}`} className="min-w-0 rounded-lg border border-amber-200 bg-white p-3 text-sm">
                <p className="break-words font-semibold text-gray-900">{seat.operator_name} · {seat.product_desc}</p>
                <p className="mt-1 text-gray-600">{t('salida.erpOnlyQuantity', { quantity: seat.quantity })} · {t('salida.erpOnlySeat', { seat: seat.ent_lan })}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!isReadOnly && !hasShareableData ? (
        <div
          className="rounded-xl border border-gray-200 bg-white p-6 text-center shadow-sm"
          data-testid="salida-history-empty"
        >
          <ClipboardX className="mx-auto h-8 w-8 text-gray-400" aria-hidden="true" />
          <h2 data-testid="salida-empty-title" className="mt-2 text-base font-semibold text-gray-900">
            {t('salida.historyEmptyTitle')}
          </h2>
          <p className="mx-auto mt-1 max-w-sm text-sm text-gray-500">{t('salida.historyEmptyBody')}</p>
          <Button
            type="button"
            onClick={() => navigate('/salida')}
            className="mt-4 min-h-[44px] w-full sm:w-auto"
            data-testid="salida-empty-cta"
          >
            <ArrowLeft className="h-4 w-4 rotate-180" />
            {t('salida.launch')}
          </Button>
        </div>
      ) : !isReadOnly && visibleMovements.length > 0 ? (
        <div className="space-y-3">
          {visibleMovements.map((movement) => (
            <SalidaMovementCard
              key={movement.id}
              movement={movement}
              timeLabel={salidaTimeLabel(movement.created_at)}
              onShare={(target) => void shareMovement(target)}
              queuedRetry={readSalidaOutbox(undefined, movement.id) ?? undefined}
              onResend={
                salidaOffersResend(movement, user?.username, Boolean(user?.role === 'Administrador'), owesTrip(movement))
                  ? (target) => void resendToErp(target)
                  : undefined
              }
              onRefresh={() => void load()}
              resending={resendingId === movement.id}
              readOnly={isReadOnly}
              // La evidencia es del turno: cualquier cuenta firma la foto de una baja de hoy. El pasado
              // no tiene acciones y el envío al ERP conserva su propia regla de propiedad.
              canManagePhotos={!isReadOnly}
              onDelete={salidaOffersDelete(movement, user?.username, Boolean(user?.role === 'Administrador')) ? setDeleteTarget : undefined}
            />
          ))}
        </div>
      ) : null}

      {/* Las salidas del ERP: sólo en el día de hoy, y sin el botón ni la hora, que viven en la tarjeta de la
          fecha. */}
      <MessageDialog
        open={erpNote !== null}
        tone={erpNote?.tone ?? 'error'}
        message={erpNote?.message ?? ''}
        onClose={() => setErpNote(null)}
        testId="salida-history-erp-note"
      />
      {!isReadOnly && (
        <div className="space-y-2" data-testid="salida-history-erp">
          <SalidaReportSection
            date={date}
            refetchKey={erpRefetchKey}
            onDayLoaded={(day) => setErpDay(day)}
            onLoadError={(message) => setErpNote({ tone: 'error', message })}
          />
        </div>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDeleteMovement()}
        title={t('salida.deleteConfirmTitle', 'Excluir saída de {{date}}', {
          date: deleteTarget ? formatDateLabel(deleteTarget.movement_date) : '',
        })}
        panelTestId="salida-delete-confirm"
      />
      <MessageDialog
        open={noticeDialog !== null}
        tone={noticeDialog?.tone ?? 'success'}
        message={noticeDialog?.message ?? ''}
        onClose={() => setNoticeDialog(null)}
        testId="salida-delete-result"
      />

      {/* WhatsApp share block modelled on MassasWhatsAppShare (T3) */}
      <div className="space-y-2">
        <SalidaWhatsAppShare
          phone={phone}
          onPhoneChange={setPhone}
          previewMessage={previewMessage}
          onOpenWhatsApp={() => void handleOpenWhatsApp()}
          copyNote={copyNote}
          disabled={!hasShareableData}
          // Las fotos del día que se está compartiendo, including el pasado: la vista de solo lectura muestra el
          // mensaje y sus miniaturas, y nada más.
          photos={visibleMovements.flatMap((movement) => movement.photos ?? [])}
        />
        {!hasShareableData && (
          <p className="text-xs text-gray-500" data-testid="salida-share-day-empty">
            {t('salida.shareDayEmpty')}
          </p>
        )}
      </div>

      {!days.failed && outbox?.date === date && salidaOutboxIsOwed(outbox, dayMovements) && (
        <p className="text-xs text-amber-800" data-testid="salida-history-outbox">
          {t('salida.pendingTitle')} · {outbox.trips.length}
        </p>
      )}

      <SalidaSuccessDialog
        open={success !== null}
        onClose={() => setSuccess(null)}
        movement={success?.movement ?? null}
        erp={success?.erp ?? 'pending'}
        erpMessage={success?.message ?? null}
      />
    </div>
  );
}
