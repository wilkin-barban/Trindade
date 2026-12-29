/**
 * How many launch groups travel in one ticket to the company ERP.
 *
 * Fase 2: the page declares groups of local launch ids and the server builds one certified
 * payload per group. Eight groups is the ceiling the factory certified and the backend schema
 * enforces (entrada = 1 group, entrada_lote = 2-8), so a longer queue walks in trips of eight.
 */
export const AERO_BATCH_MAX = 8;

export type AeroLaunchAction = 'entrada' | 'entrada_lote';

/** One trip: the action to arm and the launch groups it declares, in answer order. */
export interface AeroLaunchTrip {
  action: AeroLaunchAction;
  launchGroups: number[][];
  callbackPath: string;
}

export interface AeroLaunchGroupInput {
  launchIds?: readonly number[];
  productCode?: string;
  productName?: string;
  quantity?: number;
  operatorName?: string | null;
  /** Queue-level date when the item does not carry its own. */
  date?: string;
}

export interface AeroLaunchTripsArgs {
  /** Queue items (one group each after normalisation) or bare launch groups. */
  groups: readonly (AeroLaunchGroupInput | readonly number[])[];
  date?: string;
  singleCallbackPath: string;
  batchCallbackPath: string;
}

function validIds(ids: readonly number[] | undefined): number[] {
  if (!ids) return [];
  const seen = new Set<number>();
  for (const id of ids) {
    if (Number.isInteger(id) && id > 0) seen.add(id);
  }
  return [...seen];
}

/**
 * Groups launch ids the way the server will build payloads: same product, same date, same
 * owner (operator name as the page knows it) in one group. Items without launch ids -- a
 * legacy queue that only stored product/quantity -- are dropped here and never resent as a
 * stored payload; the row stays pending in Trindade and can be resent from the history.
 */
export function groupAeroLaunchIds(
  items: readonly (AeroLaunchGroupInput | readonly number[])[],
  date?: string,
): number[][] {
  const groups: number[][] = [];
  const byKey = new Map<string, number[]>();
  const seen = new Set<number>();
  for (const item of items) {
    const bare = Array.isArray(item);
    const ids = validIds(bare ? (item as readonly number[]) : (item as AeroLaunchGroupInput).launchIds).filter(
      (id) => !seen.has(id),
    );
    if (ids.length === 0) continue;
    ids.forEach((id) => seen.add(id));
    if (bare) {
      groups.push(ids);
      continue;
    }
    const input = item as AeroLaunchGroupInput;
    const key = [
      (input.productCode ?? '').trim().replace(/^0+/, '') || '0',
      input.date ?? date ?? '',
      (input.operatorName ?? '').trim().toUpperCase().replace(/\s+/g, ' '),
    ].join('|');
    const existing = byKey.get(key);
    if (existing) existing.push(...ids);
    else {
      const group = [...ids];
      byKey.set(key, group);
      groups.push(group);
    }
  }
  return groups;
}

/**
 * Splits a launch into trips of at most eight groups.
 *
 * One group travels as `entrada`, two or more as `entrada_lote`; a leftover single group
 * becomes a single trip again. Order is preserved because answers come back in sent order.
 */
export function buildAeroLaunchTrips(args: AeroLaunchTripsArgs): AeroLaunchTrip[] {
  const groups = groupAeroLaunchIds(args.groups, args.date);
  const trips: AeroLaunchTrip[] = [];
  for (let start = 0; start < groups.length; start += AERO_BATCH_MAX) {
    const chunk = groups.slice(start, start + AERO_BATCH_MAX);
    trips.push(
      chunk.length === 1
        ? { action: 'entrada', launchGroups: chunk, callbackPath: args.singleCallbackPath }
        : { action: 'entrada_lote', launchGroups: chunk, callbackPath: args.batchCallbackPath },
    );
  }
  return trips;
}
