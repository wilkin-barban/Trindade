import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { api, ApiClientError } from '../api/client';
import { resolveApiErrorKey } from '../lib/api-error-normalizer';
import { getUserItem, removeUserItem, setUserItem } from '../lib/user-storage';
import { AdminOverrideDialog } from '../components/ui/admin-override-dialog';
import { erpLockMessageKey, isAbsoluteErpLockedError, isErpLockedError, massasLockIsAbsolute, massasLockState, overrideHeaders, type ErpLockState } from '../lib/erp-lock';
import { useKeyedIdempotencyIntents, useKeyedSyncGuards, useSyncGuard } from '../lib/use-submission-guard';
import { useAuth } from '../contexts/AuthContext';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { MessageDialog } from '../components/ui/message-dialog';
import { Dialog } from '../components/ui/dialog';
import { HistoryDayPanel, type HistoryDay } from '../components/ui/HistoryDayPanel';
import { LoadingSpinner } from '../components/ui/loading-spinner';
import { toWhatsAppNumber } from '../lib/phone';
import { shareOrCopy, waMeLink } from '../lib/whatsapp';
import {
  massasMessage,
  type MassasHistoryDay,
  type MassasLaunchDayView,
  type MassaIndividualLaunch,
} from '../lib/massas';
import { ArrowLeft } from 'lucide-react';
import { ModuleHelpModal } from '../components/ui/ModuleHelpModal';
import { MassasCollectiveTable } from './massas/MassasCollectiveTable';
import {
  canManagePendingRow,
  canSendPendingRow,
  deriveDisplayName,
  massasUnifiedRows,
  type MassasUnifiedRow,
} from '../lib/massas-unified';
import {
  deriveUsername,
  QUICK_WORKER_ROLE_ID,
} from '../lib/share-app';
import { MassasWhatsAppShare } from './massas/MassasWhatsAppShare';
import { formatDateLabel, saoPauloDaysAgo, saoPauloToday } from '../lib/date';
import {
  aeroBridgeCallbackFor,
  aeroSettingsReady,
  aeroEndpoint,
  aeroSafeEndpointLabel,
  reconcileAeroMovements,
  buildAeroBridgeTriggerUrl,
  isAeroAllowed,
  loadAeroSettings,
  parseAeroCallback,
  readAeroBridgeResult,
  readAeroMovements,
  resolveAeroCallback,
  saveAeroSettings,
  type AeroSettings,
} from '../lib/aero-integration';
import { AeroBridgeTicketValidationError, fetchAeroVaultSettings, releaseAeroMassasClaim, requestAeroBridgeTicket } from '../lib/aero-vault';
import {
  aeroBatchDetailLines,
  aeroBridgeErrorMessage,
  aeroMissingSetupMessage,
  aeroTicketErrorMessage,
  withAeroBridgeVersionWarning,
} from '../lib/aero-truthful-feedback';
import { aeroImportAuditEvent, postAeroAuditEvent } from '../lib/aero-audit';
import {
  aeroBridgeMarkExpired,
  AERO_BRIDGE_MARK_TTL_MS,
  clearAeroBridgePending,
  markAeroBridgePending,
  readAeroBridgePending,
} from '../lib/aero-watchdog';
import {
  aeroAttemptDate,
  clearAeroPendingAttempt,
  loadAeroPendingAttempt,
  type AeroPendingAction,
  saveAeroPendingAttempt,
} from '../lib/aero-pending-attempt';
import {
  aeroTestNoVerdictEvent,
  aeroTestResultEvent,
  clearAeroPendingTest,
  loadAeroPendingTest,
  saveAeroTestOutcome,
  type AeroTestOutcome,
} from '../lib/aero-test';
import {
  clearAeroQueue,
  pendingLaunchQueueItem,
  readAeroQueue,
  requeueInFlightAeroQueue,
  takeAeroBatch,
  writeAeroQueue,
  type AeroQueue,
} from '../lib/aero-queue';
import { AERO_BATCH_MAX, buildAeroLaunchTrips } from '../lib/aero-batch';
import { AeroResultDialog } from './massas/AeroResultDialog';
import { armAeroAutoRead, clearAeroAutoRead, consumeAeroAutoRead } from '../lib/aero-auto-read';
import { AeroDeviceBanner } from '../components/aero/AeroDeviceBanner';
import { useAeroDeviceGate } from '../contexts/DeviceContext';
import {
  batchSyncFeedback,
  launchMirrorHint,
  movementsSyncFeedback,
  readAeroBatchResult,
  type AeroSyncFeedback,
} from '../lib/aero-feedback';
import {
  aeroImportPayload,
  confirmAeroMovementsFromTicket,
  readAeroMovementsSnapshot,
  type AeroMovementSnapshot,
} from '../lib/aero-mirror';

function erpNotReadyMessage(
  t: (key: string, options?: Record<string, unknown>) => string,
  settings: Pick<AeroSettings, 'wsUrl' | 'username' | 'hasPassword'> | null | undefined,
): string {
  return aeroMissingSetupMessage(settings, t) ?? t('massas.aero.syncNeedsSetup');
}

const MASSAS_VERIFY_KEY = 'trindade.aero.massas-verify.v1';

interface MassasVerifyMarker {
  attemptId: string;
  date: string;
  launchIds: number[];
  productCode: string;
  productName: string;
  units: number;
  operatorName: string;
}

function saveMassasVerifyMarker(marker: MassasVerifyMarker): void {
  try {
    setUserItem(MASSAS_VERIFY_KEY, JSON.stringify(marker));
  } catch {
    // The read still runs; only the row-specific verdict is lost.
  }
}

