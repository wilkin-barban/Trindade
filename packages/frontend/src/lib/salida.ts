/**
 * Salida / Baixa: what the screen knows before any network, in one place.
 *
 * The module is pure on purpose. The catalogue, the payload the ERP reads, how many products fit in one ticket,
 * the message an operator forwards and the order in which a launch is written are decisions, not layout, and a
 * decision that only lives inside a 400-line component is a decision nobody can test. Everything here runs in
 * node and the pages only assemble.
 *
 * The write contract is S7 of `odd/tasks/salida-baixa-module.md`: a stock exit is not the entry mirror. It
 * carries `PED_*` on the header, a six-digit `PRO_COD`, units × 100 in `PRO_QTD`, the operator uppercased and the
 * series `APL`; it carries no `PRO_CST` and no `PED_DTMOVI`, because the Firebird trigger that demands the CST
 * hangs off the entry detail table.
 */
import { saoPauloToday, formatDateLabel } from './date';
import { userScopedStorage } from './user-storage';
import { abbreviateProduct } from './whatsapp-abbreviations.js';
import { AERO_BATCH_MAX } from './aero-batch';
import { readPhotoFile } from './photo-files';
import { buildSaidaItemPayload, type AeroSaidaPayload, type StorageLike } from './aero-integration';
import { postAeroAuditEvent, type AeroAuditEvent } from './aero-audit';
import { aeroBridgeErrorMessage, aeroTicketErrorMessage } from './aero-truthful-feedback';
import type { ShareOutcome } from './whatsapp';
import { api } from '../api/client';

// ---- Catalogue (S1) ----

export type SalidaBlock = 'embalagens' | 'bobinas' | 'materia-prima';

export interface SalidaProduct {
  /** Four digits in the UI, six towards the ERP. */
  code: string;
  /** Fixed Portuguese name. It never travels through i18n: the ERP knows the product by this string. */
  name: string;
  block: SalidaBlock;
}

/**
 * The 19 products, in the order the backend serves them.
 *
 * This copy exists only as the fallback for a catalogue that could not be read, and a test pins it against the
 * server's list: a fallback that drifts is a screen that silently launches a product the backend does not have.
 * `1040` FARINHA TRIGO is deliberately absent and `1673` appears once.
 */
export const SALIDA_FALLBACK_PRODUCTS: readonly SalidaProduct[] = [
  { code: '1357', name: 'EMBALAG. DISCO 200g', block: 'embalagens' },
  { code: '1356', name: 'EMBALAG. DISCO 400g', block: 'embalagens' },
  { code: '1355', name: 'EMBALAG. DISCO 500g', block: 'embalagens' },
  { code: '1358', name: 'EMBALAG. LASANHA', block: 'embalagens' },
  { code: '1359', name: 'EMBALAG. CASEIRA', block: 'embalagens' },
  { code: '1361', name: 'EMBALAG. QUADRADA', block: 'embalagens' },
  { code: '1307', name: 'EMBALAG. ROLO 1kg', block: 'embalagens' },
  { code: '1625', name: 'EMBALAG. TOKO', block: 'embalagens' },
  { code: '1354', name: 'EMBALAG. ROLO 500g', block: 'embalagens' },
  { code: '1528', name: 'EMBALAG. ROLO 2kg', block: 'embalagens' },
  { code: '1781', name: 'EMBALAG. TEMPERO', block: 'embalagens' },
  { code: '1900', name: 'BOBINA ROLO', block: 'bobinas' },
  { code: '1899', name: 'BOBINA LASANHA', block: 'bobinas' },
  { code: '1898', name: 'BOBINA DISCO', block: 'bobinas' },
  { code: '1012', name: 'SORBATO', block: 'materia-prima' },
  { code: '1011', name: 'PROPIONATO', block: 'materia-prima' },
  { code: '1068', name: 'MICRO SAL', block: 'materia-prima' },
  { code: '1074', name: 'AÇÚCAR 5kg', block: 'materia-prima' },
  { code: '1673', name: 'GORDURA VEGETAL', block: 'materia-prima' },
];

/** The three blocks, in the order the screen draws them. */
export const SALIDA_BLOCKS: readonly SalidaBlock[] = ['embalagens', 'bobinas', 'materia-prima'];

/** Portuguese block titles, for the message an operator forwards. The screen translates its own. */
export const SALIDA_BLOCK_LABELS_PT: Record<SalidaBlock, string> = {
  embalagens: 'Embalagens',
  bobinas: 'Bobinas',
  'materia-prima': 'Matéria-Prima',
};

/** Emojis for each block in WhatsApp summary messages. */
export const SALIDA_BLOCK_EMOJIS: Record<SalidaBlock, string> = {
  embalagens: '📦',
  bobinas: '🧵',
  'materia-prima': '🌾',
};

/** The products of each block, keeping the catalogue order the server sent. */
export function salidaProductsByBlock(
  products: readonly SalidaProduct[],
): Record<SalidaBlock, SalidaProduct[]> {
  const grouped: Record<SalidaBlock, SalidaProduct[]> = {
    embalagens: [],
    bobinas: [],
    'materia-prima': [],
  };
  for (const product of products) {
    if (product && SALIDA_BLOCKS.includes(product.block)) grouped[product.block].push(product);
  }
  return grouped;
}

/**
 * Whether this account sees the module.
 *
 * The beta is over: the server accepts every authenticated account, so the menu and the two routes do too, and
 * an anonymous visitor is the only one left out. `user` is what the shell already has; a session without a
 * username is still a session, and the server -- not this function -- decides what it may write.
 */
export function isSalidaVisible(user: { username?: string } | null | undefined): boolean {
  return Boolean(user);
}

// ---- Date (S3) ----

/** `Hoje · dd/mm/yyyy` (or the localized today label) shown instead of a date field. */
export function salidaDateLine(date: string, todayLabel = 'Hoje'): string {
  return `${todayLabel} · ${formatDateLabel(date)}`;
}

/** The same line for the plant's today, so no caller reaches for the device clock. */
export function salidaTodayLine(now: Date = new Date(), todayLabel = 'Hoje'): string {
  return salidaDateLine(saoPauloToday(now), todayLabel);
}

/**
 * The hour of a movement, read on the plant's clock.
 *
 * The stored timestamp is UTC and the phone may be anywhere; the factory reads its own clock, so the card shows
 * `HH:MM` in São Paulo and never the browser's zone. An unreadable timestamp answers a dash instead of a guess.
 */
export function salidaTimeLabel(createdAt: string, timeZone = 'America/Sao_Paulo'): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone,
  }).format(date);
}

// ---- Quantities (S5) ----

/**
 * A quantity is a whole number of units, or nothing.
 *
 * `12.5`, `-3`, `'1e3'` and an empty field are all `0`: the operator counts units, and a fraction is not a count
 * the plant can receive. Parsing leniently with `parseInt` would turn `12.5` into twelve units of a product
 * nobody counted.
 */
export function salidaQuantity(raw: string | number | null | undefined): number {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : 0;
  }
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) return 0;
  const value = Number.parseInt(text, 10);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export interface SalidaItemInput {
  code: string;
  quantity: number;
}

/** Everything the operator asked to leave, in catalogue order, across the blocks that are switched on. */
export function salidaItemsFromQuantities(
  quantities: Readonly<Record<string, string>>,
  products: readonly SalidaProduct[],
  activeBlocks: readonly SalidaBlock[],
): SalidaItemInput[] {
  const active = new Set(activeBlocks);
  const items: SalidaItemInput[] = [];
  for (const product of products) {
    if (!active.has(product.block)) continue;
    const quantity = salidaQuantity(quantities[product.code]);
    if (quantity > 0) items.push({ code: product.code, quantity });
  }
  return items;
}

/** The units of a launch, which is what the ERP and the summary count. */
export function salidaTotalUnits(items: readonly { quantity: number }[]): number {
  return items.reduce((total, item) => total + salidaQuantity(item.quantity), 0);
}

// ---- ERP payload (S7) ----

/** The sentence the ERP keeps for a supply exit launched here. */
export const SALIDA_OBSERVATION = 'Saida de insumos via Trindade';

/**
 * One ERP payload per product, exactly S7 -- documentation/fixture shape only.
 *
 * Fase 2: pages never send this as authority. They declare movement item ids and the server
 * builds the certified body from the stored movement.
 *
 * A code the catalogue does not carry is dropped instead of sent: the ERP resolves `PRO_COD` against its own
 * table, and a guessed description would create an entry nobody can find. A repeated code keeps its first
 * quantity, because the backend refuses duplicates and a launch has one line per product.
 */
export function buildSalidaPayloads(
  items: readonly SalidaItemInput[],
  options: { date: string; username: string; products: readonly SalidaProduct[] },
): AeroSaidaPayload[] {
  const byCode = new Map(options.products.map((product) => [product.code, product]));
  const seen = new Set<string>();
  const payloads: AeroSaidaPayload[] = [];

  for (const item of items) {
    const code = String(item.code ?? '').trim();
    const product = byCode.get(code);
    const quantity = salidaQuantity(item.quantity);
    if (!product || quantity <= 0 || seen.has(code)) continue;
    seen.add(code);
    payloads.push(
      buildSaidaItemPayload({
        productCode: product.code,
        productName: product.name,
        quantity,
        exitDate: options.date,
        userCode: options.username,
        observation: SALIDA_OBSERVATION,
      }),
    );
  }

  return payloads;
}

