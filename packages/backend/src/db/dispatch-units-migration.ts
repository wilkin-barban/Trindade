import type Database from 'better-sqlite3';
import { stampSchemaVersion } from './schema-version.js';
import { MASSAS } from '../modules/stock/stock.catalog.js';
import { codeKey, operatorKey } from '../modules/massas/massas-reconcile.js';
import {
  dispatchOutcomesFromTicketResult,
  type AeroDispatchUnitStatus,
} from '../modules/integration/aero.dispatch-units.service.js';

/**
 * Revision 22 → 23: unidades de despacho ERP durables (anti-duplicado).
 *
 * Caso real: Masas #546 (ROLO 2KG, 27 cajas) viajó por Scriptable, el ticket
 * se canjeó, el resultado nunca se guardó por timeout y el ERP sí grabó el
 * asiento ENT_LAN 36869; el reintento inmediato creó el duplicado 36871.
 * Derivar la incertidumbre de tickets/claims no alcanza: el claim vence a
 * los 10 minutos, el ticket canjeado sin resultado se purga a los 15 y
 * Android ni siquiera tiene ticket. La tabla nueva guarda una fila por
 * cuerpo ERP con su identidad exacta y su desenlace, y bloquea el reenvío
 * hasta que una lectura posterior concilie o verifique la ausencia.
 *
 * Backfill, sin tocar producción más que esta tabla nueva:
 * - Tickets de escritura canjeados: sin resultado => `uncertain`; con
 *   resultado => desenlace por cuerpo (confirmado/fallido cierto/incierto).
 *   Tickets nunca canjeados no escribieron nada y no se backfillean.
 * - Claims cuyo attempt ya no tiene ticket (purgado o Android): `uncertain`,
 *   agrupando Masas por producto/fecha/dueño como viaja el payload. Un claim
 *   liberado por rechazo cierto ya no existe, así que lo que queda es un
 *   viaje enviado, parcial o incierto.
 * - Si el espejo ya trae el asiento coincidente de una lectura posterior al
 *   intento, la unidad nace `reconciled`; si no, queda bloqueada hasta que
 *   el operario pulse Verificar y una lectura completa la resuelva.
 */

export const DISPATCH_UNITS_DDL = `CREATE TABLE IF NOT EXISTS aero_dispatch_units (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id           TEXT    NOT NULL,
  unit_index           INTEGER NOT NULL,
  kind                 TEXT    NOT NULL CHECK(kind IN ('massas','salida')),
  source               TEXT    NOT NULL CHECK(source IN ('bridge_ticket','android_claim','backfill')),
  user_id              INTEGER NOT NULL REFERENCES users(id),
  movement_date        TEXT    NOT NULL,
  side                 TEXT    NOT NULL CHECK(side IN ('E','S')),
  launch_ids           TEXT    NOT NULL DEFAULT '[]',
  movement_id          INTEGER REFERENCES salida_movements(id) ON DELETE CASCADE,
  item_ids             TEXT    NOT NULL DEFAULT '[]',
  product_code         TEXT    NOT NULL,
  quantity             REAL    NOT NULL,
  operator_names       TEXT    NOT NULL DEFAULT '[]',
  status               TEXT    NOT NULL CHECK(status IN ('armed','uncertain','confirmed','failed','reconciled','verified_absent')),
  armed_at             TEXT    NOT NULL,
  uncertain_since      TEXT,
  resolved_at          TEXT,
  resolved_snapshot_id INTEGER REFERENCES aero_movement_snapshots(id) ON DELETE SET NULL,
  resolved_ent_lan     INTEGER,
  read_attempt_id      TEXT,
  created_at           TEXT    NOT NULL,
  updated_at           TEXT    NOT NULL,
  UNIQUE(attempt_id, unit_index)
)`;

function tableExists(db: Database.Database, table: string): boolean {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
    undefined
  );
}

function parseJsonArray(raw: string | null): unknown[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseIdGroups(raw: string | null): number[][] {
  return parseJsonArray(raw)
    .map((group) =>
      Array.isArray(group)
        ? group.filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0)
        : [],
    )
    .filter((group) => group.length > 0);
}

