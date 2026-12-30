import type Database from 'better-sqlite3';
import { aeroMovementsTableExists, listAeroMovements } from '../integration/aero.movements.service.js';
import { MASSAS, type StockProduct } from '../stock/stock.catalog.js';
import { normalizeOperatorName, resolveOperatorLink, resolveOperatorUserId } from './massas-operator.js';
import { reconcileMassasDay } from './massas-reconcile.js';
import {
  deleteDispatchUnitsFor,
  massasDispatchStateByLaunch,
  massasDispatchStatusesByLaunch,
} from '../integration/aero.dispatch-units.service.js';
import { getSaoPauloDateString } from '../../utils/date.js';
import {
  assertErpUnlocked,
  auditErpLockOverride,
  type ErpLockReason,
} from '../erp-lock/erp-lock.service.js';

export interface MassaProductTotal {
  code: string;
  name: string;
  unitsPerBox: number;
  totalBoxes: number;
  totalUnits: number;
  /** Units left in the box the total leaves open; zero when every box closed. */
  openBoxUnits: number;
}

export interface MassaIndividualLaunch {
  id: number;
  launch_date: string;
  product_code: string;
  product_name: string;
  boxes: number;
  units: number;
  user_id: number | null;
  username: string;
  display_name: string;
  /** The ERP seat this launch was imported from, or null when it was typed here. */
  ent_lan: number | null;
  /** Alguien dijo que este lanzamiento ya está cargado en la tablet (servidor desde la revisión 15). */
  created_at: string;
  updated_at: string;
  /** Estado durable del despacho ERP que bloquea reenviar; null si nada bloquea. */
  erp_dispatch_state: 'uncertain' | 'confirmed' | 'reconciled' | null;
}

export interface MassasLaunchDayView {
  date: string;
  products: MassaProductTotal[];
  launches: MassaIndividualLaunch[];
  totalBoxes: number;
  totalUnits: number;
}

interface RawLaunchRow {
  id: number;
  launch_date: string;
  product_code: string;
  boxes: number;
  user_id: number | null;
  username: string;
  display_name: string;
  ent_lan: number | null;
  created_at: string;
  updated_at: string;
}

const MASSA_BY_CODE = new Map<string, StockProduct>(MASSAS.map((product) => [product.code, product]));

export function findMassaProduct(code: string): StockProduct | undefined {
  return MASSA_BY_CODE.get(code);
}

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Returns the day view for the 10 massa products:
 * - Collective sum of boxes and units across all users.
 * - Individual launches made on that date with user metadata.
 */
/** El día de un lanzamiento, o `null` si ese id no existe. */
export function massaLaunchDate(db: Database.Database, launchId: number): string | null {
  if (!Number.isInteger(launchId) || launchId <= 0) return null;
  const date = db.prepare('SELECT launch_date FROM massa_launches WHERE id = ?').pluck().get(launchId);
  return typeof date === 'string' ? date : null;
}