// ---- Ticket chunking (S9) ----

/** One trip to Scriptable: the action the server arms and the movement items it carries. */
export interface SalidaTrip {
  action: 'saida';
  /** Movement item ids, 1-8. Empty only on an unmigrated legacy trip (see legacyProductCodes). */
  itemIds: number[];
  /**
   * Product codes recovered from a pre-Fase-2 outbox trip. They are not authority: before
   * sending they must resolve to item ids of this exact movement, or the trip is refused.
   */
  legacyProductCodes?: string[];
}

/** Groups of eight, in order: the ceiling a trip has been certified with. */
export const SALIDA_TRIP_MAX = AERO_BATCH_MAX;

export function buildSalidaTrips(
  items: readonly { id: number }[],
): SalidaTrip[] {
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const item of items) {
    if (Number.isInteger(item.id) && item.id > 0 && !seen.has(item.id)) {
      seen.add(item.id);
      ids.push(item.id);
    }
  }
  const trips: SalidaTrip[] = [];
  for (let start = 0; start < ids.length; start += SALIDA_TRIP_MAX) {
    trips.push({ action: 'saida', itemIds: ids.slice(start, start + SALIDA_TRIP_MAX) });
  }
  return trips;
}

function normalizeSalidaCode(code: string): string {
  return code.trim().replace(/^0+/, '') || '0';
}

/**
 * Item ids a trip may declare for this movement, or null when it cannot be trusted.
 *
 * A current trip must name only items of the movement. A legacy trip names product codes
 * recovered from stored payloads; each code must match exactly one movement item and the
 * counts must line up, otherwise nothing is sent and the movement stays pending for a fresh
 * resend built from its own items.
 */
export function resolveSalidaTripItemIds(
  trip: SalidaTrip,
  movementItems: readonly SalidaMovementItem[],
): number[] | null {
  const byId = new Set(movementItems.map((item) => item.id));
  if (trip.itemIds.length > 0) {
    if (trip.itemIds.length > SALIDA_TRIP_MAX) return null;
    if (new Set(trip.itemIds).size !== trip.itemIds.length) return null;
    return trip.itemIds.every((id) => byId.has(id)) ? [...trip.itemIds] : null;
  }
  const codes = trip.legacyProductCodes ?? [];
  if (codes.length === 0 || codes.length > SALIDA_TRIP_MAX) return null;
  const byCode = new Map<string, number[]>();
  for (const item of movementItems) {
    const key = normalizeSalidaCode(item.product_code);
    byCode.set(key, [...(byCode.get(key) ?? []), item.id]);
  }
  const ids: number[] = [];
  for (const code of codes) {
    const matches = byCode.get(normalizeSalidaCode(code)) ?? [];
    if (matches.length !== 1) return null;
    ids.push(matches[0]!);
  }
  return new Set(ids).size === ids.length ? ids : null;
}

/** How many ERP bodies one trip declares, for labels/counts only. */
export function salidaTripCount(trip: SalidaTrip): number {
  return trip.itemIds.length || (trip.legacyProductCodes?.length ?? 0);
}

// ---- Movement shape the backend serves ----

export type SalidaReconciliationStatus = 'reconciled' | 'partial' | 'pending';

export interface SalidaReconciliation {
  status: SalidaReconciliationStatus;
  ent_lans: number[];
  matched_item_ids: number[];
}

export type SalidaErpTransmissionStatus = 'sent' | 'partial' | 'failed';

export interface SalidaMovementErp {
  status: SalidaErpTransmissionStatus;
  message: string | null;
  sentAt: string;
}

export interface SalidaMovementItem {
  id: number;
  product_code: string;
  product_name: string;
  block: SalidaBlock;
  quantity: number;
  position: number;
}

export interface SalidaPhoto {
  id: number;
  file_path: string;
  file_size: number;
  mime_type: string;
  /** Same-origin path the page draws the photo from. */
  url: string;
  /** Tokenised public path, when the server issued one. */
  publicUrl?: string | null;
  created_at: string;
}

export interface SalidaMovement {
  id: number;
  movement_date: string;
  user_id: number;
  username: string;
  display_name?: string | null;
  created_at: string;
  items: SalidaMovementItem[];
  photos: SalidaPhoto[];
  total_units: number;
  reconciliation?: SalidaReconciliation | null;
  erp?: SalidaMovementErp | null;
  /**
   * Items cuyo último viaje pudo grabar en el ERP sin desenlace cierto,
   * según el servidor. Bloquean su reenvío hasta verificar, aunque este
   * navegador no tenga outbox local. Ausente = backend viejo, sin bloqueo.
   */
  erp_uncertain_item_ids?: number[];
  /** Items bloqueados para reenvío: inciertos más confirmados/conciliados. */
  erp_blocked_item_ids?: number[];
  /** Items cuya ausencia probó una lectura completa: este movimiento se puede enviar. */
  erp_verified_absent_item_ids?: number[];
  /** Clasificación del servidor: `absolute` no admite desbloqueo administrativo. */
  lock?: { reason: string; absolute: boolean } | null;
}

/**
 * Los asientos del día consultado, y cuántos se descartaron por venir de otro.
 *
 * El ERP devuelve el rango pedido y en los bordes puede traer un asiento de ayer o de mañana. Descartar la lectura
 * entera por uno de ellos dejaba sin conciliar un día que la empresa sí registró; se guarda lo del día y se cuenta lo
 * que queda afuera, que es lo que la auditoría registra.
 */
export function salidaSeatsOfDay<T extends { entryDate: string }>(
  movements: readonly T[],
  date: string,
): { seats: T[]; dropped: number } {
  const seats = movements.filter((movement) => movement.entryDate === date);
  return { seats, dropped: movements.length - seats.length };
}

/** The primary state of a movement card, following the strict order of truth (T3). */
export type SalidaCardStatus = 'unconfirmed' | 'reconciled' | 'partial' | 'pending';

export function salidaPrimaryStatus(
  movement: Pick<SalidaMovement, 'erp' | 'reconciliation'> | null | undefined,
): SalidaCardStatus {
  if (movement?.reconciliation?.status === 'reconciled') return 'reconciled';
  if (movement?.erp?.status === 'sent') return 'unconfirmed';
  if (movement?.erp?.status === 'partial' || movement?.reconciliation?.status === 'partial') return 'partial';
  return 'pending';
}

export function salidaPrimaryStatusLabelKey(status: SalidaCardStatus): string {
  if (status === 'unconfirmed') return 'salida.erpUnconfirmed';
  if (status === 'reconciled') return 'salida.reconciled';
  if (status === 'partial') return 'salida.erpPartial';
  return 'salida.erpPending';
}

/**
 * Whether a day in the history is read-only.
 *
 * Today on the plant's clock (São Paulo) is manageable; any earlier day is read-only.
 */
export function isSalidaReadOnly(date: string, today: string = saoPauloToday()): boolean {
  return date !== today;
}

/**
 * Whether a movement can be relaunched to the ERP.
 *
 * Only movements whose transmission is null or failed, and whose seats the company has not accepted.
 * A movement the ERP already accepted (sent or reconciled) must not be offered for relaunch.
 */
/**
 * ¿Se le ofrece a esta cuenta reenviar el documento al ERP?
 *
 * Reenviar escribe en la empresa y la baja viaja a nombre del operario que la lanzó. El histórico dibuja el día
 * de toda la planta, así que la oferta es del dueño del movimiento o de un administrador: la tarjeta esconde el
 * botón y la página vuelve a preguntar lo mismo antes de armar el viaje.
 */
/**
 * Items que hoy se pueden (re)enviar: ni bloqueados por el servidor
 * (inciertos/confirmados) ni ya conciliados con un asiento. En un lote
 * parcial solo los inciertos esperan verificación; los fallidos ciertos
 * siguen siendo enviables.
 */
export function salidaSendableItemIds(
  movement:
    | (Pick<SalidaMovement, 'reconciliation'> &
        Partial<Pick<SalidaMovement, 'items' | 'erp_blocked_item_ids' | 'erp_uncertain_item_ids'>>)
    | null
    | undefined,
): number[] {
  if (!movement?.items) return [];
  const blocked = new Set([
    ...(movement.erp_blocked_item_ids ?? []),
    ...(movement.erp_uncertain_item_ids ?? []),
    ...(movement.reconciliation?.matched_item_ids ?? []),
  ]);
  return movement.items.map((item) => item.id).filter((id) => !blocked.has(id));
}

/** Enviables conocidos: solo con el bloqueo del servidor presente; sin él, un parcial no se adivina. */
function salidaKnownSendableCount(
  movement: Pick<SalidaMovement, 'reconciliation'> &
    Partial<Pick<SalidaMovement, 'items' | 'erp_blocked_item_ids' | 'erp_uncertain_item_ids'>>,
): number {
  return movement.erp_blocked_item_ids === undefined ? 0 : salidaSendableItemIds(movement).length;
}

