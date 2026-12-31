import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { History } from 'lucide-react';
import { api } from '../../api/client';
import { useIdempotencyIntent, useSyncGuard } from '../../lib/use-submission-guard';
import { useAuth } from '../../contexts/AuthContext';
import { Card, CardContent } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { LoadingSpinner } from '../../components/ui/loading-spinner';
import { ModuleHelpModal, type HelpSection } from '../../components/ui/ModuleHelpModal';
import { DaySessionHeader } from '../../components/DaySessionHeader';
import { SalidaBlockSwitch, SalidaProductGrid } from '../../components/salida/SalidaBlocks';
import { SalidaSummaryBar } from '../../components/salida/SalidaSummaryBar';
import { SalidaSuccessDialog, type SalidaErpOutcome } from '../../components/salida/SalidaSuccessDialog';
import { MessageDialog } from '../../components/ui/message-dialog';
import { Dialog } from '../../components/ui/dialog';
import { formatDateLabel, saoPauloToday } from '../../lib/date';
import { aeroTicketErrorMessage } from '../../lib/aero-truthful-feedback';
import {
  aeroBridgeCallbackFor,
  buildAeroBridgeTriggerUrl,
} from '../../lib/aero-integration';
import { markAeroBridgePending } from '../../lib/aero-watchdog';
import { clearAeroPendingAttempt, loadAeroPendingAttempt, reserveSalidaAttempt, saveAeroPendingAttempt } from '../../lib/aero-pending-attempt';
import { newAeroAttempt, postAeroAuditEvent } from '../../lib/aero-audit';
import { AeroBridgeTicketValidationError, releaseAeroSalidaClaim, requestAeroBridgeTicket } from '../../lib/aero-vault';
import { AeroDeviceBanner } from '../../components/aero/AeroDeviceBanner';
import { useAeroDeviceGate } from '../../contexts/DeviceContext';
import {
  SALIDA_BLOCKS,
  SALIDA_FALLBACK_PRODUCTS,
  SALIDA_TICKET_REFUSED,
  buildSalidaTrips,
  clearSalidaOutbox,
  readSalidaOutbox,
  clearSalidaLastMovement,
  readSalidaLastMovement,
  salidaOutboxIsOwed,
  salidaOutboxNeedsVerify,
  salidaTripProgress,
  salidaActionableErrorMessage,
  salidaDateLine,
  salidaItemsFromQuantities,
  salidaProductsByBlock,
  resolveSalidaTripItemIds,
  salidaSyncRequestedEvent,
  salidaTripCount,
  salidaTotalUnits,
  submitSalida,
  takeSalidaTrip,
  writeSalidaLastMovement,
  writeSalidaOutbox,
  type SalidaBlock,
  type SalidaMovement,
  type SalidaOutbox,
  type SalidaProduct,
} from '../../lib/salida';

/**
 * The launch screen of Salida / Baixa.
 *
 * Three blocks with a switch each, one grid of products per active block, and one button. The order the launch
 * is written in is the point of the screen and lives in `submitSalida`: Trindade first, photos second, the ERP
 * last, so a company that does not answer leaves a pending movement instead of an exit with no record.
 *
 * The date is not a field: it is the plant's today, read in São Paulo, because the operator launching supplies
 * at 22:00 should not be filing tomorrow's exit. The operator is the session, and it is drawn read-only for the
 * same reason.
 */