/** Marca (o vuelve a marcar) un lanzamiento como cargado en la tablet. */
/** Retira el ack: la palabra se puede decir dos veces, también para desdecirse. */
export function massasLaunchDayView(db: Database.Database, date: string): MassasLaunchDayView {
  const rows = db
    .prepare(
      `SELECT 
        l.id,
        l.launch_date,
        l.product_code,
        l.boxes,
        l.user_id,
        COALESCE(u.username, l.user_name_snapshot) AS username,
        COALESCE(u.display_name, l.user_name_snapshot) AS display_name,
        l.ent_lan,
        l.created_at,
        l.updated_at
      FROM massa_launches l
      LEFT JOIN users u ON u.id = l.user_id
      WHERE l.launch_date = ?
      ORDER BY l.id ASC`,
    )
    .all(date) as RawLaunchRow[];

  const dispatchStates = massasDispatchStateByLaunch(db, date);
  const launches: MassaIndividualLaunch[] = rows.map((row) => {
    const product = findMassaProduct(row.product_code);
    const unitsPerBox = product?.unitsPerBox ?? 0;
    return {
      id: row.id,
      launch_date: row.launch_date,
      product_code: row.product_code,
      product_name: product?.name ?? row.product_code,
      boxes: row.boxes,
      units: row.boxes * unitsPerBox,
      user_id: row.user_id,
      username: row.username,
      display_name: row.display_name,
      ent_lan: row.ent_lan ?? null,
      created_at: row.created_at,
      updated_at: row.updated_at,
      erp_dispatch_state: dispatchStates.get(row.id) ?? null,
    };
  });

  const boxesByCode = new Map<string, number>();
  for (const launch of launches) {
    boxesByCode.set(launch.product_code, (boxesByCode.get(launch.product_code) ?? 0) + launch.boxes);
  }

  let totalBoxes = 0;
  let totalUnits = 0;

  const products: MassaProductTotal[] = MASSAS.map((massa) => {
    const productBoxes = boxesByCode.get(massa.code) ?? 0;
    const productUnits = productBoxes * massa.unitsPerBox;
    totalBoxes += productBoxes;
    totalUnits += productUnits;
    return {
      code: massa.code,
      name: massa.name,
      unitsPerBox: massa.unitsPerBox,
      totalBoxes: productBoxes,
      totalUnits: productUnits,
      // A launch stores whole boxes, so the launch-side view never has an open box to explain.
      openBoxUnits: 0,
    };
  });

  return {
    date,
    products,
    launches,
    totalBoxes,
    totalUnits,
  };
}

export interface CreateLaunchItem {
  product_code: string;
  boxes: number;
  /** The ERP seat this line came from, when the launch is an import. */
  ent_lan?: number | null;
  /**
   * The person the line belongs to, when the request names one per item.
   *
   * A batch typed on one tablet is often several people's work, and a single owner for the request credits
   * whoever pressed send with everybody's boxes. Falls back to the request's operator, and then to the asker.
   */
  operatorName?: string | null;
}

/**
 * Quién es el dueño de un lanzamiento local, o `null` si ese id no existe.
 *
 * Lo usa el puente: el cuerpo que viaja al ERP nombra sus lanzamientos en la observación («Trindade #12»), y
 * aceptar ese viaje sin mirar de quién son dejaría que un operario despachara la producción de otro. Una tabla
 * que la migración no creó responde `null`, igual que un id desconocido: sin prueba de propiedad no se afirma
 * propiedad, y el llamador decide qué hacer con la duda.
 */
export function massaLaunchOwnerId(db: Database.Database, launchId: number): number | null {
  if (!Number.isInteger(launchId) || launchId <= 0) return null;
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'massa_launches'")
    .pluck()
    .get();
  if (table === undefined) return null;
  const owner = db
    .prepare('SELECT user_id FROM massa_launches WHERE id = ?')
    .pluck()
    .get(launchId) as number | undefined;
  return owner ?? null;
}