export function salidaOffersResend(
  movement: Pick<SalidaMovement, 'username' | 'erp' | 'reconciliation' | 'erp_uncertain_item_ids' | 'erp_blocked_item_ids' | 'items'>,
  viewerUsername: string | null | undefined,
  isAdmin: boolean,
  /**
   * A stored trip still owes a document even when the ERP already confirmed the head of the trip, which is how
   * a multiple-trip movement works: the movement reads `sent` and the remainder is still waiting. Without this
   * the button would disappear exactly when there is something left to send.
   */
  hasOwedTrip = false,
  verifiedMissing = false,
): boolean {
  // Un asiento del ERP es un documento y concilia una sola baja: si la empresa ya tiene este movimiento, reenviarlo
  // le daría una segunda salida de las mismas cajas. La reconciliación manda sobre el veredicto del envío, igual que
  // en Android (`SalidaViewModel.isPending`), porque el veredicto lo escribe el teléfono y el asiento lo escribe el ERP.
  const reconciliation = movement.reconciliation?.status ?? null;
  if (reconciliation === 'reconciled') return false;
  // Incertidumbre del servidor: verificar primero los items inciertos. Si
  // quedan items enviables (fallidos ciertos de un parcial), esos sí salen.
  if (
    (movement.erp_uncertain_item_ids?.length ?? 0) > 0 &&
    !hasOwedTrip &&
    salidaKnownSendableCount(movement) === 0
  ) return false;
  const status = movement.erp?.status ?? null;
  const isPending = status === null || status === 'failed' || hasOwedTrip ||
    (status === 'partial' && salidaKnownSendableCount(movement) > 0) ||
    (verifiedMissing && status === 'sent' && salidaPrimaryStatus(movement) === 'unconfirmed');
  if (!isPending) return false;
  if (reconciliation === 'partial' && !hasOwedTrip && salidaKnownSendableCount(movement) === 0) return false;
  if (isAdmin) return true;
  const cleanViewer = String(viewerUsername ?? '').trim().toLowerCase();
  const cleanOwner = String(movement.username ?? '').trim().toLowerCase();
  return Boolean(cleanViewer) && cleanViewer === cleanOwner;
}

export function canRelaunchSalida(
  movement: (Pick<SalidaMovement, 'erp' | 'reconciliation'> & Partial<Pick<SalidaMovement, 'erp_uncertain_item_ids' | 'erp_blocked_item_ids' | 'items'>>) | null | undefined,
  isToday = true,
): boolean {
  if (!isToday) return false;
  if (!movement) return false;
  const sendable = movement.items ? salidaKnownSendableCount(movement) : null;
  if ((movement.erp_uncertain_item_ids?.length ?? 0) > 0 && sendable === 0) return false;
  if (movement.reconciliation?.status === 'reconciled') return false;
  if (movement.reconciliation?.status === 'partial') return sendable !== null && sendable > 0;
  if (movement.erp?.status === 'sent') return false;
  if (movement.erp?.status === 'partial') return sendable !== null && sendable > 0;
  return movement.erp === null || movement.erp === undefined || movement.erp.status === 'failed';
}

/**
 * Filters movements to the session user when more than one operator's movements are present in the day.
 *
 * If the day contains only one operator's work (or is empty), all movements are preserved.
 */
export function filterSessionMovements(
  movements: readonly SalidaMovement[],
  currentUsername?: string | null,
): SalidaMovement[] {
  const distinctUsers = new Set(movements.map((m) => String(m.username ?? '').trim().toLowerCase()));
  if (distinctUsers.size <= 1) return [...movements];
  const target = String(currentUsername ?? '').trim().toLowerCase();
  return movements.filter((m) => String(m.username ?? '').trim().toLowerCase() === target);
}

/** What the ERP sync dialog renders (T1). */
export type SalidaErpOutcome = 'ok' | 'partial' | 'error' | 'unreadable' | 'pending';

export function salidaBatchToDialogOutcome(
  state: 'complete' | 'partial' | 'failed' | 'unreadable' | 'legacy',
  okCount = 0,
  total = 0,
): SalidaErpOutcome {
  if (state === 'complete') return 'ok';
  if (state === 'legacy') {
    if (okCount === total && total > 0) return 'ok';
    return okCount > 0 ? 'partial' : 'error';
  }
  if (state === 'partial') return 'partial';
  if (state === 'unreadable') return 'unreadable';
  return 'error';
}

export function salidaBatchToErpStatus(
  state: 'complete' | 'partial' | 'failed' | 'unreadable' | 'legacy',
  okCount = 0,
  total = 0,
): SalidaErpTransmissionStatus {
  if (state === 'complete') return 'sent';
  if (state === 'legacy') {
    if (okCount === total && total > 0) return 'sent';
    return okCount > 0 ? 'partial' : 'failed';
  }
  if (state === 'partial') return 'partial';
  return 'failed';
}

export interface SalidaErpResultBody {
  status: SalidaErpTransmissionStatus;
  message?: string | null;
  /** Attempt del claim/ticket que probó el viaje; el servidor lo exige y lo verifica. */
  attemptId: string;
  /**
   * Desenlace por item del viaje, disjunto: solo el incierto bloquea su
   * reenvío; el fallido cierto puede reintentar sin esperar la verificación
   * de los demás.
   */
  sentItemIds?: number[];
  failedItemIds?: number[];
  uncertainItemIds?: number[];
}

/** El código con el que el servidor niega el veredicto de un movimiento que no es del día de planta. */
export const SALIDA_OUTSIDE_TODAY = 'SALIDA_OUTSIDE_TODAY';

/**
 * El código de auditoría de ese rechazo.
 *
 * El servidor lo llama `SALIDA_OUTSIDE_TODAY`; la columna `error` del log guarda códigos con prefijo `AERO_` para
 * que se puedan filtrar, así que se conserva el nombre del servidor debajo del prefijo y la nota lleva el original.
 */
export const SALIDA_ERP_RESULT_OUTSIDE_TODAY = 'AERO_SALIDA_OUTSIDE_TODAY';

/**
 * Por qué el servidor no guardó el veredicto.
 *
 * La regla del día de planta es la única denegación con frase propia: reintentar no la va a resolver. El resto
 * -- un `5xx`, una caída de red -- sigue siendo un fallo de registro que no cambia lo que el operario ve.
 */
export type SalidaErpResultRefusal = 'outside_today' | 'record_failed' | null;

/** Lo que la pantalla necesita saber del intento de guardar el veredicto. */
export interface SalidaErpResultRecord {
  /** El movimiento tal como quedó, o `null` cuando el servidor no lo guardó. */
  movement: SalidaMovement | null;
  /** Why Trindade did not store the verdict; `record_failed` is shown, never silently swallowed. */
  refusal: SalidaErpResultRefusal;
}

/**
 * Lee el rechazo por fecha de un error del cliente de la API.
 *
 * Se mira la forma -- `status` y `code` -- y no la clase: el código semántico es lo que sobrevive a un mensaje
 * traducido o reformulado, y es el único campo que distingue esta negativa de cualquier otro `409` del módulo.
 */
export function salidaErpResultRefusal(error: unknown): SalidaErpResultRefusal {
  if (typeof error !== 'object' || error === null) return null;
  const { status, code } = error as { status?: unknown; code?: unknown };
  return status === 409 && code === SALIDA_OUTSIDE_TODAY ? 'outside_today' : null;
}

/**
 * Posts the ERP verdict to `POST /api/salida/:id/erp-result` (best effort), con el
 * `attemptId` del ticket/claim en el cuerpo: el servidor solo registra el veredicto del
 * viaje que él mismo reclamó, así que registrar va antes de liberar el claim.
 *
 * Devuelve el rechazo en vez de tragárselo: la negativa por fecha es un hecho que el operario tiene que leer,
 * porque el veredicto no quedó guardado y reenviarlo no lo va a guardar. La auditoría se escribe igual, y es la
 * que conserva el rastro cuando la pantalla ya no está.
 */
export async function recordSalidaErpResult(
  movementId: number,
  body: SalidaErpResultBody,
  attempt?: SalidaAttemptRef | null,
): Promise<SalidaErpResultRecord> {
  try {
    const res = await api.post<{ movement: SalidaMovement }>(`/salida/${movementId}/erp-result`, body);
    return { movement: res?.movement ?? null, refusal: null };
  } catch (error) {
    const refusal = salidaErpResultRefusal(error);
    void postAeroAuditEvent({
      event: 'salida_sync',
      phase: 'result',
      destinationUrl: `/api/salida/${movementId}/erp-result`,
      // El rastro conserva el código del servidor: mostrarlo en pantalla no puede costar la línea que sobrevive.
      error: refusal === 'outside_today' ? SALIDA_ERP_RESULT_OUTSIDE_TODAY : 'AERO_ERP_RESULT_RECORD_FAILED',
      note: refusal === 'outside_today'
        ? `record erp-result refused: ${SALIDA_OUTSIDE_TODAY} · ${error instanceof Error ? error.message : String(error)}`
        : `record erp-result failed: ${error instanceof Error ? error.message : String(error)}`,
      ...(attempt ? { attemptId: attempt.attemptId, startedAt: attempt.startedAt } : {}),
    });
    return { movement: null, refusal: refusal ?? 'record_failed' };
  }
}

