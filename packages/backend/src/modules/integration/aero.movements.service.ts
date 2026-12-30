import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { AeroMovementItemInput } from './aero.movements.schema.js';
import { matchOperatorUserId, type OperatorCandidate } from '../massas/massas-operator.js';
import { getSaoPauloDateString } from '../../utils/date.js';
import { repairErpText } from './aero-text.js';
import { buildMovementsPayloadPlan, isValidAeroDate, type AeroMovementSide } from './aero.payloads.service.js';
import {
  resolveDispatchUnitsFromSnapshot,
  type AeroSkippedSeat,
} from './aero.dispatch-units.service.js';

export type SeatOwnerStatus = 'active' | 'inactive' | 'missing';
export type AeroSnapshotSourceKind = 'bridge_ticket' | 'android_read_attempt';

export interface AeroMovement {
  ent_lan: number;
  product_code: string;
  product_desc: string;
  quantity: number;
  entry_date: string;
  operator_name: string;
  movement_type: 'E' | 'S';
  synced_at: string;
  owner_user_id: number | null;
  owner_status: SeatOwnerStatus;
  first_snapshot_id: number | null;
  last_snapshot_id: number | null;
  source_kind: AeroSnapshotSourceKind | null;
  source_attempt_id: string | null;
  source_at: string | null;
}

interface RawAeroMovementRow extends Omit<AeroMovement, 'owner_user_id' | 'owner_status'> {
  id: number;
}

const TABLE = 'aero_movements';
export const AERO_READ_ATTEMPT_TTL_MS = 15 * 60 * 1000;

export function aeroMovementsTableExists(db: Database.Database): boolean {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(TABLE) !== undefined;
}

function skippedSeatsTableExists(db: Database.Database): boolean {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'aero_movement_skipped_seats'")
      .get() !== undefined
  );
}

export interface AeroMovementsRefusal {
  code: 'MASSAS_HISTORY_FROZEN' | 'AERO_MOVEMENTS_PROVENANCE_REQUIRED' | 'AERO_MOVEMENTS_RAW_INVALID' | 'AERO_MOVEMENTS_ATTEMPT_CONFLICT' | 'AERO_MOVEMENTS_ATTEMPT_NOT_FOUND' | 'AERO_MOVEMENTS_ATTEMPT_EXPIRED' | 'AERO_MOVEMENTS_ATTEMPT_FORBIDDEN';
  error: string;
  status: number;
}

export interface AeroSnapshotResult {
  snapshotId: number;
  sourceKind: AeroSnapshotSourceKind;
  attemptId: string;
  date: string;
  sides: AeroMovementSide[];
  saved: number;
  skipped: number;
  movements: AeroMovementItemInput[];
}

function refusal(code: AeroMovementsRefusal['code'], error: string, status: number): AeroMovementsRefusal {
  return { code, error, status };
}

function parseSides(raw: string): AeroMovementSide[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((side): side is AeroMovementSide => side === 'E' || side === 'S') : [];
  } catch {
    return [];
  }
}

function snapshotFromRow(
  db: Database.Database,
  row: {
    id: number;
    source_kind: AeroSnapshotSourceKind;
    attempt_id: string;
    movement_date: string;
    sides: string;
    saved_count: number;
    skipped_count: number;
  },
): AeroSnapshotResult {
  const movements = db.prepare(
    `SELECT ent_lan, product_code, product_desc, quantity, entry_date, operator_name, movement_type
       FROM aero_movements WHERE last_snapshot_id = ? ORDER BY ent_lan, id`,
  ).all(row.id) as AeroMovementItemInput[];
  return {
    snapshotId: row.id,
    sourceKind: row.source_kind,
    attemptId: row.attempt_id,
    date: row.movement_date,
    sides: parseSides(row.sides),
    saved: row.saved_count,
    skipped: row.skipped_count,
    movements,
  };
}

export function findAeroSnapshotByAttempt(db: Database.Database, attemptId: string): AeroSnapshotResult | null {
  const row = db.prepare(
    `SELECT id, source_kind, attempt_id, movement_date, sides, saved_count, skipped_count
       FROM aero_movement_snapshots WHERE attempt_id = ?`,
  ).get(attemptId) as Parameters<typeof snapshotFromRow>[1] | undefined;
  return row ? snapshotFromRow(db, row) : null;
}

