import type Database from 'better-sqlite3';
import { log as auditLog } from '../audit/audit.service.js';

/**
 * Bloqueo de edición/borrado de registros que ya tocaron el ERP (Fase 3, 8A).
 *
 * Contrato común:
 * - Editar/borrar un lanzamiento de Masas o un movimiento de Salida (incluidas
 *   sus fotos) con claim de despacho activo, veredicto ERP `sent`/`partial` o
 *   conciliación por espejo (parcial o total) responde 409 `erp.locked`, con
 *   `details.reasons` nombrando cada causa (`claim-active`, `erp-sent`,
 *   `erp-partial`, `reconciled`, `reconciled-partial`).
 * - Ni el Administrador puede sin el flujo explícito: cabeceras
 *   `X-Admin-Override: true` + `X-Override-Reason: <motivo>`. Con ambas y rol
 *   Administrador la operación procede y queda auditada (`erp_lock_override`
 *   en `audit_logs`, con motivo, usuario, entidad y causas sorteadas).
 * - Override pedido por un no-administrador => 403 `erp.override_forbidden`.
 *   Administrador con override incompleto (sin `true` o motivo vacío/corto)
 *   => 400 `erp.override_reason_required`.
 * - El override solo sortea el bloqueo ERP: no reabre días pasados
 *   (`HISTORY_FROZEN` sigue absoluto) ni cambia la propiedad del registro.
 */

export const ERP_LOCK_ERROR_CODES = {
  LOCKED: 'erp.locked',
  OVERRIDE_FORBIDDEN: 'erp.override_forbidden',
  OVERRIDE_REASON_REQUIRED: 'erp.override_reason_required',
} as const;

export type ErpLockReason =
  | 'claim-active'
  | 'erp-sent'
  | 'erp-partial'
  | 'erp-uncertain'
  | 'reconciled'
  | 'reconciled-partial';

export type AdminOverrideParse =
  | { ok: true; override: { reason: string } | null }
  | { ok: false; status: 400 | 403; code: string; message: string };

const OVERRIDE_REASON_MIN_LENGTH = 3;
const OVERRIDE_REASON_MAX_LENGTH = 500;

function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string | null {
  const raw = headers[name];
  if (raw === undefined) return null;
  if (Array.isArray(raw)) return raw.length === 1 ? raw[0] : '';
  return raw;
}

/**
 * Lee el flujo de override de las cabeceras.
 *
 * Sin ninguna cabecera no hay override y la operación sigue su curso normal
 * (el bloqueo, si existe, responderá 409). Con alguna cabecera presente la
 * intención de sortear es explícita y se valida entera: un no-administrador
 * que la pide recibe 403 aunque el registro no esté bloqueado, para que el
 * flujo no se pueda ensayar contra registros libres.
 */
export function parseAdminOverride(
  headers: Record<string, string | string[] | undefined>,
  isAdmin: boolean,
): AdminOverrideParse {
  const flag = headerValue(headers, 'x-admin-override');
  const reason = headerValue(headers, 'x-override-reason');
  if (flag === null && reason === null) return { ok: true, override: null };

  if (!isAdmin) {
    return {
      ok: false,
      status: 403,
      code: ERP_LOCK_ERROR_CODES.OVERRIDE_FORBIDDEN,
      message: 'Somente um administrador pode alterar um registro já enviado ou conciliado com o ERP.',
    };
  }
  const trimmedReason = (reason ?? '').trim();
  if (
    (flag ?? '').trim().toLowerCase() !== 'true' ||
    trimmedReason.length < OVERRIDE_REASON_MIN_LENGTH ||
    trimmedReason.length > OVERRIDE_REASON_MAX_LENGTH
  ) {
    return {
      ok: false,
      status: 400,
      code: ERP_LOCK_ERROR_CODES.OVERRIDE_REASON_REQUIRED,
      message:
        'Para alterar um registro bloqueado pelo ERP, envie X-Admin-Override: true e X-Override-Reason com o motivo.',
    };
  }
  return { ok: true, override: { reason: trimmedReason } };
}

export class ErpLockedError extends Error {
  readonly code = 'ERP_LOCKED';
  readonly reasons: ErpLockReason[];
  constructor(reasons: ErpLockReason[]) {
    super(`Registro bloqueado pelo ERP: ${reasons.join(', ')}`);
    this.name = 'ErpLockedError';
    this.reasons = reasons;
  }
}

/**
 * Decide si una mutación puede seguir: sin causas de bloqueo siempre; con
 * causas, solo con override de administrador ya validado. Devuelve si el
 * override sorteó un bloqueo real (para auditar solo ese caso).
 */
export function assertErpUnlocked(
  reasons: readonly ErpLockReason[],
  override: { reason: string } | null,
): { bypassed: boolean } {
  if (reasons.length === 0) return { bypassed: false };
  if (override === null) throw new ErpLockedError([...reasons]);
  return { bypassed: true };
}

/** Audita el override que sorteó un bloqueo. Nunca lleva secretos: motivo, entidad y causas. */
export function auditErpLockOverride(db: Database.Database, input: {
  userId: number;
  entityType: string;
  entityId: number;
  operation: string;
  reason: string;
  lockReasons: readonly ErpLockReason[];
  ipAddress?: string;
}): void {
  auditLog(db, {
    userId: input.userId,
    action: 'erp_lock_override',
    entityType: input.entityType,
    entityId: input.entityId,
    ipAddress: input.ipAddress,
    details: {
      operation: input.operation,
      reason: input.reason,
      lockReasons: [...input.lockReasons],
    },
  });
}
