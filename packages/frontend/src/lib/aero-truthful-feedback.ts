import type { AeroBatchOutcome } from './aero-feedback';
import {
  aeroMissingSetupField,
  aeroSafeEndpointLabel,
  type AeroBridgeErrorDetail,
  type AeroSettings,
} from './aero-integration';

export type AeroTranslate = (key: string, options?: Record<string, unknown>) => string;

function errorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && code.trim() ? code.trim().toUpperCase() : null;
}

function errorStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' && Number.isInteger(status) ? status : null;
}

function isNetworkFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const text = `${error.name} ${error.message}`.toLowerCase();
  return (
    text.includes('failed to fetch') ||
    text.includes('networkerror') ||
    text.includes('network error') ||
    text.includes('load failed')
  );
}

/** Names the one configuration field that is actually missing. */
export function aeroMissingSetupMessage(
  settings: Pick<AeroSettings, 'wsUrl' | 'username' | 'hasPassword'> | null | undefined,
  t: AeroTranslate,
): string | null {
  const missing = aeroMissingSetupField(settings);
  if (!missing) return null;
  if (missing === 'url') return t('aeroFeedback.missingUrl');
  if (missing === 'username') return t('aeroFeedback.missingUsername');
  return t('aeroFeedback.missingPassword');
}

const TICKET_CODE_KEYS: Record<string, string> = {
  AERO_BRIDGE_ALREADY_SENT: 'aeroFeedback.ticket.alreadySent',
  AERO_BRIDGE_UNCERTAIN: 'aeroFeedback.ticket.uncertain',
  SALIDA_ERP_UNCERTAIN: 'aeroFeedback.ticket.uncertain',
  AERO_BRIDGE_IN_FLIGHT: 'aeroFeedback.ticket.inFlight',
  AERO_BRIDGE_FORBIDDEN: 'aeroFeedback.ticket.forbidden',
  AERO_BRIDGE_INVALID_ACTION: 'aeroFeedback.ticket.invalidAction',
  AERO_BRIDGE_INVALID_PAYLOADS: 'aeroFeedback.ticket.invalidPayloads',
  AERO_BRIDGE_INVALID_CALLBACK: 'aeroFeedback.ticket.invalidCallback',
  AERO_VAULT_NOT_CONFIGURED: 'aeroFeedback.ticket.vaultNotConfigured',
  AERO_VAULT_INVALID_SETTINGS: 'aeroFeedback.ticket.vaultInvalidSettings',
  AERO_VAULT_PASSWORD_REQUIRED: 'aeroFeedback.missingPassword',
  AERO_TICKET_MISSING: 'aeroFeedback.ticket.missing',
  AERO_TICKET_NOT_FOUND: 'aeroFeedback.ticket.notFound',
  AERO_TICKET_UNUSABLE: 'aeroFeedback.ticket.unusable',
  AERO_TICKET_TOO_LARGE: 'aeroFeedback.ticket.tooLarge',
  AERO_TICKET_RESULT_NOT_FOUND: 'aeroFeedback.bridge.resultNotFound',
  AERO_TICKET_RESULT_CONFLICT: 'aeroFeedback.ticket.resultConflict',
  AERO_BRIDGE_INVALID_DESTINATION: 'aeroFeedback.ticket.invalidDestination',
  AERO_TICKET_RESULT_NOT_REDEEMED: 'aeroFeedback.ticket.resultNotRedeemed',
  AERO_TICKET_RESULT_EXPIRED: 'aeroFeedback.ticket.resultExpired',
  AERO_MOVEMENTS_PROVENANCE_REQUIRED: 'aeroFeedback.movements.provenanceRequired',
  AERO_MOVEMENTS_RAW_INVALID: 'aeroFeedback.movements.rawInvalid',
  AERO_MOVEMENTS_ATTEMPT_NOT_FOUND: 'aeroFeedback.movements.attemptNotFound',
  AERO_MOVEMENTS_ATTEMPT_EXPIRED: 'aeroFeedback.movements.attemptExpired',
  AERO_MOVEMENTS_ATTEMPT_CONFLICT: 'aeroFeedback.movements.attemptConflict',
  AERO_MOVEMENTS_ATTEMPT_FORBIDDEN: 'aeroFeedback.movements.attemptForbidden',
  AERO_MOVEMENTS_NOT_MIGRATED: 'aeroFeedback.movements.notMigrated',
  INVALID_MOVEMENTS: 'aeroFeedback.movements.invalid',
  INVALID_DATE_FORMAT: 'aeroFeedback.movements.invalidDate',
  MASSAS_SEAT_MISMATCH: 'aeroFeedback.movements.seatMismatch',
  // Client-side ticket validation: Scriptable was never opened, the ERP was never called.
  BRIDGE_UNTRUSTED_TICKET_URL: 'aeroFeedback.bridge.untrustedTicketUrl',
  BRIDGE_TICKET_INVALID: 'aeroFeedback.bridge.ticketInvalid',
  BRIDGE_ENVELOPE_REJECTED: 'aeroFeedback.bridge.envelopeRejected',
};

