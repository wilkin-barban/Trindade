import type Database from 'better-sqlite3';
import { getSaoPauloDateString } from '../../utils/date.js';
import { STOCK_CATALOG, erpCodeKey } from '../stock/stock.catalog.js';
import { codeKey, operatorKey } from '../massas/massas-reconcile.js';
import { readAeroVaultSettings } from '../integration/aero.settings.service.js';
import type { NotificationItem, NotificationPayload } from './notifications.schema.js';

/**
 * Buzón de avisos por usuario (notificaciones MVP, Vía 1 del documento de idea).
 *
 * Decisión de diseño — el gancho de generación es un BARRIDO IDEMPOTENTE sobre
 * `aero_dispatch_units`, no instrumentación nueva del despacho:
 *
 * - Cada desenlace ya queda escrito en esa tabla con autor, día, lado,
 *   producto, cantidad y `resolved_ent_lan` (revisión 23). Derivar el aviso
 *   del estado agregado del intento es la única fuente que no puede perderse
 *   un desenlace: cubre web (ticket Scriptable), Android (claim) y backfill
 *   con el mismo código.
 * - El barrido se invoca desde los puntos del servicio de unidades donde el
 *   estado cambia (`markDispatchUnitsRedeemed`, `applyDispatchUnitOutcomes`,
 *   `resolveDispatchUnitsOnRelease`, `applySalidaItemOutcomes` y los dos
 *   resolvedores contra el espejo) y, perezosamente, al listar el buzón.
 * - La deduplicación es estructural: `source_key` determinista por
 *   (intento, tipo) con UNIQUE e INSERT OR IGNORE. Repetir el barrido —o que
 *   dos ganchos coincidan— nunca duplica un aviso.
 * - La agrupación es por intento (`attempt_id`): un viaje con N cuerpos es
 *   UN aviso cuyo payload resume producto principal, cantidad total y
 *   número de unidades.
 *
 * `possible_duplicate`: se implementa de forma conservadora en
 * `syncPossibleDuplicateNotifications` (ver su comentario). Lo que NO cubre
 * —asientos descartados del espejo y la armed huérfana— es territorio del
 * PR #18 y queda fuera a propósito.
 */

export type NotificationSeverity = 'alert' | 'silent' | 'center';
export type NotificationType =
  | 'dispatch_uncertain'
  | 'dispatch_failed'
  | 'uncertain_resolved_present'
  | 'uncertain_resolved_absent'
  | 'dispatch_confirmed'
  | 'dispatch_partial'
  | 'possible_duplicate'
  | 'erp_credential_missing'
  | 'password_change_pending'
  | 'daily_summary';

const TABLE = 'user_notifications';
const UNITS_TABLE = 'aero_dispatch_units';

export function notificationsTableExists(db: Database.Database): boolean {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(TABLE) !==
    undefined
  );
}

function tableExists(db: Database.Database, name: string): boolean {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  );
}

interface NotificationRow {
  id: number;
  user_id: number;
  type: string;
  severity: NotificationSeverity;
  title: string;
  body: string;
  payload_json: string | null;
  source_key: string;
  created_at: string;
  read_at: string | null;
}

interface DispatchUnitRow {
  id: number;
  attempt_id: string;
  unit_index: number;
  kind: 'massas' | 'salida';
  user_id: number;
  movement_date: string;
  side: 'E' | 'S';
  launch_ids: string;
  movement_id: number | null;
  item_ids: string;
  product_code: string;
  quantity: number;
  operator_names: string;
  status: 'armed' | 'uncertain' | 'confirmed' | 'failed' | 'reconciled' | 'verified_absent';
  uncertain_since: string | null;
  resolved_ent_lan: number | null;
}

function parseIds(raw: string): number[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((id): id is number => Number.isInteger(id) && id > 0)
      : [];
  } catch {
    return [];
  }
}

function parseNames(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((name): name is string => typeof name === 'string' && name.trim() !== '')
      : [];
  } catch {
    return [];
  }
}