function parseIds(raw: string | null): number[] {
  return parseJsonArray(raw).filter(
    (id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0,
  );
}

interface BackfillUnit {
  attemptId: string;
  unitIndex: number;
  kind: 'massas' | 'salida';
  userId: number;
  movementDate: string;
  side: 'E' | 'S';
  launchIds: number[];
  movementId: number | null;
  itemIds: number[];
  productCode: string;
  quantity: number;
  operatorNames: string[];
  status: AeroDispatchUnitStatus;
  armedAt: string;
  uncertainSince: string | null;
}

function operatorNamesFor(db: Database.Database, userId: number): string[] {
  const user = db
    .prepare('SELECT username, display_name FROM users WHERE id = ?')
    .get(userId) as { username: string; display_name: string } | undefined;
  if (!user) return [];
  return [user.username, user.display_name].filter((name) => name && name.trim() !== '');
}

function payloadIdentity(body: string | null): {
  productCode: string;
  quantity: number;
  operatorName: string | null;
} | null {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    const productCode = typeof parsed.PRO_COD === 'string' ? parsed.PRO_COD : null;
    const quantity =
      typeof parsed.PRO_QTD === 'number' ? parsed.PRO_QTD / 100 : Number(parsed.PRO_QTD) / 100;
    const operator =
      typeof parsed.ENT_USU === 'string'
        ? parsed.ENT_USU
        : typeof parsed.PED_USU === 'string'
          ? parsed.PED_USU
          : null;
    if (!productCode || !Number.isFinite(quantity) || quantity <= 0) return null;
    return { productCode, quantity, operatorName: operator };
  } catch {
    return null;
  }
}

function backfillFromTickets(db: Database.Database, units: BackfillUnit[]): Set<string> {
  const ticketAttempts = new Set<string>();
  if (!tableExists(db, 'aero_bridge_tickets')) return ticketAttempts;
  const tickets = db
    .prepare(
      `SELECT attempt_id, user_id, action, body, bodies, used_at, created_at, result,
              movement_date, launch_groups, movement_id, item_ids
         FROM aero_bridge_tickets
        WHERE attempt_id IS NOT NULL`,
    )
    .all() as Array<{
    attempt_id: string;
    user_id: number;
    action: string;
    body: string;
    bodies: string | null;
    used_at: string | null;
    created_at: string;
    result: string | null;
    movement_date: string | null;
    launch_groups: string | null;
    movement_id: number | null;
    item_ids: string | null;
  }>;

  for (const ticket of tickets) {
    ticketAttempts.add(ticket.attempt_id);
    if (ticket.action !== 'entrada' && ticket.action !== 'entrada_lote' && ticket.action !== 'saida') {
      continue;
    }
    // Nunca canjeado: el sobre nunca salió y nada pudo grabarse.
    if (ticket.used_at === null || ticket.movement_date === null) continue;

    const bodies = parseJsonArray(ticket.bodies).filter(
      (body): body is string => typeof body === 'string',
    );
    const payloadBodies = bodies.length > 0 ? bodies : [ticket.body];
    const groups = parseIdGroups(ticket.launch_groups);
    const itemIds = parseIds(ticket.item_ids);
    const names = operatorNamesFor(db, ticket.user_id);

    let outcomes: AeroDispatchUnitStatus[] | null = null;
    if (ticket.result !== null) {
      try {
        outcomes = dispatchOutcomesFromTicketResult(
          JSON.parse(ticket.result) as unknown,
          payloadBodies.length,
        ).map((outcome) =>
          outcome === 'confirmed' ? 'confirmed' : outcome === 'failed' ? 'failed' : 'uncertain',
        );
      } catch {
        outcomes = null;
      }
    }

    payloadBodies.forEach((body, index) => {
      const identity = payloadIdentity(body);
      if (!identity) return;
      const operatorNames = [...names];
      if (identity.operatorName && !operatorNames.includes(identity.operatorName)) {
        operatorNames.push(identity.operatorName);
      }
      units.push({
        attemptId: ticket.attempt_id,
        unitIndex: index,
        kind: ticket.action === 'saida' ? 'salida' : 'massas',
        userId: ticket.user_id,
        movementDate: ticket.movement_date!,
        side: ticket.action === 'saida' ? 'S' : 'E',
        launchIds: ticket.action === 'saida' ? [] : (groups[index] ?? []),
        movementId: ticket.action === 'saida' ? ticket.movement_id : null,
        itemIds: ticket.action === 'saida' ? (itemIds[index] !== undefined ? [itemIds[index]] : []) : [],
        productCode: identity.productCode,
        quantity: identity.quantity,
        operatorNames,
        status: outcomes?.[index] ?? 'uncertain',
        armedAt: ticket.created_at,
        uncertainSince: ticket.used_at,
      });
    });
  }
  return ticketAttempts;
}