/**
 * A ticket refusal with its real cause.
 *
 * Only `AERO_TICKET_UNUSABLE` may be described as an expired/used ticket. Permission, claim, vault and
 * payload refusals are different facts and lead to different operator actions.
 */
export function aeroTicketErrorMessage(
  error: unknown,
  t: AeroTranslate,
  subject?: string | null,
): string {
  const prefix = subject?.trim() ? `${subject.trim()}: ` : '';
  if (isNetworkFailure(error)) return `${prefix}${t('aeroFeedback.ticket.network')}`;
  const code = errorCode(error);
  if (code && TICKET_CODE_KEYS[code]) return `${prefix}${t(TICKET_CODE_KEYS[code])}`;
  const status = errorStatus(error);
  if (code) return `${prefix}${t('aeroFeedback.ticket.unknownCode', { code })}`;
  if (status) return `${prefix}${t('aeroFeedback.ticket.http', { status })}`;
  return `${prefix}${t('aeroFeedback.ticket.unknown')}`;
}

/** O host respondeu e o ERP recusou por deadlock (-913): não é host inacessível. */
export function isAeroDeadlockDetail(detail: string | null | undefined): boolean {
  return typeof detail === 'string' && (/-913\b/.test(detail) || /deadlock/i.test(detail));
}

export interface AeroBridgeErrorInput extends AeroBridgeErrorDetail {
  code?: string | null;
  message?: string | null;
}

const BRIDGE_CODE_KEYS: Record<string, string> = {
  wifi_required: 'aeroFeedback.bridge.unreachable',
  erp_unreachable: 'aeroFeedback.bridge.unreachable',
  unreachable: 'aeroFeedback.bridge.unreachable',
  erp_timeout: 'aeroFeedback.bridge.timeout',
  timeout: 'aeroFeedback.bridge.timeout',
  erp_http_error: 'aeroFeedback.bridge.http',
  bridge_unreadable: 'aeroFeedback.bridge.unreadable',
  movements_unreadable: 'aeroFeedback.bridge.movementsUnreadable',
  movements_side_failed: 'aeroFeedback.bridge.movementsSideFailed',
  ticket_redeem_failed: 'aeroFeedback.bridge.ticketRedeemFailed',
  ticket_missing: 'aeroFeedback.bridge.ticketMissing',
  result_not_stored: 'aeroFeedback.bridge.resultNotStored',
  result_not_found: 'aeroFeedback.bridge.resultNotFound',
  result_read_failed: 'aeroFeedback.bridge.resultReadFailed',
  read_omitted_too_large: 'aeroFeedback.bridge.readOmittedTooLarge',
  mixed_content: 'aeroFeedback.bridge.mixedContent',
  blocked_mixed_content: 'aeroFeedback.bridge.mixedContent',
  expired_ticket: 'aeroFeedback.bridge.expiredTicket',
  ticket_expired: 'aeroFeedback.bridge.expiredTicket',
  bridge_envelope_rejected: 'aeroFeedback.bridge.envelopeRejected',
  bridge_untrusted_ticket_url: 'aeroFeedback.bridge.untrustedTicketUrl',
  bridge_ticket_invalid: 'aeroFeedback.bridge.ticketInvalid',
  bridge_attempt_mismatch: 'aeroFeedback.bridge.attemptMismatch',
};

