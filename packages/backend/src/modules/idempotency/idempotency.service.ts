import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';

/**
 * Idempotencia de servidor para las creaciones críticas de la Fase 3.
 *
 * Contrato común (web/Android implementan contra esto):
 * - El cliente envía `Idempotency-Key: <UUID>` en cada creación crítica y reutiliza
 *   la misma clave solo al reintentar la misma intención (misma acción y payload).
 * - Misma clave + usuario + acción + payload => la misma respuesta guardada, sin
 *   crear una segunda fila.
 * - Misma clave con payload distinto => 409 `idempotency.conflict`.
 * - Clave ausente => 400 `idempotency.key_required`; clave que no es UUID =>
 *   400 `idempotency.key_invalid`. La clave es obligatoria en los endpoints
 *   cubiertos: un cliente viejo sin clave ya era incompatible desde la Fase 2 y
 *   aceptar la creación sin clave reabriría el duplicado que esta fase cierra.
 *
 * Endpoints cubiertos (creaciones que duplican un registro operativo/de planta
 * si el reintento llega dos veces):
 * - `POST /api/massas-launch` (lanzamientos que después viajan al ERP)
 * - `POST /api/salida` (movimientos que después viajan al ERP)
 * - `POST /api/reports` (reporte del turno)
 * - `POST /api/loading/schedules` (cronograma de cargamento del día)
 * - `POST /api/salida/:id/photos` y `POST /api/reports/:id/photos` (evidencia
 *   adjunta: un duplicado consume el límite de fotos del registro)
 *
 * Fuera a propósito, con su propio mecanismo o sin impacto operativo:
 * claims/tickets/read-attempts del ERP (attempt de un solo uso; guardar la
 * respuesta guardaría un ticket en claro), `erp-result` (veredicto atado al
 * claim, no una creación), ingestión del espejo (procedencia por attempt),
 * log de integración (auditoría append-only atada a attempt), altas de
 * administración/referencia (configuración corregible, no registro de planta),
 * auth (registro neutro y login no crean registro operativo) y Estoque
 * (módulo no operativo: no se toca su lógica en esta fase).
 *
 * La fila creada y la respuesta guardada se escriben en la misma transacción
 * inmediata (`runIdempotent`): o quedan las dos o ninguna. La unicidad
 * `(user_id, action, idempotency_key)` más la transacción inmediata hacen que
 * dos peticiones concurrentes con la misma clave no dupliquen: la segunda lee
 * la respuesta de la primera dentro de su propia transacción.
 *
 * Solo se guarda la respuesta de éxito (2xx) de la creación. Un rechazo de
 * validación/permiso no se memoriza: corregir el cuerpo y reintentar con la
 * misma clave es una intención nueva válida, no un conflicto.
 *
 * Retención: 7 días. Alcanza para cualquier reintento de planta (cola/outbox
 * del mismo día y del fin de semana) sin convertir la tabla en un archivo de
 * respuestas. La limpieza corre al arrancar y a diario (`server.ts`) y también
 * de forma oportunista al usar una clave vencida.
 */

export const IDEMPOTENCY_ERROR_CODES = {
  KEY_REQUIRED: 'idempotency.key_required',
  KEY_INVALID: 'idempotency.key_invalid',
  CONFLICT: 'idempotency.conflict',
} as const;

export const IDEMPOTENCY_RETENTION_DAYS = 7;

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export type IdempotencyKeyParse =
  | { ok: true; key: string }
  | { ok: false; code: typeof IDEMPOTENCY_ERROR_CODES.KEY_REQUIRED | typeof IDEMPOTENCY_ERROR_CODES.KEY_INVALID };

/** Lee y valida la cabecera. Varios valores o un valor vacío cuentan como inválida/ausente. */
export function parseIdempotencyKey(
  headers: Record<string, string | string[] | undefined>,
): IdempotencyKeyParse {
  const raw = headers['idempotency-key'];
  if (raw === undefined) return { ok: false, code: IDEMPOTENCY_ERROR_CODES.KEY_REQUIRED };
  if (Array.isArray(raw)) return { ok: false, code: IDEMPOTENCY_ERROR_CODES.KEY_INVALID };
  const key = raw.trim();
  if (key === '') return { ok: false, code: IDEMPOTENCY_ERROR_CODES.KEY_REQUIRED };
  if (!UUID_PATTERN.test(key)) return { ok: false, code: IDEMPOTENCY_ERROR_CODES.KEY_INVALID };
  // La clave se normaliza a minúsculas: el mismo UUID escrito con otra caja es la misma intención.
  return { ok: true, key: key.toLowerCase() };
}