function formatQuantity(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

/** Nombre visible del producto de una unidad: catálogo (Masas), item de la baja (Salida) o el espejo. */
function productNameFor(db: Database.Database, unit: DispatchUnitRow): string {
  if (unit.kind === 'salida') {
    const itemIds = parseIds(unit.item_ids);
    if (itemIds.length > 0 && tableExists(db, 'salida_movement_items')) {
      const row = db
        .prepare('SELECT product_name FROM salida_movement_items WHERE id = ?')
        .get(itemIds[0]) as { product_name: string } | undefined;
      if (row?.product_name) return row.product_name;
    }
  }
  const catalog = STOCK_CATALOG.find(
    (product) => erpCodeKey(product.code) === erpCodeKey(unit.product_code),
  );
  if (catalog) return catalog.name;
  if (tableExists(db, 'aero_movements')) {
    const row = db
      .prepare(
        'SELECT product_desc FROM aero_movements WHERE product_code = ? AND product_desc IS NOT NULL LIMIT 1',
      )
      .get(unit.product_code) as { product_desc: string | null } | undefined;
    if (row?.product_desc) return row.product_desc;
  }
  return `Produto ${unit.product_code}`;
}

function insertNotification(
  db: Database.Database,
  input: {
    userId: number;
    type: NotificationType;
    severity: NotificationSeverity;
    title: string;
    body: string;
    payload: NotificationPayload;
    sourceKey: string;
    nowIso: string;
  },
): void {
  db.prepare(
    `INSERT OR IGNORE INTO ${TABLE}
       (user_id, type, severity, title, body, payload_json, source_key, created_at, read_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  ).run(
    input.userId,
    input.type,
    input.severity,
    input.title,
    input.body,
    JSON.stringify(input.payload),
    input.sourceKey,
    input.nowIso,
  );
}

function attemptPayload(
  db: Database.Database,
  units: readonly DispatchUnitRow[],
  extra: Partial<NotificationPayload> = {},
): NotificationPayload {
  const first = units[0]!;
  const launchIds = units.flatMap((unit) => parseIds(unit.launch_ids));
  return {
    side: first.side,
    attemptId: first.attempt_id,
    movementDate: first.movement_date,
    productName: productNameFor(db, first),
    productCode: first.product_code,
    quantity: Math.round(units.reduce((sum, unit) => sum + unit.quantity, 0) * 1000) / 1000,
    unitCount: units.length,
    entLan: extra.entLan ?? null,
    launchId: launchIds[0] ?? null,
    movementId: first.movement_id ?? null,
    ...extra,
  };
}

/**
 * Deriva los avisos de UN intento desde el estado agregado de sus unidades.
 * Es la traducción del catálogo C1/C2/C3/C4/C6/I1 del documento:
 * - algún cuerpo incierto → el intento es incierto (C2, el anti-duplicado);
 * - parte confirmada/conciliada y parte no grabada, sin inciertos → parcial (C6);
 * - todo fallido cierto → falló (C1);
 * - conciliado que pasó por incierto, con asiento → resuelto presente (C3);
 * - verificado ausente que pasó por incierto → resuelto ausente (C4);
 * - todo confirmado/conciliado sin pasar por incierto → solo buzón (I1).
 */
function syncAttemptNotifications(
  db: Database.Database,
  attemptId: string,
  nowIso: string,
): void {
  const units = db
    .prepare(`SELECT * FROM ${UNITS_TABLE} WHERE attempt_id = ? ORDER BY unit_index ASC`)
    .all(attemptId) as DispatchUnitRow[];
  if (units.length === 0) return;
  const userId = units[0]!.user_id;
  const statuses = units.map((unit) => unit.status);
  const has = (status: DispatchUnitRow['status']) => statuses.includes(status);
  const good = units.filter((unit) => unit.status === 'confirmed' || unit.status === 'reconciled');
  const notRecorded = units.filter(
    (unit) => unit.status === 'failed' || unit.status === 'verified_absent',
  );
  const payload = attemptPayload(db, units);
  const label = `${payload.productName} · ${formatQuantity(payload.quantity ?? 0)}`;
  const emit = (
    type: NotificationType,
    severity: NotificationSeverity,
    title: string,
    body: string,
    extra: Partial<NotificationPayload> = {},
  ) =>
    insertNotification(db, {
      userId,
      type,
      severity,
      title,
      body,
      payload: { ...payload, ...extra },
      sourceKey: `dispatch:${attemptId}:${type}`,
      nowIso,
    });

  if (has('uncertain')) {
    // Texto C2 del documento: la primera línea dice qué pasó; la segunda, qué NO hacer.
    emit(
      'dispatch_uncertain',
      'alert',
      'Envio sem confirmação — NÃO envie de novo',
      `${label}. O ERP não respondeu a tempo e ainda não sabemos se gravou. Não lance de novo: você será avisado aqui quando o sistema confirmar.`,
    );
    return;
  }

  const reconciledFromUncertain = units.filter(
    (unit) => unit.status === 'reconciled' && unit.uncertain_since !== null,
  );
  if (reconciledFromUncertain.length > 0) {
    const entLan = reconciledFromUncertain[0]!.resolved_ent_lan;
    emit(
      'uncertain_resolved_present',
      'alert',
      'Confirmado no ERP ✓',
      `Seu envio (${label}) estava no ERP${entLan !== null ? ` (assento ${entLan})` : ''}. Não precisa fazer nada.`,
      { entLan },
    );
  }

  if (good.length > 0 && notRecorded.length > 0 && !has('armed')) {
    emit(
      'dispatch_partial',
      'alert',
      'Envio parcial — não reenvie tudo',
      `Parte do envio (${label}) foi confirmada e parte não foi gravada. Não reenvie o envio inteiro: verifique o histórico antes de tentar de novo.`,
    );
    return;
  }

  if (units.every((unit) => unit.status === 'failed')) {
    emit(
      'dispatch_failed',
      'alert',
      'Envio falhou',
      `${label}. O ERP não gravou o envio. Você pode lançar de novo ou falar com o responsável.`,
    );
    return;
  }

  if (
    good.length === 0 &&
    units.some((unit) => unit.status === 'verified_absent' && unit.uncertain_since !== null)
  ) {
    emit(
      'uncertain_resolved_absent',
      'alert',
      'Envio não estava no ERP',
      `Seu envio (${label}) não foi gravado. Agora sim você pode lançar de novo.`,
    );
    return;
  }

  if (
    good.length === units.length &&
    reconciledFromUncertain.length === 0 &&
    units.some((unit) => unit.status === 'confirmed' || unit.status === 'reconciled')
  ) {
    emit(
      'dispatch_confirmed',
      'center',
      'Confirmado no ERP',
      `Seu envio (${label}) foi confirmado no ERP.`,
    );
  }
}

/**
 * Barrido de avisos de despacho. Sin `attemptIds` recorre todos los intentos
 * con unidades (escala de planta: decenas por día); los ganchos del servicio
 * de unidades pasan los intentos que acaban de cambiar.
 */
export function syncDispatchNotifications(
  db: Database.Database,
  attemptIds?: Iterable<string>,
  now: Date = new Date(),
): void {
  if (!notificationsTableExists(db) || !tableExists(db, UNITS_TABLE)) return;
  const nowIso = now.toISOString();
  let attempts: string[];
  if (attemptIds !== undefined) {
    attempts = [...new Set(attemptIds)];
  } else {
    attempts = db
      .prepare(`SELECT DISTINCT attempt_id FROM ${UNITS_TABLE}`)
      .pluck()
      .all() as string[];
  }
  for (const attemptId of attempts) {
    syncAttemptNotifications(db, attemptId, nowIso);
  }
}

/**
 * El veredicto agregado de Salida dice «parcial» antes de que el desenlace
 * por item exista (sin listas por item, `applySalidaItemOutcomes` es
 * fail-closed y no resuelve ninguna unidad). Ese es el punto donde el
 * backend conoce el parcial aunque las unidades no lo muestren todavía:
 * se emite el mismo aviso que el barrido emitiría por mezcla de estados,
 * con la misma `source_key` por intento, así que ambos caminos deduplican
 * en un solo aviso.
 */
export function notifySalidaPartial(db: Database.Database, movementId: number): void {
  if (!notificationsTableExists(db)) return;
  const movement = db
    .prepare('SELECT id, user_id, movement_date FROM salida_movements WHERE id = ?')
    .get(movementId) as { id: number; user_id: number; movement_date: string } | undefined;
  if (!movement) return;
  const claim = tableExists(db, 'salida_movement_dispatches')
    ? (db
        .prepare('SELECT attempt_id FROM salida_movement_dispatches WHERE movement_id = ?')
        .get(movementId) as { attempt_id: string | null } | undefined)
    : undefined;
  const attemptId = claim?.attempt_id ?? null;
  const items = tableExists(db, 'salida_movement_items')
    ? (db
        .prepare(
          'SELECT product_name, quantity FROM salida_movement_items WHERE movement_id = ? ORDER BY position ASC',
        )
        .all(movementId) as Array<{ product_name: string; quantity: number }>)
    : [];
  const first = items[0];
  const productName = first?.product_name ?? 'Saída';
  const quantity = items.reduce((sum, item) => sum + item.quantity, 0);
  insertNotification(db, {
    userId: movement.user_id,
    type: 'dispatch_partial',
    severity: 'alert',
    title: 'Envio parcial — não reenvie tudo',
    body: `Parte do envio (${productName} · ${formatQuantity(quantity)}) foi confirmada e parte não foi gravada. Não reenvie o envio inteiro: verifique o histórico antes de tentar de novo.`,
    payload: {
      side: 'S',
      attemptId,
      movementDate: movement.movement_date,
      productName,
      quantity,
      unitCount: items.length,
      movementId,
    },
    sourceKey: attemptId
      ? `dispatch:${attemptId}:dispatch_partial`
      : `salida:${movementId}:dispatch_partial`,
    nowIso: new Date().toISOString(),
  });
}

interface MirrorSeatRow {
  ent_lan: number;
  product_code: string;
  quantity: number;
  entry_date: string;
  operator_name: string;
  movement_type: 'E' | 'S';
}

function roundUnits(value: number): number {
  return Math.round(Number(value) * 1000) / 1000;
}

function seatMatchesUnit(seat: MirrorSeatRow, unit: DispatchUnitRow): boolean {
  if (seat.movement_type !== unit.side) return false;
  if (String(seat.entry_date).slice(0, 10) !== unit.movement_date) return false;
  if (codeKey(seat.product_code) !== codeKey(unit.product_code)) return false;
  if (roundUnits(seat.quantity) !== roundUnits(unit.quantity)) return false;
  return parseNames(unit.operator_names)
    .map(operatorKey)
    .includes(operatorKey(seat.operator_name));
}

function adminUserIds(db: Database.Database): number[] {
  return db
    .prepare(
      `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
        WHERE r.name = 'Administrador' AND u.is_active = 1`,
    )
    .pluck()
    .all() as number[];
}

/**
 * Posible duplicado (C5), versión conservadora y de solo lectura:
 *
 * Para cada identidad ya conciliada (usuario + día + lado + producto +
 * cantidad + operario), si el espejo trae MÁS asientos coincidentes que
 * unidades de despacho que esa identidad haya tenido jamás, el asiento
 * sobrante —no reclamado como `resolved_ent_lan` por ninguna unidad ni
 * como `ent_lan` de un lanzamiento importado— es un exceso detectable.
 * Va al autor y a los administradores activos, una vez por asiento
 * sobrante (`source_key` por ent_lan).
 *
 * Límites honestos: un duplicado nacido de un REINTENTO con su propio
 * intento no sobra por este conteo (ese intento existe y concilia el
 * segundo asiento; es el desenlace C3 de ese intento, no un exceso). Y los
 * asientos descartados al importar el espejo no viven en `aero_movements`,
 * así que no se miran: esa zona es del PR #18 y no se toca.
 */
export function syncPossibleDuplicateNotifications(
  db: Database.Database,
  now: Date = new Date(),
): void {
  if (!notificationsTableExists(db) || !tableExists(db, UNITS_TABLE)) return;
  if (!tableExists(db, 'aero_movements')) return;
  const nowIso = now.toISOString();
  const reconciled = db
    .prepare(`SELECT * FROM ${UNITS_TABLE} WHERE status = 'reconciled' ORDER BY id ASC`)
    .all() as DispatchUnitRow[];
  if (reconciled.length === 0) return;

  const claimedEntLans = new Set<number>(
    (
      db
        .prepare(
          `SELECT resolved_ent_lan FROM ${UNITS_TABLE} WHERE resolved_ent_lan IS NOT NULL`,
        )
        .pluck()
        .all() as number[]
    ).filter((value) => Number.isInteger(value)),
  );
  if (tableExists(db, 'massa_launches')) {
    for (const entLan of db
      .prepare('SELECT ent_lan FROM massa_launches WHERE ent_lan IS NOT NULL')
      .pluck()
      .all() as number[]) {
      claimedEntLans.add(entLan);
    }
  }

  const allUnits = db.prepare(`SELECT * FROM ${UNITS_TABLE}`).all() as DispatchUnitRow[];
  const seats = db
    .prepare(
      `SELECT ent_lan, product_code, quantity, entry_date, operator_name, movement_type
         FROM aero_movements ORDER BY ent_lan ASC`,
    )
    .all() as MirrorSeatRow[];

  const seenIdentities = new Set<string>();
  for (const unit of reconciled) {
    const identity = [
      unit.user_id,
      unit.movement_date,
      unit.side,
      codeKey(unit.product_code),
      roundUnits(unit.quantity),
    ].join('|');
    if (seenIdentities.has(identity)) continue;
    seenIdentities.add(identity);

    const identityUnits = allUnits.filter(
      (candidate) =>
        candidate.user_id === unit.user_id &&
        candidate.movement_date === unit.movement_date &&
        candidate.side === unit.side &&
        codeKey(candidate.product_code) === codeKey(unit.product_code) &&
        roundUnits(candidate.quantity) === roundUnits(unit.quantity) &&
        parseNames(candidate.operator_names).some((name) =>
          parseNames(unit.operator_names).map(operatorKey).includes(operatorKey(name)),
        ),
    );
    const matchingSeats = seats.filter((seat) =>
      identityUnits.some((candidate) => seatMatchesUnit(seat, candidate)),
    );
    if (matchingSeats.length <= identityUnits.length) continue;

    const productName = productNameFor(db, unit);
    const label = `${productName} · ${formatQuantity(unit.quantity)}`;
    const recipients = [...new Set([unit.user_id, ...adminUserIds(db)])];
    for (const seat of matchingSeats) {
      if (claimedEntLans.has(seat.ent_lan)) continue;
      for (const userId of recipients) {
        insertNotification(db, {
          userId,
          type: 'possible_duplicate',
          severity: 'alert',
          title: 'Possível duplicidade — fale com o responsável',
          body: `Foram encontrados registros a mais no ERP para o envio de ${label}. Não lance esse produto de novo até o responsável verificar.`,
          payload: {
            side: unit.side,
            attemptId: unit.attempt_id,
            movementDate: unit.movement_date,
            productName,
            productCode: unit.product_code,
            quantity: unit.quantity,
            entLan: seat.ent_lan,
            launchId: parseIds(unit.launch_ids)[0] ?? null,
            movementId: unit.movement_id ?? null,
          },
          sourceKey: `duplicate:${userId}:${seat.ent_lan}:${codeKey(unit.product_code)}`,
          nowIso,
        });
      }
    }
  }
}

/**
 * Avisos informativos perezosos de UN usuario, generados al listar su buzón:
 * - credencial ERP sin configurar (I2): silencioso, máximo uno por día de
 *   planta (`source_key` con la fecha de planta en São Paulo);
 * - cambio de contraseña pendiente (I3): solo buzón, `source_key` estable
 *   mientras `must_change_password` siga activo;
 * - resumen del día de planta anterior (S3): solo buzón y solo si ese día
 *   el usuario tuvo unidades de despacho; conteos desde `aero_dispatch_units`.
 */
export function syncUserInformationalNotifications(
  db: Database.Database,
  userId: number,
  now: Date = new Date(),
): void {
  if (!notificationsTableExists(db)) return;
  const user = db
    .prepare('SELECT id, is_active, must_change_password FROM users WHERE id = ?')
    .get(userId) as { id: number; is_active: number; must_change_password: number } | undefined;
  if (!user || user.is_active !== 1) return;
  const nowIso = now.toISOString();
  const plantToday = getSaoPauloDateString(now);

  if (tableExists(db, 'aero_integration_settings')) {
    const settings = readAeroVaultSettings(db, userId);
    if (!settings.configured) {
      insertNotification(db, {
        userId,
        type: 'erp_credential_missing',
        severity: 'silent',
        title: 'Credencial do ERP não configurada',
        body: 'Você ainda não configurou sua credencial do ERP no servidor. Sem ela, você não consegue enviar lançamentos ao ERP.',
        payload: { movementDate: plantToday },
        sourceKey: `erp-credential:${userId}:${plantToday}`,
        nowIso,
      });
    }
  }

  if (user.must_change_password === 1) {
    insertNotification(db, {
      userId,
      type: 'password_change_pending',
      severity: 'center',
      title: 'Troca de senha pendente',
      body: 'Você está usando uma senha temporária. Troque sua senha para continuar usando o sistema com segurança.',
      payload: {},
      sourceKey: `password-change:${userId}`,
      nowIso,
    });
  }

  if (tableExists(db, UNITS_TABLE)) {
    const noonUtc = new Date(`${plantToday}T12:00:00.000Z`);
    noonUtc.setUTCDate(noonUtc.getUTCDate() - 1);
    const yesterday = noonUtc.toISOString().slice(0, 10);
    const counts = db
      .prepare(
        `SELECT
           COUNT(*) AS launched,
           SUM(CASE WHEN status IN ('confirmed', 'reconciled') THEN 1 ELSE 0 END) AS confirmed,
           SUM(CASE WHEN status IN ('uncertain', 'armed') THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN status IN ('failed', 'verified_absent') THEN 1 ELSE 0 END) AS errors
         FROM ${UNITS_TABLE}
         WHERE user_id = ? AND movement_date = ?`,
      )
      .get(userId, yesterday) as {
      launched: number;
      confirmed: number | null;
      pending: number | null;
      errors: number | null;
    };
    if (counts && counts.launched > 0) {
      const summary = {
        launched: counts.launched,
        confirmed: counts.confirmed ?? 0,
        pending: counts.pending ?? 0,
        errors: counts.errors ?? 0,
      };
      insertNotification(db, {
        userId,
        type: 'daily_summary',
        severity: 'center',
        title: `Resumo do dia ${yesterday}`,
        body: `Lançados: ${summary.launched} · Confirmados: ${summary.confirmed} · Pendentes/incertos: ${summary.pending} · Com erro: ${summary.errors}`,
        payload: { movementDate: yesterday, counts: summary },
        sourceKey: `daily:${userId}:${yesterday}`,
        nowIso,
      });
    }
  }
}

function toItem(row: NotificationRow): NotificationItem {
  let payload: NotificationPayload = {};
  if (row.payload_json) {
    try {
      const parsed = JSON.parse(row.payload_json) as unknown;
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        payload = parsed as NotificationPayload;
      }
    } catch {
      payload = {};
    }
  }
  return {
    id: row.id,
    type: row.type,
    severity: row.severity,
    title: row.title,
    body: row.body,
    createdAt: row.created_at,
    readAt: row.read_at,
    payload,
  };
}

export function unreadCount(db: Database.Database, userId: number): number {
  if (!notificationsTableExists(db)) return 0;
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM ${TABLE} WHERE user_id = ? AND read_at IS NULL`)
    .get(userId) as { n: number };
  return row.n;
}

/**
 * Lista el buzón generando primero todo lo derivable (barrido de despachos,
 * duplicados e informativos del propio usuario): listar ES el momento de
 * generación perezosa del MVP, así un aviso existe aunque ningún gancho lo
 * haya creado todavía (p. ej. unidades backfilleadas).
 */
export function listNotifications(
  db: Database.Database,
  userId: number,
  query: { afterId?: number; beforeId?: number; limit?: number },
  now: Date = new Date(),
): { items: NotificationItem[]; unreadCount: number } {
  if (!notificationsTableExists(db)) return { items: [], unreadCount: 0 };
  syncDispatchNotifications(db, undefined, now);
  syncPossibleDuplicateNotifications(db, now);
  syncUserInformationalNotifications(db, userId, now);

  let rows: NotificationRow[];
  if (query.afterId !== undefined) {
    rows = db
      .prepare(
        `SELECT * FROM ${TABLE} WHERE user_id = ? AND id > ? ORDER BY id ASC LIMIT ?`,
      )
      .all(userId, query.afterId, query.limit ?? 100) as NotificationRow[];
  } else {
    const limit = query.limit ?? 50;
    rows =
      query.beforeId !== undefined
        ? (db
            .prepare(
              `SELECT * FROM ${TABLE} WHERE user_id = ? AND id < ? ORDER BY id DESC LIMIT ?`,
            )
            .all(userId, query.beforeId, limit) as NotificationRow[])
        : (db
            .prepare(`SELECT * FROM ${TABLE} WHERE user_id = ? ORDER BY id DESC LIMIT ?`)
            .all(userId, limit) as NotificationRow[]);
  }
  return { items: rows.map(toItem), unreadCount: unreadCount(db, userId) };
}

/** Marca leído un aviso propio. Devuelve null si no existe o es de otro usuario. */
export function markNotificationRead(
  db: Database.Database,
  userId: number,
  id: number,
  now: Date = new Date(),
): NotificationItem | null {
  if (!notificationsTableExists(db)) return null;
  const result = db
    .prepare(
      `UPDATE ${TABLE} SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?`,
    )
    .run(now.toISOString(), id, userId);
  if (result.changes === 0) return null;
  const row = db
    .prepare(`SELECT * FROM ${TABLE} WHERE id = ? AND user_id = ?`)
    .get(id, userId) as NotificationRow | undefined;
  return row ? toItem(row) : null;
}

export function markAllNotificationsRead(
  db: Database.Database,
  userId: number,
  now: Date = new Date(),
): number {
  if (!notificationsTableExists(db)) return 0;
  const result = db
    .prepare(`UPDATE ${TABLE} SET read_at = ? WHERE user_id = ? AND read_at IS NULL`)
    .run(now.toISOString(), userId);
  return result.changes;
}