/**
 * Guarda asientos ya parseados por el servidor bajo un snapshot de procedencia.
 *
 * first_snapshot_id conserva el primer snapshot conocido; last_snapshot_id siempre
 * nombra la última lectura que confirmó la fila. Las filas legacy migradas quedan con
 * ambos NULL hasta que una lectura con procedencia las vuelve a confirmar.
 */
export function saveAeroMovementSnapshot(
  db: Database.Database,
  args: {
    sourceKind: AeroSnapshotSourceKind;
    attemptId: string;
    userId: number;
    ticketId?: number | null;
    date: string;
    sides: readonly AeroMovementSide[];
    movements: readonly AeroMovementItemInput[];
    skipped: number;
    skippedBySide?: Partial<Record<AeroMovementSide, number>>;
    /** Identidad y motivo de cada descartado (revisión 25): se persiste con el snapshot. */
    skippedSeats?: readonly AeroSkippedSeat[];
    rawHash?: string | null;
    now?: Date;
    /**
     * Cuándo empezó la lectura en el ERP (canje del ticket / emisión del
     * read-attempt). Solo una lectura posterior al intento incierto resuelve
     * unidades; la hora de ingestión no prueba cuándo se observó el ERP.
     */
    sourceStartedAt?: string | null;
  },
): AeroSnapshotResult | AeroMovementsRefusal {
  if (args.date < getSaoPauloDateString()) {
    return refusal(
      'MASSAS_HISTORY_FROZEN',
      'O histórico de massas é somente leitura: dias passados não podem ser alterados',
      409,
    );
  }
  const existing = findAeroSnapshotByAttempt(db, args.attemptId);
  if (existing) return existing;

  const now = args.now ?? new Date();
  const syncedAt = now.toISOString();
  const snapshotId = db.transaction(() => {
    const inserted = db.prepare(
      `INSERT INTO aero_movement_snapshots
         (source_kind, attempt_id, user_id, ticket_id, movement_date, sides, saved_count, skipped_count, raw_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      args.sourceKind,
      args.attemptId,
      args.userId,
      args.ticketId ?? null,
      args.date,
      JSON.stringify(args.sides),
      args.movements.length,
      args.skipped,
      args.rawHash ?? null,
      syncedAt,
    );
    const id = Number(inserted.lastInsertRowid);
    const statement = db.prepare(
      `INSERT INTO aero_movements
         (movement_date, ent_lan, product_code, product_desc, quantity, entry_date, operator_name,
          movement_type, synced_at, first_snapshot_id, last_snapshot_id)
       VALUES
         (@date, @ent_lan, @product_code, @product_desc, @quantity, @entry_date, @operator_name,
          @movement_type, @synced_at, @snapshot_id, @snapshot_id)
       ON CONFLICT(movement_date, ent_lan, product_code) DO UPDATE SET
         product_desc = excluded.product_desc,
         quantity = excluded.quantity,
         entry_date = excluded.entry_date,
         operator_name = excluded.operator_name,
         movement_type = excluded.movement_type,
         synced_at = excluded.synced_at,
         first_snapshot_id = COALESCE(aero_movements.first_snapshot_id, excluded.first_snapshot_id),
         last_snapshot_id = excluded.last_snapshot_id`,
    );
    for (const movement of args.movements) {
      statement.run({
        date: args.date,
        ent_lan: movement.ent_lan,
        product_code: movement.product_code.trim(),
        product_desc: repairErpText(movement.product_desc).trim(),
        quantity: movement.quantity,
        entry_date: movement.entry_date,
        operator_name: repairErpText(movement.operator_name).trim().toUpperCase(),
        movement_type: movement.movement_type,
        synced_at: syncedAt,
        snapshot_id: id,
      });
    }
    // Los descartados quedan registrados con su identidad y motivo
    // (revisión 25) en la misma transacción: la regla de ausencia y
    // cualquier auditoría posterior leen esta tabla, no solo el conteo.
    // Una base anterior a la 25 no tiene la tabla y sigue solo con conteos.
    if (args.skippedSeats && args.skippedSeats.length > 0 && skippedSeatsTableExists(db)) {
      const insertSkip = db.prepare(
        `INSERT INTO aero_movement_skipped_seats
           (snapshot_id, side, reason, ent_lan, product_code, product_desc, quantity,
            entry_date, operator_name, movement_type, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const skip of args.skippedSeats) {
        insertSkip.run(
          id,
          skip.side,
          skip.reason,
          skip.ent_lan,
          skip.product_code,
          skip.product_desc,
          skip.quantity,
          skip.entry_date,
          skip.operator_name,
          skip.movement_type,
          syncedAt,
        );
      }
    }
    // La misma transacción que guarda el espejo resuelve las unidades
    // inciertas/confirmadas/fallidas de este día/lado contra esta lectura exacta.
    resolveDispatchUnitsFromSnapshot(db, {
      snapshotId: id,
      attemptId: args.attemptId,
      date: args.date,
      sides: args.sides,
      seats: args.movements,
      skipped: args.skipped,
      skippedBySide: args.skippedBySide,
      skippedSeats: args.skippedSeats,
      sourceStartedAt: args.sourceStartedAt ?? null,
      now,
    });
    return id;
  }).immediate();

  return {
    snapshotId,
    sourceKind: args.sourceKind,
    attemptId: args.attemptId,
    date: args.date,
    sides: [...args.sides],
    saved: args.movements.length,
    skipped: args.skipped,
    movements: [...args.movements],
  };
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function dateText(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(raw);
  return match && isValidAeroDate(match[1]) ? match[1] : null;
}

/**
 * Parsea un asiento crudo y, si se descarta, conserva su identidad legible
 * y el motivo exacto del primer rechazo (revisión 25). Todos los campos se
 * leen antes de validar —como hacía `parseSeat`—, así que un descarte por
 * un campo conserva los demás: el patrón conocido (PRO_DES vacío) guarda
 * ENT_LAN, producto, cantidad, fecha y operador, y eso es lo que permite
 * a la regla de ausencia decidir si el descartado podría ser el asiento
 * que se busca o es demostrablemente otro.
 *
 * `envelopeSide` es el lado del sobre cuando la lectura trae un sobre por
 * lado; con un sobre único de dos lados es `null` y el lado del descarte
 * sale del `ENTSAI` declarado (o queda desconocido).
 */
function parseSeatDetailed(
  raw: unknown,
  date: string,
  sides: readonly AeroMovementSide[],
  envelopeSide: AeroMovementSide | null,
): { seat: AeroMovementItemInput } | { skip: AeroSkippedSeat } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {
      skip: {
        side: envelopeSide,
        reason: 'not_an_object',
        ent_lan: null,
        product_code: null,
        product_desc: null,
        quantity: null,
        entry_date: null,
        operator_name: null,
        movement_type: null,
      },
    };
  }
  const record = raw as Record<string, unknown>;
  const entLanRaw = typeof record.ENT_LAN === 'number' ? record.ENT_LAN : Number(record.ENT_LAN);
  const quantityRaw = typeof record.PRO_QTD === 'number' ? record.PRO_QTD : Number.parseFloat(String(record.PRO_QTD));
  const productCode = text(record.PRO_COD);
  const rawDesc = text(record.PRO_DES);
  const productDesc = rawDesc ? repairErpText(rawDesc).trim() : null;
  const entryDate = dateText(record.ENT_DTA);
  const rawOperator = text(record.ENT_USU);
  const operatorName = rawOperator ? repairErpText(rawOperator).trim().toUpperCase() : null;
  const declaredType = record.ENTSAI === 'E' || record.ENTSAI === 'S' ? record.ENTSAI : null;

  const skip: AeroSkippedSeat = {
    side: envelopeSide ?? declaredType,
    reason: '',
    ent_lan: Number.isInteger(entLanRaw) && entLanRaw > 0 ? entLanRaw : null,
    product_code: productCode,
    product_desc: productDesc,
    quantity: Number.isFinite(quantityRaw) ? quantityRaw : null,
    entry_date: entryDate,
    operator_name: operatorName,
    movement_type: declaredType,
  };
  const reject = (reason: string): { skip: AeroSkippedSeat } => ({ skip: { ...skip, reason } });

  // El orden de validación es el de siempre; el primer fallo es el motivo.
  if (!Number.isInteger(entLanRaw) || entLanRaw <= 0) return reject('invalid_ent_lan');
  if (!Number.isFinite(quantityRaw) || quantityRaw < 0 || quantityRaw > 1_000_000) return reject('invalid_quantity');
  if (!productCode) return reject('missing_product_code');
  if (productCode.length > 32) return reject('product_code_too_long');
  if (!productDesc) return reject('missing_product_desc');
  if (productDesc.length > 160) return reject('product_desc_too_long');
  if (!entryDate) return reject('invalid_entry_date');
  if (entryDate !== date) return reject('entry_date_mismatch');
  if (!operatorName) return reject('missing_operator_name');
  if (operatorName.length > 120) return reject('operator_name_too_long');
  if (declaredType === null) return reject('invalid_movement_type');
  if (!sides.includes(declaredType)) return reject('side_not_in_read');
  return {
    seat: {
      ent_lan: entLanRaw,
      product_code: productCode,
      product_desc: productDesc,
      quantity: quantityRaw,
      entry_date: entryDate,
      operator_name: operatorName,
      movement_type: declaredType,
    },
  };
}

