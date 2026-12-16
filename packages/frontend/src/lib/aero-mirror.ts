import {
  aeroBridgeCallbackFor,
  aeroSettingsReady,
  buildAeroBridgeTriggerUrl,
  type AeroErpMovementItem,
  type AeroSettings,
} from './aero-integration';
import { requestAeroBridgeTicket, type AeroMovementSide, type AeroVaultClient } from './aero-vault';
import { api } from '../api/client';
import { repairErpText } from './aero-text';
import { clearAeroBridgePending, markAeroBridgePending } from './aero-watchdog';

/**
 * The mirror, end to end: what to ask the company for, and how to read what came back.
 *
 * The app keeps the primitives in `aero-integration.ts`; this module is the one feature built on them, so
 * the page only calls what is here and never assembles an envelope of its own.
 */

/** The bank of the day as the plant reads it, either straight from the ERP or from the stored snapshot. */
export interface AeroMovementSnapshot {
  date: string;
  movements: AeroErpMovementItem[];
  /** When Trindade last heard from the ERP, or `null` for a day nobody synced yet. */
  syncedAt: string | null;
}

/**
 * The sides one movimentos trip declares.
 *
 * The ordinary read asks for entries; the report asks for the whole day, which is two sides
 * in one intention -- the server builds the two certified movimentoitem bodies, because
 * Aero32 cannot read an open ENTSAI. The page never builds those bodies as authority.
 */
export function aeroMovementsSides(includeExits?: boolean): AeroMovementSide[] {
  return includeExits ? ['E', 'S'] : ['E'];
}

export interface AeroMovementsSyncOptions {
  date: string;
  includeExits?: boolean;
  /** Lados exactos; verificar una salida pide solo S. */
  sides?: readonly AeroMovementSide[];
  callbackPath: string;
  navigate?: (url: string) => void;
  client?: AeroVaultClient;
  onError?: (error: unknown) => void;
  /**
   * Called with the server attemptId after the ticket answer validated and before leaving
   * for Scriptable, so the caller can save its pending attempt/marker under the exact trip.
   */
  onAttempt?: (attemptId: string) => void;
}

/**
 * Asks the company for a day of movements, or says it cannot.
 *
 * The ticket answer is validated inside requestAeroBridgeTicket; an untrusted answer never
 * reaches navigate and the pending mark is only written for a trip that really leaves.
 */
export async function triggerAeroMovementsSync(
  settings: AeroSettings,
  options: AeroMovementsSyncOptions,
): Promise<boolean> {
  if (!aeroSettingsReady(settings)) {
    options.onError?.(new Error('aero_not_ready'));
    return false;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    options.onError?.(new Error('offline'));
    return false;
  }

  let ticket;
  try {
    ticket = await requestAeroBridgeTicket(
      {
        action: 'movimentos',
        date: options.date,
        sides: options.sides ? [...options.sides] : aeroMovementsSides(options.includeExits),
        callbackPath: aeroBridgeCallbackFor('movimentos', options.callbackPath),
      },
      options.client,
    );
  } catch (error) {
    options.onError?.(error);
    return false;
  }

  options.onAttempt?.(ticket.attemptId);
  const url = buildAeroBridgeTriggerUrl({ ticket: ticket.ticket, ticketUrl: ticket.ticketUrl });
  markAeroBridgePending({ action: 'movimentos', date: options.date, attemptId: ticket.attemptId });
  try {
    if (options.navigate) options.navigate(url);
    else window.location.href = url;
  } catch (error) {
    clearAeroBridgePending();
    options.onError?.(error);
    return false;
  }
  return true;
}

/** Counts the server ingested for one ticket attempt, with provenance. */
export interface AeroMovementsFromTicketResult {
  saved: number;
  skipped: number;
  massas: number;
  insumos: number;
  snapshotId: number;
  sourceKind: string;
  attemptId: string;
  date: string;
  sides: AeroMovementSide[];
}