/** Categories of connectivity/bridge failures for actionable operator sentences (T4). */
export type SalidaConnectivityError =
  | 'wifi'
  | 'timeout'
  | 'mixed_content'
  | 'expired_ticket'
  | 'unreadable'
  | 'generic';

/**
 * Classifies only what the code actually proves.
 *
 * A ticket refusal is not an expired ticket, a generic block is not mixed content, and a message that
 * merely contains the word "network" does not outrank an explicit timeout code.
 */
export function salidaClassifyError(
  code?: string | null,
  message?: string | null,
): SalidaConnectivityError {
  const normalizedCode = (code ?? '').trim().toLowerCase();
  const normalizedMsg = (message ?? '').trim().toLowerCase();

  if (
    ['timeout', 'aero_timeout', 'erp_timeout'].includes(normalizedCode) ||
    normalizedMsg.includes('timed out') ||
    normalizedMsg.includes('tempo esgotado')
  ) {
    return 'timeout';
  }
  if (
    ['wifi_required', 'aero_wifi_required', 'unreachable', 'aero_unreachable', 'erp_unreachable'].includes(
      normalizedCode,
    )
  ) {
    return 'wifi';
  }
  if (
    ['blocked_mixed_content', 'aero_blocked_mixed_content', 'mixed_content'].includes(normalizedCode) ||
    normalizedMsg.includes('mixed content') ||
    normalizedMsg.includes('conteúdo misto') ||
    normalizedMsg.includes('conteudo misto')
  ) {
    return 'mixed_content';
  }
  if (
    ['ticket_expired', 'expired_ticket', 'aero_ticket_expired', 'aero_ticket_unusable'].includes(
      normalizedCode,
    )
  ) {
    return 'expired_ticket';
  }
  if (
    [
      'bridge_unreadable',
      'aero_bridge_unreadable',
      'unreadable',
      'movements_unreadable',
      'aero_movements_unreadable',
    ].includes(normalizedCode)
  ) {
    return 'unreadable';
  }
  return 'generic';
}

export function salidaActionableErrorMessage(
  code: string | null | undefined,
  message: string | null | undefined,
  t: (key: string, options?: Record<string, unknown>) => string,
  context: {
    subject?: string | null;
    endpoint?: string | null;
    httpStatus?: number;
    bodyIndex?: number;
    side?: 'E' | 'S';
    uncertain?: boolean;
    write?: boolean;
  } = {},
): string {
  // A refusal to issue the ticket happens before anything reaches the ERP. Its server code decides
  // the sentence; it is never translated into "expired ticket" by keyword.
  if ((code ?? '').trim().toUpperCase().startsWith('AERO_') && code !== SALIDA_TICKET_REFUSED) {
    return aeroTicketErrorMessage({ code, message }, t, context.subject);
  }
  if (code === SALIDA_TICKET_REFUSED) {
    return aeroTicketErrorMessage({ message }, t, context.subject);
  }
  return aeroBridgeErrorMessage(
    {
      code,
      message,
      endpoint: context.endpoint ?? undefined,
      httpStatus: context.httpStatus,
      bodyIndex: context.bodyIndex,
      side: context.side,
      uncertain: context.uncertain,
    },
    t,
    { subject: context.subject, endpoint: context.endpoint, write: context.write },
  );
}

/** The status of a movement whose reconciliation the server never answered reads as pending, not as agreed. */
export function salidaReconciliationStatus(
  movement: Pick<SalidaMovement, 'reconciliation'> | null | undefined,
): SalidaReconciliationStatus {
  const status = movement?.reconciliation?.status;
  return status === 'reconciled' || status === 'partial' ? status : 'pending';
}

/** The i18n key of the badge: `ERP OK`, `Pendente` or `Parcial`. */
export function salidaReconciliationLabelKey(status: SalidaReconciliationStatus): string {
  if (status === 'reconciled') return 'salida.erpOk';
  if (status === 'partial') return 'salida.erpPartial';
  return 'salida.erpPending';
}

/** The `ENT_LAN` values of the seats this movement was matched with, smallest first and never repeated. */
export function salidaEntLans(movement: Pick<SalidaMovement, 'reconciliation'> | null | undefined): number[] {
  const raw = movement?.reconciliation?.ent_lans;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  for (const value of raw) {
    if (typeof value === 'number' && Number.isInteger(value) && value > 0) seen.add(value);
  }
  return [...seen].sort((a, b) => a - b);
}

/** The blocks a movement covers, in screen order, so a card names them once. */
export function salidaMovementBlocks(movement: Pick<SalidaMovement, 'items'>): SalidaBlock[] {
  const present = new Set(movement.items.map((item) => item.block));
  return SALIDA_BLOCKS.filter((block) => present.has(block));
}

// ---- Photos (S8) ----

/** Three photos per movement: enough to prove what left, few enough that the record stays one card. */
export const SALIDA_MAX_PHOTOS = 3;

/** The same ceiling the report photos carry. */
export const SALIDA_MAX_PHOTO_BYTES = 5 * 1024 * 1024;

// HEIC/HEIF are what an iPhone camera hands the browser, and the Salida endpoint accepts them: a picker that
// refused them here would block the upload before the request that knows how to store it.
export const SALIDA_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'] as const;

export type SalidaPhotoRejection = 'count' | 'size' | 'type';

/**
 * Why a selection of files cannot be added, or `null` when it can.
 *
 * The count is checked before the individual files so a fourth photo is refused as a fourth photo instead of
 * being blamed on its size, which is the sentence that would make an operator retry the same tap.
 */
export function salidaPhotoRejection(
  files: readonly { size: number; type: string }[],
  existing: number,
): SalidaPhotoRejection | null {
  if (existing + files.length > SALIDA_MAX_PHOTOS) return 'count';
  for (const file of files) {
    if (!Number.isFinite(file.size) || file.size > SALIDA_MAX_PHOTO_BYTES) return 'size';
    if (!SALIDA_PHOTO_TYPES.includes(file.type as (typeof SALIDA_PHOTO_TYPES)[number])) return 'type';
  }
  return null;
}

// ---- Share (S12) ----

/**
 * The message an operator forwards.
 *
 * Product names stay in Portuguese -- they are the ERP's names and the plant's names -- while the block titles
 * come in from the caller's dictionary. No URL is invented: the photos travel as files when the browser can
 * share them, or as the record's own images.
 */
