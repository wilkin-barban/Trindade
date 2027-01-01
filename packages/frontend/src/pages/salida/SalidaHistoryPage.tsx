import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ClipboardX } from 'lucide-react';
import { api, ApiClientError } from '../../api/client';
import { resolveApiErrorKey } from '../../lib/api-error-normalizer';
import { getUserItem, removeUserItem, setUserItem } from '../../lib/user-storage';
import { useAuth } from '../../contexts/AuthContext';
import { Button } from '../../components/ui/button';
import { LoadingSpinner } from '../../components/ui/loading-spinner';
import { HistoryDayPanel, type HistoryDay } from '../../components/ui/HistoryDayPanel';
import { ModuleHelpModal, type HelpSection } from '../../components/ui/ModuleHelpModal';
import { SalidaBlockFilter, SalidaMovementCard } from '../../components/salida/SalidaMovementCard';
import { SalidaWhatsAppShare } from '../../components/salida/SalidaWhatsAppShare';
import { MessageDialog } from '../../components/ui/message-dialog';
import { ConfirmDialog } from '../../components/ui/confirm-dialog';
import { AeroDeviceBanner } from '../../components/aero/AeroDeviceBanner';
import { useAeroDeviceGate } from '../../contexts/DeviceContext';
import { AeroBridgeTicketValidationError, fetchAeroVaultSettings, releaseAeroSalidaClaim } from '../../lib/aero-vault';
import { confirmAeroMovementsFromTicket, readAeroMovementsSnapshot, triggerAeroMovementsSync } from '../../lib/aero-mirror';
import { SalidaReportSection, type SalidaReportDay } from '../../components/reports/SalidaReportSection';
import { salidaOffersDelete, salidaOffersResend, salidaSendableItemIds, salidaOutboxIsOwed, salidaOutboxNeedsVerify, salidaPrimaryStatus, salidaSeatsOfDay, salidaTripProgress, settleSalidaOutboxAfterVerify } from '../../lib/salida';
import { AdminOverrideDialog } from '../../components/ui/admin-override-dialog';
import { isAbsoluteErpLockedError, isErpLockedError, overrideHeaders, salidaLockIsAbsolute, salidaLockState, type ErpLockState } from '../../lib/erp-lock';
import { useKeyedSyncGuards, useSyncGuard } from '../../lib/use-submission-guard';
import {
  SalidaSuccessDialog,
  type SalidaErpOutcome,
} from '../../components/salida/SalidaSuccessDialog';
import { formatDateLabel, saoPauloDaysAgo, saoPauloToday } from '../../lib/date';
import {
  aeroSettingsReady,
  aeroBridgeCallbackFor,
  aeroSafeEndpointLabel,
  buildAeroBridgeTriggerUrl,
  readAeroMovements,
  resolveAeroCallback,
} from '../../lib/aero-integration';
import {
  aeroBatchDetailLines,
  aeroBridgeErrorMessage,
  aeroMissingSetupMessage,
  aeroTicketErrorMessage,
  withAeroBridgeVersionWarning,
} from '../../lib/aero-truthful-feedback';
import { readAeroBatchResult } from '../../lib/aero-feedback';
import { markAeroBridgePending } from '../../lib/aero-watchdog';
import { aeroAttemptDate, clearAeroPendingAttempt, loadAeroPendingAttempt, reserveSalidaAttempt, saveAeroPendingAttempt } from '../../lib/aero-pending-attempt';
import { newAeroAttempt, postAeroAuditEvent } from '../../lib/aero-audit';
import { requestAeroBridgeTicket } from '../../lib/aero-vault';
import {
  SALIDA_TICKET_REFUSED,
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
  salidaPhotoFiles,
  salidaReadResultEvent,
  salidaSummaryText,
  salidaSyncRequestedEvent,
  resolveSalidaTripItemIds,
  salidaSyncResultEvent,
  salidaTripCount,
  salidaTimeLabel,
  shareSalida,
  writeSalidaLastMovement,
  writeSalidaOutbox,
  type SalidaBlock,
  type SalidaMovement,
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
    ...(queued.attemptId ? { attemptId: queued.attemptId } : {}),
    ...(queued.claimedItemIds?.length ? { claimedItemIds: queued.claimedItemIds } : {}),
    ...(queued.totalTrips ? { totalTrips: queued.totalTrips } : {}),
    ...(queued.completedTrips !== undefined ? { completedTrips: queued.completedTrips } : {}),
  };
}

/**
 * Fase 3 (10A): una verificación que sí leyó el ERP liquida el outbox —cabeza
 * confirmada se descarta sin reenviar, cabeza ausente queda lista para
 * reenviar, cabeza a medias queda en revisión— en vez de dejar la
 * incertidumbre solo en memoria de la pantalla.
 */
function applyVerifySettlement(movement: SalidaMovement): void {
  const queued = readSalidaOutbox(undefined, movement.id);
  const settlement = settleSalidaOutboxAfterVerify(queued, movement);
  if (settlement.action === 'clear') clearSalidaOutbox(undefined, movement.id);
  else if (settlement.action === 'ready' || settlement.action === 'review') {
    writeSalidaOutbox(settlement.outbox);
  }
}

/** One day of the history, as `GET /api/salida/history` serves it. */
// A movements read from Salida must never replace or consume Massas' pending bridge attempt.
const SALIDA_MOVEMENTS_ATTEMPT_KEY = 'trindade.aero.salida-movimentos-attempt.v1';
/** Lo que hay que recordar cuando el puente se lleva la página: qué movimiento se mandó a verificar. */
const SALIDA_VERIFY_KEY = 'trindade.aero.salida-verify.v1';

function saveVerifyMarker(marker: { movementId: number; date: string; attemptId: string }): void {
  try {
    setUserItem(
      SALIDA_VERIFY_KEY,
      JSON.stringify({ ...marker, landed: false, savedAt: Date.now() }),
    );
  } catch {
    // Sin almacenamiento no hay marca: la verificación corre igual y sólo se pierde el mensaje de "no está".
  }
}