/**
 * Confirms mirror ingestion from the stored ticket result.
 *
 * The server may already have ingested the valid read when the result was stored; this call
 * is idempotent and returns the same snapshot counts. No transformed snapshot is ever posted:
 * provenance is the attemptId and the raw ERP answer the server already holds.
 */
export async function confirmAeroMovementsFromTicket(
  attemptId: string,
  client: Pick<AeroVaultClient, 'post'> = api,
): Promise<AeroMovementsFromTicketResult> {
  const raw = await client.post<Partial<AeroMovementsFromTicketResult>>(
    '/integration/aero/movements/from-ticket',
    { attemptId },
  );
  const count = (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
  if (!raw || raw.attemptId !== attemptId || typeof raw.snapshotId !== 'number') {
    throw new Error('AERO_MOVEMENTS_RAW_INVALID');
  }
  return {
    saved: count(raw.saved),
    skipped: count(raw.skipped),
    massas: count(raw.massas),
    insumos: count(raw.insumos),
    snapshotId: raw.snapshotId,
    sourceKind: typeof raw.sourceKind === 'string' ? raw.sourceKind : 'bridge_ticket',
    attemptId,
    date: typeof raw.date === 'string' ? raw.date : '',
    sides: Array.isArray(raw.sides) ? raw.sides.filter((side) => side === 'E' || side === 'S') : [],
  };
}

function snapshotText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function snapshotDate(value: unknown): string | null {
  const text = snapshotText(value);
  return text && /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

/** One stored row, read strictly: the mirror never invents a seat the backend did not store. */
function readStoredSeat(raw: unknown): { item: AeroErpMovementItem; syncedAt: string | null } | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;

  const entLan = record.ent_lan;
  const quantity = record.quantity;
  const productCode = snapshotText(record.product_code);
  const rawDesc = snapshotText(record.product_desc);
  const productDesc = rawDesc ? repairErpText(rawDesc) : null;
  const entryDate = snapshotDate(record.entry_date);
  const rawOperator = snapshotText(record.operator_name);
  const operatorName = rawOperator ? repairErpText(rawOperator) : null;
  const movementType = record.movement_type;

  if (typeof entLan !== 'number' || !Number.isInteger(entLan) || entLan <= 0) return null;
  if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity < 0) return null;
  if (!productCode || !productDesc || !entryDate || !operatorName) return null;
  if (movementType !== 'E' && movementType !== 'S') return null;

  // A snapshot written before the field existed reads as absent, not as `missing`: the shape the rest of the
  // app already knows stays the same, and the screens fall back to the owner they can see.
  const ownerStatus =
    record.owner_status === 'active' || record.owner_status === 'inactive' || record.owner_status === 'missing'
      ? record.owner_status
      : undefined;

  return {
    item: {
      entLan,
      productCode,
      productDesc,
      quantity,
      entryDate,
      operatorName: operatorName.toUpperCase(),
      movementType,
      // Stored rows carry it; a snapshot written before the field existed answers null, which reads as
      // "unknown owner" and keeps the import button away from a worker until the backend is asked.
      ownerUserId:
        typeof record.owner_user_id === 'number' && Number.isInteger(record.owner_user_id)
          ? record.owner_user_id
          : null,
      ...(ownerStatus === undefined ? {} : { ownerStatus }),
    },
    syncedAt: snapshotText(record.synced_at),
  };
}

/**
 * Reads the snapshot the backend serves for one day.
 *
 * A body that is not the snapshot this module asked for is refused (`null`), because "no answer" and "an
 * empty day" are different things for the plant: the first one is a bug to show, the second one is a day
 * nobody launched yet. A single unreadable row is dropped instead of hiding the rest.
 */
export function readAeroMovementsSnapshot(body: unknown): AeroMovementSnapshot | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;

  const date = snapshotDate(record.date);
  if (!date || !Array.isArray(record.movements)) return null;

  const movements: AeroErpMovementItem[] = [];
  let syncedAt: string | null = null;
  for (const raw of record.movements) {
    const seat = readStoredSeat(raw);
    if (!seat) continue;
    movements.push(seat.item);
    if (seat.syncedAt && (!syncedAt || seat.syncedAt > syncedAt)) {
      syncedAt = seat.syncedAt;
    }
  }

  return { date, movements, syncedAt };
}

