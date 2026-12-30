import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type Database from 'better-sqlite3';
import { recordStockSnapshot } from './aero.stock.service.js';
import {
  STOCK_SNAPSHOT_INGEST_SCOPE,
  type StockSnapshotIngestBody,
} from './aero.stock-ingest.schema.js';

/**
 * La credencial de máquina de la ingesta de saldos, y la ingesta misma.
 *
 * El agente in situ no es un usuario: no tiene senha que teclear ni sesión que renovar. Lleva un
 * token de servicio dedicado, y de ese token solo vive su hash SHA-256 en `aero_service_tokens` —
 * la base nunca guarda el token, así que leer la base no alcanza para publicar. El alcance es uno
 * solo (`stock_snapshots:ingest`): la credencial no sirve para leer el espejo, ni para los
 * movimientos del puente, ni para nada que un JWT de operario haga. Revocar es una fecha en
 * `revoked_at`; desde ese instante el token no autentica más.
 *
 * La ingesta es la misma escritura que usa la siembra del prototipo (`recordStockSnapshot`), con la
 * procedencia que le toca (`in_situ_agent`) y el hash SHA-256 de los bytes crudos del cuerpo tal
 * como llegaron por HTTP: el servidor deriva el saldo de los componentes, y lo que el agente mandó
 * queda atado a la instantánea por su hash, no por su palabra. Instantánea, saldos, lotes y
 * movimientos se escriben en una sola transacción: si una parte falla no queda nada a medias.
 */

export interface ServiceTokenRecord {
  id: number;
  name: string;
  scope: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

interface ServiceTokenRow {
  id: number;
  name: string;
  token_hash: string;
  scope: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

const TOKEN_PREFIX = 'trnd_svc_';

export function hashServiceToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function serviceTokensTableExists(db: Database.Database): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'aero_service_tokens'")
    .get() as { name: string } | undefined;
  return row !== undefined;
}

/**
 * Crea un token y devuelve su valor en claro UNA vez: es el único momento en que existe fuera de la
 * memoria del llamador. Lo que queda guardado es el hash.
 */
export function createServiceToken(
  db: Database.Database,
  input: { name: string; scope?: string },
): { record: ServiceTokenRecord; token: string } {
  const token = TOKEN_PREFIX + randomBytes(32).toString('base64url');
  const createdAt = new Date().toISOString();
  const scope = input.scope ?? STOCK_SNAPSHOT_INGEST_SCOPE;
  const result = db
    .prepare(
      'INSERT INTO aero_service_tokens (name, token_hash, scope, created_at) VALUES (?, ?, ?, ?)',
    )
    .run(input.name, hashServiceToken(token), scope, createdAt);
  return {
    record: {
      id: Number(result.lastInsertRowid),
      name: input.name,
      scope,
      createdAt,
      lastUsedAt: null,
      revokedAt: null,
    },
    token,
  };
}

export function revokeServiceToken(db: Database.Database, name: string): boolean {
  const result = db
    .prepare(
      'UPDATE aero_service_tokens SET revoked_at = ? WHERE name = ? AND revoked_at IS NULL',
    )
    .run(new Date().toISOString(), name);
  return Number(result.changes) > 0;
}

export type ServiceTokenVerdict =
  | { ok: true; record: ServiceTokenRecord }
  | { ok: false; reason: 'missing' | 'unknown' | 'revoked' | 'scope' };

/**
 * Autentica el token presentado para un alcance. La comparación del hash es de tiempo constante
 * sobre el hash ya calculado: el token en claro nunca se compara ni se guarda.
 */
export function verifyServiceToken(
  db: Database.Database,
  presented: string | undefined,
  requiredScope: string,
): ServiceTokenVerdict {
  if (!presented) return { ok: false, reason: 'missing' };
  const hash = hashServiceToken(presented);
  const row = db
    .prepare('SELECT * FROM aero_service_tokens WHERE token_hash = ?')
    .get(hash) as ServiceTokenRow | undefined;
  if (!row) return { ok: false, reason: 'unknown' };
  const stored = Buffer.from(row.token_hash, 'hex');
  const candidate = Buffer.from(hash, 'hex');
  if (stored.length !== candidate.length || !timingSafeEqual(stored, candidate)) {
    return { ok: false, reason: 'unknown' };
  }
  if (row.revoked_at !== null) return { ok: false, reason: 'revoked' };
  if (row.scope !== requiredScope) return { ok: false, reason: 'scope' };
  return {
    ok: true,
    record: {
      id: row.id,
      name: row.name,
      scope: row.scope,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      revokedAt: row.revoked_at,
    },
  };
}

/** Marca la credencial como usada; se llama solo después de que la instantánea se ingirió bien. */
export function touchServiceToken(db: Database.Database, id: number): void {
  db.prepare('UPDATE aero_service_tokens SET last_used_at = ? WHERE id = ?')
    .run(new Date().toISOString(), id);
}

const STOCK_INGEST_RATE_WINDOW_MS = 60_000;
const STOCK_INGEST_RATE_MAX_PER_WINDOW = 30;
const ingestRateBuckets = new Map<number, { windowStart: number; count: number }>();

/**
 * El techo de publicaciones por token de servicio: un token legítimo publica cada cinco minutos,
 * así que treinta por minuto no estorba a nadie y corta un bucle descontrolado o un token filtrado.
 * La ventana es en memoria y por proceso, igual que el limitador de registro de la API.
 */
export function checkStockIngestRateLimit(
  tokenId: number,
  now: number = Date.now(),
): { allowed: boolean; retryAfterSeconds: number } {
  const bucket = ingestRateBuckets.get(tokenId);
  const fresh = !bucket || now - bucket.windowStart >= STOCK_INGEST_RATE_WINDOW_MS;
  const windowStart = fresh ? now : bucket.windowStart;
  const count = fresh ? 0 : bucket.count;
  if (count >= STOCK_INGEST_RATE_MAX_PER_WINDOW) {
    const remainingMs = windowStart + STOCK_INGEST_RATE_WINDOW_MS - now;
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)) };
  }
  ingestRateBuckets.set(tokenId, { windowStart, count: count + 1 });
  return { allowed: true, retryAfterSeconds: 0 };
}