export interface ParsedRawMovements {
  movements: AeroMovementItemInput[];
  skipped: number;
  /** Descartados atribuidos al lado de cada sobre, en el orden de `sides`. */
  skippedBySide: Record<AeroMovementSide, number>;
  /** Identidad y motivo de cada descartado, en el orden de la lectura (revisión 25). */
  skippedSeats: AeroSkippedSeat[];
}

/**
 * Parsea la respuesta cruda del ERP en el servidor.
 *
 * Acepta un sobre {success,data} o un arreglo de sobres, uno por lado en el mismo
 * orden de sides. Un asiento de otra fecha/lado o indescriptible se descarta y cuenta;
 * un sobre success!=true o data no-lista invalida la lectura entera.
 */
export function parseRawAeroMovements(
  rawResult: unknown,
  date: string,
  sides: readonly AeroMovementSide[],
): ParsedRawMovements | null {
  const responses = Array.isArray(rawResult) ? rawResult : [rawResult];
  if (responses.length < 1 || responses.length > 2) return null;
  if (Array.isArray(rawResult) && responses.length !== sides.length) return null;

  const movements: AeroMovementItemInput[] = [];
  let skipped = 0;
  const skippedBySide: Record<AeroMovementSide, number> = { E: 0, S: 0 };
  const skippedSeats: AeroSkippedSeat[] = [];
  for (let index = 0; index < responses.length; index += 1) {
    const response = responses[index];
    if (typeof response !== 'object' || response === null || Array.isArray(response)) return null;
    const record = response as Record<string, unknown>;
    if (record.success !== true || !Array.isArray(record.data)) return null;
    if (record.data.length > 1000) return null;
    const allowedSides = Array.isArray(rawResult) ? [sides[index]] : sides;
    const envelopeSide = allowedSides.length === 1 ? allowedSides[0]! : null;
    for (const rawSeat of record.data) {
      const outcome = parseSeatDetailed(rawSeat, date, allowedSides, envelopeSide);
      if ('seat' in outcome) movements.push(outcome.seat);
      else {
        skipped += 1;
        skippedSeats.push(outcome.skip);
        // Con un sobre por lado el descartado pertenece a ese lado; con un
        // sobre único de dos lados se atribuye por ENTSAI si se puede leer y,
        // si no, a ambos: la ausencia de ninguno queda probada.
        const declared =
          typeof rawSeat === 'object' && rawSeat !== null && !Array.isArray(rawSeat)
            ? (rawSeat as Record<string, unknown>).ENTSAI
            : null;
        if (allowedSides.length === 1) skippedBySide[allowedSides[0]!] += 1;
        else if (declared === 'E' || declared === 'S') skippedBySide[declared] += 1;
        else for (const side of allowedSides) skippedBySide[side] += 1;
      }
    }
  }
  if (movements.length > 1000) return null;
  // Duplicado exacto de clave en la misma lectura: gana el último, como el upsert.
  const byKey = new Map<string, AeroMovementItemInput>();
  for (const movement of movements) byKey.set(`${movement.ent_lan}|${movement.product_code}`, movement);
  return { movements: [...byKey.values()], skipped, skippedBySide, skippedSeats };
}

