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
 * - Regla de Wilkin (21/12/2026): con asiento presente en el ERP el bloqueo es
 *   ABSOLUTO y ni el override de Administrador lo sortea. Son las causas
 *   `reconciled` y `reconciled-partial` (el espejo trae el asiento) y
 *   `erp-confirmed` (la unidad de despacho quedó confirmada por el ERP, con
 *   su asiento grabado aunque el espejo aún no lo muestre). Editar o borrar
 *   ese registro dejaría el libro local contando otra cosa que la empresa.
 *   El error lo dice: `ErpLockedError.absolute` y la respuesta 409 lleva
 *   `details.absolute: true` para que cada cliente lo muestre sin diálogo de
 *   desbloqueo.
 * - Ampliación de la misma regla (Wilkin, 21/12/2026): también son absolutas
 *   `erp-sent` y `erp-partial`. El lanzamiento importado de Masas ES el
 *   asiento (`ent_lan` propio) aunque el espejo ya no lo traiga, y el
 *   veredicto `sent`/`partial` de Salida es la palabra registrada del viaje:
 *   el ERP aceptó todo o parte del movimiento. Sin asiento probado solo
 *   quedan `claim-active` (viaje en curso, sin desenlace) y `erp-uncertain`
 *   (resultado desconocido y sin verificar), y solo para esas dos causas
 *   conserva el Administrador el override auditado.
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
  | 'erp-confirmed'
  | 'reconciled'
  | 'reconciled-partial';

/**
 * Causas con asiento presente en el ERP: bloqueo absoluto, sin override
 * posible (regla de Wilkin, 21/12/2026, con su ampliación del mismo día).
 * `reconciled`/`reconciled-partial` lo prueban con el espejo, `erp-confirmed`
 * con la unidad de despacho, `erp-sent` con el propio asiento importado de
 * Masas o el veredicto registrado de Salida, y `erp-partial` con el veredicto
 * que ya aceptó parte del movimiento. Fuera de la lista solo quedan los
 * estados en los que el asiento todavía no es un hecho —un viaje en curso
 * (`claim-active`) o un resultado incierto sin verificar (`erp-uncertain`)—
 * y ahí el Administrador sí puede asumir la corrección con motivo auditado.
 */
export const ABSOLUTE_ERP_LOCK_REASONS: ReadonlySet<ErpLockReason> = new Set([
  'erp-sent',
  'erp-partial',
  'erp-confirmed',
  'reconciled',
  'reconciled-partial',
]);

/** Las causas absolutas presentes en una lista de bloqueo, en el orden dado. */
export function absoluteErpLockReasons(reasons: readonly ErpLockReason[]): ErpLockReason[] {
  return reasons.filter((reason) => ABSOLUTE_ERP_LOCK_REASONS.has(reason));
}

/** Clasificación aditiva que cada DTO publica para que el cliente no reinterprete las causas. */
export interface ErpLockSummary {
  reason: ErpLockReason;
  absolute: boolean;
}

/**
 * Resume las causas de un registro: null si no hay bloqueo; una causa absoluta manda como motivo, de modo que
 * el cliente que sólo dibuja `reason` tampoco ofrezca el override cuando ya hay asiento en el ERP.
 */
export function erpLockSummary(reasons: readonly ErpLockReason[]): ErpLockSummary | null {
  if (reasons.length === 0) return null;
  const absolute = absoluteErpLockReasons(reasons);
  return { reason: absolute[0] ?? reasons[0], absolute: absolute.length > 0 };
}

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
  /** Causas con asiento presente en el ERP: si hay alguna, ni el override pasa. */
  readonly absoluteReasons: ErpLockReason[];
  readonly absolute: boolean;
  constructor(reasons: ErpLockReason[]) {
    super(`Registro bloqueado pelo ERP: ${reasons.join(', ')}`);
    this.name = 'ErpLockedError';
    this.reasons = reasons;
    this.absoluteReasons = absoluteErpLockReasons(reasons);
    this.absolute = this.absoluteReasons.length > 0;
  }
}

/**
 * Decide si una mutación puede seguir: sin causas de bloqueo siempre; con
 * causas sorteables, solo con override de administrador ya validado; con
 * alguna causa absoluta (asiento presente en el ERP), nunca, ni con
 * override. Devuelve si el override sorteó un bloqueo real (para auditar
 * solo ese caso).
 */
export function assertErpUnlocked(
  reasons: readonly ErpLockReason[],
  override: { reason: string } | null,
): { bypassed: boolean } {
  if (reasons.length === 0) return { bypassed: false };
  if (absoluteErpLockReasons(reasons).length > 0) throw new ErpLockedError([...reasons]);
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