function backfillFromMassasClaims(
  db: Database.Database,
  units: BackfillUnit[],
  ticketAttempts: Set<string>,
): void {
  if (!tableExists(db, 'massa_launch_dispatches') || !tableExists(db, 'massa_launches')) return;
  const claims = db
    .prepare(
      `SELECT d.launch_id, d.user_id, d.claimed_at, d.attempt_id,
              l.launch_date, l.product_code, l.boxes, l.user_id AS owner_id
         FROM massa_launch_dispatches d
         JOIN massa_launches l ON l.id = d.launch_id
        WHERE d.attempt_id IS NOT NULL
        ORDER BY d.attempt_id, d.launch_id`,
    )
    .all() as Array<{
    launch_id: number;
    user_id: number;
    claimed_at: string;
    attempt_id: string;
    launch_date: string;
    product_code: string;
    boxes: number;
    owner_id: number;
  }>;

  const byAttempt = new Map<string, typeof claims>();
  for (const claim of claims) {
    if (ticketAttempts.has(claim.attempt_id)) continue;
    const list = byAttempt.get(claim.attempt_id) ?? [];
    list.push(claim);
    byAttempt.set(claim.attempt_id, list);
  }

  const unitsPerBox = new Map(MASSAS.map((product) => [product.code, product.unitsPerBox]));
  for (const [attemptId, rows] of byAttempt) {
    // El payload agrupa por producto/fecha/dueño: la unidad backfilleada
    // tiene que describir el mismo asiento que pudo grabar el ERP.
    const groups = new Map<string, typeof rows>();
    for (const row of rows) {
      const key = `${row.product_code}|${row.launch_date}|${row.owner_id}`;
      const list = groups.get(key) ?? [];
      list.push(row);
      groups.set(key, list);
    }
    let index = 0;
    for (const group of groups.values()) {
      const first = group[0];
      const perBox = unitsPerBox.get(first.product_code);
      if (!perBox) continue;
      units.push({
        attemptId,
        unitIndex: index++,
        kind: 'massas',
        userId: first.user_id,
        movementDate: first.launch_date,
        side: 'E',
        launchIds: group.map((row) => row.launch_id),
        movementId: null,
        itemIds: [],
        productCode: first.product_code,
        quantity: group.reduce((sum, row) => sum + row.boxes, 0) * perBox,
        operatorNames: operatorNamesFor(db, first.owner_id),
        status: 'uncertain',
        armedAt: first.claimed_at,
        uncertainSince: first.claimed_at,
      });
    }
  }
}

function backfillFromSalidaClaims(
  db: Database.Database,
  units: BackfillUnit[],
  ticketAttempts: Set<string>,
): void {
  if (
    !tableExists(db, 'salida_movement_dispatches') ||
    !tableExists(db, 'salida_movements') ||
    !tableExists(db, 'salida_movement_items')
  ) {
    return;
  }
  const claims = db
    .prepare(
      `SELECT d.movement_id, d.user_id, d.claimed_at, d.attempt_id, d.item_ids,
              m.movement_date, m.user_id AS owner_id, m.erp_status
         FROM salida_movement_dispatches d
         JOIN salida_movements m ON m.id = d.movement_id
        WHERE d.attempt_id IS NOT NULL`,
    )
    .all() as Array<{
    movement_id: number;
    user_id: number;
    claimed_at: string;
    attempt_id: string;
    item_ids: string | null;
    movement_date: string;
    owner_id: number;
    erp_status: string | null;
  }>;

  for (const claim of claims) {
    if (ticketAttempts.has(claim.attempt_id)) continue;
    const itemIds = parseIds(claim.item_ids);
    const names = operatorNamesFor(db, claim.owner_id);
    itemIds.forEach((itemId, index) => {
      const item = db
        .prepare('SELECT product_code, quantity FROM salida_movement_items WHERE id = ?')
        .get(itemId) as { product_code: string; quantity: number } | undefined;
      if (!item) return;
      units.push({
        attemptId: claim.attempt_id,
        unitIndex: index,
        kind: 'salida',
        userId: claim.user_id,
        movementDate: claim.movement_date,
        side: 'S',
        launchIds: [],
        movementId: claim.movement_id,
        itemIds: [itemId],
        productCode: item.product_code,
        quantity: item.quantity,
        operatorNames: names,
        status: claim.erp_status === 'sent' ? 'confirmed' : 'uncertain',
        armedAt: claim.claimed_at,
        uncertainSince: claim.claimed_at,
      });
    });
  }
}

/**
 * Si el espejo ya trae el asiento de una lectura posterior al intento, la
 * unidad nace reconciliada. Sin esa prueba queda bloqueada hasta verificar:
 * nunca se declara ausente desde el espejo acumulado.
 */