export function createMassaLaunches(
  db: Database.Database,
  params: {
    date: string;
    userId: number;
    /** The operator the tablet wrote on the seat; the importer is only the fallback owner. */
    operatorName?: string | null;
    items: CreateLaunchItem[];
  },
): MassaIndividualLaunch[] {
  // S8: the history admits no new rows. Checked before the items are read, so a refused request learns the
  // reason the day is closed and not something about its boxes.
  assertDayStillOpen(params.date);

  if (params.items.length === 0) {
    throw new Error('No items to launch');
  }

  for (const item of params.items) {
    if (!findMassaProduct(item.product_code)) {
      throw new Error(`Unknown massa product code: ${item.product_code}`);
    }
    if (!Number.isInteger(item.boxes) || item.boxes <= 0) {
      throw new Error('Boxes must be a positive integer');
    }
  }

  // The seat decides the owner when it names somebody here. A name that resolves to nobody is refused
  // rather than lent to the importer: the boxes belong to the person the ERP wrote, and crediting whoever
  // pressed the button is how a day ends up with the wrong names. A launch with no operator name at all is
  // the asker's own work, so the asker keeps it.
  //
  // The name is looked up per item and not once per request: one batch from one tablet can be two people's
  // work, and a single owner for the whole body is exactly the defect this closes. The resolution is cached
  // because a day of forty boxes from the same four people should not hit the users table forty times.
  const ownersByName = new Map<string, number>();
  const ownerFor = (name: string | null | undefined): number => {
    const normalized = normalizeOperatorName(name);
    if (normalized === '') return params.userId;
    const cached = ownersByName.get(normalized);
    if (cached !== undefined) return cached;

    const link = resolveOperatorLink(db, name);
    if (link.status === 'missing') {
      const err = new Error(`Operator not linked to a Trindade account: ${name}`);
      (err as unknown as { code: string }).code = 'OPERATOR_NOT_LINKED';
      throw err;
    }
    if (link.status === 'inactive') {
      const err = new Error(`Operator is inactive in Trindade: ${name}`);
      (err as unknown as { code: string }).code = 'OPERATOR_INACTIVE';
      throw err;
    }
    ownersByName.set(normalized, link.userId);
    return link.userId;
  };

  // Resolved before the transaction opens, so a name nobody here has refuses the whole batch instead of
  // leaving its first rows stored and the rest missing.
  const ownerIds = params.items.map((item) => ownerFor(item.operatorName ?? params.operatorName));

  const now = nowIso();
  const insertStmt = db.prepare(
    `INSERT INTO massa_launches (launch_date, product_code, boxes, user_id, ent_lan, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const seatStmt = db.prepare('SELECT id FROM massa_launches WHERE ent_lan = ? LIMIT 1');
  const selectStmt = db.prepare(
    `SELECT 
      l.id,
      l.launch_date,
      l.product_code,
      l.boxes,
      l.user_id,
      COALESCE(u.username, l.user_name_snapshot) AS username,
      COALESCE(u.display_name, l.user_name_snapshot) AS display_name,
      l.ent_lan,
      l.created_at,
      l.updated_at
    FROM massa_launches l
    LEFT JOIN users u ON u.id = l.user_id
    WHERE l.id = ?`,
  );

  return db.transaction(() => {
    const created: MassaIndividualLaunch[] = [];
    for (const [index, item] of params.items.entries()) {
      const ownerId = ownerIds[index]!;
      const entLan = item.ent_lan ?? null;
      if (entLan !== null && seatStmt.get(entLan) !== undefined) {
        const err = new Error('This ERP seat was already imported');
        (err as unknown as { code: string }).code = 'ALREADY_IMPORTED';
        throw err;
      }
      const result = insertStmt.run(params.date, item.product_code, item.boxes, ownerId, entLan, now, now);
      const insertedRow = selectStmt.get(result.lastInsertRowid) as RawLaunchRow;
      const product = findMassaProduct(insertedRow.product_code);
      created.push({
        id: insertedRow.id,
        launch_date: insertedRow.launch_date,
        product_code: insertedRow.product_code,
        product_name: product?.name ?? insertedRow.product_code,
        boxes: insertedRow.boxes,
        units: insertedRow.boxes * (product?.unitsPerBox ?? 0),
        user_id: insertedRow.user_id,
        username: insertedRow.username,
        display_name: insertedRow.display_name,
        ent_lan: insertedRow.ent_lan ?? null,
        created_at: insertedRow.created_at,
        updated_at: insertedRow.updated_at,
        erp_dispatch_state: null,
      });
    }
    return created;
  }).immediate();
}


/**
 * Refuses to touch a launch the Delphi tablet already recorded.
 *
 * The rule is about consistency, not about who is asking: once the ERP has a seat describing these same
 * boxes, editing or deleting the launch here would leave the two databases counting different production
 * with nobody the wiser. An administrator is refused too, and if the seat itself is wrong it is corrected in
 * Aero32 — Trindade cannot be the origin of that correction.
 *
 * The whole day is compared, not the row alone, because reconciliation is a decision about pairs: the same
 * launch can be reconciled or not depending on which seats arrived.
 */
/**
 * A day the plant already closed.
 *
 * Yesterday is a record, not a draft: editing or deleting it after midnight turns the book into something
 * nobody recorded, and a role that can rewrite it can erase the plant's trail. This is asserted before every
 * other check -- before roles, before reconciliation -- because nobody, an administrator included, may
 * rewrite a past day. Today is still open while the plant is working.
 */
function assertDayStillOpen(launchDate: string): void {
  if (launchDate === getSaoPauloDateString()) return;
  const err = new Error('O histórico de massas é somente leitura: dias passados não podem ser alterados');
  (err as unknown as { code: string }).code = 'HISTORY_FROZEN';
  throw err;
}

/**
 * Causas por las que un lanzamiento ya tocó el ERP y no se edita ni se borra
 * sin override de Administrador (Fase 3, 8A):
 * - `claim-active`: un viaje de despacho está en curso (claim sin vencer);
 *   editar las cajas a mitad de viaje dejaría el asiento con otra cantidad.
 * - `erp-sent`: el lanzamiento nació de un asiento importado (`ent_lan`); es la
 *   copia local de un registro de la empresa, aunque el espejo ya no lo traiga.
 *   Causa ABSOLUTA desde la ampliación de Wilkin (21/12/2026): el asiento es
 *   el propio lanzamiento, así que no hay override que lo sortee.
 * - `reconciled`: el espejo del día ya trae el asiento que describe estas cajas.
 *   La conciliación se decide para el día, no para una fila: los asientos se
 *   consumen uno a uno y en orden. Preguntar por un lanzamiento aislado hacía
 *   que dos lanzamientos idénticos reclamaran el mismo asiento y los dos
 *   quedaran congelados, con la caja duplicada imposible de corregir.
 * - `erp-confirmed`: una unidad de despacho del lanzamiento quedó confirmada
 *   por el ERP (o conciliada, que además suma `reconciled`): el asiento ya
 *   está grabado en la empresa aunque el espejo aún no lo muestre.
 *
 * `reconciled`, `erp-confirmed` y `erp-sent` son causas ABSOLUTAS (regla de
 * Wilkin, 21/12/2026, con su ampliación): con el asiento presente en el ERP
 * no hay override que valga; `assertErpUnlocked` las rechaza también para el
 * Administrador. Solo `claim-active` y `erp-uncertain` conservan el override
 * auditado: en ninguno de los dos hay asiento probado.
 */
export function massaLaunchLockReasons(
  db: Database.Database,
  launch: { id: number; launch_date: string; ent_lan: number | null },
  now: Date = new Date(),
): ErpLockReason[] {
  const reasons: ErpLockReason[] = [];
  const claim = db
    .prepare('SELECT expires_at FROM massa_launch_dispatches WHERE launch_id = ?')
    .get(launch.id) as { expires_at: string } | undefined;
  if (claim && claim.expires_at > now.toISOString()) reasons.push('claim-active');
  if (launch.ent_lan !== null) reasons.push('erp-sent');
  // El estado de despacho se lee por unidad, sin colapsar: una fila incierta
  // conserva el override auditado (el ERP puede tener ya el asiento con la
  // cantidad original, y el Administrador asume la corrección), pero una
  // confirmada o conciliada ya ES un asiento en el ERP y su bloqueo es
  // absoluto.
  const dispatchStatuses = massasDispatchStatusesByLaunch(db, launch.launch_date).get(launch.id);
  if (dispatchStatuses?.has('uncertain')) reasons.push('erp-uncertain');
  if (dispatchStatuses?.has('confirmed')) reasons.push('erp-confirmed');
  if (dispatchStatuses?.has('reconciled')) reasons.push('reconciled');
  if (aeroMovementsTableExists(db)) {
    const seats = listAeroMovements(db, launch.launch_date);
    if (seats.length > 0) {
      const launches = massasLaunchDayView(db, launch.launch_date).launches;
      const { matchedLaunchIds } = reconcileMassasDay(launches, seats);
      if (matchedLaunchIds.includes(launch.id) && !reasons.includes('reconciled')) {
        reasons.push('reconciled');
      }
    }
  }
  return reasons;
}

export function updateMassaLaunch(
  db: Database.Database,
  params: {
    id: number;
    userId: number;
    boxes: number;
    userRole?: string;
    /** Override de Administrador ya validado por la ruta; solo sortea el bloqueo ERP. */
    override?: { reason: string } | null;
    ipAddress?: string;
  },
): MassaIndividualLaunch {
  if (!Number.isInteger(params.boxes) || params.boxes <= 0) {
    throw new Error('Boxes must be a positive integer');
  }

  const existing = db
    .prepare('SELECT id, user_id, product_code, launch_date, ent_lan, created_at FROM massa_launches WHERE id = ?')
    .get(params.id) as { id: number; user_id: number; product_code: string; launch_date: string; ent_lan: number | null; created_at: string } | undefined;

  if (!existing) {
    const err = new Error('Launch not found');
    (err as unknown as { code: string }).code = 'NOT_FOUND';
    throw err;
  }

  assertDayStillOpen(existing.launch_date);

  const isAdmin = params.userRole === 'Administrador';
  if (!isAdmin && existing.user_id !== params.userId) {
    const err = new Error('Forbidden: cannot edit launches belonging to another user');
    (err as unknown as { code: string }).code = 'FORBIDDEN';
    throw err;
  }

  const lockReasons = massaLaunchLockReasons(db, existing);
  const { bypassed } = assertErpUnlocked(lockReasons, params.override ?? null);

  const now = nowIso();
  db.transaction(() => {
    db.prepare('UPDATE massa_launches SET boxes = ?, updated_at = ? WHERE id = ?').run(params.boxes, now, params.id);
    if (bypassed && params.override) {
      auditErpLockOverride(db, {
        userId: params.userId,
        entityType: 'massa_launch',
        entityId: params.id,
        operation: 'update',
        reason: params.override.reason,
        lockReasons,
        ipAddress: params.ipAddress,
      });
    }
  }).immediate();

  const row = db
    .prepare(
      `SELECT 
        l.id,
        l.launch_date,
        l.product_code,
        l.boxes,
        l.user_id,
        COALESCE(u.username, l.user_name_snapshot) AS username,
        COALESCE(u.display_name, l.user_name_snapshot) AS display_name,
        l.ent_lan,
        l.created_at,
        l.updated_at
      FROM massa_launches l
      LEFT JOIN users u ON u.id = l.user_id
      WHERE l.id = ?`,
    )
    .get(params.id) as RawLaunchRow;

  const product = findMassaProduct(row.product_code);
  return {
    id: row.id,
    launch_date: row.launch_date,
    product_code: row.product_code,
    product_name: product?.name ?? row.product_code,
    boxes: row.boxes,
    units: row.boxes * (product?.unitsPerBox ?? 0),
    user_id: row.user_id,
    username: row.username,
    display_name: row.display_name,
    ent_lan: row.ent_lan ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    erp_dispatch_state: massasDispatchStateByLaunch(db, row.launch_date).get(row.id) ?? null,
  };
}

export function deleteMassaLaunch(
  db: Database.Database,
  params: {
    id: number;
    userId: number;
    userRole?: string;
    /** Override de Administrador ya validado por la ruta; solo sortea el bloqueo ERP. */
    override?: { reason: string } | null;
    ipAddress?: string;
  },
): void {
  const existing = db
    .prepare('SELECT id, user_id, launch_date, ent_lan FROM massa_launches WHERE id = ?')
    .get(params.id) as { id: number; user_id: number; launch_date: string; ent_lan: number | null } | undefined;

  if (!existing) {
    const err = new Error('Launch not found');
    (err as unknown as { code: string }).code = 'NOT_FOUND';
    throw err;
  }

  assertDayStillOpen(existing.launch_date);

  const isAdmin = params.userRole === 'Administrador';
  if (!isAdmin && existing.user_id !== params.userId) {
    const err = new Error('Forbidden: cannot delete launches belonging to another user');
    (err as unknown as { code: string }).code = 'FORBIDDEN';
    throw err;
  }

  const lockReasons = massaLaunchLockReasons(db, existing);
  const { bypassed } = assertErpUnlocked(lockReasons, params.override ?? null);

  db.transaction(() => {
    // El claim muere con el lanzamiento aunque la conexión no tenga FK activas:
    // un claim huérfano bloquearía un id reciclado que nunca viajó.
    db.prepare('DELETE FROM massa_launch_dispatches WHERE launch_id = ?').run(params.id);
    deleteDispatchUnitsFor(db, { launchId: params.id });
    db.prepare('DELETE FROM massa_launches WHERE id = ?').run(params.id);
    if (bypassed && params.override) {
      auditErpLockOverride(db, {
        userId: params.userId,
        entityType: 'massa_launch',
        entityId: params.id,
        operation: 'delete',
        reason: params.override.reason,
        lockReasons,
        ipAddress: params.ipAddress,
      });
    }
  }).immediate();
}

export interface MassaHistoryDay {
  date: string;
  productsCount: number;
  totalBoxes: number;
  totalUnits: number;
  operatorsCount: number;
}

/**
 * Los días con lanzamientos, del más nuevo al más viejo.
 *
 * `days` acota cuántos días **con datos** se devuelven, no una ventana de calendario: un día sin lanzamientos no
 * aparece ni ocupa lugar. Sin el parámetro se devuelve la historia completa, que es lo que ya consumían los clientes
 * anteriores.
 */
export function massasLaunchHistory(db: Database.Database, input: { days?: number } = {}): MassaHistoryDay[] {
  // La consulta agrega en SQL: antes se leía **una fila por lanzamiento de la historia entera** para construir la
  // tira de fechas, así que el costo crecía con la vida de la planta y no con los días que el operario mira.
  // `units` no se puede sumar en SQL porque `unitsPerBox` es del catálogo, no de la tabla; se resuelve acá sobre
  // filas que ya están agrupadas por día y producto.
  const limit = input.days !== undefined && input.days > 0 ? input.days : null;
  const byProduct = (
    limit === null
      ? db.prepare(
          `SELECT launch_date, product_code, SUM(boxes) AS boxes
             FROM massa_launches
            GROUP BY launch_date, product_code
            ORDER BY launch_date DESC`,
        )
      : db.prepare(
          `SELECT launch_date, product_code, SUM(boxes) AS boxes
             FROM massa_launches
            WHERE launch_date IN (
              SELECT DISTINCT launch_date FROM massa_launches ORDER BY launch_date DESC LIMIT ?
            )
            GROUP BY launch_date, product_code
            ORDER BY launch_date DESC`,
        )
  ).all(...(limit === null ? [] : [limit])) as Array<{
    launch_date: string;
    product_code: string;
    boxes: number;
  }>;

  // Los operarios se cuentan por día y no por producto: uno que lanzó dos productos es una persona, no dos.
  // La identidad es la cuenta cuando existe y el nombre en instantánea tras una exclusión definitiva:
  // COUNT(DISTINCT user_id) ignora los NULL y un día entero anonimizado contaba 0 operarios.
  const operatorsByDate = new Map<string, number>();
  for (const row of db
    .prepare(
      "SELECT launch_date, COUNT(DISTINCT COALESCE('id:' || user_id, 'snapshot:' || COALESCE(user_name_snapshot, ''))) AS operators FROM massa_launches GROUP BY launch_date",
    )
    .all() as Array<{ launch_date: string; operators: number }>) {
    operatorsByDate.set(row.launch_date, row.operators);
  }

  const byDate = new Map<string, { products: number; boxes: number; units: number }>();
  for (const row of byProduct) {
    const day = byDate.get(row.launch_date) ?? { products: 0, boxes: 0, units: 0 };
    const product = findMassaProduct(row.product_code);
    day.products += 1;
    day.boxes += row.boxes;
    day.units += row.boxes * (product?.unitsPerBox ?? 0);
    byDate.set(row.launch_date, day);
  }

  return [...byDate.entries()].map(([date, data]) => ({
    date,
    productsCount: data.products,
    totalBoxes: data.boxes,
    totalUnits: data.units,
    operatorsCount: operatorsByDate.get(date) ?? 0,
  }));
}

