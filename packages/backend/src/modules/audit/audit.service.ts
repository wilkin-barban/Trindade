import type Database from 'better-sqlite3';

// ---- Types ----

export interface AuditLogParams {
  userId: number;
  action: string;
  entityType: string;
  entityId?: number;
  ipAddress?: string;
  details?: Record<string, unknown>;
}

export interface AuditLogRow {
  id: number;
  user_id: number;
  display_name: string | null;
  action: string;
  entity_type: string;
  entity_id: number | null;
  ip_address: string | null;
  details: string | null;
  created_at: string;
}

export interface AuditLogQuery {
  page?: number;
  limit?: number;
  action?: string;
  entityType?: string;
  userId?: number;
  from?: string;
  to?: string;
}

export interface AuditLogPage {
  logs: AuditLogRow[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

// ---- Core audit log insert ----

/**
 * Record an auditable action into the `audit_logs` table.
 *
 * This is a pure function that takes the DB handle and parameters.
 * It is called explicitly from route handlers or service functions
 * after a critical operation completes successfully.
 */
export function log(db: Database.Database, params: AuditLogParams): void {
  db.prepare(
    `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, ip_address, details)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    params.userId,
    params.action,
    params.entityType,
    params.entityId ?? null,
    params.ipAddress ?? null,
    params.details ? JSON.stringify(params.details) : null
  );
}

// ---- Audit log query (admin-only) ----

/**
 * Retrieve paginated, filtered audit logs ordered by newest first.
 */
export function queryLogs(
  db: Database.Database,
  params: AuditLogQuery
): AuditLogPage {
  const page = Math.max(1, params.page ?? 1);
  const limit = Math.min(100, Math.max(1, params.limit ?? 20));
  const offset = (page - 1) * limit;

  const conditions: string[] = [];
  const bindings: unknown[] = [];

  if (params.action) {
    conditions.push('a.action = ?');
    bindings.push(params.action);
  }
  if (params.entityType) {
    conditions.push('a.entity_type = ?');
    bindings.push(params.entityType);
  }
  if (params.userId) {
    conditions.push('a.user_id = ?');
    bindings.push(params.userId);
  }
  if (params.from) {
    conditions.push('a.created_at >= ?');
    bindings.push(saoPauloDayStartUtc(params.from));
  }
  if (params.to) {
    // Exclusive upper bound: the instant that opens the day after `to` in São Paulo, so the whole
    // `to` day is included without counting anything from the next day.
    conditions.push('a.created_at < ?');
    bindings.push(saoPauloDayStartUtc(addDays(params.to, 1)));
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  // Count total matching rows
  const countRow = db
    .prepare(`SELECT COUNT(*) AS total FROM audit_logs a ${where}`)
    .get(...bindings) as { total: number };

  const total = countRow.total;
  const totalPages = Math.ceil(total / limit) || 1;

  // Fetch page
  const logs = db
    .prepare(
      `SELECT a.id, a.user_id, u.display_name, a.action, a.entity_type,
              a.entity_id, a.ip_address, a.details, a.created_at
       FROM audit_logs a
       LEFT JOIN users u ON a.user_id = u.id
       ${where}
       ORDER BY a.created_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...bindings, limit, offset) as AuditLogRow[];

  return { logs, total, page, limit, totalPages };
}

/**
 * The distinct actions and entity types present in `audit_logs`, sorted.
 *
 * Read from the stored rows rather than a closed list in code: the endpoint exists so the admin
 * filters show the real values, including ones recorded by modules added after today.
 */
export function queryOptions(db: Database.Database): {
  actions: string[];
  entityTypes: string[];
} {
  const actions = db
    .prepare('SELECT DISTINCT action FROM audit_logs ORDER BY action ASC')
    .all() as { action: string }[];
  const entityTypes = db
    .prepare('SELECT DISTINCT entity_type FROM audit_logs ORDER BY entity_type ASC')
    .all() as { entity_type: string }[];
  return {
    actions: actions.map((row) => row.action),
    entityTypes: entityTypes.map((row) => row.entity_type),
  };
}

// ---- São Paulo calendar-day bounds over UTC created_at ----

const SAO_PAULO_TIME_ZONE = 'America/Sao_Paulo';

/** Offset of São Paulo's wall clock from UTC at `instant`, in milliseconds. */
function saoPauloOffsetMs(instant: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: SAO_PAULO_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const value = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value);
  const localAsUtc = Date.UTC(
    value('year'),
    value('month') - 1,
    value('day'),
    value('hour'),
    value('minute'),
    value('second'),
  );
  return localAsUtc - instant.getTime();
}

/** Shift a valid `YYYY-MM-DD` date by whole days, handling month and year rollovers. */
function addDays(dateOnly: string, days: number): string {
  const [year, month, day] = dateOnly.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  const yyyy = String(shifted.getUTCFullYear()).padStart(4, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * The UTC instant that opens a São Paulo calendar day, as SQLite stores `created_at`
 * (`YYYY-MM-DD HH:MM:SS`). `2026-12-30` opens at `2026-12-30 03:00:00` UTC today.
 */
export function saoPauloDayStartUtc(dateOnly: string): string {
  const [year, month, day] = dateOnly.split('-').map(Number);
  const localMidnightAsUtc = Date.UTC(year, month - 1, day, 0, 0, 0);
  const instant = new Date(localMidnightAsUtc - saoPauloOffsetMs(new Date(localMidnightAsUtc)));
  return instant.toISOString().slice(0, 19).replace('T', ' ');
}
