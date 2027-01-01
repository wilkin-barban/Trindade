/**
 * Bloqueo editar/borrar por estado ERP (Fase 3, 8A).
 *
 * El servidor decide: un registro con claim activo, enviado, parcial o
 * conciliado responde `409 erp.locked` (o el código por módulo) a editar y
 * borrar. La UI refleja el bloqueo antes de intentar cuando ya conoce el
 * estado, y el único camino para pasar por encima es el flujo explícito del
 * Administrador: confirmación con motivo, que viaja en
 * `X-Admin-Override: true` + `X-Override-Reason` para que el servidor lo
 * audite. Una cuenta no admin nunca envía esos headers: `overrideHeaders`
 * devuelve `{}` para ella aunque haya un motivo escrito.
 */

export type ErpLockState = 'claim_active' | 'sent' | 'partial' | 'reconciled' | 'uncertain';

/** Clave i18n de la frase veraz para cada estado de bloqueo. */
export const ERP_LOCK_MESSAGE_KEYS: Record<ErpLockState, string> = {
  claim_active: 'erpLock.claimActive',
  sent: 'erpLock.sent',
  partial: 'erpLock.partial',
  reconciled: 'erpLock.reconciled',
  uncertain: 'erpLock.uncertain',
};

/**
 * ¿El servidor rechazó por bloqueo ERP? `409` con código `erp.locked` o el
 * equivalente por módulo (`massas.erp_locked`, `salida.locked`,
 * `MASSAS_ERP_LOCKED`…). Se compara normalizado para no depender del casing
 * que elija cada módulo.
 */
export function erpLockMessageKey(state: ErpLockState): string {
  return ERP_LOCK_MESSAGE_KEYS[state];
}

export function isErpLockedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { status?: unknown; code?: unknown };
  if (record.status !== 409 || typeof record.code !== 'string') return false;
  const code = record.code.trim().toLowerCase().replace(/_/g, '.');
  return code === 'erp.locked' || code.endsWith('.erp.locked') || code.endsWith('.locked');
}

/**
 * Headers del override admin, o ninguno. Solo un Administrador con un motivo
 * no vacío los envía; cualquier otra combinación devuelve `{}` para que un
 * no-admin jamás mande el header por accidente de wiring.
 */
export function overrideHeaders(
  isAdmin: boolean,
  reason: string | null | undefined,
): Record<string, string> {
  const trimmed = (reason ?? '').trim();
  if (!isAdmin || trimmed.length === 0) return {};
  return { 'X-Admin-Override': 'true', 'X-Override-Reason': trimmed };
}

/**
 * El bloqueo que la UI ya conoce de un movimiento de Salida, o `null` si es
 * un borrador libre. Conciliado manda sobre parcial, parcial sobre enviado,
 * y un viaje en curso o en revisión es un claim activo aunque el veredicto
 * todavía no exista.
 */
export function salidaLockState(
  movement: {
    erp?: { status: string } | null;
    reconciliation?: { status: string } | null;
    erp_uncertain_item_ids?: number[];
    erp_blocked_item_ids?: number[];
    lock?: { reason: string; absolute: boolean } | null;
  } | null | undefined,
  outbox?: { currentTripPayloads?: number; retryState?: string } | null,
): ErpLockState | null {
  if (!movement) return null;
  if (movement.lock?.reason) {
    switch (movement.lock.reason) {
      case 'claim-active':
        return 'claim_active';
      case 'erp-uncertain':
        return 'uncertain';
      case 'reconciled':
        return 'reconciled';
      case 'erp-partial':
      case 'reconciled-partial':
        return 'partial';
      case 'erp-sent':
      case 'erp-confirmed':
        return 'sent';
    }
  }
  if ((movement.erp_uncertain_item_ids?.length ?? 0) > 0) return 'uncertain';
  if (movement.reconciliation?.status === 'reconciled') return 'reconciled';
  if (movement.erp?.status === 'partial' || movement.reconciliation?.status === 'partial') {
    return 'partial';
  }
  if (movement.erp?.status === 'sent') return 'sent';
  if (outbox && (outbox.currentTripPayloads !== undefined || outbox.retryState === 'review')) {
    return 'claim_active';
  }
  return null;
}