export function salidaSummaryText(
  movement: Pick<SalidaMovement, 'movement_date' | 'username' | 'display_name' | 'items'>,
  labels: Record<SalidaBlock, string> = SALIDA_BLOCK_LABELS_PT,
  title = 'Saída / Baixa',
): string {
  const lines: string[] = [];
  lines.push(`🚛 *${title} — ${formatDateLabel(movement.movement_date)}*`);
  lines.push(`👤 ${String(movement.username ?? '').toUpperCase()}:`);
  lines.push('');

  const grouped = salidaProductsByBlock(
    movement.items.map((item) => ({
      code: item.product_code,
      name: item.product_name,
      block: item.block,
    })),
  );
  const quantities = new Map(movement.items.map((item) => [item.product_code, item.quantity]));

  for (const block of SALIDA_BLOCKS) {
    const products = grouped[block];
    if (products.length === 0) continue;
    lines.push(`*${SALIDA_BLOCK_EMOJIS[block]} ${labels[block]}*`);
    for (const product of products) {
      lines.push(`- ${abbreviateProduct(product.name, product.code)}: ${salidaQuantity(quantities.get(product.code))} un`);
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd();
}

/** The labels a day summary needs; the page passes its dictionary, the module invents none. */
export interface SalidaDaySummaryLabels {
  title: string;
  movements: string;
  total?: string;
  operator?: string;
  blocks: Record<SalidaBlock, string>;
  status?: Record<'reconciled' | 'partial' | 'pending', string> & { sent?: string };
}

/** One movement as the day summary reads it: what left, who launched it and what the company answered. */
export type SalidaDayShareMovement = Pick<
  SalidaMovement,
  'movement_date' | 'username' | 'display_name' | 'items' | 'reconciliation'
>;

function productsOf(items: SalidaDayShareMovement['items'], labels: Record<SalidaBlock, string>): string[] {
  const grouped = salidaProductsByBlock(
    items.map((item) => ({ code: item.product_code, name: item.product_name, block: item.block })),
  );
  const quantities = new Map(items.map((item) => [item.product_code, item.quantity]));
  const lines: string[] = [];
  for (const block of SALIDA_BLOCKS) {
    const products = grouped[block];
    if (products.length === 0) continue;
    lines.push(`*${SALIDA_BLOCK_EMOJIS[block]} ${labels[block]}*`);
    for (const product of products) {
      // El nombre corto sale de la tabla aprobada, la misma del Relatório, y la cantidad queda exacta.
      lines.push(`- ${abbreviateProduct(product.name, product.code)}: ${salidaQuantity(quantities.get(product.code))} un`);
    }
  }
  return lines;
}

/**
 * The whole day in one message: the date, how many movements it holds, each of them with its operator, its
 * blocks, and its products without product codes, status lines, or total line.
 */
export function salidaDaySummaryText(
  movements: readonly SalidaDayShareMovement[],
  args: {
    date: string;
    labels: SalidaDaySummaryLabels;
    /**
     * Los operarios del día que devuelve el bloque de Salidas del Relatório.
     *
     * El histórico arma su texto con los movimientos que hay en Trindade; el ERP puede tener asientos de otros
     * operarios -- o productos de un operario que sí está -- que el grupo también espera leer. Se suman con el
     * mismo formato y la misma tabla, sin repetir a nadie.
     */
    erpOperators?: readonly SalidaErpOperator[];
    erpMovementsCount?: number;
  },
): string {
  const { labels } = args;

  // Una línea del mensaje, venga de Trindade o del ERP: el nombre que se imprime se resuelve igual en los dos.
  type Line = { code: string; name: string; block: SalidaBlock; units: number };
  type OperatorGroup = { displayName: string; lines: Line[] };
  const merged = new Map<string, OperatorGroup>();

  for (const movement of movements) {
    const key = String(movement.username ?? '').toUpperCase();
    const entry = merged.get(key) ?? { displayName: key, lines: [] };
    for (const item of movement.items) {
      entry.lines.push({ code: item.product_code, name: item.product_name, block: item.block, units: salidaQuantity(item.quantity) });
    }
    merged.set(key, entry);
  }

  for (const operator of args.erpOperators ?? []) {
    const key = String(operator.username ?? '').toUpperCase();
    const displayName = operator.name?.trim() || operator.username || key;
    const existing = merged.get(key);
    const lines = existing ? existing.lines : [];
    const known = new Set(lines.map((line) => line.code.replace(/^0+/, '')));
    const extra = operator.products
      .filter((product) => product.units > 0 && !known.has(product.code.replace(/^0+/, '')))
      .map<Line>((product) => ({
        code: product.code,
        name: product.name,
        block: product.block as SalidaBlock,
        units: product.units,
      }));
    if (existing) {
      if (operator.name?.trim()) existing.displayName = displayName;
      if (extra.length > 0) existing.lines.push(...extra);
    } else if (extra.length > 0) {
      merged.set(key, { displayName, lines: extra });
    }
  }

  const erpExtraCount = (args.erpOperators ?? []).reduce(
    (count, op) => count + (op.erpOnly ? Math.max(1, op.products.length) : 0),
    0,
  );
  const movementsCount = Math.max(
    movements.length + erpExtraCount,
    args.erpMovementsCount ?? 0,
    args.erpOperators && movements.length === 0 ? args.erpOperators.length : 0,
  );

  const lines: string[] = [];
  lines.push(`🚛 *${labels.title} — ${formatDateLabel(args.date)}*`);
  lines.push(`${labels.movements}: ${movementsCount}`);
  lines.push('');

  let index = 0;
  for (const [, { displayName, lines: entries }] of merged) {
    if (entries.length === 0) continue;
    if (index > 0) lines.push('');
    index += 1;
    lines.push(`👤 ${displayName}:`);
    for (const block of SALIDA_BLOCKS) {
      const items = entries.filter((entry) => entry.block === block);
      if (items.length === 0) continue;
      lines.push(`*${SALIDA_BLOCK_EMOJIS[block]} ${labels.blocks[block]}*`);
      for (const item of items) {
        lines.push(`- ${abbreviateProduct(item.name, item.code)}: ${item.units} un`);
      }
    }
  }

  return lines.join('\n').trimEnd();
}

/** Un operario del día tal como lo devuelve `/reports/day/salidas`. */
export interface SalidaErpOperator {
  username: string;
  name?: string;
  erpOnly?: boolean;
  products: readonly { code: string; name: string; block: string; units: number }[];
}

/** A photo the record keeps, in the two links the module already serves. */
export interface SalidaShareablePhoto {
  id: number;
  mime_type?: string | null;
  url?: string | null;
  publicUrl?: string | null;
}

/**
 * Las fotos de una baja, listas para la hoja de compartir, y cuántas no llegaron.
 *
 * Antes una foto ilegible se omitía en silencio: el mensaje salía sin la evidencia y la pantalla decía "compartido".
 * Ahora el fallo se cuenta y el que llama decide: con una foto caída no se manda el mensaje incompleto.
 */
export async function salidaPhotoFiles(
  photos: readonly SalidaShareablePhoto[],
): Promise<{ files: File[]; failed: number }> {
  const files: File[] = [];
  let failed = 0;
  for (const photo of photos) {
    const result = await readPhotoFile({
      url: photo.publicUrl || photo.url,
      name: `salida-${photo.id}`,
      fallbackType: photo.mime_type,
    });
    if (result.file) files.push(result.file);
    else failed += 1;
  }
  return { files, failed };
}

/**
 * Shares the summary, with the photos when the platform can take files.
 *
 * A sheet that cannot carry files is not a reason to lose the summary, but the fallback is explicit: the outcome
 * `files-unsupported` lets the screen warn that the photos will not travel and offer copying the summary. Never
 * silently send the text alone.
 */
/** WhatsApp's canonical endpoint with no number: the channel the plant forwards to, chosen by the operator. */
export const SALIDA_WHATSAPP_ENDPOINT = 'https://api.whatsapp.com/send?text=';

/**
 * Opens WhatsApp in a new tab with the text, and answers whether a tab was actually opened.
 *
 * A blocked popup returns `null` (or throws), and a `null` here is the signal that the text still has to go
 * somewhere: the caller copies it instead of leaving the operator with a button that did nothing.
 */
/** What a WhatsApp deep link can carry before the other end answers `414 Request-URI Too Large`. */
export const SALIDA_WHATSAPP_URL_MAX = 7000;

function openWhatsApp(text: string, phone?: string): boolean {
  const windowLike = (globalThis as { window?: { open?: (url: string, target?: string) => unknown } }).window;
  if (typeof windowLike?.open !== 'function') return false;
  try {
    const rawDigits = (phone ?? '').replace(/\D/g, '');
    const endpoint = rawDigits
      ? `https://api.whatsapp.com/send?phone=${rawDigits}&text=`
      : SALIDA_WHATSAPP_ENDPOINT;
    const url = `${endpoint}${encodeURIComponent(text)}`;
    // A day of many movements is a long message, and a deep link that long is refused by the other end with a
    // `414` page the operator cannot act on. Answering `false` sends the caller down its copy path, which is the
    // same text, ready to paste.
    if (url.length > SALIDA_WHATSAPP_URL_MAX) return false;
    return Boolean(windowLike.open(url, '_blank'));
  } catch {
    return false;
  }
}

export async function shareSalida(args: {
  text: string;
  photos?: readonly File[];
  /** Fotos del mensaje que no se pudieron leer: con una caída no se comparte el mensaje incompleto. */
  failedPhotos?: number;
  phone?: string;
}): Promise<ShareOutcome> {
  const navigatorLike = (globalThis as { navigator?: Navigator }).navigator;
  const photos = args.photos ?? [];

  // La evidencia no llegó: no se manda el resumen sin ella ni se salta a WhatsApp. La pantalla lo dice y el
  // operario reintenta cuando la conexión mejore.
  if ((args.failedPhotos ?? 0) > 0) return 'photos-failed';

  if (photos.length > 0) {
    const data: ShareData = { text: args.text, files: [...photos] };
    const canShare =
      typeof navigatorLike?.share === 'function' &&
      typeof navigatorLike.canShare === 'function' &&
      navigatorLike.canShare(data);
    // La plataforma no puede llevar los adjuntos: el resultado lo distingue para que la pantalla avise y ofrezca
    // copiar el resumen. Caer acá al texto solo era el mismo defecto por otra puerta.
    if (!canShare) return 'files-unsupported';
    try {
      await navigatorLike.share(data);
      return 'shared';
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      if (name === 'AbortError') return 'cancelled';
      // La hoja se abrió y falló después de entregar los archivos: compartir el texto aparte abriría una segunda
      // hoja y el mensaje llegaría partido. Ante la duda no se reintenta solo.
      return 'uncertain';
    }
  }

  if (typeof navigatorLike?.share === 'function') {
    try {
      await navigatorLike.share({ text: args.text });
      return 'shared';
    } catch (error) {
      if ((error as { name?: string } | null)?.name === 'AbortError') return 'cancelled';
    }
  }

  // No sheet, or a sheet that refused the text: WhatsApp is where the plant sends it, and the link is the only
  // way to hand a message to that app from a desktop browser.
  if (openWhatsApp(args.text, args.phone)) return 'shared';

  const clipboard = navigatorLike?.clipboard;
  if (!clipboard) return 'failed';
  try {
    await clipboard.writeText(args.text);
    return 'copied';
  } catch {
    return 'failed';
  }
}

// ---- Write order (S6) ----

export interface SalidaSubmitDeps {
  /** `POST /api/salida`, the only step that must never be skipped. */
  create: (items: SalidaItemInput[]) => Promise<SalidaMovement>;
  /** `POST /api/salida/:id/photos`, once per file. Optional: zero photos is a valid movement. */
  uploadPhotos?: (movement: SalidaMovement) => Promise<void>;
  /** The trip to the ERP. Answers `false` when nothing left the page. */
  sendToErp?: (movement: SalidaMovement) => Promise<boolean>;
}

export interface SalidaSubmitResult {
  /** The movement Trindade wrote, or `null` when it could not be written at all. */
  movement: SalidaMovement | null;
  /** `sent` when a trip was armed; `pending` when the ERP still has to hear about it. */
  erp: 'sent' | 'pending';
  /** The photos could not be uploaded; the movement is still valid, because photos are optional. */
  photoError: boolean;
  error: string | null;
}

/**
 * Writes a launch in the only order that cannot lose it: Trindade first, photos second, the ERP last.
 *
 * Every failure after the first step degrades instead of aborting. A photo the server refused is a photo the
 * record does not have; an ERP trip that never started is a movement the history will show as pending with a
 * button to resend. What is never acceptable is the other order, where a launch that the plant dropped leaves
 * the company's books with an exit nobody can explain.
 */
export async function submitSalida(
  items: readonly SalidaItemInput[],
  deps: SalidaSubmitDeps,
): Promise<SalidaSubmitResult> {
  if (items.length === 0) {
    return { movement: null, erp: 'pending', photoError: false, error: 'empty' };
  }

  let movement: SalidaMovement;
  try {
    movement = await deps.create([...items]);
  } catch (error) {
    return {
      movement: null,
      erp: 'pending',
      photoError: false,
      error: error instanceof Error ? error.message : String(error ?? ''),
    };
  }

  let photoError = false;
  if (deps.uploadPhotos) {
    try {
      await deps.uploadPhotos(movement);
    } catch {
      photoError = true;
    }
  }

  let erp: 'sent' | 'pending' = 'pending';
  if (deps.sendToErp) {
    try {
      erp = (await deps.sendToErp(movement)) ? 'sent' : 'pending';
    } catch {
      erp = 'pending';
    }
  }

  return { movement, erp, photoError, error: null };
}

// ---- Audit (S13) ----

/**
 * Where this module's audit lines say the action went.
 *
 * The ERP address itself lives in the vault and never reaches the browser, so the page cannot honestly name
 * `saidasitem` or `movimentoitem`: what it really calls is the ticket endpoint that arms the trip, and the
 * server is the side that knows the plant's URL. Recording the address the page did call is the only
 * destination line this screen can write without inventing one.
 */
export const SALIDA_AUDIT_DESTINATION = '/api/integration/aero/bridge-tickets';

/** The code a requested line carries when the vault refused to arm the trip. Nothing left the page. */
export const SALIDA_TICKET_REFUSED = 'AERO_TICKET_REFUSED';

/** The attempt that pairs a request with its answer. The caller creates it with `newAeroAttempt`. */
export interface SalidaAttemptRef {
  attemptId: string;
  startedAt: number;
}

/** Which of the trips one movement was cut into: the head of what is still owed, and how much is owed. */
export interface SalidaTripRef {
  index: number;
  total: number;
}

/**
 * The `salida_sync` line, in the vocabulary the server's log validates.
 *
 * The event name is the literal the client type declares, so a renamed or misspelled event fails to compile here
 * instead of being refused by the server at runtime.
 */
function salidaAuditEvent(
  event: Omit<AeroAuditEvent, 'event'>,
  name: AeroAuditEvent['event'] = 'salida_sync',
): AeroAuditEvent {
  return { ...event, event: name };
}

function attemptFields(attempt?: SalidaAttemptRef | null): Pick<AeroAuditEvent, 'attemptId' | 'startedAt'> {
  return attempt ? { attemptId: attempt.attemptId, startedAt: attempt.startedAt } : {};
}

/**
 * The `requested` line of one trip to the ERP.
 *
 * One line per trip, not per product: the payloads are already in it, and a log that grows with the plant's
 * output is unreadable exactly when it is needed. A refusal from the vault is the same event with the refusal
 * code and no attempt, because nothing left the page and nothing is owed.
 */
export function salidaSyncRequestedEvent(args: {
  movementId?: number;
  itemIds?: readonly number[];
  trip: SalidaTripRef;
  attempt?: SalidaAttemptRef | null;
  destinationUrl?: string;
  error?: string | null;
  note?: string | null;
}): AeroAuditEvent {
  const itemIds = [...(args.itemIds ?? [])];
  const note =
    args.note ??
    `trip ${args.trip.index}/${args.trip.total} · batch ${itemIds.length}${args.error ? ' not sent' : ''} · via=bridge`;

  return salidaAuditEvent({
    phase: 'requested',
    destinationUrl: args.destinationUrl ?? SALIDA_AUDIT_DESTINATION,
    client: 'web',
    // Intention only: the server builds ERP bodies from these ids; no payload is authority.
    payload: { action: 'saida', movementId: args.movementId ?? null, itemIds },
    note,
    error: args.error ?? null,
    ...attemptFields(args.attempt),
  });
}

/**
 * The `result` line of one trip: what the company answered, or why it did not.
 *
 * `httpStatus` is `200` only when the ERP said `success: true`; the page never saw a socket, and inventing a
 * status for a bridge answer would read as an ERP confirmation in the one log that exists to say who said what.
 * The sentence travels in `response` on success and in `error` on refusal, where it is classified into a code the
 * log can be filtered by.
 */
export function salidaSyncResultEvent(args: {
  attempt?: SalidaAttemptRef | null;
  outcome: 'ok' | 'error';
  message?: string | null;
  error?: string | null;
  trip?: SalidaTripRef | null;
  destinationUrl?: string;
}): AeroAuditEvent {
  const message = args.message?.trim() ? args.message.trim() : null;

  return salidaAuditEvent({
    phase: 'result',
    destinationUrl: args.destinationUrl ?? SALIDA_AUDIT_DESTINATION,
    client: 'web',
    httpStatus: args.outcome === 'ok' ? 200 : null,
    response: args.outcome === 'ok' ? message : null,
    error: args.outcome === 'ok' ? null : args.error ?? message ?? 'bridge_unreadable',
    note: args.trip ? `trip ${args.trip.index}/${args.trip.total} · via=bridge` : 'via=bridge',
    ...attemptFields(args.attempt),
  });
}

/**
 * The `requested` line of `Conferir no ERP`.
 *
 * The payload is the day and the direction the query asks for, which is the whole question this screen puts to
 * the plant. `entrySaida: 'S'` is written down because a read that forgot it would settle entries against exits
 * and the log would never show it.
 */
export function salidaReadRequestedEvent(args: {
  date: string;
  payload?: unknown;
  attempt?: SalidaAttemptRef | null;
  destinationUrl?: string;
  error?: string | null;
}): AeroAuditEvent {
  return salidaAuditEvent(
    {
      phase: 'requested',
      destinationUrl: args.destinationUrl ?? SALIDA_AUDIT_DESTINATION,
      client: 'web',
      payload: args.payload ?? { action: 'movimentos', date: args.date, sides: ['S'] },
      note: `date=${args.date} · entrySaida=S${args.error ? ' not sent' : ''} · via=bridge`,
      error: args.error ?? null,
      ...attemptFields(args.attempt),
    },
    'read_history',
  );
}

/**
 * The `result` line of that read: how many seats came back and how many were stored.
 *
 * `seats` is what the ERP answered and `stored` is what Trindade kept; they differ only when the snapshot could
 * not be written, which is a fact worth having in the log rather than only on the screen.
 */
export function salidaReadResultEvent(args: {
  date: string;
  attempt?: SalidaAttemptRef | null;
  seats: number | null;
  stored?: number | null;
  message?: string | null;
  error?: string | null;
  destinationUrl?: string;
}): AeroAuditEvent {
  const refused = typeof args.error === 'string' && args.error.trim().length > 0;
  const seats = typeof args.seats === 'number' && Number.isFinite(args.seats) ? args.seats : 0;
  const stored = typeof args.stored === 'number' && Number.isFinite(args.stored) ? args.stored : seats;
  const message = args.message?.trim() ? args.message.trim() : null;

  return salidaAuditEvent(
    {
      phase: 'result',
      destinationUrl: args.destinationUrl ?? SALIDA_AUDIT_DESTINATION,
      client: 'web',
      httpStatus: refused ? null : 200,
      response: message,
      error: args.error ?? null,
      note: `date=${args.date} · seats=${seats} · ${refused ? 'refused' : `stored=${stored}`} · via=bridge`,
      ...attemptFields(args.attempt),
    },
    'read_history',
  );
}

// ---- Storage: the trip that has to survive leaving the page ----

export const SALIDA_OUTBOX_KEY = 'trindade.salida.outbox.v1';
export const SALIDA_LAST_MOVEMENT_KEY = 'trindade.salida.last-movement.v1';

/** The trips still owed to the ERP for one movement, oldest first. */
export interface SalidaOutbox {
  movementId: number;
  date: string;
  trips: SalidaTrip[];
  startedAt: string;
  /** Bodies declared by the trip in flight; name kept for stored-state compatibility. */
  currentTripPayloads?: number;
  retryState?: 'ready' | 'review';
  /** Server attemptId of the last trip armed for this movement. */
  attemptId?: string;
  /** Item ids already claimed by completed disjoint trips; the next trip renews with attemptId. */
  claimedItemIds?: number[];
  /** Total trips the movement was cut into, for truthful progress (Fase 3). */
  totalTrips?: number;
  /** Trips the ERP already accepted, for truthful progress (Fase 3). */
  completedTrips?: number;
}

function safeStorage(): StorageLike | null {
  try {
    // Fase 3 (9A): outbox y último movimiento bajo el namespace de su dueño;
    // un storage explícito (tests) se usa tal cual.
    return userScopedStorage(
      typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage,
    );
  } catch {
    return null;
  }
}

function validIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<number>();
  for (const id of value) {
    if (typeof id === 'number' && Number.isInteger(id) && id > 0) seen.add(id);
  }
  return [...seen];
}

/**
 * One stored trip, rebuilt from known fields.
 *
 * Fase 2 migration: a legacy trip's stored ERP payloads are reduced to their product codes
 * and then discarded -- never resent. The codes only identify which movement items the trip
 * meant; resolveSalidaTripItemIds refuses the trip if they do not map exactly.
 */
function readTrip(value: unknown): SalidaTrip | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.action !== 'saida') return null;
  const itemIds = validIds(record.itemIds);
  if (itemIds.length > 0) {
    return itemIds.length <= SALIDA_TRIP_MAX ? { action: 'saida', itemIds } : null;
  }
  const legacyCodes = Array.isArray(record.legacyProductCodes)
    ? record.legacyProductCodes.filter(
        (code): code is string => typeof code === 'string' && /^\d{1,6}$/.test(code.trim()),
      )
    : [];
  if (legacyCodes.length > 0 && legacyCodes.length <= SALIDA_TRIP_MAX) {
    return { action: 'saida', itemIds: [], legacyProductCodes: legacyCodes.map((code) => code.trim()) };
  }
  if (Array.isArray(record.payloads) && record.payloads.length > 0 && record.payloads.length <= SALIDA_TRIP_MAX) {
    const codes: string[] = [];
    for (const payload of record.payloads) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
      const code = (payload as Record<string, unknown>).PRO_COD;
      if (typeof code !== 'string' || !/^\d{1,6}$/.test(code.trim())) return null;
      codes.push(code.trim());
    }
    return { action: 'saida', itemIds: [], legacyProductCodes: codes };
  }
  return null;
}

