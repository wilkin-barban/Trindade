import type Database from 'better-sqlite3';
import { findMassaProduct } from '../massas/massas.service.js';
import { findSalidaProduct } from '../salida/salida.catalog.js';

export type AeroPayloadErrorCode =
  | 'AERO_BRIDGE_INVALID_PAYLOADS'
  | 'AERO_BRIDGE_FORBIDDEN'
  | 'AERO_BRIDGE_NOT_FOUND';

export class AeroPayloadError extends Error {
  readonly code: AeroPayloadErrorCode;
  readonly status: number;
  constructor(code: AeroPayloadErrorCode, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export type AeroMovementSide = 'E' | 'S';

/**
 * La identidad exacta de un cuerpo ERP, para la unidad de despacho durable:
 * qué filas viajan, qué asiento debería aparecer (producto, unidades, nombres
 * del operario) si el ERP lo grabó. Sale de las filas locales, nunca del cliente.
 */
export interface AeroPayloadUnit {
  launchIds: number[];
  movementId: number | null;
  itemIds: number[];
  productCode: string;
  quantity: number;
  operatorNames: string[];
}

export interface AeroPayloadPlan {
  payloads: Record<string, unknown>[];
  payloadBodies: string[];
  endpoint: 'entradasitem' | 'saidasitem' | 'movimentoitem?_method=PATCH' | 'usuarios';
  date: string | null;
  sides: AeroMovementSide[];
  launchIds: number[];
  movementId: number | null;
  itemIds: number[];
  /** Un elemento por payload de escritura, en el mismo orden; vacío en lecturas/test. */
  units: AeroPayloadUnit[];
}

function invalid(message: string): AeroPayloadError {
  return new AeroPayloadError('AERO_BRIDGE_INVALID_PAYLOADS', message, 400);
}
function forbidden(message: string): AeroPayloadError {
  return new AeroPayloadError('AERO_BRIDGE_FORBIDDEN', message, 403);
}
function notFound(message: string): AeroPayloadError {
  return new AeroPayloadError('AERO_BRIDGE_NOT_FOUND', message, 404);
}

export function isValidAeroDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function productCode(code: string): string {
  const clean = code.trim();
  return clean.length < 6 ? clean.padStart(6, '0') : clean;
}
function operatorCode(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toUpperCase();
}
function bodies(payloads: Record<string, unknown>[]): string[] {
  return payloads.map((payload) => JSON.stringify(payload));
}

interface LaunchRow {
  id: number;
  launch_date: string;
  product_code: string;
  boxes: number;
  user_id: number | null;
  username: string;
  display_name: string;
  ent_lan: number | null;
}

/**
 * Payloads de Masas desde grupos de intención.
 *
 * Cada grupo es exactamente un payload certificado y por eso todas sus filas comparten
 * producto, fecha y dueño. El servidor suma cajas×unidades del catálogo, nombra al dueño
 * local en ENT_USU y conserva «Trindade #id, #id» en ENT_OBS. Ningún dato del cliente
 * puede cambiar producto, cantidad, operador o fecha.
 */
export function buildMassasPayloadPlan(
  db: Database.Database,
  launchGroups: readonly (readonly number[])[],
  actor: { userId: number; isAdmin: boolean },
): AeroPayloadPlan {
  if (launchGroups.length < 1 || launchGroups.length > 8) {
    throw invalid('Informe de 1 a 8 grupos de lançamentos');
  }
  const allIds = launchGroups.flatMap((group) => [...group]);
  if (allIds.length === 0 || allIds.length > 64 || new Set(allIds).size !== allIds.length) {
    throw invalid('Os lançamentos informados são inválidos ou repetidos');
  }
  if (launchGroups.some((group) => group.length === 0)) {
    throw invalid('Cada grupo deve conter ao menos um lançamento');
  }

  const placeholders = allIds.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT l.id, l.launch_date, l.product_code, l.boxes, l.user_id, l.ent_lan,
            COALESCE(u.username, l.user_name_snapshot) AS username, COALESCE(u.display_name, l.user_name_snapshot) AS display_name
       FROM massa_launches l LEFT JOIN users u ON u.id = l.user_id
      WHERE l.id IN (${placeholders})`,
  ).all(...allIds) as LaunchRow[];
  const byId = new Map(rows.map((row) => [row.id, row]));
  if (rows.length !== allIds.length) throw notFound('Um dos lançamentos não existe');

  const payloads: Record<string, unknown>[] = [];
  const units: AeroPayloadUnit[] = [];
  let date: string | null = null;
  for (const group of launchGroups) {
    const groupRows = group.map((id) => byId.get(id)!);
    const first = groupRows[0];
    if (groupRows.some((row) => row.product_code !== first.product_code || row.launch_date !== first.launch_date || row.user_id !== first.user_id)) {
      throw invalid('Cada grupo deve reunir o mesmo produto, a mesma data e o mesmo operário');
    }
    if (!actor.isAdmin && first.user_id !== actor.userId) {
      throw forbidden('Este lançamento pertence a outro operário');
    }
    if (date === null) date = first.launch_date;
    if (date !== first.launch_date) {
      throw invalid('Todos os grupos da viagem devem ser da mesma data');
    }
    const product = findMassaProduct(first.product_code);
    if (!product) throw invalid(`Produto fora do catálogo de massas: ${first.product_code}`);
    const boxes = groupRows.reduce((sum, row) => {
      if (!Number.isInteger(row.boxes) || row.boxes <= 0) throw invalid('Quantidade de caixas inválida');
      return sum + row.boxes;
    }, 0);
    const totalUnits = boxes * product.unitsPerBox;
    units.push({
      launchIds: [...group],
      movementId: null,
      itemIds: [],
      productCode: product.code,
      quantity: totalUnits,
      operatorNames: [first.username, first.display_name].filter((name) => name && name.trim() !== ''),
    });
    payloads.push({
      PRO_COD: productCode(product.code),
      PRO_DES: product.name,
      PRO_QTD: Math.round(totalUnits * 100),
      PRO_CST: '000',
      ENT_DTA: first.launch_date,
      ENT_USU: operatorCode(first.display_name || first.username),
      ENT_SER: 'APL',
      ENT_DTANOT: first.launch_date,
      ENT_DTMOVI: first.launch_date,
      ENT_OBS: `Trindade ${group.map((id) => `#${id}`).join(', ')}`,
      LOTES: [],
    });
  }

  return {
    payloads,
    payloadBodies: bodies(payloads),
    endpoint: 'entradasitem',
    date,
    sides: ['E'],
    launchIds: allIds,
    movementId: null,
    itemIds: [],
    units,
  };
}

interface SalidaMovementRow {
  id: number;
  movement_date: string;
  user_id: number | null;
  username: string;
  display_name: string;
}
interface SalidaItemRow {
  id: number;
  movement_id: number;
  product_code: string;
  product_name: string;
  quantity: number;
  position: number;
}

/** Payloads de Salida desde un movimiento y 1–8 items locales exactos. */
export function buildSalidaPayloadPlan(
  db: Database.Database,
  movementId: number,
  itemIds: readonly number[],
  actor: { userId: number; isAdmin: boolean },
): AeroPayloadPlan {
  if (!Number.isInteger(movementId) || movementId <= 0) throw invalid('Movimento inválido');
  if (itemIds.length < 1 || itemIds.length > 8 || new Set(itemIds).size !== itemIds.length) {
    throw invalid('Informe de 1 a 8 itens da baixa, sem repetir');
  }
  const movement = db.prepare(
    `SELECT m.id, m.movement_date, m.user_id, COALESCE(u.username, m.user_name_snapshot) AS username, COALESCE(u.display_name, m.user_name_snapshot) AS display_name
       FROM salida_movements m LEFT JOIN users u ON u.id = m.user_id WHERE m.id = ?`,
  ).get(movementId) as SalidaMovementRow | undefined;
  if (!movement) throw notFound('Movimento não encontrado');
  if (!actor.isAdmin && movement.user_id !== actor.userId) {
    throw forbidden('Este movimento pertence a outro operário');
  }

  const placeholders = itemIds.map(() => '?').join(',');
  const items = db.prepare(
    `SELECT id, movement_id, product_code, product_name, quantity, position
       FROM salida_movement_items WHERE id IN (${placeholders}) ORDER BY position ASC, id ASC`,
  ).all(...itemIds) as SalidaItemRow[];
  if (items.length !== itemIds.length) throw notFound('Um dos itens da baixa não existe');
  if (items.some((item) => item.movement_id !== movementId)) {
    throw invalid('Todos os itens devem pertencer ao movimento informado');
  }

  const units: AeroPayloadUnit[] = items.map((item) => ({
    launchIds: [],
    movementId,
    itemIds: [item.id],
    productCode: item.product_code,
    quantity: item.quantity,
    operatorNames: [movement.username, movement.display_name].filter(
      (name) => name && name.trim() !== '',
    ),
  }));
  const payloads = items.map((item) => {
    const product = findSalidaProduct(item.product_code);
    if (!product) throw invalid(`Produto fora do catálogo de salidas: ${item.product_code}`);
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) throw invalid('Quantidade da baixa inválida');
    return {
      PRO_COD: productCode(item.product_code),
      // Nombre guardado al lanzar: renombrar el catálogo no reescribe la baja histórica.
      PRO_DES: item.product_name,
      PRO_QTD: Math.round(item.quantity * 100),
      PED_DTA: movement.movement_date,
      PED_USU: operatorCode(movement.username),
      PED_SER: 'APL',
      PED_DTANOT: movement.movement_date,
      PED_OBS: 'Saida de insumos via Trindade',
      LOTES: [],
    };
  });

  return {
    payloads,
    payloadBodies: bodies(payloads),
    endpoint: 'saidasitem',
    date: movement.movement_date,
    sides: ['S'],
    launchIds: [],
    movementId,
    itemIds: items.map((item) => item.id),
    units,
  };
}

/** Lectura de movimientos: fecha y lados son la intención; el cuerpo certificado lo arma el servidor. */
export function buildMovementsPayloadPlan(date: string, sides: readonly AeroMovementSide[]): AeroPayloadPlan {
  if (!isValidAeroDate(date)) throw invalid('Data inválida: use AAAA-MM-DD');
  if (sides.length < 1 || sides.length > 2 || new Set(sides).size !== sides.length || sides.some((side) => side !== 'E' && side !== 'S')) {
    throw invalid('Informe um ou dois lados válidos: E, S ou ambos');
  }
  const payloads = sides.map((side) => ({
    _method: 'PATCH',
    CODFOR: null,
    NOMUSU: null,
    CODPRO: null,
    DTINI: date,
    DTFIM: date,
    ENTSAI: side,
  }));
  return {
    payloads,
    payloadBodies: bodies(payloads),
    endpoint: 'movimentoitem?_method=PATCH',
    date,
    sides: [...sides],
    launchIds: [],
    movementId: null,
    itemIds: [],
    units: [],
  };
}

export function buildTestPayloadPlan(): AeroPayloadPlan {
  const payloads = [{}];
  return {
    payloads,
    payloadBodies: bodies(payloads),
    endpoint: 'usuarios',
    date: null,
    sides: [],
    launchIds: [],
    movementId: null,
    itemIds: [],
    units: [],
  };
}

/** Cuerpo de auto-lectura tras una escritura, en el orden certificado histórico del sobre. */
export function buildAutoReadBody(date: string, side: AeroMovementSide): string {
  return JSON.stringify({
    CODFOR: null,
    NOMUSU: null,
    CODPRO: null,
    DTINI: date,
    DTFIM: date,
    ENTSAI: side,
    _method: 'PATCH',
  });
}