export function SalidaLaunchPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { device, deviceLimited } = useAeroDeviceGate();

  const date = useMemo(() => saoPauloToday(), []);

  const [catalog, setCatalog] = useState<SalidaProduct[] | null>(null);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [activeBlocks, setActiveBlocks] = useState<SalidaBlock[]>([...SALIDA_BLOCKS]);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const launchGuard = useSyncGuard();
  const launchIntent = useIdempotencyIntent();
  const resendGuard = useSyncGuard();
  // The launch goes through a confirmation, like a Masas launch: the operator reads what is leaving before the
  // ticket is armed. Nothing leaves the page until Confirmar.
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [notice, setNotice] = useState<{ type: 'error' | 'info'; message: string } | null>(null);
  const [success, setSuccess] = useState<{
    movement: SalidaMovement | null;
    erp: SalidaErpOutcome;
    message: string | null;
  } | null>(null);
  const [outbox, setOutbox] = useState<SalidaOutbox | null>(null);
  const [erpSending, setErpSending] = useState(false);

  // The catalogue is the server's. A read that failed falls back to the module's own list, said out loud, so the
  // operator is never blocked by a catalogue endpoint while the launch endpoint is up.
  useEffect(() => {
    let active = true;
    void api
      .get<{ products?: SalidaProduct[] }>('/salida/catalog')
      .then((body) => {
        if (!active) return;
        const products = Array.isArray(body?.products) ? body.products : [];
        if (products.length === 0) {
          setCatalog([...SALIDA_FALLBACK_PRODUCTS]);
          setCatalogFailed(true);
          return;
        }
        setCatalog(products);
      })
      .catch(() => {
        if (!active) return;
        setCatalog([...SALIDA_FALLBACK_PRODUCTS]);
        setCatalogFailed(true);
      });
    return () => {
      active = false;
    };
  }, []);

  // A trip that left the page is still owed by the screen: the outbox says so, and it is read before the first
  // render that could hide it.
  useEffect(() => {
    setOutbox(readSalidaOutbox());
  }, []);

  /**
   * El outbox se cree sólo si el movimiento que nombra sigue existiendo y pendiente.
   *
   * Vive en el teléfono y sobrevive al borrado: leerlo sin preguntar dejaba el banner "Saída pendente" sobre un
   * movimiento que ya no estaba. Se consulta el día del outbox -- una lectura, no la pantalla -- y si el movimiento
   * no está, o el ERP ya lo confirmó, la cola se limpia en lugar de anunciarse.
   */
  const [retryMovement, setRetryMovement] = useState<SalidaMovement | null>(null);
  useEffect(() => {
    setRetryMovement(null);
    if (!outbox) return;
    let active = true;
    void (async () => {
      try {
        const body = await api.get<{ movements?: SalidaMovement[] }>(`/salida?date=${outbox.date}`);
        if (!active) return;
        if (!Array.isArray(body?.movements)) {
          setRetryMovement(null);
          return;
        }
        const movement = body.movements.find((entry) => entry.id === outbox.movementId);
        if (movement?.reconciliation?.status === 'reconciled') {
          clearSalidaOutbox(undefined, outbox.movementId);
          setOutbox(readSalidaOutbox());
          return;
        }
        if (
          movement &&
          (salidaOutboxIsOwed(outbox, [movement]) || salidaOutboxNeedsVerify(outbox, movement))
        ) {
          setRetryMovement(movement);
        }
        // A status can describe one trip, not the entire queue. Only a valid day response
        // that no longer contains the movement proves this queue has no target.
        if (!body.movements.some((movement) => movement.id === outbox.movementId)) {
          const stored = readSalidaOutbox(undefined, outbox.movementId);
          if (stored?.startedAt !== outbox.startedAt) return;
          clearSalidaOutbox(undefined, outbox.movementId);
          setOutbox(readSalidaOutbox());
          if (readSalidaLastMovement()?.id === outbox.movementId) clearSalidaLastMovement();
        }
      } catch {
        // Sin poder validar no se inventa un pendiente: el aviso no bloquea la pantalla.
        if (active) setRetryMovement(null);
      }
    })();
    return () => {
      active = false;
    };
  }, [outbox]);

  const groups = useMemo(
    () => (catalog ? salidaProductsByBlock(catalog) : null),
    [catalog],
  );

  const items = useMemo(
    () => salidaItemsFromQuantities(quantities, catalog ?? [], activeBlocks),
    [quantities, catalog, activeBlocks],
  );
  const totalUnits = salidaTotalUnits(items);

  /**
   * Drives one trip to the ERP and answers whether the page handed it over.
   *
   * One trip is armed at a time: the shortcut is a deep link, so the page leaves. What remains of the queue is
   * written before the navigation, and the first trip of a movement that had more than eight products waits in
   * the outbox for the operator to press `Reenviar ao ERP` when the phone comes back.
   */
  const sendNextTrip = useCallback(async (movement?: SalidaMovement): Promise<boolean> => {
    if (deviceLimited) {
      setNotice({ type: 'error', message: t('aeroDevice.actionBlocked') });
      return false;
    }
    if (!movement) return false;
    const queued = readSalidaOutbox(undefined, movement.id);
    if (!salidaOutboxIsOwed(queued, [movement])) return false;
    const { trip } = takeSalidaTrip(queued);
    if (!trip) return false;

    const progress = salidaTripProgress(queued);
    const tripRef = {
      index: progress?.currentTrip ?? 1,
      total: progress?.totalTrips ?? queued?.trips.length ?? 1,
    };
    const itemIds = resolveSalidaTripItemIds(trip, movement.items);
    if (!itemIds) {
      // Legacy trip whose codes do not map to this movement: refuse safely, send nothing.
      setNotice({
        type: 'error',
        message: aeroTicketErrorMessage(
          new Error('AERO_BRIDGE_INVALID_PAYLOADS'),
          t,
          movement.items.map((item) => `${item.product_name} · ${item.quantity} un`).join('; '),
        ),
      });
      return false;
    }

    // Local placeholder reserves the slot and rides callbackPath as saida_attempt; the
    // server attemptId replaces it as the pending identity once the ticket validates.
    const placeholder = newAeroAttempt();
    const tripDate = queued?.date ?? date;
    if (!await reserveSalidaAttempt({ action: 'saida', ...placeholder, date: tripDate })) return false;
    const claimed = queued?.claimedItemIds ?? [];
    const disjointNext =
      claimed.length > 0 && itemIds.every((id) => !claimed.includes(id)) && queued?.attemptId;
    let ticket;
    try {
      ticket = await requestAeroBridgeTicket({
        action: 'saida',
        movementId: movement.id,
        itemIds,
        callbackPath: aeroBridgeCallbackFor('saida', `/salida-history?saida_attempt=${encodeURIComponent(placeholder.attemptId)}`),
        ...(disjointNext ? { previousAttemptId: queued!.attemptId } : {}),
      });
    } catch (err) {
      if (loadAeroPendingAttempt('saida')?.attemptId === placeholder.attemptId) clearAeroPendingAttempt(undefined, 'saida');
      if (err instanceof AeroBridgeTicketValidationError && err.attemptId) {
        void releaseAeroSalidaClaim(movement.id, err.attemptId);
      }
      setOutbox(readSalidaOutbox());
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
        message: aeroTicketErrorMessage(
          err,
          t,
          movement.items.map((item) => `${item.product_name} · ${item.quantity} un`).join('; '),
        ),
      });
      return false;
    }

    if (loadAeroPendingAttempt('saida')?.attemptId !== placeholder.attemptId) return false;
    const attempt = { attemptId: ticket.attemptId, startedAt: placeholder.startedAt };
    saveAeroPendingAttempt({
      action: 'saida',
      ...attempt,
      clientAttemptId: placeholder.attemptId,
      date: tripDate,
    });
    if (queued) {
      writeSalidaOutbox({
        ...queued,
        trips: [{ action: 'saida', itemIds }, ...queued.trips.slice(1)],
        currentTripPayloads: itemIds.length,
        attemptId: ticket.attemptId,
      });
    }

    writeSalidaLastMovement({ ...movement, expectedPayloads: itemIds.length });
    void postAeroAuditEvent(
      salidaSyncRequestedEvent({ movementId: movement.id, itemIds, trip: tripRef, attempt }),
    );

    markAeroBridgePending({ action: 'saida', date: tripDate, attemptId: ticket.attemptId });
    window.location.href = buildAeroBridgeTriggerUrl({ ticket: ticket.ticket, ticketUrl: ticket.ticketUrl });
    return true;
  }, [date, deviceLimited, t]);

  const sendToErp = useCallback(
    async (movement: SalidaMovement): Promise<boolean> => {
      const trips = buildSalidaTrips(movement.items);
      if (trips.length === 0) return false;
      writeSalidaOutbox({ movementId: movement.id, date, trips, startedAt: new Date().toISOString(), totalTrips: trips.length, completedTrips: 0 });
      setOutbox(readSalidaOutbox());
      return sendNextTrip(movement);
    },
    [date, sendNextTrip],
  );

  const toggleBlock = (block: SalidaBlock, enabled: boolean) => {
    setActiveBlocks((current) =>
      SALIDA_BLOCKS.filter((candidate) => (candidate === block ? enabled : current.includes(candidate))),
    );
    if (enabled) return;
    // Switching a block off is the operator discarding it: the quantities go with the block instead of waiting
    // behind a switch that is off to be silently re-sent the moment it comes back on.
    const codes = new Set((groups?.[block] ?? []).map((product) => product.code));
    setQuantities((current) => {
      const next: Record<string, string> = {};
      for (const [code, value] of Object.entries(current)) {
        if (!codes.has(code)) next[code] = value;
      }
      return next;
    });
  };

  const handleQuantityChange = (code: string, raw: string) => {
    setQuantities((current) => ({ ...current, [code]: raw }));
  };

  /** The button: reads the form and opens the confirmation. Nothing is sent here. */
  const handleLaunch = () => {
    if (items.length === 0) {
      setNotice({ type: 'error', message: t('salida.emptySelection') });
      return;
    }
    setNotice(null);
    setConfirmOpen(true);
  };

  /** Confirmar: from here the movement is written and the trip is armed, exactly as before the dialog existed. */
  const handleConfirmLaunch = async () => {
    // Guarda síncrona: el segundo toque en el mismo tick no crea otro movimiento.
    if (!launchGuard.tryAcquire()) return;
    setConfirmOpen(false);
    setSubmitting(true);
    setNotice(null);
    let outcome;
    try {
      outcome = await submitSalida(items, {
        create: async (list) => {
          const createBody = { items: list };
          const body = await api.post<{ movement: SalidaMovement }>('/salida', createBody, {
            headers: launchIntent.headersFor(createBody),
          });
          launchIntent.succeed();
          return body.movement;
        },
        sendToErp: (movement) => sendToErp(movement),
      });
    } finally {
      setSubmitting(false);
      launchGuard.release();
    }

    if (!outcome.movement) {
      setNotice({
        type: 'error',
        message: t('salida.launchErrorDetail', {
          products: items
            .map((item) => {
              const product = (catalog ?? []).find((candidate) => candidate.code === String(item.code));
              return `${product?.name ?? item.code} · ${item.quantity} un`;
            })
            .join('; '),
          operator: user?.username ?? '',
          date: formatDateLabel(date),
        }),
      });
      return;
    }

    // The movement is in Trindade: the form empties so the same quantities cannot be filed twice.
    setQuantities({});

    // Opening Scriptable is not an ERP verdict. The history can confirm acceptance after the callback.
    setSuccess({
      movement: outcome.movement,
      erp: 'pending',
      message: t('salida.launchSavedPendingDetail', {
        products: outcome.movement.items
          .map((item) => `${item.product_name} · ${item.quantity} un`)
          .join('; '),
        operator: outcome.movement.username,
        date: formatDateLabel(outcome.movement.movement_date),
      }),
    });
    setOutbox(readSalidaOutbox());
  };

  const handleResend = async () => {
    if (deviceLimited) {
      setNotice({ type: 'error', message: t('aeroDevice.actionBlocked') });
      return;
    }
    if (!resendGuard.tryAcquire()) return;
    setErpSending(true);
    setNotice(null);
    let sent = false;
    try {
      sent = await sendNextTrip(retryMovement ?? undefined);
    } finally {
      setErpSending(false);
      resendGuard.release();
    }
    if (!sent) {
      setNotice({
        type: 'error',
        message: salidaActionableErrorMessage(SALIDA_TICKET_REFUSED, null, t),
      });
    }
  };

  if (!catalog) {
    return (
      <div className="flex items-center justify-center py-20">
        <LoadingSpinner />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4 pb-[var(--launch-bar-clearance)] sm:pb-4 sm:space-y-6">
      {deviceLimited && <AeroDeviceBanner device={device} />}
      <DaySessionHeader
        date={date}
        historyHref="/salida-history"
        username={user?.username}
        testIdPrefix="salida"
        title={t('salida.title')}
        subtitle={t('salida.subtitle')}
        help={
          <ModuleHelpModal
            title={t('moduleHelp.salida.title')}
            subtitle={t('moduleHelp.salida.subtitle')}
            description={t('moduleHelp.salida.description')}
            sections={t('moduleHelp.salida.sections', { returnObjects: true }) as unknown as HelpSection[]}
          />
        }
      />

      {catalogFailed && (
        <p
          role="status"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800"
          data-testid="salida-catalog-fallback"
        >
          {t('salida.catalogError')}
        </p>
      )}

      {outbox && retryMovement?.id === outbox.movementId && (() => {
        const progress = salidaTripProgress(outbox);
        const needsVerify = salidaOutboxNeedsVerify(outbox, retryMovement);
        return (
        <div
          role="status"
          className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
          data-testid="salida-outbox"
        >
          <p className="font-semibold">{t('salida.pendingTitle')}</p>
          <p className="mt-0.5">{needsVerify ? t('salida.tripUncertain') : t('salida.pendingBody')}</p>
          {progress && progress.totalTrips > 1 && (
            <p className="mt-1 font-medium" data-testid="salida-trip-progress">
              {t('salida.tripProgress', {
                current: progress.currentTrip,
                total: progress.totalTrips,
                confirmed: progress.confirmedItems,
                products: progress.totalItems,
                remaining: progress.remainingItems,
              })}
            </p>
          )}
          {needsVerify ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => navigate(`/salida-history?date=${outbox.date}`)}
              className="mt-2 min-h-[44px]"
              data-testid="salida-verify-first"
            >
              {t('salida.tripVerifyFirst')}
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              onClick={() => void handleResend()}
              disabled={erpSending || deviceLimited}
              aria-describedby={deviceLimited ? 'aero-device-banner' : undefined}
              className="mt-2 min-h-[44px]"
              data-testid="salida-resend-erp"
            >
              {erpSending
                ? t('salida.resendingErp')
                : progress && progress.completedTrips > 0
                  ? t('salida.tripContinue')
                  : t('salida.resendErp')}
            </Button>
          )}
        </div>
        );
      })()}

      <MessageDialog
        open={notice !== null && success === null}
        message={notice?.message ?? ''}
        onClose={() => setNotice(null)}
      />

      <Card className="border-gray-200 shadow-sm">
        <CardContent className="p-4 sm:p-6">
          <div className="space-y-4">
            {SALIDA_BLOCKS.map((block) => {
              const enabled = activeBlocks.includes(block);
              const products = groups?.[block] ?? [];
              return (
                <div key={block} className="border-b border-gray-100 pb-3 last:border-0 last:pb-0">
                  <SalidaBlockSwitch
                    block={block}
                    label={t(`salida.blocks.${block}`)}
                    enabled={enabled}
                    productCount={products.length}
                    onToggle={(next) => toggleBlock(block, next)}
                  />
                  {enabled && (
                    <SalidaProductGrid
                      products={products}
                      quantities={quantities}
                      onQuantityChange={handleQuantityChange}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {items.length === 0 && (
        <p className="text-xs text-gray-500" data-testid="salida-empty-selection">
          {t('salida.quantityHint')}
        </p>
      )}

      <SalidaSummaryBar
        productCount={items.length}
        totalUnits={totalUnits}
        submitting={submitting}
        disabled={items.length === 0}
        onLaunch={handleLaunch}
      />

      <Dialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        labelledBy="salida-confirm-title"
        describedBy="salida-confirm-desc"
        panelTestId="salida-confirm-modal"
      >
        <div className="max-h-[85vh] w-full max-w-md space-y-4 overflow-y-auto p-6">
          <h2 id="salida-confirm-title" className="flex items-center gap-2 text-lg font-bold text-gray-900">
            <span aria-hidden="true">🚛</span>
            <span>{t('salida.confirmTitle')}</span>
          </h2>
          <p id="salida-confirm-desc" className="text-xs text-gray-500">
            {t('salida.confirmSubtitle')}
          </p>

          <div className="max-h-60 space-y-2 overflow-y-auto rounded-lg border bg-gray-50 p-3">
            {items.map((item) => {
              const product = (catalog ?? []).find((candidate) => candidate.code === String(item.code));
              return (
                <div key={item.code} className="flex items-center justify-between gap-2 text-sm" data-testid={`salida-confirm-item-${item.code}`}>
                  <span className="min-w-0 font-medium text-gray-800">{product?.name ?? item.code}</span>
                  <span className="shrink-0 text-right font-bold tabular-nums text-gray-900">{item.quantity} un</span>
                </div>
              );
            })}
          </div>

          <div className="flex items-center justify-between border-t pt-2 text-sm">
            <span className="font-semibold text-gray-700">
              {t('salida.confirmProducts')}: {items.length}
            </span>
            <span className="text-base font-extrabold tabular-nums text-gray-900" data-testid="salida-confirm-total">
              {totalUnits} un
            </span>
          </div>

          <div className="flex flex-col-reverse gap-3 pt-3 sm:flex-row sm:justify-end">
            <Button
              variant="outline"
              onClick={() => setConfirmOpen(false)}
              className="min-h-[44px] w-full sm:w-auto"
              data-testid="salida-confirm-cancel"
            >
              {t('salida.confirmCancel')}
            </Button>
            <Button
              onClick={() => void handleConfirmLaunch()}
              className="min-h-[44px] w-full bg-green-600 font-semibold text-white hover:bg-green-700 sm:w-auto"
              data-testid="salida-confirm-action"
            >
              {t('salida.confirmAction')}
            </Button>
          </div>
        </div>
      </Dialog>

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
