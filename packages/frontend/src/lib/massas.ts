import type { MassasUnifiedRow } from './massas-unified';
import { abbreviateProduct } from './whatsapp-abbreviations.js';

export interface MassaProductTotal {
  code: string;
  name: string;
  unitsPerBox: number;
  totalBoxes: number;
  totalUnits: number;
  /**
   * Units left in the box the total leaves open; zero when every box closed.
   *
   * Optional because an older backend never sends it: a missing note is the same as a closed box.
   */
  openBoxUnits?: number;
}

/**
 * How many boxes the units occupy: the division rounded up, never left with decimals.
 *
 * The company counts units and the plant packs boxes. 182 units of a 15-unit box are twelve closed boxes and
 * one open with two units, so the day occupies 13 -- `12.13` or `12` are numbers no box ever had.
 */
export function boxesForUnits(units: number, unitsPerBox: number): number {
  if (!Number.isFinite(units) || units <= 0) return 0;
  if (!Number.isFinite(unitsPerBox) || unitsPerBox <= 0) return 0;
  return Math.ceil(units / unitsPerBox);
}

/** The units left in the open box, or zero when the last box is full. */
export function openBoxUnits(units: number, unitsPerBox: number): number {
  if (!Number.isFinite(units) || units <= 0) return 0;
  if (!Number.isFinite(unitsPerBox) || unitsPerBox <= 0) return 0;
  const remainder = units % unitsPerBox;
  return remainder > 0 ? Number(remainder.toFixed(3)) : 0;
}

export interface MassaIndividualLaunch {
  id: number;
  launch_date: string;
  product_code: string;
  product_name: string;
  boxes: number;
  units: number;
  user_id: number;
  username: string;
  display_name: string;
  /** The ERP seat this launch was imported from; null when it was typed here. */
  ent_lan?: number | null;
  /**
   * Estado durable del último viaje ERP según el servidor: `uncertain` pudo
   * grabar y bloquea el reenvío hasta verificar; `confirmed`/`reconciled` ya
   * están en el ERP. `null`/ausente = sin bloqueo (backend viejo incluido).
   */
  erp_dispatch_state?: 'uncertain' | 'confirmed' | 'reconciled' | null;
  /**
   * Alguien dijo que este lanzamiento ya está cargado en la tablet.
   *
   * Vive en el servidor desde la revisión 15: los dos clientes leen la misma palabra en vez de guardar cada uno la
   * suya. Opcional porque un cliente viejo puede no recibirlo.
   */
  created_at: string;
  updated_at: string;
}

/**
 * One day the plant launched, as `/massas-launch/history` reports it.
 *
 * The totals are the reason the day is recognisable without opening it: boxes, units, products and how
 * many operators launched. The history screen reads them to label its chips; nothing else on the web
 * needs this shape, which is why it lives beside the day view instead of in the component that used to
 * draw the list.
 */
export interface MassasHistoryDay {
  date: string;
  productsCount: number;
  totalBoxes: number;
  totalUnits: number;
  operatorsCount: number;
}

export interface MassasLaunchDayView {
  date: string;
  products: MassaProductTotal[];
  launches: MassaIndividualLaunch[];
  totalBoxes: number;
  totalUnits: number;
}

export function brazilianDate(date: string): string {
  const [year, month, day] = date.split('-');
  return year && month && day ? `${day}/${month}/${year}` : date;
}

/**
 * Formats WhatsApp message for massas launches: the collective summary of the day
 * plus a per-worker breakdown, with the redundant "MASSA" prefix removed from names.
 *
 * With unified rows the message covers the whole day: the launches recorded here and the seats the plant
 * recorded on its tablet, already deduplicated by `massasUnifiedRows`. A worker who only exists in the ERP
 * is part of the day and travels in the message marked "Só ERP"; without rows it falls back to the local
 * launches, which is what the screen had before the mirror existed.
 */