/** The bridge failure, with only safe context: endpoint label, HTTP status, body position and side. */
export function aeroBridgeErrorMessage(
  input: AeroBridgeErrorInput,
  t: AeroTranslate,
  options: { subject?: string | null; endpoint?: string | null; write?: boolean } = {},
): string {
  const code = (input.code ?? '').trim().toLowerCase();
  const lines: string[] = [];
  if (options.subject?.trim()) lines.push(options.subject.trim());
  const deadlock = isAeroDeadlockDetail(input.message);
  lines.push(t(deadlock ? 'aeroFeedback.bridge.deadlock' : (BRIDGE_CODE_KEYS[code] ?? 'aeroFeedback.bridge.unknown')));

  const endpoint = aeroSafeEndpointLabel(input.endpoint ?? options.endpoint);
  if (endpoint) lines.push(t('aeroFeedback.context.endpoint', { endpoint }));
  if (input.httpStatus) lines.push(t('aeroFeedback.context.httpStatus', { status: input.httpStatus }));
  if (typeof input.bodyIndex === 'number') {
    lines.push(t('aeroFeedback.context.bodyIndex', { index: input.bodyIndex + 1 }));
  }
  if (input.side) {
    lines.push(
      t(input.side === 'S' ? 'aeroFeedback.context.sideExits' : 'aeroFeedback.context.sideEntries'),
    );
  }
  const detail = input.message?.trim();
  // The legacy bridge sentence is already the unreachable verdict; repeating it adds no truth.
  if (detail && code !== 'wifi_required' && !lines.includes(detail)) {
    lines.push(t('aeroFeedback.context.detail', { detail: detail.slice(0, 240) }));
  }
  // Envelope/untrusted-ticket rejections happen before any ERP call: never uncertain.
  const neverCalledErp = ['bridge_envelope_rejected', 'bridge_untrusted_ticket_url', 'bridge_ticket_invalid'].includes(code);
  if (!neverCalledErp && (input.uncertain || (options.write && ['wifi_required', 'erp_unreachable', 'erp_timeout', 'timeout', 'result_not_stored', 'result_not_found', 'result_read_failed'].includes(code)))) {
    lines.push(t('aeroFeedback.context.uncertainWrite'));
  }
  return lines.join('\n');
}

/**
 * Product-by-product batch truth.
 *
 * `labels[index]` is the product/quantity/operator text the page sent. Accepted products are named,
 * refused products keep their own ERP/bridge sentence, and positions a legacy bridge never answered
 * are said to be unanswered instead of being silently counted as refused by the ERP.
 */
export function aeroBatchDetailLines(
  batch: AeroBatchOutcome,
  labels: readonly string[],
  t: AeroTranslate,
): string[] {
  const label = (index: number) => labels[index]?.trim() || `#${index + 1}`;
  const accepted = batch.items.filter((item) => item.ok).map((item) => label(item.index));
  const lines: string[] = [];
  if (accepted.length > 0) {
    lines.push(t('aeroFeedback.batch.accepted', { products: accepted.join('; ') }));
  }
  for (const item of batch.items) {
    if (item.ok) continue;
    if (!item.answered) {
      lines.push(t('aeroFeedback.batch.unanswered', { product: label(item.index) }));
      continue;
    }
    const detail =
      item.message?.trim() ||
      item.detail?.trim() ||
      (item.code ? t('aeroFeedback.batch.itemCode', { code: item.code }) : null) ||
      t('aeroFeedback.batch.noDetail');
    const http = item.httpStatus ? ` · HTTP ${item.httpStatus}` : '';
    lines.push(
      t('aeroFeedback.batch.failedItem', { product: label(item.index), detail: `${detail}${http}` }),
    );
    if (isAeroDeadlockDetail(item.message) || isAeroDeadlockDetail(item.detail)) {
      lines.push(t('aeroFeedback.bridge.deadlock'));
    }
    if (item.uncertain) lines.push(t('aeroFeedback.context.uncertainWrite'));
  }
  if (batch.legacyIncomplete) lines.push(t('aeroFeedback.batch.legacyIncomplete'));
  return lines;
}

export function aeroBatchMessage(
  batch: AeroBatchOutcome,
  labels: readonly string[],
  t: AeroTranslate,
  headline: string,
): string {
  return [headline, ...aeroBatchDetailLines(batch, labels, t)].join('\n');
}

/**
 * Non-blocking warning when the installed Scriptable copy is not v2.3.0.
 *
 * Absence of aero_bridge means a pre-2.3.0 copy answered: it still works with the ticketUrl
 * deep link and the compatible envelope, but it does not pin destinations, so the operator is
 * told to re-copy the bridge without the result being treated as a failure.
 */
export function aeroBridgeVersionWarning(
  callback: { bridgeVersion?: string } | null | undefined,
  t: AeroTranslate,
): string | null {
  if (!callback) return null;
  return callback.bridgeVersion === '2.3.0' ? null : t('aeroFeedback.bridge.outdated');
}

export function withAeroBridgeVersionWarning(
  message: string,
  callback: { bridgeVersion?: string } | null | undefined,
  t: AeroTranslate,
): string {
  const warning = aeroBridgeVersionWarning(callback, t);
  return warning && !message.includes(warning) ? `${message}\n${warning}` : message;
}