/** Solo para tests: vacía las ventanas en memoria entre casos. */
export function resetStockIngestRateLimit(): void {
  ingestRateBuckets.clear();
}

/**
 * Guarda la instantánea que el agente publicó: saldos con el saldo derivado en el servidor, lotes
 * tal como vinieron y — si la lectura los trae — los asientos ENT_LAN del día al espejo de
 * movimientos, con la misma clave de deduplicación que usa el puente (un asiento ya espejado no se
 * duplica porque lo traiga también el agente).
 */
export function ingestStockSnapshot(
  db: Database.Database,
  body: StockSnapshotIngestBody,
  options: { rawHash: string },
): { snapshotId: number; balances: number; lots: number; movements: number; rawHash: string } {
  return db
    .transaction(() => {
      const { snapshotId, rawHash } = recordStockSnapshot(db, {
        source: 'in_situ_agent',
        capturedAt: body.capturedAt,
        balances: body.balances.map((balance) => ({
          productCode: balance.productCode,
          productName: balance.productName,
          unit: balance.unit ?? null,
          estQua: balance.estQua,
          estOut: balance.estOut,
          avgCost: balance.avgCost ?? null,
        })),
        lots: (body.lots ?? []).map((lot) => ({
          productCode: lot.productCode,
          lotCode: lot.lotCode,
          lotType: lot.lotType ?? null,
          quantity: lot.quantity ?? null,
          balance: lot.balance ?? null,
          madeOn: lot.madeOn ?? null,
          expiresOn: lot.expiresOn ?? null,
        })),
        rawHash: options.rawHash,
      });

      let movements = 0;
      if (body.movements && body.movements.length > 0) {
        const insert = db.prepare(
          `INSERT OR IGNORE INTO aero_movements
             (movement_date, ent_lan, product_code, product_desc, quantity, entry_date, operator_name, movement_type, synced_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const movement of body.movements ?? []) {
          const result = insert.run(
            movement.movementDate,
            movement.entLan,
            movement.productCode,
            movement.productDesc,
            movement.quantity,
            movement.entryDate,
            movement.operatorName,
            movement.movementType,
            body.capturedAt,
          );
          movements += Number(result.changes);
        }
      }

      return {
        snapshotId,
        balances: body.balances.length,
        lots: body.lots?.length ?? 0,
        movements,
        rawHash: rawHash ?? '',
      };
    })
    .immediate();
}