export function hashRawAeroResult(rawResult: unknown): string {
  return createHash('sha256').update(JSON.stringify(rawResult) ?? 'null').digest('hex');
}

export interface AeroReadAttempt {
  attemptId: string;
  date: string;
  sides: AeroMovementSide[];
  endpoint: 'movimentoitem?_method=PATCH';
  payloadBodies: string[];
  expiresAt: string;
}

/** Emite el attempt de lectura Android ligado a usuario/fecha/lados. */
export function issueAeroReadAttempt(
  db: Database.Database,
  args: { userId: number; date: string; sides: readonly AeroMovementSide[]; now?: Date },
): AeroReadAttempt {
  const plan = buildMovementsPayloadPlan(args.date, args.sides);
  const now = args.now ?? new Date();
  const attemptId = randomUUID();
  const expiresAt = new Date(now.getTime() + AERO_READ_ATTEMPT_TTL_MS).toISOString();
  db.transaction(() => {
    db.prepare('DELETE FROM aero_movement_read_attempts WHERE used_at IS NULL AND expires_at <= ?').run(now.toISOString());
    db.prepare(
      `INSERT INTO aero_movement_read_attempts
         (attempt_id, user_id, movement_date, sides, expires_at, used_at, snapshot_id, raw_hash, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
    ).run(attemptId, args.userId, args.date, JSON.stringify(args.sides), expiresAt, now.toISOString());
  }).immediate();
  return {
    attemptId,
    date: args.date,
    sides: [...args.sides],
    endpoint: 'movimentoitem?_method=PATCH',
    payloadBodies: plan.payloadBodies,
    expiresAt,
  };
}

/** Canjea un read-attempt Android con la respuesta cruda; reintento idéntico es idempotente. */
export function ingestAeroReadAttempt(
  db: Database.Database,
  args: { userId: number; isAdmin: boolean; attemptId: string; rawResult: unknown; now?: Date },
): AeroSnapshotResult | AeroMovementsRefusal {
  const now = args.now ?? new Date();
  const rawHash = hashRawAeroResult(args.rawResult);
  return db.transaction((): AeroSnapshotResult | AeroMovementsRefusal => {
    const attempt = db.prepare(
      `SELECT id, user_id, movement_date, sides, expires_at, used_at, snapshot_id, raw_hash, created_at
         FROM aero_movement_read_attempts WHERE attempt_id = ?`,
    ).get(args.attemptId) as
      | {
          id: number;
          user_id: number;
          movement_date: string;
          sides: string;
          expires_at: string;
          used_at: string | null;
          snapshot_id: number | null;
          raw_hash: string | null;
          created_at: string;
        }
      | undefined;
    if (!attempt) return refusal('AERO_MOVEMENTS_ATTEMPT_NOT_FOUND', 'Intento de lectura no encontrado', 404);
    if (!args.isAdmin && attempt.user_id !== args.userId) {
      return refusal('AERO_MOVEMENTS_ATTEMPT_FORBIDDEN', 'Este intento de lectura pertenece a otro operário', 403);
    }
    if (attempt.used_at !== null) {
      if (attempt.raw_hash === rawHash && attempt.snapshot_id !== null) {
        const existing = findAeroSnapshotByAttempt(db, args.attemptId);
        if (existing) return existing;
      }
      return refusal('AERO_MOVEMENTS_ATTEMPT_CONFLICT', 'Este intento ya registró otra lectura', 409);
    }
    if (attempt.expires_at <= now.toISOString()) {
      return refusal('AERO_MOVEMENTS_ATTEMPT_EXPIRED', 'Este intento de lectura venció; inicie otro', 410);
    }
    const sides = parseSides(attempt.sides);
    const parsed = parseRawAeroMovements(args.rawResult, attempt.movement_date, sides);
    if (!parsed) return refusal('AERO_MOVEMENTS_RAW_INVALID', 'La respuesta del ERP no es una lectura válida para este intento', 400);
    const saved = saveAeroMovementSnapshot(db, {
      sourceKind: 'android_read_attempt',
      attemptId: args.attemptId,
      userId: attempt.user_id,
      date: attempt.movement_date,
      sides,
      movements: parsed.movements,
      skipped: parsed.skipped,
      skippedBySide: parsed.skippedBySide,
      skippedSeats: parsed.skippedSeats,
      rawHash,
      now,
      sourceStartedAt: attempt.created_at,
    });
    if ('code' in saved) return saved;
    db.prepare('UPDATE aero_movement_read_attempts SET used_at = ?, snapshot_id = ?, raw_hash = ? WHERE id = ?')
      .run(now.toISOString(), saved.snapshotId, rawHash, attempt.id);
    return saved;
  }).immediate();
}

/**
 * Ingiere el resultado guardado de un ticket web.
 *
 * movimentos guarda el sobre directo; entrada/saida guardan {launch,read} y sólo el
 * read success:true alimenta el espejo. El attempt, fecha y lados vienen del ticket
 * emitido por el servidor, nunca del cuerpo que vuelve del teléfono.
 */
export function ingestBridgeTicketMovements(
  db: Database.Database,
  ticket: {
    id: number;
    user_id: number;
    action: string;
    attempt_id: string | null;
    movement_date: string | null;
    movement_sides: string | null;
    result: string | null;
    used_at?: string | null;
  },
  now: Date = new Date(),
): AeroSnapshotResult | AeroMovementsRefusal | null {
  if (!ticket.attempt_id || !ticket.movement_date || !ticket.movement_sides || ticket.result === null) return null;
  const existing = findAeroSnapshotByAttempt(db, ticket.attempt_id);
  if (existing) return existing;

  let data: unknown;
  try {
    data = JSON.parse(ticket.result) as unknown;
  } catch {
    return refusal('AERO_MOVEMENTS_RAW_INVALID', 'El resultado guardado no se puede leer', 400);
  }
  let rawRead: unknown = null;
  if (ticket.action === 'movimentos') rawRead = data;
  else if (ticket.action === 'entrada' || ticket.action === 'entrada_lote' || ticket.action === 'saida') {
    if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
      rawRead = (data as Record<string, unknown>).read ?? null;
    }
  } else {
    return null;
  }
  if (rawRead === null) return null;

  const sides = parseSides(ticket.movement_sides);
  const parsed = parseRawAeroMovements(rawRead, ticket.movement_date, sides);
  if (!parsed) {
    return refusal('AERO_MOVEMENTS_RAW_INVALID', 'La lectura automática del ERP no fue válida', 409);
  }
  return saveAeroMovementSnapshot(db, {
    sourceKind: 'bridge_ticket',
    attemptId: ticket.attempt_id,
    userId: ticket.user_id,
    ticketId: ticket.id,
    date: ticket.movement_date,
    sides,
    movements: parsed.movements,
    skipped: parsed.skipped,
    skippedBySide: parsed.skippedBySide,
    skippedSeats: parsed.skippedSeats,
    rawHash: hashRawAeroResult(rawRead),
    now,
    // La auto-lectura del mismo ticket se resuelve por attempt; una lectura
    // `movimentos` posterior prueba desde su canje.
    sourceStartedAt: ticket.used_at ?? null,
  });
}

/** Los asientos espejados de un día, con dueño y procedencia del último snapshot. */
export function listAeroMovements(db: Database.Database, date: string): AeroMovement[] {
  const rows = db.prepare(
    `SELECT m.id, m.ent_lan, m.product_code, m.product_desc, m.quantity, m.entry_date,
            m.operator_name, m.movement_type, m.synced_at,
            m.first_snapshot_id, m.last_snapshot_id,
            s.source_kind, s.attempt_id AS source_attempt_id, s.created_at AS source_at
       FROM aero_movements m
       LEFT JOIN aero_movement_snapshots s ON s.id = m.last_snapshot_id
      WHERE m.movement_date = ?
      ORDER BY m.ent_lan, m.id`,
  ).all(date) as RawAeroMovementRow[];
  if (rows.length === 0) return [];
  const repaired = rows.map((row) => ({
    ...row,
    product_desc: repairErpText(row.product_desc),
    operator_name: repairErpText(row.operator_name),
  }));
  const owners = seatOwners(db, repaired.map((row) => row.operator_name));
  return repaired.map(({ id: _id, ...movement }) => {
    const owner = owners.get(movement.operator_name);
    return {
      ...movement,
      owner_user_id: owner?.userId ?? null,
      owner_status: owner?.status ?? 'missing',
    };
  });
}

function seatOwners(
  db: Database.Database,
  names: readonly string[],
): Map<string, { userId: number | null; status: SeatOwnerStatus }> {
  const active = db.prepare('SELECT id, username, display_name FROM users WHERE is_active = 1 ORDER BY id').all() as OperatorCandidate[];
  const inactive = db.prepare('SELECT id, username, display_name FROM users WHERE is_active = 0 ORDER BY id').all() as OperatorCandidate[];
  const resolved = new Map<string, { userId: number | null; status: SeatOwnerStatus }>();
  for (const name of names) {
    const activeMatch = matchOperatorUserId(active, name);
    if (activeMatch !== null) {
      resolved.set(name, { userId: activeMatch, status: 'active' });
      continue;
    }
    const inactiveMatch = matchOperatorUserId(inactive, name);
    resolved.set(name, { userId: null, status: inactiveMatch === null ? 'missing' : 'inactive' });
  }
  return resolved;
}