function normalizeSalidaOutbox(outbox: SalidaOutbox): SalidaOutbox | null {
  const trips = outbox.trips.flatMap((trip) => {
    const read = readTrip(trip);
    return read ? [read] : [];
  });
  if (trips.length === 0) return null;
  const claimedItemIds = validIds(outbox.claimedItemIds);
  return {
    movementId: outbox.movementId,
    date: outbox.date,
    trips,
    startedAt: outbox.startedAt,
    ...(outbox.currentTripPayloads !== undefined ? { currentTripPayloads: outbox.currentTripPayloads } : {}),
    ...(outbox.retryState ? { retryState: outbox.retryState } : {}),
    ...(outbox.attemptId && /^[A-Za-z0-9_-]{1,128}$/.test(outbox.attemptId)
      ? { attemptId: outbox.attemptId }
      : {}),
    ...(claimedItemIds.length > 0 ? { claimedItemIds } : {}),
    ...(validTripCount(outbox.totalTrips) ? { totalTrips: outbox.totalTrips } : {}),
    ...(validTripCount(outbox.completedTrips, true)
      ? { completedTrips: outbox.completedTrips }
      : {}),
  };
}

function validTripCount(value: unknown, allowZero = false): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    (allowZero ? value >= 0 : value > 0) &&
    value <= 100
  );
}