function readMassasVerifyMarker(attemptId?: string): MassasVerifyMarker | null {
  try {
    const raw = getUserItem(MASSAS_VERIFY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<MassasVerifyMarker>;
    if (
      typeof parsed.attemptId !== 'string' ||
      typeof parsed.date !== 'string' ||
      !Array.isArray(parsed.launchIds) ||
      typeof parsed.productCode !== 'string' ||
      typeof parsed.productName !== 'string' ||
      typeof parsed.units !== 'number' ||
      typeof parsed.operatorName !== 'string'
    ) {
      return null;
    }
    if (attemptId && parsed.attemptId !== attemptId) return null;
    return parsed as MassasVerifyMarker;
  } catch {
    return null;
  }
}

function clearMassasVerifyMarker(attemptId?: string): void {
  try {
    if (!attemptId || readMassasVerifyMarker(attemptId)) removeUserItem(MASSAS_VERIFY_KEY);
  } catch {
    // idem
  }
}

function queueItemLabel(item: { productName: string; quantity: number; operatorName?: string }): string {
  return `${item.productName} · ${item.quantity} un${item.operatorName ? ` · ${item.operatorName}` : ''}`;
}

function useOptionalAuth() {
  try {
    return useAuth();
  } catch {
    return { user: null };
  }
}

/**
 * The history of massas: today is manageable (edit, delete, relaunch, sync),
 * earlier days are read-only (mutations hidden, one visible read-only line, WhatsApp share kept).
 * Shows the day structured as cards: day header, Produção do dia, Resumo Coletivo do Dia, and WhatsApp share.
 */
export function MassasHistoryPage() {
  const { t } = useTranslation();
  const { user } = useOptionalAuth();
  const location = useLocation();
  const [params, setParams] = useSearchParams();

  const today = useMemo(() => saoPauloToday(), []);
  const asked = params.get('date');
  const date = useMemo(() => {
    if (asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) && asked <= today) return asked;
    return today;
  }, [asked, today]);

  const isToday = date === today;
  const isPastDay = date < today;

  const setDate = useCallback(
    (next: string) => {
      setParams(next === today ? {} : { date: next }, { replace: true });
    },
    [setParams, today],
  );

  const [dayView, setDayView] = useState<MassasLaunchDayView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [sendingLaunchIds, setSendingLaunchIds] = useState<number[]>([]);

  // Individual editing / deleting state for today
  const [editingLaunchId, setEditingLaunchId] = useState<number | null>(null);
  const [editingBoxes, setEditingBoxes] = useState('');
  const [editingBusy, setEditingBusy] = useState(false);
  const [deletingLaunchId, setDeletingLaunchId] = useState<number | null>(null);
  /**
   * El lanzamiento que espera confirmación y la respuesta del borrado.
   *
   * Ni `window.confirm` ni un cartel dentro de la tabla: el borrado pregunta en el diálogo de producto y responde
   * en una ventana que el operario cierra, porque la tabla de abajo ya cambió.
   */
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; label: string } | null>(null);
  const [deleteResult, setDeleteResult] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);
  const isAdmin = user?.role === 'Administrador';
  // Fase 3 (8A): a launch the ERP already holds is locked. An admin proceeds only
  // through the audited override (reason + headers); a non-admin is told why and
  // never sends override headers. The reason lives only for the one action.
  const [overrideRequest, setOverrideRequest] = useState<{
    action: 'edit' | 'edit-save' | 'delete';
    launch: MassaIndividualLaunch;
    lockState: ErpLockState | null;
  } | null>(null);
  const overrideReasonRef = useRef<string | null>(null);
  const editGuard = useSyncGuard();
  const deleteGuard = useSyncGuard();
  const creationGuards = useKeyedSyncGuards();
  const creationIntents = useKeyedIdempotencyIntents();
  /**
   * El veredicto del envío manual al ERP, en su ventana.
   *
   * La confirmación puede seguir en la página mientras espera, porque es una pregunta; lo que la acción respondió se
   * cierra en un modal, como el resto de los resultados de datos.
   */

  // WhatsApp state
  const [phone, setPhone] = useState('');
  // El aviso de la copia era del botón `Copiar Relatório`, que ya no existe: compartir y copiar son el mismo gesto.


  // Integration & Mirror state
  const aeroAllowed = isAeroAllowed(user ? { username: user.username, role: user.role } : null);
  const [aeroSettings, setAeroSettings] = useState<AeroSettings>(loadAeroSettings);
  const [, setAeroTestOutcome] = useState<AeroTestOutcome | null>(null);
  const { device, deviceLimited } = useAeroDeviceGate();


  const aeroCallbackHandled = useRef(false);

  const [mirror, setMirror] = useState<{
    loading: boolean;
    error: string | null;
    snapshot: AeroMovementSnapshot | null;
  }>({ loading: false, error: null, snapshot: null });
  const [importingEntLan, setImportingEntLan] = useState<number | null>(null);
  const [creatingOperatorEntLan, setCreatingOperatorEntLan] = useState<number | null>(null);
  // La verdad es el servidor: el día leído dice qué está marcado. El almacén local queda como caché de arranque,
  // para que la primera pintura no muestre todo sin marcar mientras llega la lectura.

  const [syncResult, setSyncResult] = useState<{
    feedback: AeroSyncFeedback;
    detail: string | null;
    message?: string;
    dateLabel?: string;
  } | null>(null);

  const [resultModal, setResultModal] = useState<{
    type: 'success' | 'warn' | 'error';
    title?: string;
    message: string;
    sentToErp?: boolean;
    retryCount?: number;
  } | null>(null);

  const [days, setDays] = useState<{ loading: boolean; failed: boolean; list: MassasHistoryDay[] }>({
    loading: true,
    failed: false,
    list: [],
  });

  const dayChips = useMemo<HistoryDay[]>(() => {
    if (days.loading) return [];
    const listed = days.list
      .filter((day) => day.date <= today)
      .map((day) => ({ date: day.date, units: day.totalUnits }));
    if (listed.some((day) => day.date === today)) return listed;
    return [{ date: today, units: null }, ...listed];
  }, [days, today]);

  const aeroDestination = useCallback(() => {
    return aeroSettings.wsUrl?.trim() || null;
  }, [aeroSettings.wsUrl]);

  useEffect(() => {
    if (!aeroAllowed) return;
    let cancelled = false;
    void (async () => {
      try {
        const vault = await fetchAeroVaultSettings();
        if (cancelled || !vault.configured) return;
        setAeroSettings((current) =>
          saveAeroSettings({
            ...current,
            wsUrl: vault.wsUrl ?? current.wsUrl,
            username: vault.username ?? current.username,
            hasPassword: vault.hasPassword,
          }),
        );
      } catch {
        // Vault read failure handled silently
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [aeroAllowed]);

  const readToken = useRef(0);

  const loadDay = useCallback(
    async (targetDate: string) => {
      const token = ++readToken.current;
      setError('');
      try {
        const loaded = await api.get<MassasLaunchDayView>(`/massas-launch?date=${targetDate}`);
        if (readToken.current !== token) return null;
        setDayView(loaded);
        return loaded;
      } catch (err) {
        if (readToken.current !== token) return null;
        setDayView(null);
        const known =
          err instanceof ApiClientError ? resolveApiErrorKey(err.status, err.message, err.code) : null;
        setError(
          t('massas.loadErrorDetail', {
            date: formatDateLabel(targetDate),
            detail: known ? t(known) : t('massas.loadError'),
          }),
        );
        return null;
      } finally {
        if (readToken.current === token) {
          setLoading(false);
        }
      }
    },
    [t],
  );

  // El espejo también lleva token: cambiar de fecha rápido dejaba pintado el día B junto a los lanzamientos
  // del día A, y la tabla conciliaba una fecha contra los asientos de otra.
  const mirrorToken = useRef(0);
  const loadMirror = useCallback(async (targetDate: string) => {
    const token = ++mirrorToken.current;
    setMirror((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const body = await api.get<unknown>(`/integration/aero/movements?date=${targetDate}`);
      if (mirrorToken.current !== token) return null;
      const snapshot = readAeroMovementsSnapshot(body);
      setMirror({
        loading: false,
        error: null,
        snapshot,
      });
      return snapshot;
    } catch {
      if (mirrorToken.current !== token) return null;
      setMirror((prev) => ({ ...prev, loading: false }));
      return null;
    }
  }, []);

  const loadDays = useCallback(async () => {
    try {
      const loaded = await api.get<{ days?: MassasHistoryDay[] }>('/massas-launch/history?days=30');
      setDays({ loading: false, failed: false, list: loaded.days ?? [] });
    } catch {
      setDays((prev) => ({ loading: false, failed: true, list: prev.list }));
    }
  }, []);

  useEffect(() => {
    void loadDays();
  }, [loadDays]);

  useEffect(() => {
    setLoading(true);
    void loadDay(date);
    void loadMirror(date);
  }, [date, loadDay, loadMirror]);

  const unifiedRows = useMemo<MassasUnifiedRow[]>(
    () =>
      massasUnifiedRows({
        launches: dayView?.launches ?? [],
        movements: mirror.snapshot?.movements ?? [],
        products: dayView?.products ?? [],
      }),
    [dayView, mirror.snapshot],
  );

  // Fase 3 (8A): which launches the ERP already holds, for the lock UI. Reconciled
  // rows are in the ERP; a launch inside the trip the queue already claimed is
  // claim-active. Waiting in the queue does not lock: the server builds the body
  // from the row when it arms the claim, so editing before that is safe.
  const lockedLaunchIds = useMemo(() => {
    const inFlight = new Set((readAeroQueue()?.inFlight ?? []).flatMap((item) => item.launchIds ?? []));
    // Un lanzamiento importado trae su `ent_lan`: el asiento del ERP es él
    // mismo, así que su bloqueo es absoluto aunque el espejo ya no lo traiga
    // (ampliación de Wilkin, 21/12/2026).
    const importedLaunchIds = new Set(
      (dayView?.launches ?? []).filter((launch) => launch.ent_lan != null).map((launch) => launch.id),
    );
    const locked = new Map<number, ErpLockState>();
    for (const row of unifiedRows) {
      for (const launchId of row.launchIds) {
        const state = massasLockState({
          reconciled: row.state === 'reconciled',
          inFlightLaunchIds: inFlight,
          launchId,
          erpDispatchState: row.erpDispatchState,
          imported: importedLaunchIds.has(launchId),
        });
        if (state) locked.set(launchId, state);
      }
    }
    return locked;
  }, [unifiedRows, dayView]);

  const aeroCannotReachInternet = useCallback(() => {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (!offline) return false;
    setNotice({ type: 'error', message: t('massas.aero.offline') });
    return true;
  }, [t]);

  /**
   * Dispatches tickets to Scriptable.
   */
  const triggerAeroSync = useCallback(
    async (queue: AeroQueue) => {
      if (deviceLimited) {
        setNotice({ type: 'error', message: t('aeroDevice.actionBlocked') });
        return;
      }
      if (aeroCannotReachInternet()) return;
      const taken = takeAeroBatch(queue, AERO_BATCH_MAX);
      if (taken.batch.length === 0) {
        clearAeroQueue();
        return;
      }

      // Fase 2: launchGroups of ids only; the server builds bodies and claims the rows.
      const [trip] = buildAeroLaunchTrips({
        groups: taken.batch,
        date: queue.date,
        singleCallbackPath: aeroBridgeCallbackFor('entrada', '/massas-history'),
        batchCallbackPath: aeroBridgeCallbackFor('entrada_lote', '/massas-history'),
      });
      if (!trip) {
        setNotice({ type: 'error', message: t('massas.aero.syncNeedsSetup') });
        return;
      }

      let ticket;
      try {
        ticket = await requestAeroBridgeTicket({
          action: trip.action,
          launchGroups: trip.launchGroups,
          callbackPath: trip.callbackPath,
          ...(queue.attemptId ? { previousAttemptId: queue.attemptId } : {}),
        });
      } catch (error) {
        if (error instanceof AeroBridgeTicketValidationError && error.attemptId) {
          void releaseAeroMassasClaim(trip.launchGroups.flat(), error.attemptId);
        }
        const subject = taken.batch.map(queueItemLabel).join('; ');
        setNotice({ type: 'error', message: aeroTicketErrorMessage(error, t, subject) });
        void postAeroAuditEvent({
          event: 'launch_sync',
          phase: 'requested',
          destinationUrl: aeroEndpoint(aeroSettings.wsUrl, 'entradasitem'),
          client: 'web',
          error: 'AERO_TICKET_REFUSED',
          note: `${trip.launchGroups.length} not sent`,
        });
        return;
      }

      writeAeroQueue({ ...taken.rest, inFlight: taken.batch, attemptId: ticket.attemptId });

      const action: AeroPendingAction = trip.action;
      const attempt = { attemptId: ticket.attemptId, startedAt: Date.now() };
      saveAeroPendingAttempt({ action, ...attempt, date: queue.date });

      void postAeroAuditEvent({
        event: 'launch_sync',
        phase: 'requested',
        destinationUrl: aeroEndpoint(aeroSettings.wsUrl, 'entradasitem'),
        client: 'web',
        ...attempt,
        payload: { action: trip.action, launchGroups: trip.launchGroups },
        note:
          trip.launchGroups.length === 1
            ? `${taken.rest.items.length > 0 ? `${taken.rest.items.length} pending` : 'last entry'} · via=bridge`
            : `batch ${trip.launchGroups.length}${taken.rest.items.length > 0 ? ` · ${taken.rest.items.length} pending` : ''} · via=bridge`,
      });

      markAeroBridgePending({ action, date: queue.date, attemptId: ticket.attemptId });
      window.location.href = buildAeroBridgeTriggerUrl({
        ticket: ticket.ticket,
        ticketUrl: ticket.ticketUrl,
      });
    },
    [aeroCannotReachInternet, aeroSettings, deviceLimited, t],
  );

  const handleSendPendingLaunch = useCallback(
    (row: MassasUnifiedRow) => {
      // La tabla esconde las acciones de las filas ajenas; esto es la misma regla del lado del que actúa,
      // porque esconder un botón no autoriza la llamada que llegue igual.
      if (!canManagePendingRow(row, { userId: user?.id, isAdmin: user?.role === 'Administrador' })) {
        setNotice({ type: 'error', message: t('massas.unified.notOwner') });
        return;
      }
      if (!canSendPendingRow(row, { userId: user?.id, isAdmin: user?.role === 'Administrador' })) {
        setNotice({ type: 'error', message: t('massas.unified.uncertain') });
        return;
      }
      if (!aeroSettingsReady(aeroSettings)) {
        setNotice({ type: 'error', message: erpNotReadyMessage(t, aeroSettings) });
        return;
      }
      if (deviceLimited) {
        setNotice({ type: 'error', message: t('aeroDevice.actionBlocked') });
        return;
      }
      if (aeroCannotReachInternet()) return;
      // Mientras el viaje no vuelve, la fila no se ofrece otra vez en esta pestaña: el botón deshabilitado es la
      // mitad visible de la guarda del servidor.
      if (row.launchIds.some((id) => sendingLaunchIds.includes(id))) return;
      setSendingLaunchIds((current) => [...current, ...row.launchIds]);
      const item = pendingLaunchQueueItem({
        productCode: row.productCode,
        productName: row.productName,
        units: row.units,
        operatorName: row.operatorName,
        launchIds: row.launchIds,
      });
      // La cola guardada se fusiona: crear una nueva con una sola entrada descartaba en silencio lo que había
      // quedado de un lote parcial, y esas cajas no llegaban nunca al ERP.
      const previous = readAeroQueue();
      const queue: AeroQueue =
        previous && previous.date === date
          ? { ...previous, inFlight: [], items: [...previous.items.filter((queued) => (queued.launchIds ?? []).every((id) => !row.launchIds.includes(id))), item] }
          : { createdAt: new Date().toISOString(), date, items: [item], inFlight: [] };
      writeAeroQueue(queue);
      // T11: la fila vuelve a ofrecerse cuando el viaje termina —bien o mal—, no queda muerta para siempre.
      void triggerAeroSync(queue).finally(() => {
        setSendingLaunchIds((current) => current.filter((id) => !row.launchIds.includes(id)));
      });
    },
    [aeroCannotReachInternet, aeroSettings, date, deviceLimited, sendingLaunchIds, t, triggerAeroSync],
  );

  const retryFailedLaunches = useCallback(() => {
    // El modal se cierra primero: el aviso de «sin conexión» se dibuja sólo cuando no hay modal abierto, así que
    // salir por la guarda antes de cerrarlo dejaba el mensaje escrito y nunca visible.
    setResultModal(null);
    if (aeroCannotReachInternet()) return;
    const queue = readAeroQueue();
    if (!queue) return;
    void triggerAeroSync(queue);
  }, [aeroCannotReachInternet, triggerAeroSync]);

  /**
   * Sincronizar com ERP — reads movements for the date into the mirror.
   */
  const handleSyncFromErp = async (row?: MassasUnifiedRow) => {
    if (deviceLimited) {
      setNotice({ type: 'error', message: t('aeroDevice.actionBlocked') });
      return;
    }
    if (!aeroSettingsReady(aeroSettings)) {
      setNotice({ type: 'error', message: erpNotReadyMessage(t, aeroSettings) });
      return;
    }
    if (aeroCannotReachInternet()) return;

    let ticket;
    try {
      ticket = await requestAeroBridgeTicket({
        action: 'movimentos',
        date,
        sides: ['E'],
        callbackPath: aeroBridgeCallbackFor('movimentos', `/massas-history?date=${date}`),
      });
    } catch (error) {
      const subject = row
        ? `${row.productName} · ${row.units} un · ${row.operatorName} · ${formatDateLabel(date)}`
        : formatDateLabel(date);
      setNotice({ type: 'error', message: aeroTicketErrorMessage(error, t, subject) });
      return;
    }

    const attempt = { attemptId: ticket.attemptId, startedAt: Date.now() };
    if (row) {
      saveMassasVerifyMarker({
        attemptId: attempt.attemptId,
        date,
        launchIds: row.launchIds,
        productCode: row.productCode,
        productName: row.productName,
        units: row.units,
        operatorName: row.operatorName,
      });
    } else {
      clearMassasVerifyMarker();
    }
    saveAeroPendingAttempt({ action: 'movimentos', ...attempt, date });

    void postAeroAuditEvent({
      event: 'read_history',
      phase: 'requested',
      destinationUrl: aeroEndpoint(aeroSettings.wsUrl, 'movimentoitem'),
      client: 'web',
      payload: { action: 'movimentos', date, sides: ['E'] },
      note: 'via=bridge',
      ...attempt,
    });

    markAeroBridgePending({ action: 'movimentos', date, attemptId: ticket.attemptId });
    window.location.href = buildAeroBridgeTriggerUrl({
      ticket: ticket.ticket,
      ticketUrl: ticket.ticketUrl,
    });
  };

  const handleMovementsCallback = useCallback(
    async (
      data: unknown,
      callback?: { attemptId?: string; bridgeVersion?: string },
      options?: { presentation?: 'standalone' | 'folded' },
    ): Promise<{ tone: 'ok' | 'warn' | 'error'; line: string | null }> => {
      const folded = options?.presentation === 'folded';
      const pending = loadAeroPendingAttempt('movimentos');
      // Auto-read after a write carries the write trip's attempt; a plain read carries its own.
      const attempt =
        pending && (!callback?.attemptId || pending.attemptId === callback.attemptId)
          ? pending
          : callback?.attemptId
            ? { action: 'movimentos' as const, attemptId: callback.attemptId, startedAt: Date.now(), date }
            : pending;
      if (pending) clearAeroPendingAttempt();
      const answeredDate = aeroAttemptDate(attempt, date);
      const pairing = attempt
        ? { attemptId: attempt.attemptId, startedAt: attempt.startedAt, client: 'web' as const }
        : { client: 'web' as const };
      const marker = attempt ? readMassasVerifyMarker(attempt.attemptId) : null;
      const subject = marker
        ? `${marker.productName} · ${marker.units} un · ${marker.operatorName} · ${formatDateLabel(marker.date)}`
        : formatDateLabel(answeredDate);

      const read = readAeroMovements(data);
      if (read.status === 'error') {
        clearMassasVerifyMarker(attempt?.attemptId);
        const detail = aeroBridgeErrorMessage(
          {
            code: read.code ?? 'movements_unreadable',
            message: read.message ?? read.detail ?? null,
            endpoint: read.endpoint,
            httpStatus: read.httpStatus,
            side: read.side,
          },
          t,
          {
            subject,
            endpoint: aeroSafeEndpointLabel(aeroSettings.wsUrl, 'movimentoitem'),
          },
        );
        if (!folded) {
          setSyncResult({
            feedback: movementsSyncFeedback({ status: 'error', count: 0 }),
            detail,
            message: t('massas.erp.readFailedDetail', { date: formatDateLabel(answeredDate) }),
            dateLabel: formatDateLabel(answeredDate),
          });
        }
        void postAeroAuditEvent({
          event: 'read_history',
          phase: 'result',
          destinationUrl: aeroEndpoint(aeroSettings.wsUrl, 'movimentoitem'),
          error: read.code ?? read.message ?? 'movements_unreadable',
          note: 'via=bridge',
          ...pairing,
        });
        setMirror({
          loading: false,
          error: detail,
          snapshot: null,
        });
        return {
          tone: 'error',
          line: `${t('massas.erp.readFailedDetail', { date: formatDateLabel(answeredDate) })}\n${detail}`,
        };
      }

      // El ERP puede devolver asientos de otro día en la misma respuesta. Guardarlos bajo la fecha consultada
      // mezclaría dos jornadas en el espejo: se conservan sólo los del día que se pidió, igual que en Salida.
      const sameDayMovements = read.movements.filter((movement) => movement.entryDate === answeredDate);
      const foreignDaySeats = read.movements.length - sameDayMovements.length;
      const discarded =
        read.skipped > 0 || foreignDaySeats > 0
          ? t('massas.erp.verifyDiscarded', { skipped: read.skipped, otherDay: foreignDaySeats })
          : null;

      void postAeroAuditEvent({
        event: 'read_history',
        phase: 'result',
        destinationUrl: aeroEndpoint(aeroSettings.wsUrl, 'movimentoitem'),
        note: `seats=${sameDayMovements.length} skipped=${read.skipped} · other_day=${foreignDaySeats} · via=bridge`,
        ...pairing,
      });

      try {
        // Provenance ingestion: the server holds the raw read under this attempt and may
        // already have ingested it; from-ticket confirms idempotently. No snapshot is posted.
        if (!attempt?.attemptId) throw new Error('AERO_MOVEMENTS_ATTEMPT_NOT_FOUND');
        const stored = await confirmAeroMovementsFromTicket(attempt.attemptId);
        const discardedDetail =
          stored.skipped > 0 || foreignDaySeats > 0
            ? t('massas.erp.verifyDiscarded', { skipped: stored.skipped, otherDay: foreignDaySeats })
            : null;
        const [snapshot, loadedDay] = await Promise.all([
          loadMirror(answeredDate),
          marker ? loadDay(answeredDate) : Promise.resolve(null),
        ]);
        let message: string | undefined;
        let tone: AeroSyncFeedback['tone'] | undefined;
        if (marker && loadedDay) {
          const rows = massasUnifiedRows({
            launches: loadedDay.launches,
            movements: snapshot?.movements ?? sameDayMovements,
            products: loadedDay.products,
          });
          const row = rows.find((candidate) =>
            candidate.launchIds.some((id) => marker.launchIds.includes(id)),
          );
          if (row?.state === 'reconciled') {
            const reconciliation = reconcileAeroMovements(
              snapshot?.movements ?? sameDayMovements,
              loadedDay.launches,
            );
            const candidates = sameDayMovements.filter(
              (movement) =>
                movement.movementType === 'E' &&
                reconciliation.reconciled.includes(movement.entLan) &&
                (movement.productCode.replace(/^0+/, '') || '0') ===
                  (marker.productCode.replace(/^0+/, '') || '0') &&
                Math.round(movement.quantity * 1000) === Math.round(marker.units * 1000),
            );
            message =
              candidates.length === 1
                ? t('massas.erp.verifyReconciled', {
                    product: marker.productName,
                    units: marker.units,
                    operator: marker.operatorName,
                    date: formatDateLabel(marker.date),
                    entLan: candidates[0]!.entLan,
                  })
                : t('massas.erp.verifyReconciledNoSeat', {
                    product: marker.productName,
                    units: marker.units,
                    operator: marker.operatorName,
                    date: formatDateLabel(marker.date),
                  });
            tone = 'ok';
          } else {
            message = t('massas.erp.verifyPending', {
              product: marker.productName,
              units: marker.units,
              operator: marker.operatorName,
              date: formatDateLabel(marker.date),
              count: stored?.massas ?? 0,
            });
            tone = 'warn';
          }
        }
        clearMassasVerifyMarker(attempt?.attemptId);
        const feedback = movementsSyncFeedback({ status: 'ok', count: stored?.massas ?? 0 });
        const detail = discardedDetail
          ? withAeroBridgeVersionWarning(discardedDetail, callback, t)
          : withAeroBridgeVersionWarning('', callback, t) || null;
        if (!folded) {
          setSyncResult({
            feedback: tone ? { ...feedback, tone } : feedback,
            detail,
            ...(message ? { message } : {}),
            dateLabel: formatDateLabel(answeredDate),
          });
        }
        const readLine =
          message ??
          t(feedback.messageKey, { count: feedback.count, date: formatDateLabel(answeredDate) });
        return {
          tone: discardedDetail ? 'warn' : (tone ?? feedback.tone),
          line: detail ? `${readLine}\n${detail}` : readLine,
        };
      } catch {
        clearMassasVerifyMarker(attempt?.attemptId);
        // La lectura llegó; lo que falló fue confirmarla en el espejo. El servidor puede haberla
        // ingerido al guardar el resultado, así que se recarga antes de concluir.
        void Promise.all([loadMirror(answeredDate), loadDay(answeredDate)]);
        const detail = withAeroBridgeVersionWarning(
          t('massas.erp.storeFailedDetail', { count: sameDayMovements.length }),
          callback,
          t,
        );
        setMirror((prev) => ({ ...prev, loading: false, error: detail }));
        if (!folded) {
          setSyncResult({
            feedback: movementsSyncFeedback({ status: 'error', count: 0 }),
            detail: discarded,
            message: detail,
            dateLabel: formatDateLabel(answeredDate),
          });
        }
        return { tone: 'error', line: discarded ? `${detail}\n${discarded}` : detail };
      }
    },
    [aeroSettings.wsUrl, date, loadDay, loadMirror, t],
  );

  const handleImportErpSeat = async (request: {
    entLan: number;
    operatorName: string;
    productCode: string;
    boxes: number;
    date: string;
  }) => {
    const guard = creationGuards(`massas-import:${request.entLan}`);
    if (!guard.tryAcquire()) return;
    setImportingEntLan(request.entLan);
    const audit = {
      date: request.date,
      entLan: request.entLan,
      productCode: request.productCode,
      boxes: request.boxes,
    };
    const intent = creationIntents(`massas-import:${request.entLan}`);
    const payload = aeroImportPayload(
      { entLan: request.entLan, operatorName: request.operatorName },
      { productCode: request.productCode, boxes: request.boxes },
      request.date,
    );
    try {
      // La clave viaja en `headers`: pasar el objeto suelto como init lo
      // descarta fetch y el servidor rechaza la importación sin clave (400).
      await api.post('/massas-launch', payload, { headers: intent.headersFor(payload) });
      intent.succeed();
      void postAeroAuditEvent(aeroImportAuditEvent(audit));
      setNotice({
        type: 'success',
        message: t('massas.erp.importedDetail', {
          entLan: request.entLan,
          product: request.productCode,
          boxes: request.boxes,
          operator: request.operatorName,
          date: formatDateLabel(request.date),
        }),
      });
      await Promise.all([loadDay(date), loadMirror(date)]);
    } catch (err) {
      void postAeroAuditEvent(aeroImportAuditEvent({ ...audit, error: 'AERO_IMPORT_REFUSED' }));
      const known = err instanceof ApiClientError ? resolveApiErrorKey(err.status, err.message, err.code) : null;
      setNotice({
        type: 'error',
        message: t('massas.erp.importErrorDetail', {
          entLan: request.entLan,
          product: request.productCode,
          boxes: request.boxes,
          operator: request.operatorName,
          date: formatDateLabel(request.date),
          detail: known ? t(known) : t('massas.erp.importError'),
        }),
      });
    } finally {
      setImportingEntLan(null);
      guard.release();
    }
  };

  const handleCreateOperator = async (row: MassasUnifiedRow) => {
    const entLan = row.entLans[0];
    const guard = creationGuards(`massas-operator:${entLan}`);
    if (!guard.tryAcquire()) return;
    setCreatingOperatorEntLan(entLan);
    const username = deriveUsername(row.operatorName);
    const display_name = deriveDisplayName(row.operatorName);
    try {
      // No password is chosen here: the server issues the temporary and returns it once, and this
      // dialog is the one place it is shown -- the operator has to receive it from the administrator.
      const created = await api.post<{
        user: { username: string; must_change_password?: boolean };
        temporary_password: string;
      }>('/admin/users', {
        username,
        display_name,
        role_id: QUICK_WORKER_ROLE_ID,
      }, {
        headers: creationIntents(`massas-operator:${entLan}`).headersFor({
          username,
          display_name,
          role_id: QUICK_WORKER_ROLE_ID,
        }),
      });
      creationIntents(`massas-operator:${entLan}`).succeed();

      setNotice({
        type: 'success',
        message: created?.temporary_password
          ? t('massas.unified.operatorCreatedTemporaryDetail', {
              name: display_name,
              username: created.user?.username || username,
              entLan,
              temporaryPassword: created.temporary_password,
            })
          : t('massas.unified.operatorCreatedDetail', {
              name: display_name,
              username,
              entLan,
            }),
      });
      await Promise.all([loadDay(date), loadMirror(date)]);
    } catch (err) {
      const detail =
        err instanceof ApiClientError && (err.status === 409 || err.message.includes('userAlreadyExists'))
          ? t('massas.unified.operatorAlreadyExistsReset')
          : t('share.createServerError');
      setNotice({
        type: 'error',
        message: t('massas.unified.operatorCreateErrorDetail', {
          name: display_name,
          username,
          detail,
        }),
      });
    } finally {
      setCreatingOperatorEntLan(null);
      guard.release();
    }
  };

  // Editing handlers for today
  const startEditing = (launch: MassaIndividualLaunch) => {
    if (!isToday) return;
    const lockState = lockedLaunchIds.get(launch.id) ?? null;
    if (lockState) {
      // Bloqueo absoluto (asiento ya en el ERP): ni el Administrador abre el
      // desbloqueo; la frase del bloqueo es toda la respuesta.
      if (!isAdmin || massasLockIsAbsolute(lockState)) {
        setNotice({ type: 'error', message: t(erpLockMessageKey(lockState)) });
        return;
      }
      setOverrideRequest({ action: 'edit', launch, lockState });
      return;
    }
    overrideReasonRef.current = null;
    setEditingLaunchId(launch.id);
    setEditingBoxes(String(launch.boxes));
  };

  const cancelEditing = () => {
    setEditingLaunchId(null);
    setEditingBoxes('');
    overrideReasonRef.current = null;
  };

  const saveEditing = async (launchId: number, overrideReason?: string) => {
    if (!isToday) return;
    const boxesNum = parseInt(editingBoxes, 10);
    if (!Number.isInteger(boxesNum) || boxesNum <= 0 || editingBusy) return;
    if (!editGuard.tryAcquire()) return;
    setEditingBusy(true);
    setNotice(null);
    const launch = dayView?.launches.find((candidate) => candidate.id === launchId);
    const product = launch?.product_name ?? `#${launchId}`;
    const operator = launch?.display_name || launch?.username || '';
    try {
      await api.put(
        `/massas-launch/${launchId}`,
        { boxes: boxesNum },
        { headers: overrideHeaders(isAdmin, overrideReason ?? overrideReasonRef.current) },
      );
      overrideReasonRef.current = null;
      setEditingLaunchId(null);
      setEditingBoxes('');
      setNotice({
        type: 'success',
        message: t('massas.updateSuccessDetail', { product, boxes: boxesNum, operator }),
      });
      await loadDay(date);
    } catch (err) {
      // The server revealed a lock the screen did not know about: an admin may
      // still proceed, but only through the same audited override; anyone else
      // gets the truthful lock message and no override is ever sent for them.
      if (isAdmin && !overrideReason && !overrideReasonRef.current && isErpLockedError(err) && !isAbsoluteErpLockedError(err) && launch) {
        setOverrideRequest({ action: 'edit-save', launch, lockState: null });
        return;
      }
      const known =
        err instanceof ApiClientError ? resolveApiErrorKey(err.status, err.message, err.code) : null;
      setNotice({
        type: 'error',
        message: t('massas.updateErrorDetail', {
          product,
          operator,
          detail: known ? t(known) : t('massas.updateError'),
        }),
      });
    } finally {
      setEditingBusy(false);
      editGuard.release();
    }
  };

  /** Pide confirmación; el borrado corre recién en el diálogo. */
  const handleDeleteLaunch = (launchId: number) => {
    if (!isToday) return;
    const launch = dayView?.launches.find((row) => row.id === launchId);
    const lockState = lockedLaunchIds.get(launchId) ?? null;
    if (lockState && launch) {
      if (!isAdmin || massasLockIsAbsolute(lockState)) {
        setNotice({ type: 'error', message: t(erpLockMessageKey(lockState)) });
        return;
      }
      setOverrideRequest({ action: 'delete', launch, lockState });
      return;
    }
    setDeleteTarget({
      id: launchId,
      label: launch ? `${launch.product_name} · ${launch.boxes}` : formatDateLabel(date),
    });
  };

  /** Confirmado: borra, recarga el día y responde en su ventana. */
  const confirmDeleteLaunch = async (override?: { launch: MassaIndividualLaunch; reason: string }) => {
    const target = override
      ? {
          id: override.launch.id,
          label: `${override.launch.product_name} · ${override.launch.boxes}`,
        }
      : deleteTarget;
    if (!target) return;
    if (!deleteGuard.tryAcquire()) return;
    setDeleteTarget(null);
    setDeletingLaunchId(target.id);
    try {
      await api.del(`/massas-launch/${target.id}`, {
        headers: overrideHeaders(isAdmin, override?.reason),
      });
      setDeleteResult({
        tone: 'success',
        message: t('massas.deleteSuccessDetail', { label: target.label }),
      });
      await loadDay(date);
    } catch (err) {
      const launch = dayView?.launches.find((row) => row.id === target.id);
      if (isAdmin && !override && isErpLockedError(err) && !isAbsoluteErpLockedError(err) && launch) {
        setOverrideRequest({ action: 'delete', launch, lockState: null });
        return;
      }
      const known =
        err instanceof ApiClientError ? resolveApiErrorKey(err.status, err.message, err.code) : null;
      setDeleteResult({
        tone: 'error',
        message: t('massas.deleteErrorDetail', {
          label: target.label,
          detail: known ? t(known) : t('massas.deleteError'),
        }),
      });
    } finally {
      setDeletingLaunchId(null);
      deleteGuard.release();
    }
  };

  const confirmOverride = (reason: string) => {
    const request = overrideRequest;
    setOverrideRequest(null);
    if (!request || !isAdmin) return;
    if (request.action === 'edit') {
      overrideReasonRef.current = reason;
      setEditingLaunchId(request.launch.id);
      setEditingBoxes(String(request.launch.boxes));
    } else if (request.action === 'edit-save') {
      void saveEditing(request.launch.id, reason);
    } else {
      void confirmDeleteLaunch({ launch: request.launch, reason });
    }
  };

  // WhatsApp handlers
  const handleOpenWhatsApp = async () => {
    if (!previewMessage) return;
    const products = unifiedRows
      .map((row) => `${row.productName} · ${row.units} un · ${row.operatorName}`)
      .join('; ');
    const formattedNumber = toWhatsAppNumber(phone);
    if (formattedNumber) {
      const link = waMeLink(formattedNumber, previewMessage);
      const opened = link ? window.open(link, '_blank', 'noopener,noreferrer') : null;
      setNotice({
        type: opened ? 'success' : 'error',
        message: t(opened ? 'massas.shareOpenedDetail' : 'massas.shareFailedDetail', {
          date: formatDateLabel(date),
          products,
        }),
      });
      return;
    }
    const outcome = await shareOrCopy(previewMessage);
    if (outcome === 'cancelled') {
      setNotice({
        type: 'error',
        message: t('massas.shareCancelledDetail', { date: formatDateLabel(date) }),
      });
    } else if (outcome === 'failed' || outcome === 'photos-failed') {
      setNotice({
        type: 'error',
        message: t('massas.shareFailedDetail', { date: formatDateLabel(date), products }),
      });
    } else {
      setNotice({
        type: 'success',
        message: t(outcome === 'copied' ? 'massas.shareCopiedDetail' : 'massas.shareOpenedDetail', {
          date: formatDateLabel(date),
          products,
        }),
      });
    }
  };

  const bridgeWatchdog = useRef<number | null>(null);

  const disarmBridgeWatchdog = useCallback(() => {
    if (bridgeWatchdog.current === null) return;
    window.clearTimeout(bridgeWatchdog.current);
    bridgeWatchdog.current = null;
  }, []);

  const warnBridgeDidNotReturn = useCallback(() => {
    setNotice({ type: 'error', message: t('massas.aero.scriptableNoReturn') });
    clearAeroBridgePending();
    disarmBridgeWatchdog();
  }, [disarmBridgeWatchdog, t]);

  const armBridgeWatchdog = useCallback(() => {
    const queryString = location.search || window.location.search;
    if (parseAeroCallback(queryString)) return;
    const mark = readAeroBridgePending();
    disarmBridgeWatchdog();
    if (!mark) return;
    if (aeroBridgeMarkExpired(mark, Date.now())) {
      warnBridgeDidNotReturn();
      return;
    }
    const remaining = mark.at + AERO_BRIDGE_MARK_TTL_MS - Date.now();
    bridgeWatchdog.current = window.setTimeout(() => {
      bridgeWatchdog.current = null;
      if (!aeroBridgeMarkExpired(mark, Date.now())) return;
      warnBridgeDidNotReturn();
    }, Math.max(remaining, 0) + 250);
  }, [disarmBridgeWatchdog, warnBridgeDidNotReturn]);

  useEffect(() => {
    armBridgeWatchdog();
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      armBridgeWatchdog();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      disarmBridgeWatchdog();
    };
  }, [armBridgeWatchdog, disarmBridgeWatchdog]);

  /**
   * Shortcut callback return handler: verdict opens in MassasHistoryPage per Requirement 6.
   */
  useEffect(() => {
    if (aeroCallbackHandled.current) return;
    const queryString = location.search || window.location.search;
    if (!parseAeroCallback(queryString)) return;
    aeroCallbackHandled.current = true;
    void (async () => {
      const peek = parseAeroCallback(queryString);
      const peekAction =
        peek?.kind === 'bridge' ? peek.action : peek?.kind === 'error' ? peek.action : undefined;
      const expectedAttempt =
        (peekAction ? loadAeroPendingAttempt(peekAction as AeroPendingAction) : null) ??
        loadAeroPendingAttempt('entrada_lote') ??
        loadAeroPendingAttempt('entrada') ??
        loadAeroPendingAttempt('movimentos');
      const parsed = await resolveAeroCallback(queryString, undefined, {
        expectedAttemptId: expectedAttempt?.attemptId ?? null,
      });
      if (!parsed) return;
      window.history.replaceState({}, '', `${window.location.pathname}${window.location.hash}`);
      clearAeroBridgePending();
      disarmBridgeWatchdog();

      if (parsed.kind === 'error' && parsed.code === 'bridge_attempt_mismatch') {
        // Another trip's answer: do not clear this trip's pending attempt or queue.
        setResultModal({
          type: 'error',
          title: t('massas.erp.syncErrorTitle'),
          message: withAeroBridgeVersionWarning(
            aeroBridgeErrorMessage(parsed, t, { subject: formatDateLabel(date), write: false }),
            parsed,
            t,
          ),
        });
        return;
      }

      if (parsed.kind === 'error') {
        const attempt =
          loadAeroPendingAttempt('entrada_lote') ??
          loadAeroPendingAttempt('entrada') ??
          loadAeroPendingAttempt('movimentos');
        clearAeroPendingAttempt();
        if (attempt?.action !== 'movimentos') {
          const queue = readAeroQueue();
          if (queue && queue.inFlight.length > 0) {
            const restored = requeueInFlightAeroQueue(queue);
            writeAeroQueue(restored);
          }
        }
        void postAeroAuditEvent({
          event: attempt?.action === 'movimentos' ? 'read_history' : 'launch_sync',
          phase: 'result',
          destinationUrl: aeroDestination() ?? aeroSettings.wsUrl ?? '',
          error: parsed.code,
          note: parsed.message ? `${parsed.message} · via=bridge` : 'via=bridge',
          ...(attempt ? { attemptId: attempt.attemptId, startedAt: attempt.startedAt } : {}),
          client: 'web',
        });
        const queue = readAeroQueue();
        const subject =
          attempt?.action === 'movimentos'
            ? formatDateLabel(aeroAttemptDate(attempt, date))
            : queue?.inFlight.map(queueItemLabel).join('; ') || formatDateLabel(date);
        if (
          (parsed.code === 'bridge_envelope_rejected' || parsed.code === 'bridge_untrusted_ticket_url') &&
          attempt &&
          attempt.action !== 'movimentos'
        ) {
          // The bridge refused before any ERP call: release the claim for a clean retry.
          const queued = readAeroQueue();
          const ids = (queued?.inFlight ?? []).flatMap((item) => item.launchIds ?? []);
          if (ids.length > 0) void releaseAeroMassasClaim(ids, attempt.attemptId);
        }
        const unreachable = ['wifi_required', 'erp_unreachable', 'unreachable'].includes(parsed.code);
        setResultModal({
          type: 'error',
          title: unreachable ? t('massas.aero.wifiRequiredTitle') : t('massas.erp.syncErrorTitle'),
          message: withAeroBridgeVersionWarning(
            aeroBridgeErrorMessage(parsed, t, {
              subject,
              endpoint: aeroSafeEndpointLabel(
                aeroSettings.wsUrl,
                attempt?.action === 'movimentos' ? 'movimentoitem' : 'entradasitem',
              ),
              write: attempt?.action !== 'movimentos',
            }),
            parsed,
            t,
          ),
        });
        return;
      }

      if (parsed.kind === 'test') {
        const pending = loadAeroPendingTest();
        const destinationUrl = pending?.destinationUrl ?? aeroDestination() ?? aeroSettings.wsUrl;
        clearAeroPendingTest();
        void postAeroAuditEvent(
          aeroTestResultEvent({ verdict: parsed.verdict, raw: parsed.raw, destinationUrl }),
        );
        setAeroTestOutcome({ verdict: parsed.verdict, raw: parsed.raw, destinationUrl, ...(parsed.attemptId ? { attemptId: parsed.attemptId } : {}), ...(parsed.bridgeVersion ? { bridgeVersion: parsed.bridgeVersion } : {}) });
        saveAeroTestOutcome({ verdict: parsed.verdict, raw: parsed.raw, destinationUrl, ...(parsed.attemptId ? { attemptId: parsed.attemptId } : {}), ...(parsed.bridgeVersion ? { bridgeVersion: parsed.bridgeVersion } : {}) });
        return;
      }

      if (parsed.kind === 'bridge') {
        if (parsed.action === 'movimentos') {
          void handleMovementsCallback(parsed.data, parsed);
          return;
        }

        const isComposite =
          typeof parsed.data === 'object' &&
          parsed.data !== null &&
          !Array.isArray(parsed.data) &&
          'launch' in parsed.data;

        const launchData = isComposite
          ? (parsed.data as { launch: unknown; read?: unknown }).launch
          : parsed.data;
        const readData = isComposite
          ? (parsed.data as { launch: unknown; read?: unknown }).read
          : undefined;

        const readOutcome = readData !== undefined ? readAeroMovements(readData) : null;
        const hasValidRead = readOutcome?.status === 'ok';
        const readFailure =
          readOutcome?.status === 'error'
            ? aeroBridgeErrorMessage(
                {
                  code: readOutcome.code ?? 'movements_unreadable',
                  message: readOutcome.message ?? readOutcome.detail ?? null,
                  endpoint: readOutcome.endpoint,
                  httpStatus: readOutcome.httpStatus,
                  side: readOutcome.side,
                },
                t,
                { endpoint: aeroSafeEndpointLabel(aeroSettings.wsUrl, 'movimentoitem') },
              )
            : null;

        let foldedRead: { tone: 'ok' | 'warn' | 'error'; line: string | null } | null = null;
        if (hasValidRead) {
          clearAeroAutoRead();
          foldedRead = await handleMovementsCallback(readData, parsed, { presentation: 'folded' });
          // A read that could not be confirmed must not be lost: re-arm the
          // auto-read so closing the single dialog retries it.
          if (foldedRead.tone === 'error') armAeroAutoRead(date);
        }
        const readLine = foldedRead?.line ?? readFailure;

        if (parsed.action === 'entrada_lote') {
          const attempt = loadAeroPendingAttempt('entrada_lote');
          clearAeroPendingAttempt();
          const pairing = attempt
            ? { attemptId: attempt.attemptId, startedAt: attempt.startedAt, client: 'web' as const }
            : { client: 'web' as const };
          const queue = readAeroQueue();
          const sent = queue?.inFlight ?? [];
          const expected = sent.length > 0 ? sent.length : Array.isArray(launchData) ? launchData.length : 1;
          const batch = readAeroBatchResult(launchData, expected);
          const destination = aeroDestination();

          void postAeroAuditEvent({
            event: 'launch_sync',
            phase: 'result',
            destinationUrl: destination ?? aeroSettings.wsUrl ?? '',
            httpStatus: batch.ok === batch.total ? 200 : null,
            response: `${batch.ok}/${batch.total} ok`,
            error: batch.failed > 0 ? batch.message ?? 'batch_item_failed' : null,
            note: `batch ok=${batch.ok} failed=${batch.failed} · via=bridge`,
            ...pairing,
          });

          const feedback = batchSyncFeedback(batch);

          if (!feedback) {
            const rest = queue
              ? {
                  ...queue,
                  items: [...(batch.ok === 1 ? sent.slice(1) : sent), ...queue.items],
                  inFlight: [],
                }
              : null;
            if (rest && rest.items.length > 0 && !(foldedRead && foldedRead.tone !== 'ok')) {
              writeAeroQueue(rest);
              void triggerAeroSync(rest);
              return;
            }
            clearAeroQueue();
            if (batch.ok === 1 && !hasValidRead) armAeroAutoRead(date);
            const label = sent[0] ? queueItemLabel(sent[0]) : formatDateLabel(date);
            setResultModal(
              batch.ok === 1
                ? {
                    type: foldedRead && foldedRead.tone !== 'ok' ? 'warn' : 'success',
                    message: `${label}: ${batch.message ?? t('massas.aero.syncConfirmYes')}${readLine ? `\n${readLine}` : ''}`,
                    sentToErp: true,
                  }
                : {
                    type: 'error',
                    message: `${label}: ${batch.message ?? t('massas.aero.syncConfirmNo')}${readLine ? `\n${readLine}` : ''}`,
                  },
            );
            return;
          }

          // Solo el fallo cierto vuelve a la cola: el incierto o sin respuesta
          // queda bloqueado en el servidor hasta verificar, y reencolarlo
          // haría que el reintento del lote entero chocara con su 409.
          const failedItems = batch.items
            .filter(
              (item) =>
                !item.ok &&
                ((item.answered && !item.uncertain) ||
                  // Puente viejo: solo posteó el primer cuerpo; el resto nunca salió.
                  (batch.legacyIncomplete === true && !item.answered)),
            )
            .map((item) => sent[item.index])
            .filter((item): item is NonNullable<typeof item> => item !== undefined);
          const retryItems = batch.state === 'complete' ? [] : failedItems;
          const rest = queue ? { ...queue, items: [...retryItems, ...queue.items], inFlight: [] } : null;
          if (rest) writeAeroQueue(rest);
          else clearAeroQueue();

          if (batch.ok > 0 && !rest?.items.length && !hasValidRead) armAeroAutoRead(date);
          const headline = t(feedback.messageKey, {
            ...feedback.params,
            count: feedback.count,
            date: queue?.date ? formatDateLabel(queue.date) : '',
            detail: batch.message ?? t('massas.erp.batchNoDetail'),
          });
          setResultModal({
            type:
              feedback.tone === 'ok' && foldedRead && foldedRead.tone !== 'ok'
                ? 'warn'
                : feedback.tone === 'ok'
                  ? 'success'
                  : feedback.tone === 'warn'
                    ? 'warn'
                    : 'error',
            title: t(feedback.titleKey),
            message: withAeroBridgeVersionWarning(
              [
                headline,
                ...aeroBatchDetailLines(batch, sent.map(queueItemLabel), t),
                ...(readLine ? [readLine] : []),
              ].join('\n'),
              parsed,
              t,
            ),
            sentToErp: batch.ok > 0,
            retryCount: retryItems.length > 0 ? retryItems.length : undefined,
          });
          return;
        }

        const outcome = readAeroBridgeResult(launchData);
        const attempt = parsed.action === 'entrada' ? loadAeroPendingAttempt('entrada') : null;
        clearAeroPendingAttempt();
        const pairing = attempt
          ? { attemptId: attempt.attemptId, startedAt: attempt.startedAt, client: 'web' as const }
          : { client: 'web' as const };
        void postAeroAuditEvent({
          event: 'launch_sync',
          phase: 'result',
          destinationUrl: aeroDestination() ?? aeroSettings.wsUrl ?? '',
          httpStatus: outcome.status === 'ok' ? 200 : null,
          response: outcome.message,
          error: outcome.status === 'error' ? outcome.message ?? 'bridge_unreadable' : null,
          note: `action=${parsed.action} · via=bridge`,
          ...pairing,
        });

        if (parsed.action !== 'entrada') return;

        const queue = readAeroQueue();
        if (outcome.status === 'ok' && queue) {
          const rest = { ...queue, inFlight: [] };
          if (rest.items.length > 0 && !(foldedRead && foldedRead.tone !== 'ok')) {
            writeAeroQueue(rest);
            void triggerAeroSync(rest);
            return;
          }
        }

        const refused =
          outcome.status !== 'ok' && !outcome.uncertain && queue
            ? { ...queue, items: [...queue.inFlight, ...queue.items], inFlight: [] }
            : outcome.status !== 'ok' && queue
              ? { ...queue, items: queue.items, inFlight: [] }
              : null;
        if (refused && refused.items.length > 0) {
          writeAeroQueue(refused);
        } else {
          clearAeroQueue();
        }

        if (outcome.status === 'ok' && !hasValidRead) armAeroAutoRead(date);
        const label = queue?.inFlight[0] ? queueItemLabel(queue.inFlight[0]) : formatDateLabel(date);
        const outcomeMessage =
          outcome.status === 'ok'
            ? `${label}: ${outcome.message || t('massas.aero.syncConfirmYes')}`
            : outcome.code || outcome.detail || outcome.httpStatus
              ? aeroBridgeErrorMessage(outcome, t, {
                  subject: label,
                  endpoint: aeroSafeEndpointLabel(aeroSettings.wsUrl, 'entradasitem'),
                  write: true,
                })
              : `${label}: ${outcome.message || t('massas.aero.syncConfirmNo')}`;
        setResultModal({
          type:
            outcome.status === 'ok' && foldedRead && foldedRead.tone !== 'ok'
              ? 'warn'
              : outcome.status === 'ok'
                ? 'success'
                : 'error',
          title: outcome.status === 'ok' ? t('massas.successTitle') : t('massas.errorTitle'),
          message: withAeroBridgeVersionWarning(
            readLine ? `${outcomeMessage}\n${readLine}` : outcomeMessage,
            parsed,
            t,
          ),
          sentToErp: outcome.status === 'ok',
          retryCount: outcome.status === 'ok' || outcome.uncertain ? undefined : 1,
        });
      }
    })();
  }, [aeroDestination, aeroSettings.wsUrl, date, disarmBridgeWatchdog, handleMovementsCallback, t, triggerAeroSync]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      if (aeroCallbackHandled.current) return;
      if (parseAeroCallback(window.location.search)) return;
      const pending = loadAeroPendingTest();
      if (!pending) return;
      clearAeroPendingTest();
      void postAeroAuditEvent(aeroTestNoVerdictEvent({ destinationUrl: pending.destinationUrl }));
      setAeroTestOutcome({ verdict: 'unknown', raw: '', destinationUrl: pending.destinationUrl });
      saveAeroTestOutcome({ verdict: 'unknown', raw: '', destinationUrl: pending.destinationUrl });
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);


  // El día tiene algo que mandar sólo si hay lanzamientos o asientos del espejo: con el día vacío la vista previa
  // queda en blanco y el bloque se dibuja igual, como en el histórico de Salidas.
  const hasShareableData = Boolean(dayView && (dayView.launches.length > 0 || unifiedRows.length > 0));

  const previewMessage = useMemo(() => {
    if (!dayView || !hasShareableData) return '';
    return massasMessage(dayView, unifiedRows);
  }, [dayView, unifiedRows, hasShareableData]);

  const closeResultModal = () => {
    setResultModal(null);
    if (!consumeAeroAutoRead(date)) return;
    void handleSyncFromErp();
  };

  /**
   * La palabra de la tablet, en el servidor.
   *
   * Antes vivía en el `localStorage` de este navegador: marcar una fila acá no cambiaba nada en el teléfono del
   * operario, y los dos clientes podían discrepar para siempre. Ahora se escribe en el servidor y el día releído
   * manda; el almacén local queda sólo como caché para pintar mientras llega la lectura.
   */
  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <LoadingSpinner />
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto space-y-4 pb-12 sm:space-y-6">
      {/* El pasado no sincroniza: el aviso de dispositivo sólo tiene sentido en el día de hoy. */}
      {aeroAllowed && deviceLimited && isToday && <AeroDeviceBanner device={device} />}

      {/* Header and Cross link back to today's launch */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 bg-white p-4 rounded-xl border border-gray-200 shadow-sm sm:p-6">
        <div className="min-w-0">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-xl sm:text-2xl font-bold text-gray-900">{t('massas.historyTitle')}</h1>
            <div className="shrink-0">
              <ModuleHelpModal
                title={t('moduleHelp.massasHistory.title')}
                subtitle={t('moduleHelp.massasHistory.subtitle')}
                description={t('moduleHelp.massasHistory.description')}
                sections={t('moduleHelp.massasHistory.sections', { returnObjects: true }) as any}
              />
            </div>
          </div>
          <p className="text-sm text-gray-500 mt-1">{t('massas.historySubtitle')}</p>
        </div>

        <div className="flex w-full items-center gap-2 sm:w-auto">
          <Link
            to="/massas-launch"
            className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-gray-300 bg-white px-3 text-xs font-semibold text-gray-700 transition-colors hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 sm:h-10"
          >
            <ArrowLeft className="h-4 w-4 shrink-0" />
            <span className="sm:hidden">{t('massas.todayShort')}</span>
            <span className="hidden sm:inline">{t('massas.backToToday')}</span>
          </Link>
        </div>
      </div>

      <MessageDialog
        open={Boolean(notice || error) && !deleteTarget && !deleteResult && !resultModal && !overrideRequest}
        tone={notice?.type ?? 'error'}
        message={notice?.message ?? error}
        onClose={() => {
          if (notice) setNotice(null);
          else setError('');
        }}
        testId="massas-history-feedback"
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDeleteLaunch()}
        title={t('massas.deleteLaunchTitle', 'Excluir o lançamento de {{what}}?', {
          what: deleteTarget?.label ?? '',
        })}
        panelTestId="massas-delete-confirm"
      />
      <AdminOverrideDialog
        open={overrideRequest !== null}
        lockState={overrideRequest?.lockState ?? null}
        subject={overrideRequest ? `${overrideRequest.launch.product_name} · ${overrideRequest.launch.boxes}` : ''}
        onClose={() => setOverrideRequest(null)}
        onConfirm={confirmOverride}
      />
      <MessageDialog
        open={deleteResult !== null}
        tone={deleteResult?.tone ?? 'success'}
        message={deleteResult?.message ?? ''}
        onClose={() => setDeleteResult(null)}
        testId="massas-delete-result"
      />

      {/* History Day Panel: accepts up to today */}
      <div className="space-y-3 rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
        <HistoryDayPanel
          id="massas-history-date"
          label={t('massas.date')}
          value={date}
          onChange={setDate}
          min={saoPauloDaysAgo(30)}
          max={today}
          testIdPrefix="massas-history"
          groupLabel={t('massas.historyDaysLabel')}
          days={dayChips}
          failed={days.failed}
          failedMessage={t('massas.historyDaysUnavailable')}
        />

        {/* El pasado no lleva nota: debajo del selector queda sólo el mensaje que se comparte, como en Android. */}
      </div>



      {/* Empty day placeholder when there are neither local launches nor ERP seats */}
      {isToday && dayView && dayView.launches.length === 0 && unifiedRows.length === 0 && (
        <div
          data-testid="massas-history-empty"
          className="rounded-xl border border-gray-200 bg-white p-4 text-sm text-gray-600 shadow-sm"
        >
          {t('massas.historyEmptyDay', 'No hay lanzamientos registrados en ese día.')}
        </div>
      )}

      {/* Cards: Produção do dia and Resumo Coletivo */}
      {isToday && dayView && (dayView.launches.length > 0 || unifiedRows.length > 0) && (
        <MassasCollectiveTable
          products={dayView.products}
          launches={dayView.launches}
          currentUserId={user?.id}
          isAdmin={user?.role === 'Administrador'}
          readOnly={isPastDay}
          editingLaunchId={isToday ? editingLaunchId : null}
          editingBoxes={editingBoxes}
          editingBusy={editingBusy}
          onStartEdit={isToday ? startEditing : undefined}
          onCancelEdit={isToday ? cancelEditing : undefined}
          onSaveEdit={isToday ? saveEditing : undefined}
          onEditBoxesChange={isToday ? setEditingBoxes : undefined}
          onDelete={isToday ? handleDeleteLaunch : undefined}
          deletingId={isToday ? deletingLaunchId : null}
          unifiedRows={unifiedRows}
          unifiedDate={date}
          canSync={aeroAllowed && aeroSettingsReady(aeroSettings)}
          deviceLimited={deviceLimited}
          onSendToErp={isToday ? handleSendPendingLaunch : undefined}
          onVerifyErp={isToday ? (row) => void handleSyncFromErp(row) : undefined}
          onImport={isToday ? ((request) => void handleImportErpSeat(request)) : undefined}
          importingEntLan={isToday ? importingEntLan : null}
          onCreateOperator={isToday ? ((row) => void handleCreateOperator(row)) : undefined}
          creatingOperatorEntLan={isToday ? creatingOperatorEntLan : null}
          lockedLaunchIds={lockedLaunchIds}
        />
      )}

      {/* WhatsApp Share Block (Item 2) */}
      <MassasWhatsAppShare
        phone={phone}
        onPhoneChange={setPhone}
        previewMessage={previewMessage}
        onOpenWhatsApp={handleOpenWhatsApp}
        disabled={!hasShareableData}
      />

      {/* ERP Movements Sync Result Dialog: de una acción, y en el pasado no hay acciones. */}
      {isToday && (
      <AeroResultDialog
        open={syncResult !== null}
        tone={syncResult?.feedback.tone ?? 'ok'}
        title={t(syncResult?.feedback.titleKey ?? 'massas.erp.syncOkTitle')}
        message={
          syncResult?.message ??
          t(syncResult?.feedback.messageKey ?? 'massas.erp.syncError', {
            count: syncResult?.feedback.count ?? 0,
            date: syncResult?.dateLabel ?? formatDateLabel(date),
          })
        }
        hint={syncResult?.detail ?? null}
        onClose={() => setSyncResult(null)}
        testId="aero-sync-result-modal"
      />
      )}

      {/* Launch verdict dialog returned from Scriptable to /massas-history (Requirement 6) */}
      {resultModal && (
        <Dialog
          open={resultModal !== null}
          onClose={closeResultModal}
          labelledBy="massa-result-title"
          panelTestId="massa-result-modal"
        >
          <div className="p-6 space-y-4 max-w-sm w-full text-center">
            <div className="text-4xl">
              {resultModal.type === 'success' ? '✅' : resultModal.type === 'warn' ? '⚠️' : '❌'}
            </div>
            <h2 id="massa-result-title" className="text-lg font-bold text-gray-900">
              {resultModal.title ??
                (resultModal.type === 'success'
                  ? t('massas.successTitle', 'Lançamento Concluído')
                  : t('massas.errorTitle', 'Erro no Lançamento'))}
            </h2>
            <p className="whitespace-pre-line text-sm text-gray-600" data-testid="massa-result-message">
              {resultModal.message}
            </p>
            {launchMirrorHint(resultModal) && (
              <p
                className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs leading-relaxed text-amber-900"
                data-testid="massa-result-mirror-hint"
              >
                {t('massas.erp.mirrorHint')}
              </p>
            )}
            <div className="space-y-2 pt-2">
              {resultModal.retryCount ? (
                <Button
                  onClick={retryFailedLaunches}
                  className="min-h-[44px] w-full bg-amber-600 font-semibold text-white hover:bg-amber-700"
                  data-testid="massa-result-retry"
                >
                  {t('massas.erp.batchRetry', { count: resultModal.retryCount })}
                </Button>
              ) : null}
              <Button
                onClick={closeResultModal}
                className={`min-h-[44px] w-full font-semibold ${
                  resultModal.type === 'success'
                    ? 'bg-green-600 hover:bg-green-700 text-white'
                    : resultModal.type === 'warn'
                      ? 'bg-amber-600 hover:bg-amber-700 text-white'
                      : 'bg-red-600 hover:bg-red-700 text-white'
                }`}
                data-testid="massa-result-close"
              >
                {t('massas.close', 'Fechar')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