export function massasMessage(view: MassasLaunchDayView, rows?: readonly MassasUnifiedRow[]): string {
  const lines: string[] = [`🍝 *Lançamento de Massas — ${brazilianDate(view.date)}*`, ''];

  if (rows && rows.length > 0) {
    const message = unifiedMessageLines(view, rows);
    if (message) return [lines[0], '', ...message].join('\n');
  }

  const launchedProducts = view.products.filter((p) => p.totalUnits > 0);

  if (launchedProducts.length === 0) {
    lines.push('Nenhum lançamento registrado até agora.');
    return lines.join('\n');
  }

  lines.push('*Resumo Coletivo:*');
  for (const product of launchedProducts) {
    lines.push(
      `📦 ${abbreviateProduct(stripMassasPrefix(product.name), product.code)}: ${product.totalUnits} un (${product.totalBoxes} cx)`
    );
  }

  const workers = buildWorkerTotals(view);
  if (workers.length > 0) {
    lines.push('');
    lines.push('*Por Trabalhador:*');
    workers.forEach((worker, index) => {
      if (index > 0) lines.push('');
      lines.push(`👤 ${worker.name}:`);
      for (const product of worker.products) {
        lines.push(
          `- ${abbreviateProduct(stripMassasPrefix(product.name), product.code)}: ${product.totalUnits} un (${product.totalBoxes} cx)`
        );
      }
    });
  }

  return lines.join('\n');
}

/**
 * Removes the leading "MASSA" (or "MASSA DE") prefix from a product name,
 * so the message reads "CASEIRA" instead of "MASSA CASEIRA".
 */
/**
 * The body of the message when the unified rows are available: the whole day, insumos excluded by the
 * day's own catalogue and each worker's boxes rounded per product exactly like the table does.
 *
 * Returns `null` when the rows carry nothing to say, so the caller keeps its "nothing yet" answer.
 */
function unifiedMessageLines(
  view: MassasLaunchDayView,
  rows: readonly MassasUnifiedRow[]
): string[] | null {
  // The catalogue is the ten massas: a supply the mirror returned is not part of this message, and the
  // description never gets a vote.
  const catalog = new Set(view.products.map((product) => product.code));
  const massas = rows.filter((row) => row.productCode && (catalog.size === 0 || catalog.has(row.productCode)));
  if (massas.length === 0) return null;

  const products = new Map<string, { name: string; units: number; unitsPerBox: number }>();
  const workers = new Map<
    string,
    { name: string; erpOnly: boolean; units: Map<string, { name: string; units: number; unitsPerBox: number }> }
  >();

  for (const row of massas) {
    const product = products.get(row.productCode) ?? { name: row.productName, units: 0, unitsPerBox: row.unitsPerBox };
    product.units += row.units;
    if (product.unitsPerBox <= 0 && row.unitsPerBox > 0) product.unitsPerBox = row.unitsPerBox;
    products.set(row.productCode, product);

    const worker = workers.get(row.operatorKey) ?? {
      name: row.operatorName,
      erpOnly: true,
      units: new Map<string, { name: string; units: number; unitsPerBox: number }>(),
    };
    if (row.state !== 'erpOnly') worker.erpOnly = false;
    const line = worker.units.get(row.productCode) ?? {
      name: row.productName,
      units: 0,
      unitsPerBox: row.unitsPerBox,
    };
    line.units += row.units;
    worker.units.set(row.productCode, line);
    workers.set(row.operatorKey, worker);
  }

  const catalogOrder = view.products.map((product) => product.code);
  const byCatalog = (a: string, b: string) => {
    const left = catalogOrder.indexOf(a);
    const right = catalogOrder.indexOf(b);
    return (left < 0 ? Number.MAX_SAFE_INTEGER : left) - (right < 0 ? Number.MAX_SAFE_INTEGER : right);
  };

  const lines: string[] = ['*Resumo Coletivo:*'];
  for (const code of Array.from(products.keys()).sort(byCatalog)) {
    const product = products.get(code)!;
    lines.push(
      `📦 ${abbreviateProduct(stripMassasPrefix(product.name), code)}: ${product.units} un (${boxesForUnits(product.units, product.unitsPerBox)} cx)`
    );
  }

  const people = Array.from(workers.values()).sort((a, b) => compareWorkerNames(a.name, b.name));
  if (people.length > 0) {
    lines.push('');
    lines.push('*Por Trabalhador:*');
    people.forEach((worker, index) => {
      if (index > 0) lines.push('');
      // The mark says the worker has no account here: the plant recorded him and Trindade only mirrors it.
      lines.push(`👤 ${worker.name}${worker.erpOnly ? ' (só ERP)' : ''}:`);
      for (const code of Array.from(worker.units.keys()).sort(byCatalog)) {
        const line = worker.units.get(code)!;
        lines.push(
          `- ${abbreviateProduct(stripMassasPrefix(line.name), code)}: ${line.units} un (${boxesForUnits(line.units, line.unitsPerBox)} cx)`
        );
      }
    });
  }

  return lines;
}