/** Accept the legacy single movement as well as the collection used when movements coexist. */
export function readSalidaOutboxes(storage: StorageLike | null = safeStorage()): SalidaOutbox[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SALIDA_OUTBOX_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return (Array.isArray(parsed) ? parsed : [parsed]).flatMap((entry: unknown) => {
      const decoded = decodeSalidaOutbox(entry);
      return decoded ? [decoded] : [];
    });
  } catch {
    return [];
  }
}

export function readSalidaOutbox(
  storage: StorageLike | null = safeStorage(),
  movementId?: number,
): SalidaOutbox | null {
  const outboxes = readSalidaOutboxes(storage);
  return (movementId === undefined ? outboxes[0] : outboxes.find((entry) => entry.movementId === movementId)) ?? null;
}

function decodeSalidaOutbox(parsed: unknown): SalidaOutbox | null {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

  const record = parsed as Record<string, unknown>;
  const movementId = record.movementId;
  const date = record.date;
  const trips = record.trips;
  if (typeof movementId !== 'number' || !Number.isInteger(movementId) || movementId <= 0) return null;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  if (!Array.isArray(trips)) return null;

  const kept = trips.flatMap((trip: unknown) => {
    const read = readTrip(trip);
    return read ? [read] : [];
  });
  if (kept.length === 0) return null;

  const currentTripPayloads =
    typeof record.currentTripPayloads === 'number' &&
    Number.isInteger(record.currentTripPayloads) &&
    record.currentTripPayloads > 0
      ? record.currentTripPayloads
      : undefined;

  const claimedItemIds = validIds(record.claimedItemIds);
  return {
    movementId,
    date,
    trips: kept,
    startedAt: typeof record.startedAt === 'string' ? record.startedAt : new Date().toISOString(),
    ...(currentTripPayloads !== undefined ? { currentTripPayloads } : {}),
    ...(record.retryState === 'ready' || record.retryState === 'review' ? { retryState: record.retryState } : {}),
    ...(typeof record.attemptId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(record.attemptId)
      ? { attemptId: record.attemptId }
      : {}),
    ...(claimedItemIds.length > 0 ? { claimedItemIds } : {}),
    ...(validTripCount(record.totalTrips) ? { totalTrips: record.totalTrips } : {}),
    ...(validTripCount(record.completedTrips, true)
      ? { completedTrips: record.completedTrips }
      : {}),
  };
}

export function writeSalidaOutbox(
  outbox: SalidaOutbox,
  storage: StorageLike | null = safeStorage(),
): void {
  if (!storage) return;
  try {
    const normalized = normalizeSalidaOutbox(outbox);
    if (!normalized) return;
    const entries = readSalidaOutboxes(storage);
    const index = entries.findIndex((entry) => entry.movementId === normalized.movementId);
    if (index < 0) entries.push(normalized);
    else entries[index] = normalized;
    persistSalidaOutboxes(storage, entries);
  } catch {
    /* a phone in private mode cannot keep the queue; the movement is already in Trindade */
  }
}

export function clearSalidaOutbox(storage: StorageLike | null = safeStorage(), movementId?: number): void {
  if (!storage) return;
  try {
    const entries = readSalidaOutboxes(storage);
    const target = movementId ?? entries[0]?.movementId;
    if (target !== undefined) persistSalidaOutboxes(storage, entries.filter((entry) => entry.movementId !== target));
  } catch {
    /* nothing to forget */
  }
}

function persistSalidaOutboxes(storage: StorageLike, entries: SalidaOutbox[]): void {
  if (entries.length === 0) storage.removeItem(SALIDA_OUTBOX_KEY);
  else storage.setItem(SALIDA_OUTBOX_KEY, JSON.stringify(entries.length === 1 ? entries[0] : entries));
}

/**
 * Si el outbox sigue debiendo un viaje por un movimiento que existe y está pendiente.
 *
 * El outbox vive en el teléfono y sobrevive a la pantalla, al día y al borrado: un movimiento retirado o que el ERP
 * ya confirmó no debe seguir anunciándose como "pendiente de envío". La regla no inventa: sin el día leído no hay
 * forma de afirmar que se debe algo, así que la respuesta es que no.
 */
/**
 * Cuánto puede tardar el atajo en volver antes de que el viaje se dé por perdido.
 *
 * Salida no tiene watchdog: si Scriptable no vuelve —el teléfono cerró la pestaña, el atajo falló en silencio—
 * el outbox quedaba «en viaje» y el botón «Reenviar» desaparecía de las dos pantallas para siempre. Pasado este
 * plazo el viaje se considera perdido y la baja se vuelve a ofrecer, que es lo que el operario necesita.
 */
export const SALIDA_TRIP_WATCHDOG_MS = 3 * 60 * 1000;

/** El viaje escrito hace más de [SALIDA_TRIP_WATCHDOG_MS] y todavía sin respuesta. */
export function salidaTripOverdue(outbox: SalidaOutbox | null | undefined, now = Date.now()): boolean {
  if (!outbox || outbox.currentTripPayloads === undefined) return false;
  const started = Date.parse(outbox.startedAt);
  if (Number.isNaN(started)) return true;
  return now - started > SALIDA_TRIP_WATCHDOG_MS;
}