/**
 * JSON canónico para hashear el payload: claves ordenadas en cada nivel, así el
 * orden de campos que serializó el cliente no convierte un reintento en conflicto.
 * Los arrays conservan su orden: en Masas/Salida el orden de items es parte de la intención.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([name, entry]) => `${JSON.stringify(name)}:${canonicalJson(entry)}`).join(',')}}`;
}

export function payloadHash(payload: unknown): string {
  return createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex');
}

export interface IdempotentOutcome<T> {
  /** `true` cuando la respuesta viene de la fila guardada y no se creó nada nuevo. */
  replayed: boolean;
  status: number;
  body: T;
}

export class IdempotencyConflictError extends Error {
  readonly code = IDEMPOTENCY_ERROR_CODES.CONFLICT;
  constructor() {
    super('Idempotency-Key already used with a different payload');
    this.name = 'IdempotencyConflictError';
  }
}

interface StoredRow {
  payload_hash: string;
  response_status: number;
  response_body: string;
  expires_at: string;
}

function idempotencyTableExists(db: Database.Database): boolean {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'idempotency_keys'")
      .pluck()
      .get() !== undefined
  );
}

/**
 * Ejecuta la creación una sola vez para `(userId, action, key)`.
 *
 * `create` corre dentro de la misma transacción inmediata que guarda la
 * respuesta: si `create` lanza, no queda ni la fila operativa ni la clave, y el
 * cliente puede reintentar la misma intención. Si la clave ya existe con el
 * mismo hash, `create` ni se llama y se devuelve la respuesta guardada tal cual.
 *
 * `create` debe ser síncrono y escribir solo en esta base: un efecto externo
 * (archivo de foto) se prepara antes y se limpia fuera si el resultado es replay.
 */
export function runIdempotent<T>(db: Database.Database, input: {
  userId: number;
  action: string;
  key: string;
  payload: unknown;
  status: number;
  create: () => T;
  now?: Date;
}): IdempotentOutcome<T> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + IDEMPOTENCY_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const hash = payloadHash(input.payload);

  return db.transaction((): IdempotentOutcome<T> => {
    const stored = db
      .prepare(
        `SELECT payload_hash, response_status, response_body, expires_at
           FROM idempotency_keys
          WHERE user_id = ? AND action = ? AND idempotency_key = ?`,
      )
      .get(input.userId, input.action, input.key) as StoredRow | undefined;

    if (stored && stored.expires_at > nowIso) {
      if (stored.payload_hash !== hash) throw new IdempotencyConflictError();
      return {
        replayed: true,
        status: stored.response_status,
        body: JSON.parse(stored.response_body) as T,
      };
    }
    if (stored) {
      // Vencida: la intención ya no se recuerda y la clave vuelve a estar libre.
      db.prepare(
        'DELETE FROM idempotency_keys WHERE user_id = ? AND action = ? AND idempotency_key = ?',
      ).run(input.userId, input.action, input.key);
    }

    const body = input.create();
    db.prepare(
      `INSERT INTO idempotency_keys
         (user_id, action, idempotency_key, payload_hash, response_status, response_body, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.userId,
      input.action,
      input.key,
      hash,
      input.status,
      JSON.stringify(body),
      nowIso,
      expiresAt,
    );
    return { replayed: false, status: input.status, body };
  }).immediate();
}

/**
 * Replay ya guardado para esta intención, o `null` si hay que crear.
 *
 * Para flujos que preparan algo fuera de la transacción (traducir notas de un
 * reporte, escribir los bytes de una foto): consultar antes evita preparar en
 * vano, y `runIdempotent` vuelve a comprobar dentro de su transacción, que es
 * donde la concurrencia se decide. Lanza `IdempotencyConflictError` si la clave
 * ya se usó con otro payload.
 */
export function findIdempotentReplay<T>(db: Database.Database, input: {
  userId: number;
  action: string;
  key: string;
  payload: unknown;
  now?: Date;
}): IdempotentOutcome<T> | null {
  const nowIso = (input.now ?? new Date()).toISOString();
  const stored = db
    .prepare(
      `SELECT payload_hash, response_status, response_body, expires_at
         FROM idempotency_keys
        WHERE user_id = ? AND action = ? AND idempotency_key = ?`,
    )
    .get(input.userId, input.action, input.key) as StoredRow | undefined;
  if (!stored || stored.expires_at <= nowIso) return null;
  if (stored.payload_hash !== payloadHash(input.payload)) throw new IdempotencyConflictError();
  return { replayed: true, status: stored.response_status, body: JSON.parse(stored.response_body) as T };
}

/** Borra las claves vencidas. Sin tabla (base aún sin migrar) es un no-op: arrancar nunca migra. */
export function purgeExpiredIdempotencyKeys(db: Database.Database, now: Date = new Date()): number {
  if (!idempotencyTableExists(db)) return 0;
  return db.prepare('DELETE FROM idempotency_keys WHERE expires_at <= ?').run(now.toISOString()).changes;
}