/**
 * The hour the header shows under the sync button.
 *
 * The snapshot carries the moment the phone stored it, not the moment Delphi answered, so this line says when
 * this day was read and never pretends the ERP agreed. A factory reads its own clock: the timestamp is
 * converted to the plant's zone, and a phone that never synced gets a dash instead of a made-up time.
 */
export function lastSyncLabel(syncedAt: string | null, timeZone?: string): string {
  if (!syncedAt) return '—';
  const date = new Date(syncedAt);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone,
  }).format(date);
}

/** The catalog entry a launch is recorded against, as the page already holds it. */
export interface AeroImportProduct {
  code: string;
  name: string;
  unitsPerBox: number;
}

/** What an import would send, before the page posts it. */
export interface AeroImportPlan {
  /** The plant's own code, which is the one a local launch records. */
  productCode: string;
  boxes: number;
}

/** Both sides write the same code with different padding. */
function importCodeKey(code: string): string {
  return String(code).trim().replace(/^0+/, '') || '0';
}

/**
 * The seats this tab is about.
 *
 * The bridge asks the ERP for the whole day, and the day carries more than what the plant produced: a box of
 * packaging, bags of flour and straws arrive through the same endpoint. Those are supplies, they belong to
 * Recebimento, and a screen that shows them without an import button is a screen telling the operator about a
 * problem it cannot solve.
 *
 * The catalogue is the filter, not the direction: a mass that left the plant is still a mass, and this tab
 * shows what the company recorded so the launch can be found here.
 */
export function aeroMirrorSeats(
  movements: readonly AeroErpMovementItem[],
  products: readonly AeroImportProduct[],
): AeroErpMovementItem[] {
  const codes = new Set(products.map((product) => importCodeKey(product.code)));
  if (codes.size === 0) return [];
  return movements.filter((movement) => codes.has(importCodeKey(movement.productCode)));
}

/**
 * Decides whether an ERP seat can become a Trindade launch, and in what boxes.
 *
 * The mirror is read-only, so "import" always means a new local launch, never an edit of the company's
 * record. Three things must hold: the seat is an entry (a stock exit is not production), the plant has the
 * product, and the units fit whole boxes -- a launch here is counted in boxes, and inventing a fraction
 * would record something the factory never counted.
 */
/**
 * The body the import sends: the boxes, plus the identity of the seat they came from.
 *
 * The seat and its operator are what make the imported launch pair with the company's record; a launch
 * without them belongs to whoever pressed the button and can only be matched by name, which is a guess
 * between two people.
 */
export function aeroImportPayload(
  movement: Pick<AeroErpMovementItem, 'entLan' | 'operatorName'>,
  plan: AeroImportPlan,
  date: string,
): {
  date: string;
  ent_lan: number;
  items: { product_code: string }[];
} {
  // Fase 2: identity only. Product is named so a seat of another product cannot be imported
  // by mistake; boxes and operator are derived by the server from the exact mirrored seat,
  // and sending them could only contradict it (MASSAS_SEAT_MISMATCH).
  void movement.operatorName;
  return {
    date,
    ent_lan: movement.entLan,
    items: [{ product_code: plan.productCode }],
  };
}

export function aeroImportPlan(
  movement: AeroErpMovementItem,
  products: readonly AeroImportProduct[],
): AeroImportPlan | null {
  if (movement.movementType !== 'E') return null;

  const key = importCodeKey(movement.productCode);
  const product = products.find((candidate) => importCodeKey(candidate.code) === key);
  if (!product || !Number.isInteger(product.unitsPerBox) || product.unitsPerBox <= 0) return null;

  if (!Number.isInteger(movement.quantity) || movement.quantity <= 0) return null;
  if (movement.quantity % product.unitsPerBox !== 0) return null;

  return { productCode: product.code, boxes: movement.quantity / product.unitsPerBox };
}