/**
 * Fase 3 (10A): un viaje cuyo desenlace no se conoce —en curso sin retorno o
 * en revisión— no se reenvía a ciegas, ni siquiera vencido el watchdog: el
 * ERP pudo haberlo recibido y reenviarlo duplicaría la salida. Primero se
 * verifica en el ERP; solo una verificación que no encuentra el viaje lo
 * vuelve a ofrecer (ver settleSalidaOutboxAfterVerify).
 */
export function salidaOutboxNeedsVerify(
  outbox: SalidaOutbox | null | undefined,
  movement?: Pick<SalidaMovement, 'reconciliation' | 'erp_uncertain_item_ids'> | null,
): boolean {
  if (movement?.reconciliation?.status === 'reconciled') return false;
  // La incertidumbre del servidor manda aunque este navegador no tenga outbox.
  if ((movement?.erp_uncertain_item_ids?.length ?? 0) > 0) return true;
  if (!outbox || outbox.trips.length === 0) return false;
  return outbox.currentTripPayloads !== undefined || outbox.retryState === 'review';
}

export function salidaOutboxIsOwed(
  outbox: SalidaOutbox | null | undefined,
  movements: readonly SalidaMovement[],
): boolean {
  if (!outbox || outbox.trips.length === 0) return false;
  const movement = movements.find((row) => row.id === outbox.movementId);
  if (!movement) return false;
  // Incertidumbre: verificar antes de reenviar, siempre.
  if (salidaOutboxNeedsVerify(outbox, movement)) return false;
  if (movement.reconciliation?.status === 'reconciled') return false;
  // A ready head is the untouched remainder after an individually confirmed trip,
  // or a head a verification proved the ERP does not have.
  return outbox.retryState === 'ready' || canRelaunchSalida(movement);
}

export interface SalidaTripProgress {
  /** Trips the ERP already accepted. */
  completedTrips: number;
  totalTrips: number;
  /** The trip in flight or next to send (1-based, capped at totalTrips). */
  currentTrip: number;
  remainingTrips: number;
  /** Products in accepted trips. */
  confirmedItems: number;
  remainingItems: number;
  totalItems: number;
  state: 'ready' | 'in_flight' | 'review';
}

/**
 * El progreso multi-viaje tal como se puede afirmar desde el outbox: viajes
 * confirmados por claimedItemIds/completedTrips, restantes por la cola. Un
 * outbox legacy sin contadores deriva los viajes hechos de los items ya
 * reclamados (viajes disjuntos de hasta 8).
 */
export function salidaTripProgress(
  outbox: SalidaOutbox | null | undefined,
): SalidaTripProgress | null {
  if (!outbox || outbox.trips.length === 0) return null;
  const confirmedItems = validIds(outbox.claimedItemIds).length;
  const remainingItems = outbox.trips.reduce((sum, trip) => sum + salidaTripCount(trip), 0);
  const completedTrips =
    outbox.completedTrips ??
    (confirmedItems > 0 ? Math.ceil(confirmedItems / SALIDA_TRIP_MAX) : 0);
  const totalTrips = Math.max(outbox.totalTrips ?? 0, completedTrips + outbox.trips.length);
  return {
    completedTrips,
    totalTrips,
    currentTrip: Math.min(completedTrips + 1, totalTrips),
    remainingTrips: outbox.trips.length,
    confirmedItems,
    remainingItems,
    totalItems: confirmedItems + remainingItems,
    state:
      outbox.retryState === 'review'
        ? 'review'
        : outbox.currentTripPayloads !== undefined
          ? 'in_flight'
          : 'ready',
  };
}

export type SalidaVerifySettlement =
  | { action: 'none' }
  | { action: 'clear' }
  | { action: 'ready'; outbox: SalidaOutbox }
  | { action: 'review'; outbox: SalidaOutbox };

/**
 * Qué hace el outbox después de una verificación que sí leyó el ERP.
 *
 * - Conciliado entero: la cola se retira.
 * - El viaje de la cabeza está entero en el ERP: se descarta sin reenviarlo
 *   y queda el resto disjunto listo para continuar.
 * - Está a medias: revisión; reenviar la cabeza duplicaría lo aceptado.
 * - No está: recién ahí el reenvío de la cabeza es seguro (`ready`).
 */
export function settleSalidaOutboxAfterVerify(
  outbox: SalidaOutbox | null | undefined,
  movement: SalidaMovement,
): SalidaVerifySettlement {
  if (!outbox || outbox.movementId !== movement.id || outbox.trips.length === 0) {
    return { action: 'none' };
  }
  if (movement.reconciliation?.status === 'reconciled') return { action: 'clear' };
  const head = outbox.trips[0]!;
  const headIds = resolveSalidaTripItemIds(head, movement.items) ?? head.itemIds;
  const matched = new Set(movement.reconciliation?.matched_item_ids ?? []);
  const matchedHead = headIds.filter((id) => matched.has(id));
  const progress = salidaTripProgress(outbox);
  const base: SalidaOutbox = {
    movementId: outbox.movementId,
    date: outbox.date,
    trips: outbox.trips,
    startedAt: outbox.startedAt,
    ...(outbox.attemptId ? { attemptId: outbox.attemptId } : {}),
    ...(outbox.claimedItemIds?.length ? { claimedItemIds: outbox.claimedItemIds } : {}),
    ...(progress ? { totalTrips: progress.totalTrips, completedTrips: progress.completedTrips } : {}),
  };
  if (headIds.length > 0 && matchedHead.length === headIds.length) {
    const rest = outbox.trips.slice(1);
    if (rest.length === 0) return { action: 'clear' };
    return {
      action: 'ready',
      outbox: {
        ...base,
        trips: rest,
        retryState: 'ready',
        claimedItemIds: [...new Set([...(outbox.claimedItemIds ?? []), ...headIds])],
        completedTrips: (progress?.completedTrips ?? 0) + 1,
      },
    };
  }
  if (matchedHead.length > 0) {
    return { action: 'review', outbox: { ...base, retryState: 'review' } };
  }
  return { action: 'ready', outbox: { ...base, retryState: 'ready' } };
}

export function takeSalidaTrip(outbox: SalidaOutbox | null): {
  trip: SalidaTrip | null;
  rest: SalidaOutbox | null;
} {
  if (!outbox || outbox.trips.length === 0) return { trip: null, rest: null };
  const [trip, ...rest] = outbox.trips;
  return {
    trip: trip ?? null,
    rest: rest.length > 0 ? { ...outbox, trips: rest } : null,
  };
}

/**
 * The movement whose ERP answer the page is waiting for, kept in session storage.
 *
 * The bridge leaves the page: the shortcut opens, talks to the ERP and comes back through a deep link, and by
 * then React has no memory of the movement it just wrote. The dialog the operator sees on return needs that
 * movement -- its summary and its photos -- so it travels with the session and is dropped once shown.
 */
export interface SalidaLastMovement extends SalidaMovement {
  expectedPayloads?: number;
}

export function writeSalidaLastMovement(
  movement: SalidaMovement & { expectedPayloads?: number },
  storage: StorageLike | null = safeStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(SALIDA_LAST_MOVEMENT_KEY, JSON.stringify(movement));
  } catch {
    /* the dialog will fall back to what the history serves */
  }
}

export function readSalidaLastMovement(
  storage: StorageLike | null = safeStorage(),
): SalidaLastMovement | null {
  if (!storage) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(SALIDA_LAST_MOVEMENT_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SalidaLastMovement;
    if (typeof parsed?.id !== 'number' || !Array.isArray(parsed.items)) return null;
    return {
      ...parsed,
      photos: Array.isArray(parsed.photos) ? parsed.photos : [],
      total_units: typeof parsed.total_units === 'number' ? parsed.total_units : salidaTotalUnits(parsed.items),
      ...(typeof parsed.expectedPayloads === 'number' ? { expectedPayloads: parsed.expectedPayloads } : {}),
    };
  } catch {
    return null;
  }
}

export function clearSalidaLastMovement(storage: StorageLike | null = safeStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(SALIDA_LAST_MOVEMENT_KEY);
  } catch {
    /* nothing to forget */
  }
}

/**
 * Si un borrador se puede retirar.
 *
 * La regla es del servidor y la pantalla sólo evita ofrecer lo que va a rechazar: el dueño o el Administrador, y el
 * ERP sin confirmar. `sent` y `partial` son hechos de la empresa; un movimiento sin veredicto o `failed` es un
 * borrador local.
 */
export function salidaOffersDelete(
  movement: SalidaMovement,
  viewerUsername: string | null | undefined,
  isAdmin: boolean,
): boolean {
  const status = movement.erp?.status ?? null;
  if (status === 'sent' || status === 'partial') return false;
  // Fase 3: conciliado o parcial en el espejo también bloquea, aunque el
  // veredicto local diga otra cosa.
  const reconciliation = movement.reconciliation?.status ?? null;
  if (reconciliation === 'reconciled' || reconciliation === 'partial') return false;
  if (isAdmin) return true;
  const username = viewerUsername?.trim();
  if (!username) return false;
  return movement.username.localeCompare(username, undefined, { sensitivity: 'accent' }) === 0;
}