function reconcileBackfilledUnits(db: Database.Database, units: BackfillUnit[]): void {
  if (!tableExists(db, 'aero_movements') || !tableExists(db, 'aero_movement_snapshots')) return;
  const seats = db
    .prepare(
      `SELECT m.ent_lan, m.product_code, m.quantity, m.entry_date, m.operator_name,
              m.movement_type, s.created_at AS source_at, s.id AS snapshot_id
         FROM aero_movements m
         JOIN aero_movement_snapshots s ON s.id = m.first_snapshot_id
        ORDER BY s.created_at, m.ent_lan, m.id`,
    )
    .all() as Array<{
    ent_lan: number;
    product_code: string;
    quantity: number;
    entry_date: string;
    operator_name: string;
    movement_type: 'E' | 'S';
    source_at: string;
    snapshot_id: number;
  }>;
  const consumed = new Set<string>();
  const update = db.prepare(
    `UPDATE aero_dispatch_units
        SET status = 'reconciled', resolved_at = ?, resolved_snapshot_id = ?,
            resolved_ent_lan = ?, updated_at = ?
      WHERE attempt_id = ? AND unit_index = ? AND status IN ('uncertain', 'confirmed')`,
  );
  const now = new Date().toISOString();
  // Cronológico: con filas idénticas, la primera unidad toma el primer
  // asiento visto por primera vez después de su armado; un asiento visto
  // antes de que la fila existiera nunca es el suyo.
  const chronological = [...units].sort((a, b) => a.armedAt.localeCompare(b.armedAt));
  for (const unit of chronological) {
    if (unit.status !== 'uncertain' && unit.status !== 'confirmed') continue;
    const seat = seats.find(
      (candidate) =>
        candidate.movement_type === unit.side &&
        candidate.entry_date === unit.movementDate &&
        codeKey(candidate.product_code) === codeKey(unit.productCode) &&
        Math.round(candidate.quantity * 1000) === Math.round(unit.quantity * 1000) &&
        unit.operatorNames.map(operatorKey).includes(operatorKey(candidate.operator_name)) &&
        candidate.source_at >= unit.armedAt &&
        !consumed.has(`${candidate.ent_lan}|${codeKey(candidate.product_code)}`),
    );
    if (!seat) continue;
    consumed.add(`${seat.ent_lan}|${codeKey(seat.product_code)}`);
    update.run(now, seat.snapshot_id, seat.ent_lan, now, unit.attemptId, unit.unitIndex);
  }
}

export function migrateDispatchUnits(db: Database.Database): void {
  db.transaction(() => {
    db.exec(DISPATCH_UNITS_DDL);
    db.exec(
      'CREATE INDEX IF NOT EXISTS idx_aero_dispatch_units_status_date_side ' +
        'ON aero_dispatch_units(status, movement_date, side)',
    );
    db.exec(
      'CREATE INDEX IF NOT EXISTS idx_aero_dispatch_units_movement ' +
        'ON aero_dispatch_units(movement_id)',
    );
    db.exec(
      'CREATE INDEX IF NOT EXISTS idx_aero_dispatch_units_attempt ' +
        'ON aero_dispatch_units(attempt_id)',
    );

    const units: BackfillUnit[] = [];
    const ticketAttempts = backfillFromTickets(db, units);
    backfillFromMassasClaims(db, units, ticketAttempts);
    backfillFromSalidaClaims(db, units, ticketAttempts);

    const now = new Date().toISOString();
    const insert = db.prepare(
      `INSERT INTO aero_dispatch_units
         (attempt_id, unit_index, kind, source, user_id, movement_date, side, launch_ids,
          movement_id, item_ids, product_code, quantity, operator_names, status, armed_at,
          uncertain_since, created_at, updated_at)
       VALUES (?, ?, ?, 'backfill', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(attempt_id, unit_index) DO NOTHING`,
    );
    for (const unit of units) {
      // Un usuario borrado no puede ser dueño de la unidad; sin dueño válido
      // la fila igual tiene que bloquear, así que se salta solo si no existe.
      const user = db.prepare('SELECT id FROM users WHERE id = ?').get(unit.userId);
      if (!user) continue;
      insert.run(
        unit.attemptId,
        unit.unitIndex,
        unit.kind,
        unit.userId,
        unit.movementDate,
        unit.side,
        JSON.stringify(unit.launchIds),
        unit.movementId,
        JSON.stringify(unit.itemIds),
        unit.productCode,
        unit.quantity,
        JSON.stringify(unit.operatorNames),
        unit.status,
        unit.armedAt,
        unit.uncertainSince,
        now,
        now,
      );
    }
    reconcileBackfilledUnits(db, units);

    stampSchemaVersion(db, 23);
  }).immediate();
}