export function stripMassasPrefix(name: string): string {
  return name
    .trim()
    .replace(/^MASSA\s+(?:DE\s+)?/i, '')
    .trim();
}

/**
 * Locale-independent name comparison, matching Kotlin's `compareBy { it.lowercase() }` so the web and
 * Android builds order workers the same way even when a name starts with an accented letter.
 */
export function compareWorkerNames(a: string, b: string): number {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

export interface MassaWorkerProductLine {
  code: string;
  name: string;
  totalBoxes: number;
  totalUnits: number;
}

export interface MassaWorkerTotals {
  userId: number;
  name: string;
  products: MassaWorkerProductLine[];
}

function sortByCatalogOrder<T extends { code: string; name: string }>(
  items: T[],
  catalog: { code: string }[]
): T[] {
  const order = new Map(catalog.map((p, index) => [p.code, index]));
  return [...items].sort((a, b) => {
    const left = order.get(a.code) ?? Number.MAX_SAFE_INTEGER;
    const right = order.get(b.code) ?? Number.MAX_SAFE_INTEGER;
    return left === right ? compareWorkerNames(a.name, b.name) : left - right;
  });
}

/**
 * Consolidates launches per product, using the catalog only as the source of
 * names, units per box and display order. This is what makes the collective
 * summary follow the worker filter instead of the server-wide aggregate.
 */
export function groupProductsFromLaunches(
  launches: MassaIndividualLaunch[],
  catalog: MassaProductTotal[]
): MassaProductTotal[] {
  const byCode = new Map<string, MassaProductTotal>();

  for (const launch of launches) {
    const meta = catalog.find((p) => p.code === launch.product_code);
    const entry = byCode.get(launch.product_code) ?? {
      code: launch.product_code,
      name: meta?.name ?? launch.product_name,
      unitsPerBox:
        meta?.unitsPerBox ?? (launch.boxes > 0 ? Math.round(launch.units / launch.boxes) : 0),
      totalBoxes: 0,
      totalUnits: 0,
      openBoxUnits: 0,
    };
    // The units are the measurement; the boxes are derived once the product's total is known, so two partial
    // lines are one open box and not two.
    entry.totalUnits += launch.units;
    entry.totalBoxes = boxesForUnits(entry.totalUnits, entry.unitsPerBox);
    entry.openBoxUnits = openBoxUnits(entry.totalUnits, entry.unitsPerBox);
    byCode.set(launch.product_code, entry);
  }

  return sortByCatalogOrder(
    Array.from(byCode.values()).filter((p) => p.totalUnits > 0),
    catalog
  );
}

/**
 * Lists the distinct workers who launched a given product, sorted by name.
 */
export function productWorkerNames(
  launches: MassaIndividualLaunch[],
  productCode: string
): string[] {
  const names = new Set<string>();
  for (const launch of launches) {
    if (launch.product_code !== productCode) continue;
    const name = (launch.display_name || launch.username || '').trim();
    if (name) names.add(name);
  }
  return Array.from(names).sort(compareWorkerNames);
}

/**
 * Builds the per-worker breakdown of the day, with products in catalog order.
 */
export function buildWorkerTotals(view: MassasLaunchDayView): MassaWorkerTotals[] {
  const byUser = new Map<number, { name: string; products: Map<string, MassaWorkerProductLine> }>();

  for (const launch of view.launches || []) {
    const name = (launch.display_name || launch.username || `Operador ${launch.user_id}`).trim();
    const entry = byUser.get(launch.user_id) ?? { name, products: new Map() };
    if (name) entry.name = name;

    const line = entry.products.get(launch.product_code) ?? {
      code: launch.product_code,
      name: launch.product_name,
      totalBoxes: 0,
      totalUnits: 0,
    };
    line.totalBoxes += launch.boxes;
    line.totalUnits += launch.units;
    entry.products.set(launch.product_code, line);
    byUser.set(launch.user_id, entry);
  }

  return Array.from(byUser.entries())
    .map(([userId, entry]) => ({
      userId,
      name: entry.name,
      products: sortByCatalogOrder(
        Array.from(entry.products.values()).filter((p) => p.totalUnits > 0),
        view.products
      ),
    }))
    .filter((worker) => worker.products.length > 0)
    .sort((a, b) => compareWorkerNames(a.name, b.name));
}

/**
 * Passive polling interval in milliseconds for live-reload across floor devices.
 */
export const POLL_INTERVAL_MS = 15000;

export interface MassasPollingGuards {
  visibilityState: DocumentVisibilityState | string;
  isEditing: boolean;
  isSubmitting: boolean;
  isToday?: boolean;
}

/**
 * Guard predicate determining if silent background polling should run.
 * Suspends when document is hidden (background tab/screen off), when
 * the operator is actively editing or submitting, or on past dates.
 */
export function shouldPollMassas({
  visibilityState,
  isEditing,
  isSubmitting,
  isToday = true,
}: MassasPollingGuards): boolean {
  if (isToday === false) return false;
  if (visibilityState !== 'visible') return false;
  if (isEditing) return false;
  if (isSubmitting) return false;
  return true;
}

export interface MassaOperator {
  id: number;
  name: string;
}

/**
 * Extracts the unique operators who registered launches on a date, sorted by name.
 */
export function extractOperators(launches: MassaIndividualLaunch[]): MassaOperator[] {
  const map = new Map<number, string>();
  for (const launch of launches) {
    if (!map.has(launch.user_id)) {
      const name = (launch.display_name || launch.username || `Operador ${launch.user_id}`).trim();
      map.set(launch.user_id, name);
    }
  }
  return Array.from(map.entries())
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => compareWorkerNames(a.name, b.name));
}

/**
 * Filters individual launches by operator ID, or returns all launches when operatorId is 'all'.
 */
export function filterLaunchesByOperator(
  launches: MassaIndividualLaunch[],
  operatorId: number | 'all'
): MassaIndividualLaunch[] {
  if (operatorId === 'all') return launches;
  return launches.filter((l) => l.user_id === operatorId);
}

/**
 * Calculates total boxes and units for a selected operator, or null when 'all' is selected.
 */
export function calculateOperatorSubtotal(
  launches: MassaIndividualLaunch[],
  operatorId: number | 'all'
): { boxes: number; units: number } | null {
  if (operatorId === 'all') return null;
  const filtered = filterLaunchesByOperator(launches, operatorId);
  return {
    boxes: filtered.reduce((acc, l) => acc + l.boxes, 0),
    units: filtered.reduce((acc, l) => acc + l.units, 0),
  };
}