function readVerifyMarker(): {
  movementId: number;
  date: string;
  attemptId: string;
  landed: boolean;
  savedAt?: number;
} | null {
  try {
    const raw = getUserItem(SALIDA_VERIFY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      movementId?: unknown;
      date?: unknown;
      attemptId?: unknown;
      landed?: unknown;
      savedAt?: unknown;
    };
    if (typeof parsed?.movementId !== 'number' || typeof parsed?.date !== 'string') return null;
    return {
      movementId: parsed.movementId,
      date: parsed.date,
      attemptId: String(parsed.attemptId ?? ''),
      landed: parsed.landed === true,
      ...(typeof parsed.savedAt === 'number' ? { savedAt: parsed.savedAt } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * La lectura llegó y se guardó: recién ahí el archivo puede concluir que el ERP no tiene el asiento.
 *
 * Sin esta marca, una lectura fallida dejaba el movimiento «sin confirmar» y la pantalla afirmaba que el ERP no lo
 * registró, que es lo contrario de lo que pasó: no se pudo preguntar.
 */
function markVerifyLanded(attemptId?: string): void {
  const marker = readVerifyMarker();
  if (!marker || (attemptId && marker.attemptId !== attemptId)) return;
  try {
    setUserItem(
      SALIDA_VERIFY_KEY,
      JSON.stringify({ ...marker, landed: true }),
    );
  } catch {
    // idem
  }
}

function clearVerifyMarker(attemptId?: string): void {
  try {
    if (attemptId && readVerifyMarker()?.attemptId !== attemptId) return;
    removeUserItem(SALIDA_VERIFY_KEY);
  } catch {
    // idem
  }
}

function salidaProductsLabel(movement: Pick<SalidaMovement, 'items'>): string {
  return movement.items.map((item) => `${item.product_name} · ${item.quantity} un`).join('; ');
}

function salidaMovementSubject(movement: SalidaMovement): string {
  return `${salidaProductsLabel(movement)} · ${movement.username} · ${formatDateLabel(movement.movement_date)}`;
}

function salidaVerdictMessage(
  movement: SalidaMovement,
  t: (key: string, options?: Record<string, unknown>) => string,
  mode: 'verify' | 'auto',
): string {
  const matchedIds = new Set(movement.reconciliation?.matched_item_ids ?? []);
  const matched = movement.items.filter((item) => matchedIds.has(item.id));
  const missing = movement.items.filter((item) => !matchedIds.has(item.id));
  const entLans = (movement.reconciliation?.ent_lans ?? []).map((id) => `#${id}`).join(', ');
  const base = {
    products: salidaProductsLabel(movement),
    operator: movement.username,
    date: formatDateLabel(movement.movement_date),
    entLans,
  };
  if (missing.length === 0 && movement.items.length > 0) {
    return t(mode === 'auto' ? 'salida.erpAutoReadReconciled' : 'salida.verifyReconciled', base);
  }
  if (matched.length > 0) {
    return t(mode === 'auto' ? 'salida.erpAutoReadPartial' : 'salida.verifyPartial', {
      ...base,
      matched: matched.map((item) => `${item.product_name} · ${item.quantity} un`).join('; '),
      missing: missing.map((item) => `${item.product_name} · ${item.quantity} un`).join('; '),
    });
  }
  return t(mode === 'auto' ? 'salida.erpAutoReadNotFound' : 'salida.verifyNotFound', base);
}

const salidaMovementsStorage = {
  getItem: () => getUserItem(SALIDA_MOVEMENTS_ATTEMPT_KEY),
  setItem: (_key: string, value: string) => setUserItem(SALIDA_MOVEMENTS_ATTEMPT_KEY, value),
  removeItem: () => removeUserItem(SALIDA_MOVEMENTS_ATTEMPT_KEY),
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
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    message: string;
    action?: { label: string; onClick: () => void };
  } | null>(null);
  const [resendingId, setResendingId] = useState<number | null>(null);
  // «Verificar no ERP»: la acción es una lectura del día, así que la tarjeta no guarda ningún veredicto. Lo único que
  // se recuerda es qué movimiento se estaba verificando, para poder decir si el ERP no lo tiene cuando la lectura
  // vuelve -- el puente abandona la página y el estado de React no sobrevive.
  const [verifyingId, setVerifyingId] = useState<number | null>(null);
  const isAdmin = user?.role === 'Administrador';
  const { device, deviceLimited } = useAeroDeviceGate();
  const verifyGuard = useSyncGuard();
  const resendGuard = useSyncGuard();
  const deleteGuard = useSyncGuard();
  const [overrideTarget, setOverrideTarget] = useState<{
    movement: SalidaMovement;
    lockState: ErpLockState | null;
  } | null>(null);
  // Movimientos que se verificaron y el ERP sigue sin tener: son los únicos que pueden reenviarse aunque su
  // transmisión diga «enviada». Se recalcula con cada lectura; no se escribe en el servidor.
  const [verifiedMissing, setVerifiedMissing] = useState<ReadonlySet<number>>(new Set());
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
      return getUserItem(SALIDA_PHONE_STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [copyNote, setCopyNote] = useState('');

  const setPhone = useCallback((val: string) => {
    setPhoneState(val);
    try {
      setUserItem(SALIDA_PHONE_STORAGE_KEY, val);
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
  const processingMovements = useRef<string | null>(null);
  const [erpNote, setErpNote] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);
  const [erpRefetchKey, setErpRefetchKey] = useState(0);
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);

  // El día que leyó la sección del ERP, para sumarlo al mensaje sin pedirlo dos veces.
  const [erpDay, setErpDay] = useState<SalidaReportDay | null>(null);
  const [erpSnapshotCount, setErpSnapshotCount] = useState<number>(0);

  const loadLastSync = useCallback(async (targetDate: string) => {
    try {
      const body = await api.get<unknown>(`/integration/aero/movements?date=${targetDate}`);
      const snapshot = readAeroMovementsSnapshot(body);
      setErpSnapshotCount(snapshot?.movements.length ?? 0);
    } catch {
      // Sin lectura no hay movimientos para contar.
      setErpSnapshotCount(0);
    }
  }, []);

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
      // La pantalla muestra un día y ofrece los anteriores como chips: se piden acotados en vez de bajar la
      // historia entera, que crece con la vida de la planta.
      const body = await api.get<{ days?: SalidaHistoryDay[] }>('/salida/history?days=30');
      if (!Array.isArray(body?.days)) throw new Error(t('salida.historyLoadError'));
      const list = body.days;
      setDays({ loading: false, failed: false, list });

      // Si volvimos de verificar, el día ya se releyó. Sólo una lectura que **llegó y se guardó** puede concluir que
      // el ERP no tiene el asiento: si el viaje falló, la pantalla ya lo dijo y afirmar lo otro sería mentir.
      const marker = readVerifyMarker();
      if (marker) {
        const expired =
          typeof marker.savedAt === 'number' && Date.now() - marker.savedAt > 10 * 60 * 1000;
        if (expired) {
          clearVerifyMarker(marker.attemptId);
        } else if (marker.landed) {
          const verified = list
            .flatMap((entry) => entry.movements)
            .find((movement) => movement.id === marker.movementId);
          if (verified) {
            applyVerifySettlement(verified);
            setOutbox(readSalidaOutbox());
            const status = salidaPrimaryStatus(verified);
            if (status === 'unconfirmed' || (verified.erp_verified_absent_item_ids?.length ?? 0) > 0) {
              setVerifiedMissing((current) => new Set(current).add(marker.movementId));
            }
            setNotice({
              type: status === 'reconciled' ? 'success' : 'error',
              message:
                (verified.erp_uncertain_item_ids?.length ?? 0) > 0
                  ? t('salida.verifyIncompleteNoCount', {
                      products: salidaProductsLabel(verified),
                    })
                  : salidaVerdictMessage(verified, t, 'verify'),
            });
          }
          clearVerifyMarker(marker.attemptId);
        }
        // If landed is false, this load raced the callback. Keeping the marker is the fix: the
        // callback can still mark this exact attempt landed and the next load can conclude.
      }
      return list;
    } catch (error) {
      // A day list that could not be read is said once; the screen keeps whatever it already had instead of
      // turning the whole history into an error page.
      setDays((current) => ({ loading: false, failed: true, list: current.list }));
      const known =
        error instanceof ApiClientError ? resolveApiErrorKey(error.status, error.message, error.code) : null;
      setNotice({
        type: 'error',
        message: t('salida.historyLoadErrorDetail', {
          detail: known ? t(known) : t('salida.historyLoadError'),
        }),
      });
      return null;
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

  const confirmDeleteMovement = useCallback(
    async (override?: { movement: SalidaMovement; reason: string }) => {
      const target = override?.movement ?? deleteTarget;
      if (!target) return;
      if (!deleteGuard.tryAcquire()) return;
      setDeleteTarget(null);
      try {
        await api.del(`/salida/${target.id}`, {
          headers: overrideHeaders(isAdmin, override?.reason),
        });
        // Lo que el teléfono debía por ese movimiento se retira con él: si el outbox quedaba, la pantalla seguía
        // anunciando un pendiente de envío que ya no existe.
        clearSalidaOutbox(undefined, target.id);
        setOutbox(readSalidaOutbox());
        if (readSalidaLastMovement()?.id === target.id) clearSalidaLastMovement();
        setNoticeDialog({
          tone: 'success',
          message: t('salida.deleteDoneDetail', {
            products: salidaProductsLabel(target),
            operator: target.username,
            date: formatDateLabel(target.movement_date),
          }),
        });
        await load();
        setErpRefetchKey((key) => key + 1);
      } catch (error) {
        if (isAdmin && !override && isErpLockedError(error) && !isAbsoluteErpLockedError(error)) {
          setOverrideTarget({ movement: target, lockState: null });
          return;
        }
        const known =
          error instanceof ApiClientError ? resolveApiErrorKey(error.status, error.message, error.code) : null;
        setNoticeDialog({
          tone: 'error',
          message: t('salida.deleteFailedDetail', {
            products: salidaProductsLabel(target),
            operator: target.username,
            date: formatDateLabel(target.movement_date),
            detail: known ? t(known) : t('salida.deleteFailed'),
          }),
        });
      } finally {
        deleteGuard.release();
      }
    },
    [deleteTarget, deleteGuard, isAdmin, load, t],
  );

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
      if (
        params.getAll('movimentos_attempt').length > 1 ||
        params.getAll('saida_attempt').length > 1 ||
        params.getAll('aero_attempt').length > 1
      ) {
        setParams({ date }, { replace: true });
        return;
      }
      const actionParam = params.get('aero_action');
      const movementsPending = loadAeroPendingAttempt('movimentos', salidaMovementsStorage);
      const saidaPending = loadAeroPendingAttempt('saida');
      const expectedAttempt =
        actionParam === 'movimentos'
          ? movementsPending
          : actionParam === 'saida'
            ? saidaPending
            : (saidaPending ?? movementsPending);
      const callback = await resolveAeroCallback(location.search, undefined, {
        expectedAttemptId: expectedAttempt?.attemptId ?? null,
      });
      if (!callback || cancelled) return;
      if (callback.kind === 'error' && callback.code === 'bridge_attempt_mismatch') {
        // Another trip's answer: keep this trip's pending attempt/outbox untouched.
        setErpNote({
          tone: 'error',
          message: withAeroBridgeVersionWarning(
            aeroBridgeErrorMessage(callback, t, { subject: formatDateLabel(date), write: false }),
            callback,
            t,
          ),
        });
        setParams({ date }, { replace: true });
        return;
      }

      const answered = params.get('date');
      let answeredDate = isRealPastOrToday(answered) ? answered : date;

      if (callback.kind === 'bridge' && callback.action === 'movimentos') {
        const attemptId = callback.attemptId ?? movementsPending?.attemptId ?? null;
        if (attemptId && processingMovements.current === attemptId) return;
        if (!navigator.locks) {
          setErpNote({ tone: 'error', message: t('salida.erpSyncLockUnavailable') });
          setParams({ date: answeredDate }, { replace: true });
          return;
        }
        processingMovements.current = attemptId;
        await navigator.locks.request('trindade:salida-movimentos', async () => {
          const attempt = loadAeroPendingAttempt('movimentos', salidaMovementsStorage);
          const clientMarker = params.get('movimentos_attempt');
          if (
            !attempt ||
            !attemptId ||
            attempt.attemptId !== attemptId ||
            (clientMarker !== null && clientMarker !== (attempt.clientAttemptId ?? attempt.attemptId))
          ) {
            setParams({ date: answeredDate }, { replace: true });
            return;
          }
          const requestedDate = aeroAttemptDate(attempt, answeredDate);
          const read = readAeroMovements(callback.data);
          // El ERP devuelve el rango pedido, y en los bordes puede venir un asiento de otro día. Se guardan los del
          // día consultado y se cuentan los que se descartan: tirar la lectura entera dejaba sin conciliar un día que
          // el ERP sí registró, que es el defecto que esto repara.
          const split = read.status === 'ok' ? salidaSeatsOfDay(read.movements, requestedDate) : { seats: [], dropped: 0 };
          const sameDay = split.seats;
          const foreignSeats = split.dropped;
          if (!isRealPastOrToday(requestedDate) || read.status === 'error') {
            const detail = read.status === 'error' ? read.message : null;
            const marker = readVerifyMarker();
            const verifying = marker?.attemptId === attemptId ? marker : null;
            if (verifying) clearVerifyMarker(attemptId ?? undefined);
            const message =
              read.status === 'error'
                ? aeroBridgeErrorMessage(
                    {
                      code: read.code ?? 'movements_unreadable',
                      message: read.message ?? read.detail ?? null,
                      endpoint: read.endpoint,
                      httpStatus: read.httpStatus,
                      side: read.side,
                    },
                    t,
                    { subject: formatDateLabel(requestedDate) },
                  )
                : t('salida.erpReadFailedDetail', { date: formatDateLabel(requestedDate) });
            setErpNote({ tone: 'error', message });
            void postAeroAuditEvent(salidaReadResultEvent({ date: requestedDate, attempt, seats: null, error: detail || 'movements_unreadable' }));
          } else {
            answeredDate = requestedDate;
            let saved = false;
            let storedSkipped = read.skipped;
            try {
              const stored = await confirmAeroMovementsFromTicket(attempt.attemptId);
              storedSkipped = stored.skipped;
              saved = true;
            } catch {
              clearVerifyMarker(attemptId ?? undefined);
              void postAeroAuditEvent(salidaReadResultEvent({ date: answeredDate, attempt, seats: sameDay.length, stored: 0, error: 'snapshot_store_failed' }));
              setErpNote({
                tone: 'error',
                message: t('salida.erpSyncSaveFailedDetail', { count: sameDay.length }),
              });
            }
            if (saved) {
              markVerifyLanded(attemptId ?? undefined);
              void postAeroAuditEvent(salidaReadResultEvent({ date: answeredDate, attempt, seats: sameDay.length, message: foreignSeats > 0 ? `skipped=${foreignSeats}` : null }));
              await loadLastSync(answeredDate);
              setErpRefetchKey((key) => key + 1);
              const discarded =
                storedSkipped > 0 || foreignSeats > 0
                  ? `\n${t('salida.erpSyncDiscarded', {
                      skipped: storedSkipped,
                      otherDay: foreignSeats,
                    })}`
                  : '';
              const bridgeWarning = withAeroBridgeVersionWarning('', callback, t);
              const warningSuffix = bridgeWarning ? `\n${bridgeWarning}` : '';
              const marker = readVerifyMarker();
              if (marker?.attemptId === attemptId && marker.landed) {
                const list = await load();
                const verified = list
                  ?.flatMap((entry) => entry.movements)
                  .find((movement) => movement.id === marker.movementId);
                if (verified) {
                  applyVerifySettlement(verified);
                  setOutbox(readSalidaOutbox());
                  if (
                    salidaPrimaryStatus(verified) === 'unconfirmed' ||
                    (verified.erp_verified_absent_item_ids?.length ?? 0) > 0
                  ) {
                    setVerifiedMissing((current) => new Set(current).add(marker.movementId));
                  }
                  const stillUncertain = (verified.erp_uncertain_item_ids?.length ?? 0) > 0;
                  setErpNote({
                    tone: salidaPrimaryStatus(verified) === 'reconciled' ? 'success' : 'error',
                    message: stillUncertain
                      ? t('salida.verifyIncomplete', {
                          products: salidaProductsLabel(verified),
                          skipped: storedSkipped,
                        })
                      : `${salidaVerdictMessage(verified, t, 'verify')}${discarded}${warningSuffix}`,
                  });
                  clearVerifyMarker(attemptId ?? undefined);
                } else {
                  setErpNote({
                    tone: 'success',
                    message: `${t('salida.erpSyncSuccess', { count: sameDay.length })}${discarded}${warningSuffix}`,
                  });
                }
              } else {
                setErpNote({
                  tone: 'success',
                  message: `${t('salida.erpSyncSuccess', { count: sameDay.length })}${discarded}${warningSuffix}`,
                });
                void load();
              }
              setParams({ date: answeredDate }, { replace: true });
            }
          }
          // A failed save requires a fresh ERP read; replaying an old response could overwrite a newer snapshot.
          if (loadAeroPendingAttempt('movimentos', salidaMovementsStorage)?.attemptId === attemptId) {
            clearAeroPendingAttempt(salidaMovementsStorage, 'movimentos');
          }
        });
      } else if (callback.kind === 'bridge' && callback.action === 'saida') {
        // A resend/launch comes back here: launch verdict first, then the same-trip S read.
        const attempt = loadAeroPendingAttempt('saida');
        if (
          !attempt ||
          params.get('saida_attempt') !== (attempt.clientAttemptId ?? attempt.attemptId) ||
          (callback.attemptId !== undefined && callback.attemptId !== attempt.attemptId)
        ) {
          setParams({ date: answeredDate }, { replace: true });
          return;
        }
        clearAeroPendingAttempt(undefined, 'saida');

        const lastMovement = readSalidaLastMovement();
        const queued = lastMovement ? readSalidaOutbox(undefined, lastMovement.id) : null;
        const expectedTripPayloads =
          queued?.currentTripPayloads ??
          (queued?.trips[0] ? salidaTripCount(queued.trips[0]) : undefined) ??
          lastMovement?.expectedPayloads ??
          lastMovement?.items.length ??
          1;

        const isComposite =
          typeof callback.data === 'object' &&
          callback.data !== null &&
          !Array.isArray(callback.data) &&
          'launch' in callback.data;
        const launchData = isComposite
          ? (callback.data as { launch: unknown; read?: unknown }).launch
          : callback.data;
        const readData = isComposite
          ? (callback.data as { launch: unknown; read?: unknown }).read
          : undefined;

        const batchResult = readAeroBatchResult(launchData, expectedTripPayloads);
        const isComplete =
          batchResult.state === 'complete' ||
          (batchResult.state === 'legacy' && batchResult.ok === batchResult.total && batchResult.total > 0);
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
        // Desenlace por item: solo el incierto bloquea su reenvío en el
        // servidor; el fallido cierto (deadlock verificado incluido, una vez
        // leído) puede relanzarse sin esperar al resto del lote.
        const verdictTripItemIds = queued?.trips[0]
          ? (resolveSalidaTripItemIds(queued.trips[0], lastMovement?.items ?? []) ?? queued.trips[0].itemIds)
          : [];
        const itemOutcome = (item: (typeof batchResult.items)[number]) =>
          verdictTripItemIds[item.index];
        const sentItemIds = batchResult.items.filter((item) => item.ok).map(itemOutcome).filter((id): id is number => id !== undefined);
        const uncertainItemIds = batchResult.items
          .filter((item) => !item.ok && (item.uncertain || !item.answered))
          .map(itemOutcome).filter((id): id is number => id !== undefined);
        const failedItemIds = batchResult.items
          .filter((item) => !item.ok && item.answered && !item.uncertain)
          .map(itemOutcome).filter((id): id is number => id !== undefined);
        let recordRefusal: 'outside_today' | 'record_failed' | null = null;
        if (movementId) {
          const recorded = await recordSalidaErpResult(
            movementId,
            {
              status: erpStatus,
              message: batchResult.message,
              attemptId: attempt.attemptId,
              ...(verdictTripItemIds.length > 0 ? { sentItemIds, failedItemIds, uncertainItemIds } : {}),
            },
            attempt,
          );
          recordRefusal = recorded.refusal;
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
              : batchResult.state === 'partial' || batchResult.legacyIncomplete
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

        // Labels for the products in this trip, in item order, from the movement itself.
        const tripItemIds = queued?.trips[0]
          ? (resolveSalidaTripItemIds(queued.trips[0], lastMovement?.items ?? []) ?? queued.trips[0].itemIds)
          : [];
        const tripLabels = Array.from({ length: expectedTripPayloads }, (_, index) => {
          const item =
            lastMovement?.items.find((candidate) => candidate.id === tripItemIds[index]) ??
            lastMovement?.items[index];
          return item ? `${item.product_name} · ${item.quantity} un` : `#${index + 1}`;
        });
        const detailLines = aeroBatchDetailLines(batchResult, tripLabels, t);
        if (isComplete && hasRemainingTrips && queued) {
          const remainingProducts = queued.trips
            .slice(1)
            .reduce((sum, trip) => sum + salidaTripCount(trip), 0);
          detailLines.push(
            t('salida.erpTripRemaining', {
              products: remainingProducts,
              trips: queued.trips.length - 1,
            }),
          );
        }

        // Auto-read: only a complete trip can be reconciled by the S seats read in the same journey.
        // A partial/failed write still stores a valid read when present, because the mirror is truth
        // for the whole day, but the dialog does not claim this movement reconciled from it.
        let autoReadMessage: string | null = null;
        let refreshedMovement: SalidaMovement | null = null;
        if (readData !== undefined) {
          const read = readAeroMovements(readData);
          const movementDate = lastMovement?.movement_date ?? queued?.date ?? answeredDate;
          if (read.status === 'error') {
            if (isComplete && lastMovement) {
              autoReadMessage = t('salida.erpAutoReadFailed', {
                products: salidaProductsLabel(lastMovement),
                operator: lastMovement.username,
                date: formatDateLabel(lastMovement.movement_date),
                detail: aeroBridgeErrorMessage(
                  {
                    code: read.code ?? 'movements_unreadable',
                    message: read.message ?? read.detail ?? null,
                    endpoint: read.endpoint,
                    httpStatus: read.httpStatus,
                    side: read.side,
                  },
                  t,
                ),
              });
            }
          } else {
            const split = salidaSeatsOfDay(read.movements, movementDate);
            try {
              const stored = await confirmAeroMovementsFromTicket(attempt.attemptId);
              await loadLastSync(movementDate);
              setErpRefetchKey((key) => key + 1);
              const list = await load();
              refreshedMovement =
                list
                  ?.flatMap((entry) => entry.movements)
                  .find((movement) => movement.id === movementId) ?? null;
              if (isComplete && !hasRemainingTrips && refreshedMovement) {
                autoReadMessage = salidaVerdictMessage(refreshedMovement, t, 'auto');
                if (salidaPrimaryStatus(refreshedMovement) === 'unconfirmed' && movementId) {
                  setVerifiedMissing((current) => new Set(current).add(movementId));
                }
              }
              if (stored.skipped > 0 || split.dropped > 0) {
                detailLines.push(
                  t('salida.erpSyncDiscarded', {
                    skipped: stored.skipped,
                    otherDay: split.dropped,
                  }),
                );
              }
            } catch {
              if (isComplete && lastMovement) {
                autoReadMessage = t('salida.erpAutoReadFailed', {
                  products: salidaProductsLabel(lastMovement),
                  operator: lastMovement.username,
                  date: formatDateLabel(lastMovement.movement_date),
                  detail: t('salida.erpSyncSaveFailedDetail', { count: split.seats.length }),
                });
              }
            }
          }
        } else if (isComplete && !hasRemainingTrips && lastMovement) {
          autoReadMessage = t('salida.erpAutoReadMissing', {
            products: salidaProductsLabel(lastMovement),
            operator: lastMovement.username,
            date: formatDateLabel(lastMovement.movement_date),
          });
        }
        if (autoReadMessage) detailLines.push(autoReadMessage);

        if (recordRefusal === 'outside_today') {
          setNotice({ type: 'error', message: t('salida.erpResultOutsideToday') });
        } else {
          if (recordRefusal === 'record_failed' && lastMovement) {
            detailLines.push(
              t('salida.erpRecordFailed', {
                products: salidaProductsLabel(lastMovement),
                operator: lastMovement.username,
                date: formatDateLabel(lastMovement.movement_date),
              }),
            );
          }
          setSuccess({
            movement: refreshedMovement ?? lastMovement,
            erp: erpOutcome,
            message: withAeroBridgeVersionWarning(
              detailLines.length > 0 ? detailLines.join('\n') : (batchResult.message ?? ''),
              callback,
              t,
            ),
          });
        }
        if (isComplete) {
          if (hasRemainingTrips && queued) {
            const remainingTrips = queued.trips.slice(1);
            writeSalidaOutbox({
              ...queued,
              trips: remainingTrips,
              currentTripPayloads: undefined,
              retryState: 'ready',
              attemptId: attempt.attemptId,
              claimedItemIds: [...new Set([...(queued.claimedItemIds ?? []), ...tripItemIds])],
              totalTrips: salidaTripProgress(queued)?.totalTrips ?? queued.trips.length,
              completedTrips: (salidaTripProgress(queued)?.completedTrips ?? 0) + 1,
            });
            setOutbox(readSalidaOutbox());
          } else {
            if (queued) clearSalidaOutbox(undefined, queued.movementId);
            clearSalidaLastMovement();
            setOutbox(readSalidaOutbox());
          }
        } else {
          // Partial, unreadable and legacy-incomplete answers need review before any blind resend:
          // some products may already be in the ERP.
          if (queued) {
            const needsReview =
              batchResult.state === 'partial' ||
              batchResult.state === 'unreadable' ||
              Boolean(batchResult.legacyIncomplete);
            const nextRetryState = needsReview ? 'review' : priorTripConfirmed ? 'ready' : undefined;
            writeSalidaOutbox(nextSalidaOutboxOnFailure(queued, nextRetryState));
          }
          setOutbox(readSalidaOutbox());
        }
        if (!refreshedMovement) void load();
      } else if (callback.kind === 'error') {
        // The phone came back without the plant. Only a resend can be owed an answer now: reading the day's exits
        // is the report's job, not this history's.
        const syncAttempt = loadAeroPendingAttempt('saida');
        if (
          syncAttempt &&
          params.get('saida_attempt') === (syncAttempt.clientAttemptId ?? syncAttempt.attemptId) &&
          (callback.attemptId === undefined || callback.attemptId === syncAttempt.attemptId)
        ) {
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
          let recordRefusal: 'outside_today' | 'record_failed' | null = null;
          if (movementId) {
            const tripItemIds = queued?.trips[0]
              ? (resolveSalidaTripItemIds(queued.trips[0], lastMovement?.items ?? []) ?? queued.trips[0].itemIds)
              : [];
            const recorded = await recordSalidaErpResult(
              movementId,
              {
                status: priorTripConfirmed ? 'partial' : 'failed',
                message: callback.message || callback.code,
                attemptId: syncAttempt.attemptId,
                ...(tripItemIds.length > 0
                  ? callback.uncertain
                    ? { uncertainItemIds: tripItemIds }
                    : { failedItemIds: tripItemIds }
                  : {}),
              },
              syncAttempt,
            );
            recordRefusal = recorded.refusal;
          }
          if (
            queued &&
            (callback.code === 'bridge_envelope_rejected' ||
              callback.code === 'bridge_untrusted_ticket_url') &&
            movementId
          ) {
            // Refused before any ERP call: release the claim for a clean retry, pero
            // después de registrar: el veredicto se ata al claim vigente y liberarlo
            // antes lo dejaría sin prueba.
            void releaseAeroSalidaClaim(movementId, syncAttempt.attemptId);
          }
          void postAeroAuditEvent(
            salidaSyncResultEvent({
              attempt: syncAttempt,
              outcome: 'error',
              error: callback.code,
              message: callback.message,
            }),
          );
          const subject = lastMovement ? salidaMovementSubject(lastMovement) : formatDateLabel(date);
          const bridgeMessage = salidaActionableErrorMessage(callback.code, callback.message, t, {
            subject,
            endpoint: callback.endpoint,
            httpStatus: callback.httpStatus,
            bodyIndex: callback.bodyIndex,
            side: callback.side,
            uncertain: callback.uncertain,
            write: true,
          });
          setNotice({
            type: 'error',
            message: withAeroBridgeVersionWarning(
              recordRefusal === 'outside_today'
                ? t('salida.erpResultOutsideToday')
                : recordRefusal === 'record_failed' && lastMovement
                  ? `${bridgeMessage}\n${t('salida.erpRecordFailed', {
                      products: salidaProductsLabel(lastMovement),
                      operator: lastMovement.username,
                      date: formatDateLabel(lastMovement.movement_date),
                    })}`
                  : bridgeMessage,
              callback,
              t,
            ),
          });
          setOutbox(readSalidaOutbox());
        } else if (params.has('movimentos_attempt')) {
          if (!navigator.locks) {
            setErpNote({ tone: 'error', message: t('salida.erpSyncLockUnavailable') });
          } else {
            await navigator.locks.request('trindade:salida-movimentos', () => {
              const attempt = loadAeroPendingAttempt('movimentos', salidaMovementsStorage);
              const clientMarker = params.get('movimentos_attempt');
              if (
                attempt &&
                (callback.attemptId === undefined || callback.attemptId === attempt.attemptId) &&
                (clientMarker === null || clientMarker === (attempt.clientAttemptId ?? attempt.attemptId))
              ) {
                clearAeroPendingAttempt(salidaMovementsStorage, 'movimentos');
                const requestedDate = aeroAttemptDate(attempt, answeredDate);
                if (isRealPastOrToday(requestedDate)) answeredDate = requestedDate;
                void postAeroAuditEvent(salidaReadResultEvent({ date: requestedDate, attempt, seats: null, error: callback.code, message: callback.message }));
                clearVerifyMarker(attempt.attemptId);
                setErpNote({
                  tone: 'error',
                  message: withAeroBridgeVersionWarning(
                    salidaActionableErrorMessage(callback.code, callback.message, t, {
                      subject: formatDateLabel(requestedDate),
                      endpoint: callback.endpoint,
                      httpStatus: callback.httpStatus,
                      bodyIndex: callback.bodyIndex,
                      side: callback.side,
                      uncertain: callback.uncertain,
                    }),
                    callback,
                    t,
                  ),
                });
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

  /**
   * «Verificar no ERP»: lee el día otra vez y deja que el servidor recalcule.
   *
   * No escribe nada: si el asiento aparece, la tarjeta pasa a Conciliado; si no, la próxima lectura del archivo
   * marca el movimiento como verificado y sin asiento, y recién entonces se ofrece reenviar.
   */
  const verifyMovement = async (movement: SalidaMovement) => {
    if (deviceLimited) {
      setNotice({ type: 'error', message: t('aeroDevice.actionBlocked') });
      return;
    }
    if (verifyingId !== null) return;
    if (!verifyGuard.tryAcquire()) return;
    if (!navigator.locks) {
      setErpNote({ tone: 'error', message: t('salida.erpSyncLockUnavailable') });
      return;
    }
    setVerifyingId(movement.id);
    setErpNote(null);
    try {
      const vault = await fetchAeroVaultSettings();
      const settings = {
        wsUrl: vault.wsUrl ?? '',
        username: vault.username ?? '',
        hasPassword: vault.hasPassword,
        syncEnabled: true,
        lastSyncAt: null,
      };
      if (!vault.configured || !aeroSettingsReady(settings)) {
        setNotice({
          type: 'error',
          message: t('salida.verifyUnavailableDetail', {
            products: salidaProductsLabel(movement),
            operator: movement.username,
            date: formatDateLabel(movement.movement_date),
            detail:
              aeroMissingSetupMessage(settings, t) ?? t('salida.verifyUnavailable'),
          }),
        });
        return;
      }
      const placeholder = { action: 'movimentos' as const, ...newAeroAttempt(), date: movement.movement_date };
      saveVerifyMarker({ movementId: movement.id, date: movement.movement_date, attemptId: placeholder.attemptId });
      saveAeroPendingAttempt(placeholder, salidaMovementsStorage);
      let launchError: unknown = null;
      const fired = await triggerAeroMovementsSync(settings, {
        date: movement.movement_date,
        callbackPath: `${location.pathname}?date=${movement.movement_date}&movimentos_attempt=${encodeURIComponent(placeholder.attemptId)}`,
        sides: ['S'],
        onAttempt: (attemptId) => {
          // Pending/marker move to the server attempt; placeholder stays as client marker.
          saveVerifyMarker({ movementId: movement.id, date: movement.movement_date, attemptId });
          saveAeroPendingAttempt(
            { ...placeholder, attemptId, clientAttemptId: placeholder.attemptId },
            salidaMovementsStorage,
          );
        },
        onError: (error) => {
          launchError = error;
        },
      });
      if (!fired) {
        clearVerifyMarker();
        clearAeroPendingAttempt(salidaMovementsStorage, 'movimentos');
        const detail =
          launchError instanceof Error && launchError.message === 'offline'
            ? t('massas.aero.offline')
            : launchError instanceof Error && launchError.message === 'aero_not_ready'
              ? (aeroMissingSetupMessage(settings, t) ?? t('salida.verifyUnavailable'))
              : aeroTicketErrorMessage(launchError, t);
        setNotice({
          type: 'error',
          message: t('salida.verifyUnavailableDetail', {
            products: salidaProductsLabel(movement),
            operator: movement.username,
            date: formatDateLabel(movement.movement_date),
            detail,
          }),
        });
      }
    } catch (error) {
      clearVerifyMarker();
      setNotice({
        type: 'error',
        message: t('salida.verifyUnavailableDetail', {
          products: salidaProductsLabel(movement),
          operator: movement.username,
          date: formatDateLabel(movement.movement_date),
          detail: aeroTicketErrorMessage(error, t),
        }),
      });
    } finally {
      setVerifyingId(null);
      // Si la página se va al puente, la guarda queda tomada a propósito: al
      // volver, la pantalla se recarga y la guarda nace libre.
      if (!loadAeroPendingAttempt('movimentos', salidaMovementsStorage)) verifyGuard.release();
    }
  };

  const resendToErp = async (movement: SalidaMovement) => {
    if (isReadOnly) return;
    if (deviceLimited) {
      setNotice({ type: 'error', message: t('aeroDevice.actionBlocked') });
      return;
    }
    if (!resendGuard.tryAcquire()) return;
    // La tarjeta ya no dibuja el botón de una baja ajena; esto es la misma regla del lado de la acción, porque
    // esconder un botón no autoriza el viaje que llegue igual.
    if (
      !salidaOffersResend(
        movement,
        user?.username,
        Boolean(user?.role === 'Administrador'),
        owesTrip(movement),
        verifiedMissing.has(movement.id),
      )
    ) {
      setNotice({ type: 'error', message: t('salida.notOwner') });
      return;
    }
    setResendingId(movement.id);
    setNotice(null);
    try {
      const saved = readSalidaOutbox(undefined, movement.id);
      if (saved && !salidaOutboxIsOwed(saved, [movement])) {
        setNotice({ type: 'error', message: t('salida.resendNotOwed') });
        return;
      }
      const trips = saved?.trips ?? buildSalidaTrips(movement.items);
      if (trips.length === 0) {
        setNotice({ type: 'error', message: t('salida.erpCheckError') });
        return;
      }
      const resolvedItemIds = resolveSalidaTripItemIds(trips[0]!, movement.items);
      // Solo salen los items enviables: el incierto/confirmado queda
      // bloqueado en el servidor hasta verificar, sin frenar a los demás.
      const sendable = new Set(salidaSendableItemIds(movement));
      const itemIds = resolvedItemIds?.filter((id) => sendable.has(id));
      if (resolvedItemIds && itemIds && itemIds.length === 0) {
        setNotice({ type: 'error', message: t('salida.tripUncertain') });
        return;
      }
      if (!itemIds) {
        // Legacy trip that does not map to this movement: refuse safely, send nothing.
        setNotice({
          type: 'error',
          message: aeroTicketErrorMessage(new Error('AERO_BRIDGE_INVALID_PAYLOADS'), t, salidaMovementSubject(movement)),
        });
        return;
      }

      const queue = saved ?? {
        movementId: movement.id,
        date: movement.movement_date,
        trips,
        startedAt: new Date().toISOString(),
        totalTrips: trips.length,
        completedTrips: 0,
      };
      writeSalidaOutbox(queue);
      setOutbox(readSalidaOutbox());

      const progress = salidaTripProgress(queue);
      const tripRef = {
        index: progress?.currentTrip ?? 1,
        total: progress?.totalTrips ?? trips.length,
      };
      const placeholder = newAeroAttempt();
      if (!await reserveSalidaAttempt({ action: 'saida', ...placeholder, date: movement.movement_date })) {
        setNotice({ type: 'error', message: t('salida.resendBusy') });
        return;
      }
      const claimed = queue.claimedItemIds ?? [];
      const disjointNext =
        claimed.length > 0 && itemIds.every((id) => !claimed.includes(id)) && queue.attemptId;
      let ticket;
      try {
        ticket = await requestAeroBridgeTicket({
          action: 'saida',
          movementId: movement.id,
          itemIds,
          callbackPath: aeroBridgeCallbackFor('saida', `/salida-history?date=${date}&saida_attempt=${encodeURIComponent(placeholder.attemptId)}`),
          ...(disjointNext ? { previousAttemptId: queue.attemptId } : {}),
        });
      } catch (err) {
        if (loadAeroPendingAttempt('saida')?.attemptId === placeholder.attemptId) clearAeroPendingAttempt(undefined, 'saida');
        if (err instanceof AeroBridgeTicketValidationError && err.attemptId) {
          void releaseAeroSalidaClaim(movement.id, err.attemptId);
        }
        void postAeroAuditEvent(
          salidaSyncRequestedEvent({
            movementId: movement.id,
            itemIds,
            trip: tripRef,
            error: SALIDA_TICKET_REFUSED,
            note: `trip ${tripRef.index}/${tripRef.total} · batch ${itemIds.length} not sent`,
          }),
        );
        setNotice({
          type: 'error',
          message: aeroTicketErrorMessage(err, t, salidaMovementSubject(movement)),
        });
        return;
      }

      if (loadAeroPendingAttempt('saida')?.attemptId !== placeholder.attemptId) {
        setNotice({ type: 'error', message: t('salida.resendBusy') });
        return;
      }
      const attempt = { attemptId: ticket.attemptId, startedAt: placeholder.startedAt };
      saveAeroPendingAttempt({
        action: 'saida',
        ...attempt,
        clientAttemptId: placeholder.attemptId,
        date: movement.movement_date,
      });
      void postAeroAuditEvent(
        salidaSyncRequestedEvent({ movementId: movement.id, itemIds, trip: tripRef, attempt }),
      );

      writeSalidaOutbox({
        ...queue,
        trips: [{ action: 'saida', itemIds }, ...queue.trips.slice(1)],
        currentTripPayloads: itemIds.length,
        attemptId: ticket.attemptId,
      });
      setOutbox(readSalidaOutbox());
      writeSalidaLastMovement({ ...movement, expectedPayloads: itemIds.length });
      markAeroBridgePending({ action: 'saida', date: movement.movement_date, attemptId: ticket.attemptId });
      window.location.href = buildAeroBridgeTriggerUrl({ ticket: ticket.ticket, ticketUrl: ticket.ticketUrl });
    } catch (err) {
      setNotice({
        type: 'error',
        message: aeroTicketErrorMessage(err, t, salidaMovementSubject(movement)),
      });
    } finally {
      setResendingId(null);
      resendGuard.release();
    }
  };

  const copySummaryFallback = async (text: string, what: string) => {
    setNotice(null);
    const clipboard = navigator.clipboard;
    const failure = t('salida.shareFailedDetail', { what, detail: t('salida.shareFailed') });
    if (!clipboard) {
      setCopyNote(failure);
      setNotice({ type: 'error', message: failure });
      return;
    }
    try {
      await clipboard.writeText(text);
      const message = t('salida.copiedSummaryDetail', { what });
      setCopyNote(message);
      setNotice({ type: 'success', message });
    } catch {
      setCopyNote(failure);
      setNotice({ type: 'error', message: failure });
    }
  };

  const reportShareOutcome = (
    outcome: Awaited<ReturnType<typeof shareSalida>>,
    what: string,
    text: string,
  ) => {
    const unsupported = t('share.filesUnsupported');
    const uncertain = t('reports.shareUncertain');
    if (outcome === 'photos-failed') {
      setCopyNote(t('share.photosFailed'));
      setNotice({
        type: 'error',
        message: t('salida.shareFailedDetail', { what, detail: t('share.photosFailed') }),
      });
    } else if (outcome === 'files-unsupported' || outcome === 'uncertain') {
      // Las fotos están cargadas pero no pueden viajar, o la hoja no confirmó el envío: no se cae en silencio al
      // texto solo. Se avisa y se ofrece copiar el resumen con una acción explícita.
      const detail = outcome === 'files-unsupported' ? unsupported : uncertain;
      setCopyNote(detail);
      setNotice({
        type: 'error',
        message: t('salida.shareFailedDetail', { what, detail }),
        action: {
          label: t('salida.copySummary'),
          onClick: () => void copySummaryFallback(text, what),
        },
      });
    } else if (outcome === 'copied' || outcome === 'shared') {
      setNotice({ type: 'success', message: t('salida.copiedSummaryDetail', { what }) });
    } else if (outcome === 'failed') {
      setCopyNote(t('salida.shareFailedDetail', { what, detail: t('salida.shareFailed') }));
      setNotice({
        type: 'error',
        message: t('salida.shareFailedDetail', { what, detail: t('salida.shareFailed') }),
      });
    }
  };

  const shareMovement = async (movement: SalidaMovement) => {
    setNotice(null);
    const text = salidaSummaryText(movement, labels, t('salida.title'));
    // Las fotos del movimiento viajan con el mensaje. Si alguna no llega, no se manda el mensaje incompleto.
    const read = await salidaPhotoFiles(movement.photos);
    reportShareOutcome(
      await shareSalida({ text, photos: read.files, failedPhotos: read.failed, phone }),
      t('salida.shareMovementWhat', {
        products: salidaProductsLabel(movement),
        operator: movement.username,
        date: formatDateLabel(movement.movement_date),
      }),
      text,
    );
  };

  useEffect(() => {
    void loadLastSync(date);
    setErpDay(null);
  }, [date, loadLastSync]);

  // Un día puede tener datos sólo del ERP: operarios y productos que Trindade no lanzó pero que el grupo tiene
  // que leer. "Sem saídas para compartilhar" es para el día sin nada, no para el que el ERP sí registró.
  const hasShareableData =
    visibleMovements.length > 0 ||
    (erpDay?.operators ?? []).some((operator) => operator.products.some((product) => product.units > 0));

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
    const read = await Promise.all(visibleMovements.map((movement) => salidaPhotoFiles(movement.photos)));
    const photos = read.flatMap((entry) => entry.files);
    const failedPhotos = read.reduce((sum, entry) => sum + entry.failed, 0);
    const outcome = await shareSalida({ text: previewMessage, photos, failedPhotos, phone });
    // La evidencia no llegó o el dispositivo no puede llevar las fotos: no se saltó a ninguna parte y el
    // operario reintenta o copia el resumen con una acción explícita.
    const what = t('salida.shareDayWhat', { date: formatDateLabel(date) });
    if (outcome === 'copied' || outcome === 'shared') {
      setCopyNote(t('salida.copiedSummaryDetail', { what }));
    }
    reportShareOutcome(outcome, what, previewMessage);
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
      {deviceLimited && <AeroDeviceBanner device={device} />}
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
        action={notice?.action}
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
            {/* Los filtros pertenecen a la fecha seleccionada. */}
            <div
              data-testid="salida-history-actions"
              className="flex flex-col gap-2 border-t border-gray-100 pt-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <SalidaBlockFilter value={block} onChange={setBlock} />
            </div>

          </>
        )}

      </div>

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
              onVerifyErp={
                !isReadOnly &&
                !(
                  (movement.erp_verified_absent_item_ids?.length ?? 0) > 0 &&
                  (movement.erp_uncertain_item_ids?.length ?? 0) === 0
                ) &&
                (salidaPrimaryStatus(movement) === 'unconfirmed' ||
                  (movement.erp_uncertain_item_ids?.length ?? 0) > 0 ||
                  salidaOutboxNeedsVerify(readSalidaOutbox(undefined, movement.id), movement))
                  ? (target) => void verifyMovement(target)
                  : undefined
              }
              lockState={salidaLockState(movement, readSalidaOutbox(undefined, movement.id))}
              deviceLimited={deviceLimited}
              verifying={verifyingId === movement.id}
              verifiedMissing={
                verifiedMissing.has(movement.id) ||
                ((movement.erp_verified_absent_item_ids?.length ?? 0) > 0 &&
                  (movement.erp_uncertain_item_ids?.length ?? 0) === 0)
              }
              onResend={
                salidaOffersResend(
                  movement,
                  user?.username,
                  Boolean(user?.role === 'Administrador'),
                  owesTrip(movement),
                  verifiedMissing.has(movement.id),
                )
                  ? (target) => void resendToErp(target)
                  : undefined
              }
              onRefresh={() => void load()}
              resending={resendingId === movement.id}
              readOnly={isReadOnly}
              // La evidencia es del turno: cualquier cuenta firma la foto de una baja de hoy. El pasado
              // no tiene acciones y el envío al ERP conserva su propia regla de propiedad.
              canManagePhotos={!isReadOnly}
              onDelete={
                salidaOffersDelete(movement, user?.username, isAdmin) &&
                !salidaLockState(movement, readSalidaOutbox(undefined, movement.id))
                  ? setDeleteTarget
                  : undefined
              }
              onLockedOverrideDelete={
                isAdmin &&
                !salidaLockIsAbsolute(movement) &&
                salidaLockState(movement, readSalidaOutbox(undefined, movement.id))
                  ? (target) =>
                      setOverrideTarget({
                        movement: target,
                        lockState: salidaLockState(target, readSalidaOutbox(undefined, target.id)),
                      })
                  : undefined
              }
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

      <AdminOverrideDialog
        open={overrideTarget !== null}
        lockState={overrideTarget?.lockState ?? null}
        subject={overrideTarget ? salidaMovementSubject(overrideTarget.movement) : ''}
        onClose={() => setOverrideTarget(null)}
        onConfirm={(reason) => {
          const target = overrideTarget;
          setOverrideTarget(null);
          if (target && isAdmin) void confirmDeleteMovement({ movement: target.movement, reason });
        }}
      />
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
          {t('salida.pendingTitle')}
          {(() => {
            const progress = salidaTripProgress(outbox);
            return progress && progress.totalTrips > 1
              ? ` · ${t('salida.tripProgress', {
                  current: progress.currentTrip,
                  total: progress.totalTrips,
                  confirmed: progress.confirmedItems,
                  products: progress.totalItems,
                  remaining: progress.remainingItems,
                })}`
              : ` · ${outbox.trips.length}`;
          })()}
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