/**
 * ¿El servidor rechazó por bloqueo ABSOLUTO? 409 `erp.locked` con
 * `details.absolute: true`: el asiento ya está en el ERP y ni el override de
 * Administrador lo sortea, así que la UI no ofrece el diálogo de desbloqueo
 * ni como reintento.
 */
export function isAbsoluteErpLockedError(error: unknown): boolean {
  if (!isErpLockedError(error)) return false;
  const details = (error as { details?: unknown }).details;
  return (
    !!details &&
    typeof details === 'object' &&
    (details as { absolute?: unknown }).absolute === true
  );
}

/**
 * Bloqueos de Masas que ni el Administrador sortea (regla de Wilkin,
 * 21/12/2026): el asiento ya está en el ERP. Son `reconciled` (el espejo lo
 * trae) y `sent` (la unidad de despacho quedó confirmada por el ERP, o el
 * lanzamiento nació de un asiento importado: su `ent_lan` es el asiento). La
 * UI ni ofrece «com desbloqueio» para ellos; el servidor los rechaza igual.
 */
export function massasLockIsAbsolute(state: ErpLockState | null | undefined): boolean {
  return state === 'reconciled' || state === 'sent';
}

/**
 * Lo mismo para un movimiento de Salida, leído de su propio DTO: veredicto
 * registrado `sent`/`partial` (el ERP ya aceptó todo o parte, ampliación de
 * Wilkin del 21/12/2026), conciliado total o parcial con el espejo, o algún
 * item bloqueado por una unidad ya asentada (bloqueado y no incierto:
 * confirmado o conciliado, su asiento ya está en el ERP).
 */
export function salidaLockIsAbsolute(
  movement: {
    erp?: { status: string } | null;
    reconciliation?: { status: string } | null;
    erp_blocked_item_ids?: number[];
    erp_uncertain_item_ids?: number[];
    lock?: { reason: string; absolute: boolean } | null;
  } | null | undefined,
): boolean {
  if (!movement) return false;
  if (movement.lock) return movement.lock.absolute;
  if (movement.erp?.status === 'sent' || movement.erp?.status === 'partial') {
    return true;
  }
  if (movement.reconciliation?.status === 'reconciled' || movement.reconciliation?.status === 'partial') {
    return true;
  }
  const uncertain = new Set(movement.erp_uncertain_item_ids ?? []);
  return (movement.erp_blocked_item_ids ?? []).some((itemId) => !uncertain.has(itemId));
}

/**
 * El bloqueo que la UI ya conoce de un lanzamiento de Masas: conciliado con
 * el espejo, nacido de un asiento importado, o dentro del viaje que la cola
 * ya armó (claim activo). Un lanzamiento en cola esperando su viaje todavía
 * no tiene claim: el servidor construye el cuerpo desde la fila al armarlo,
 * así que editarlo es seguro.
 */
export function massasLockState(args: {
  reconciled: boolean;
  inFlightLaunchIds?: ReadonlySet<number> | readonly number[];
  launchId: number;
  erpDispatchState?: 'uncertain' | 'confirmed' | 'reconciled' | null;
  /** El lanzamiento nació de un asiento importado (`ent_lan`): el asiento es él. */
  imported?: boolean;
}): ErpLockState | null {
  if (args.erpDispatchState === 'uncertain') return 'uncertain';
  if (args.reconciled || args.erpDispatchState === 'reconciled') return 'reconciled';
  if (args.erpDispatchState === 'confirmed' || args.imported) return 'sent';
  const inFlight = args.inFlightLaunchIds;
  const claimed = inFlight instanceof Set ? inFlight.has(args.launchId) : ((inFlight ?? []) as readonly number[]).includes(args.launchId);
  return claimed ? 'claim_active' : null;
}
