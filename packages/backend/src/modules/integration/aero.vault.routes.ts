import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { apiError } from '../../utils/api-error.js';
import { claimLaunchesForDispatch } from '../massas/massas-dispatch.service.js';
import { claimSalidaMovement } from '../salida/salida-dispatch.service.js';
import { requireRole } from '../auth/auth.middleware.js';
import { verifyAdminReauth, verifyOwnReauth } from '../auth/reauth.service.js';
import { log as auditLog } from '../audit/audit.service.js';
import { optionalVaultKey } from './vault.crypto.js';
import {
  AERO_BRIDGE_ERROR_CODES,
  AERO_BRIDGE_RESULT_MAX_BYTES,
  AERO_TICKET_ERROR_CODES,
  AERO_VAULT_ERROR_CODES,
  AeroAdminVaultSettingsBodySchema,
  AeroBridgeTicketResultBodySchema,
  isBridgeAction,
  parseAeroBridgeTicketRequest,
} from './aero.vault.schema.js';
import {
  aeroVaultSettingsRow,
  deleteAeroVaultSettings,
  readAeroVaultCredentials,
  readAeroVaultSettings,
  saveAeroVaultSettings,
} from './aero.settings.service.js';
import {
  BRIDGE_TICKET_HEADER,
  issueBridgeTicket,
  newAeroAttemptId,
  readLastBridgeTicketResult,
  redeemBridgeTicket,
  resolveBridgeCallbackUrl,
  resolvePublicAppUrl,
  storeBridgeTicketResult,
  type RedeemBridgeTicketResult,
} from './aero.tickets.service.js';
import { normalizePinnedWsUrl, PLANT_WS_URL, PRODUCTION_PUBLIC_ORIGIN } from './aero.bridge-security.js';
import { recordDispatchUnits } from './aero.dispatch-units.service.js';

const UNCERTAIN_MESSAGE =
  'Este envio pode já ter sido gravado no ERP e ainda não foi verificado. ' +
  'Verifique no ERP antes de reenviar, para não duplicar.';
import {
  AeroPayloadError,
  buildMassasPayloadPlan,
  buildMovementsPayloadPlan,
  buildSalidaPayloadPlan,
  buildTestPayloadPlan,
  type AeroPayloadPlan,
} from './aero.payloads.service.js';

/**
 * Cofre ERP por operario y tickets de puente de un solo uso.
 *
 * El cliente declara intención (grupos/items/fecha/lados); el servidor construye los
 * payloads desde filas locales, reclama atado al attempt y recién entonces acuña.
 * Canje y resultado usan el ticket como credencial, sin sesión.
 */

const VAULT_NOT_CONFIGURED_MESSAGE =
  'El cofre del ERP no está configurado en el servidor: falta AERO_VAULT_KEY o no es válida. ' +
  'Genere una con `openssl rand -base64 32`, cárguela en el entorno de la API y vuelva a intentar.';
const VAULT_UNREADABLE_MESSAGE =
  'La contraseña guardada del ERP no se puede descifrar con la clave actual del servidor. ' +
  'Revise AERO_VAULT_KEY y, si cambió, vuelva a guardar la contraseña desde el panel.';
const VAULT_EMPTY_MESSAGE =
  'Todavía no hay contraseña del ERP guardada en el servidor. ' +
  'Guárdela una vez desde el panel de integración antes de generar el ticket.';
const INVALID_SETTINGS_MESSAGE =
  `La configuración del ERP no es válida: la URL debe ser exactamente ${PLANT_WS_URL} y el usuario no puede quedar vacío.`;
const PASSWORD_REQUIRED_MESSAGE =
  'Falta la contraseña del ERP: es la primera vez que se guarda esta configuración y no hay una anterior. ' +
  'Escríbala para guardarla cifrada en el servidor.';
const INVALID_ACTION_MESSAGE = 'La acción del Atajo no es válida: use entrada, entrada_lote, saida, movimentos o test.';
const INVALID_INTENT_MESSAGE =
  'La intención del Atajo no es válida: entrada lleva un launchGroups, entrada_lote de 2 a 8 grupos, ' +
  'saida movementId con 1 a 8 itemIds, movimentos date con sides, y test no lleva payload.';
const INVALID_CALLBACK_MESSAGE =
  'El destino de vuelta del Atajo no es válido: debe ser una ruta permitida de esta misma aplicación.';
const INVALID_DESTINATION_MESSAGE =
  `El destino del puente no es el fijado (${PRODUCTION_PUBLIC_ORIGIN} y ${PLANT_WS_URL}); corrija la configuración antes de generar o canjear el ticket.`;
const TICKET_MISSING_MESSAGE = 'Falta el ticket de un solo uso: el Atajo tiene que enviarlo en la cabecera X-Trindade-Ticket.';
const TICKET_NOT_FOUND_MESSAGE = 'Este ticket no existe. Vuelva a la página de lanzamiento y genere uno nuevo.';
const TICKET_UNUSABLE_MESSAGE = 'Este ticket ya se usó o venció (dura 120 segundos). Vuelva a la página de lanzamiento y genere uno nuevo.';

function vaultKeyForRequest(): Buffer | null {
  try {
    return optionalVaultKey();
  } catch {
    return null;
  }
}
function vaultNotConfigured(reply: FastifyReply) {
  return reply.status(503).send(apiError(VAULT_NOT_CONFIGURED_MESSAGE, AERO_VAULT_ERROR_CODES.NOT_CONFIGURED));
}
function bridgeTicketFromHeaders(headers: Record<string, string | string[] | undefined>): string | null {
  const raw = headers[BRIDGE_TICKET_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const token = typeof value === 'string' ? value.trim() : '';
  return token === '' ? null : token;
}

const testTicketAttempts = new Map<number, number[]>();
const TEST_TICKET_LIMIT = 30;
const TEST_TICKET_WINDOW_MS = 15 * 60_000;
const credentialSyncAttempts = new Map<number, number[]>();
const CREDENTIAL_SYNC_LIMIT = 60;
const CREDENTIAL_SYNC_WINDOW_MS = 15 * 60_000;

export async function aeroVaultRoutes(fastify: FastifyInstance) {
  const operatorGuard: preHandlerHookHandler[] = [
    fastify.authenticate,
    requireRole('Administrador', 'Trabalhador'),
  ];

  fastify.get('/settings', { preHandler: operatorGuard }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (vaultKeyForRequest() === null) return vaultNotConfigured(reply);
    return reply.send(readAeroVaultSettings(fastify.db, request.user!.sub));
  });

  // Cada cuenta cambia/borra su propia credencial ERP, reautenticada con su
  // contraseña de cuenta actual (`current_password`). Leer el cofre nunca
  // devuelve la contraseña; el admin puede colocar la de un trabajador abajo.
  async function requireVaultReauth(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
    const body = (request.body ?? {}) as { current_password?: unknown };
    const outcome = await verifyOwnReauth(
      fastify.db,
      { sub: request.user!.sub, role: request.user!.role },
      body.current_password,
    );
    if (!outcome.ok) {
      if (outcome.retryAfterSeconds) reply.header('Retry-After', String(outcome.retryAfterSeconds));
      reply.status(outcome.status).send(apiError(outcome.message, outcome.code));
      return false;
    }
    return true;
  }

  fastify.put('/settings', { preHandler: operatorGuard }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await requireVaultReauth(request, reply))) return reply;
    const key = vaultKeyForRequest();
    if (key === null) return vaultNotConfigured(reply);
    const saved = saveAeroVaultSettings(fastify.db, request.user!.sub, request.body, key);
    if (!saved.ok) {
      const message = saved.code === AERO_VAULT_ERROR_CODES.PASSWORD_REQUIRED ? PASSWORD_REQUIRED_MESSAGE : INVALID_SETTINGS_MESSAGE;
      return reply.status(400).send(apiError(message, saved.code));
    }
    // Auditoría sin secretos: quién, qué usuario ERP y qué versión del cofre.
    // Ni la contraseña ERP ni la de cuenta entran en el detalle.
    try {
      auditLog(fastify.db, {
        userId: request.user!.sub,
        action: 'erp_vault_update',
        entityType: 'aero_vault',
        entityId: request.user!.sub,
        ipAddress: request.ip,
        details: { erpUsername: saved.settings.username, vaultVersion: saved.settings.vaultVersion },
      });
    } catch (err) {
      request.log.warn({ err, userId: request.user!.sub }, 'Vault update audit record could not be persisted');
    }
    return reply.send(saved.settings);
  });

  fastify.delete('/settings', { preHandler: operatorGuard }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await requireVaultReauth(request, reply))) return reply;
    deleteAeroVaultSettings(fastify.db, request.user!.sub);
    try {
      auditLog(fastify.db, {
        userId: request.user!.sub,
        action: 'erp_vault_delete',
        entityType: 'aero_vault',
        entityId: request.user!.sub,
        ipAddress: request.ip,
      });
    } catch (err) {
      request.log.warn({ err, userId: request.user!.sub }, 'Vault delete audit record could not be persisted');
    }
    return reply.status(204).send();
  });

  // Android del propio trabajador: al login/sync recibe su credencial por
  // HTTPS autenticado y la guarda cifrada local en su namespace. Nunca la de
  // otra cuenta; no-store y rate limit. Auditoría sin valores.
  fastify.get('/settings/credential', { preHandler: operatorGuard }, async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'no-store');
    const userId = request.user!.sub;
    const nowMs = Date.now();
    const attempts = (credentialSyncAttempts.get(userId) ?? []).filter((at) => nowMs - at <= CREDENTIAL_SYNC_WINDOW_MS);
    if (attempts.length >= CREDENTIAL_SYNC_LIMIT) {
      credentialSyncAttempts.set(userId, attempts);
      reply.header('Retry-After', String(Math.ceil((attempts[0] + CREDENTIAL_SYNC_WINDOW_MS - nowMs) / 1000)));
      return reply.status(429).send(apiError(
        'Muitas sincronizações da credencial do ERP. Aguarde alguns minutos e tente de novo.',
        'AERO_VAULT_SYNC_RATE_LIMITED',
      ));
    }
    attempts.push(nowMs);
    credentialSyncAttempts.set(userId, attempts);
    const key = vaultKeyForRequest();
    if (key === null) return vaultNotConfigured(reply);
    const settings = readAeroVaultSettings(fastify.db, userId);
    if (!settings.configured) {
      return reply.send({
        configured: false,
        wsUrl: null,
        username: null,
        password: null,
        vaultVersion: null,
        updatedAt: null,
      });
    }
    let credentials;
    try {
      credentials = readAeroVaultCredentials(fastify.db, userId, key);
    } catch {
      return reply.status(503).send(apiError(VAULT_UNREADABLE_MESSAGE, AERO_VAULT_ERROR_CODES.NOT_CONFIGURED));
    }
    if (!credentials) {
      return reply.send({
        configured: false,
        wsUrl: null,
        username: null,
        password: null,
        vaultVersion: null,
        updatedAt: null,
      });
    }
    try {
      auditLog(fastify.db, {
        userId,
        action: 'erp_vault_credential_sync',
        entityType: 'aero_vault',
        entityId: userId,
        ipAddress: request.ip,
        details: { vaultVersion: settings.vaultVersion },
      });
    } catch (err) {
      request.log.warn({ err, userId }, 'Vault credential sync audit record could not be persisted');
    }
    return reply.send({
      configured: true,
      wsUrl: credentials.wsUrl,
      username: credentials.username,
      password: credentials.password,
      vaultVersion: settings.vaultVersion,
      updatedAt: settings.updatedAt,
    });
  });

  function targetUserId(request: FastifyRequest): number | null {
    const targetId = Number.parseInt((request.params as { userId: string }).userId, 10);
    return Number.isInteger(targetId) && targetId > 0 ? targetId : null;
  }

  function targetExists(targetId: number): boolean {
    return fastify.db.prepare('SELECT id FROM users WHERE id = ?').get(targetId) !== undefined;
  }

  // Estado para el modal admin: configurada/no y usuario ERP, nunca la senha.
  fastify.get('/settings/users/:userId', { preHandler: operatorGuard }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.user!.role !== 'Administrador') {
      return reply.status(403).send(apiError(
        'Somente um administrador pode ver a credencial do ERP de outra conta.',
        'auth.admin_required',
      ));
    }
    const targetId = targetUserId(request);
    if (targetId === null) return reply.status(400).send(apiError('Invalid user ID', 'AERO_VAULT_INVALID_USER'));
    if (!targetExists(targetId)) return reply.status(404).send(apiError('User not found', 'AERO_VAULT_USER_NOT_FOUND'));
    if (vaultKeyForRequest() === null) return vaultNotConfigured(reply);
    return reply.send(readAeroVaultSettings(fastify.db, targetId));
  });

  // Admin coloca/cambia usuario+senha Aero32 del trabajador tras reauth admin.
  // Se guarda cifrada en el vault del trabajador; vaultVersion sube e invalida
  // tickets pendientes. Senha vacía conserva la guardada; primera vez exige.
  fastify.put('/settings/users/:userId', { preHandler: operatorGuard }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = (request.body ?? {}) as { current_password?: unknown };
    const outcome = await verifyAdminReauth(
      fastify.db,
      { sub: request.user!.sub, role: request.user!.role },
      body.current_password,
    );
    if (!outcome.ok) {
      if (outcome.retryAfterSeconds) reply.header('Retry-After', String(outcome.retryAfterSeconds));
      return reply.status(outcome.status).send(apiError(outcome.message, outcome.code));
    }
    const targetId = targetUserId(request);
    if (targetId === null) return reply.status(400).send(apiError('Invalid user ID', 'AERO_VAULT_INVALID_USER'));
    if (!targetExists(targetId)) return reply.status(404).send(apiError('User not found', 'AERO_VAULT_USER_NOT_FOUND'));
    const parsed = AeroAdminVaultSettingsBodySchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send(apiError(INVALID_SETTINGS_MESSAGE, AERO_VAULT_ERROR_CODES.INVALID_SETTINGS));
    const key = vaultKeyForRequest();
    if (key === null) return vaultNotConfigured(reply);
    const saved = saveAeroVaultSettings(fastify.db, targetId, {
      wsUrl: PLANT_WS_URL,
      username: parsed.data.username,
      password: parsed.data.password,
      current_password: parsed.data.current_password,
    }, key);
    if (!saved.ok) {
      const message = saved.code === AERO_VAULT_ERROR_CODES.PASSWORD_REQUIRED ? PASSWORD_REQUIRED_MESSAGE : INVALID_SETTINGS_MESSAGE;
      return reply.status(400).send(apiError(message, saved.code));
    }
    try {
      auditLog(fastify.db, {
        userId: request.user!.sub,
        action: 'erp_vault_admin_update',
        entityType: 'aero_vault',
        entityId: targetId,
        ipAddress: request.ip,
        details: { erpUsername: saved.settings.username, vaultVersion: saved.settings.vaultVersion },
      });
    } catch (err) {
      request.log.warn({ err, userId: request.user!.sub }, 'Vault admin update audit record could not be persisted');
    }
    return reply.send(saved.settings);
  });

  // Reset admin de la credencial ERP de otra cuenta: borra su cofre sin ver
  // el valor. Exige Administrador reautenticado; el trabajador la vuelve a
  // configurar con su propio usuario/senha Aero32.
  fastify.delete('/settings/users/:userId', { preHandler: operatorGuard }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = (request.body ?? {}) as { current_password?: unknown };
    const outcome = await verifyAdminReauth(
      fastify.db,
      { sub: request.user!.sub, role: request.user!.role },
      body.current_password,
    );
    if (!outcome.ok) {
      if (outcome.retryAfterSeconds) reply.header('Retry-After', String(outcome.retryAfterSeconds));
      return reply.status(outcome.status).send(apiError(outcome.message, outcome.code));
    }
    const targetId = Number.parseInt((request.params as { userId: string }).userId, 10);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      return reply.status(400).send(apiError('Invalid user ID', 'AERO_VAULT_INVALID_USER'));
    }
    const target = fastify.db.prepare('SELECT id FROM users WHERE id = ?').get(targetId);
    if (!target) return reply.status(404).send(apiError('User not found', 'AERO_VAULT_USER_NOT_FOUND'));
    deleteAeroVaultSettings(fastify.db, targetId);
    try {
      auditLog(fastify.db, {
        userId: request.user!.sub,
        action: 'erp_vault_admin_reset',
        entityType: 'aero_vault',
        entityId: targetId,
        ipAddress: request.ip,
      });
    } catch (err) {
      request.log.warn({ err, userId: request.user!.sub }, 'Vault admin reset audit record could not be persisted');
    }
    return reply.status(204).send();
  });

  fastify.post('/bridge-tickets', { preHandler: operatorGuard }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = parseAeroBridgeTicketRequest(request.body);
    if (!parsed.ok) {
      const messages: Record<string, string> = {
        [AERO_BRIDGE_ERROR_CODES.INVALID_ACTION]: INVALID_ACTION_MESSAGE,
        [AERO_BRIDGE_ERROR_CODES.INVALID_PAYLOADS]: INVALID_INTENT_MESSAGE,
        [AERO_BRIDGE_ERROR_CODES.INVALID_CALLBACK]: INVALID_CALLBACK_MESSAGE,
      };
      return reply.status(400).send(apiError(messages[parsed.code] ?? INVALID_INTENT_MESSAGE, parsed.code));
    }
    const vaultKey = vaultKeyForRequest();
    if (vaultKey === null) return vaultNotConfigured(reply);

    const userId = request.user!.sub;
    const isAdmin = request.user?.role === 'Administrador';
    const intent = parsed.request;
    const testCredential = intent.action === 'test' ? intent.testCredential : undefined;
    const testTargetUserId = intent.action === 'test' ? intent.targetUserId : undefined;
    let storedTestCredential: { username: string; password: string } | undefined;
    if (intent.action === 'test') {
      const nowMs = Date.now();
      const attempts = (testTicketAttempts.get(userId) ?? []).filter((at) => nowMs - at <= TEST_TICKET_WINDOW_MS);
      if (attempts.length >= TEST_TICKET_LIMIT) {
        testTicketAttempts.set(userId, attempts);
        reply.header('Retry-After', String(Math.ceil((attempts[0] + TEST_TICKET_WINDOW_MS - nowMs) / 1000)));
        return reply.status(429).send(apiError(
          'Muitos testes de conexão seguidos. Aguarde alguns minutos e tente de novo.',
          'AERO_TEST_RATE_LIMITED',
        ));
      }
      attempts.push(nowMs);
      testTicketAttempts.set(userId, attempts);
      if (testTargetUserId !== undefined) {
        const outcome = await verifyAdminReauth(
          fastify.db,
          { sub: userId, role: request.user!.role },
          testCredential?.current_password ?? intent.current_password,
        );
        if (!outcome.ok) {
          if (outcome.retryAfterSeconds) reply.header('Retry-After', String(outcome.retryAfterSeconds));
          return reply.status(outcome.status).send(apiError(outcome.message, outcome.code));
        }
        if (!targetExists(testTargetUserId)) {
          return reply.status(404).send(apiError('User not found', 'AERO_VAULT_USER_NOT_FOUND'));
        }
        if (!testCredential) {
          try {
            const credentials = readAeroVaultCredentials(fastify.db, testTargetUserId, vaultKey);
            if (credentials) {
              storedTestCredential = { username: credentials.username, password: credentials.password };
            }
          } catch {
            return reply.status(503).send(apiError(VAULT_UNREADABLE_MESSAGE, AERO_VAULT_ERROR_CODES.NOT_CONFIGURED));
          }
        }
        try {
          auditLog(fastify.db, {
            userId,
            action: 'erp_vault_admin_test',
            entityType: 'aero_vault',
            entityId: testTargetUserId,
            ipAddress: request.ip,
            details: { typedCredential: testCredential !== undefined },
          });
        } catch (err) {
          request.log.warn({ err, userId }, 'Vault admin test audit record could not be persisted');
        }
      } else if (testCredential) {
        const outcome = await verifyOwnReauth(
          fastify.db,
          { sub: userId, role: request.user!.role },
          testCredential.current_password,
        );
        if (!outcome.ok) {
          if (outcome.retryAfterSeconds) reply.header('Retry-After', String(outcome.retryAfterSeconds));
          return reply.status(outcome.status).send(apiError(outcome.message, outcome.code));
        }
      }
    }
    const settings = aeroVaultSettingsRow(fastify.db, testTargetUserId ?? userId);
    if (settings === null && !testCredential) {
      return reply.status(503).send(apiError(VAULT_EMPTY_MESSAGE, AERO_VAULT_ERROR_CODES.NOT_CONFIGURED));
    }
    const publicOrigin = resolvePublicAppUrl();
    if (publicOrigin === null || (settings !== null && normalizePinnedWsUrl(settings.ws_url) === null)) {
      return reply.status(400).send(apiError(INVALID_DESTINATION_MESSAGE, AERO_BRIDGE_ERROR_CODES.INVALID_DESTINATION));
    }

    let plan: AeroPayloadPlan;
    try {
      if (intent.action === 'entrada' || intent.action === 'entrada_lote') {
        plan = buildMassasPayloadPlan(fastify.db, intent.launchGroups, { userId, isAdmin });
      } else if (intent.action === 'saida') {
        plan = buildSalidaPayloadPlan(fastify.db, intent.movementId, intent.itemIds, { userId, isAdmin });
      } else if (intent.action === 'movimentos') {
        plan = buildMovementsPayloadPlan(intent.date, intent.sides);
      } else {
        plan = buildTestPayloadPlan();
      }
    } catch (error) {
      if (error instanceof AeroPayloadError) return reply.status(error.status).send(apiError(error.message, error.code));
      throw error;
    }

    const attemptId = newAeroAttemptId();
    const callbackUrl = resolveBridgeCallbackUrl(intent.action, intent.callbackPath ?? null, publicOrigin, attemptId);
    if (callbackUrl === null) {
      return reply.status(400).send(apiError(INVALID_CALLBACK_MESSAGE, AERO_BRIDGE_ERROR_CODES.INVALID_CALLBACK));
    }

    const previousAttemptId =
      intent.action === 'entrada' || intent.action === 'entrada_lote' || intent.action === 'saida'
        ? intent.previousAttemptId
        : undefined;

    // Claim + emisión en una transacción: si el claim se rechaza no hay ticket, y si la
    // emisión falla el claim nuevo/renovado vuelve atrás con el rollback.
    type Outcome =
      | { ok: true; issued: ReturnType<typeof issueBridgeTicket> }
      | { ok: false; status: number; code: string; message: string };
    const outcome = fastify.db.transaction((): Outcome => {
      if (intent.action === 'entrada' || intent.action === 'entrada_lote') {
        const dispatch = claimLaunchesForDispatch(fastify.db, plan.launchIds, userId, {
          attemptId,
          previousAttemptId,
          isAdmin,
        });
        const refusal = dispatch.refused[0];
        if (refusal) {
          if (refusal.reason === 'not-found') {
            return { ok: false, status: 404, code: AERO_BRIDGE_ERROR_CODES.NOT_FOUND, message: 'Um dos lançamentos não existe' };
          }
          if (refusal.reason === 'uncertain') {
            return { ok: false, status: 409, code: AERO_BRIDGE_ERROR_CODES.UNCERTAIN, message: UNCERTAIN_MESSAGE };
          }
          const alreadySent = refusal.reason === 'already-sent';
          return {
            ok: false,
            status: 409,
            code: alreadySent ? AERO_BRIDGE_ERROR_CODES.ALREADY_SENT : AERO_BRIDGE_ERROR_CODES.IN_FLIGHT,
            message: alreadySent ? 'Este lançamento já está no ERP.' : 'Este lançamento já está sendo enviado por outro dispositivo.',
          };
        }
      }
      if (intent.action === 'saida') {
        const dispatch = claimSalidaMovement(fastify.db, intent.movementId, userId, {
          attemptId,
          itemIds: plan.itemIds,
          previousAttemptId,
          isAdmin,
        });
        if (!dispatch.claimed) {
          if (dispatch.reason === 'not-found') {
            return { ok: false, status: 404, code: AERO_BRIDGE_ERROR_CODES.NOT_FOUND, message: 'Movimento não encontrado' };
          }
          if (dispatch.reason === 'uncertain') {
            return { ok: false, status: 409, code: AERO_BRIDGE_ERROR_CODES.UNCERTAIN, message: UNCERTAIN_MESSAGE };
          }
          if (dispatch.reason === 'already-sent') {
            return { ok: false, status: 409, code: AERO_BRIDGE_ERROR_CODES.ALREADY_SENT, message: 'Este item já está no ERP.' };
          }
          return {
            ok: false,
            status: 409,
            code: AERO_BRIDGE_ERROR_CODES.IN_FLIGHT,
            message: dispatch.reason === 'items-overlap'
              ? 'Um dos itens já viajou no intento anterior desta baixa.'
              : 'Esta baixa já está sendo enviada ao ERP por outro dispositivo.',
          };
        }
      }
      // Unidades durables del viaje, armadas hasta el canje: si el ticket se
      // canjea y el resultado se pierde, quedan inciertas y bloqueadas.
      if (plan.units.length > 0 && plan.date !== null) {
        recordDispatchUnits(fastify.db, {
          attemptId,
          kind: intent.action === 'saida' ? 'salida' : 'massas',
          source: 'bridge_ticket',
          userId,
          movementDate: plan.date,
          side: intent.action === 'saida' ? 'S' : 'E',
          units: plan.units,
          status: 'armed',
        });
      }
      const issued = issueBridgeTicket(fastify.db, {
        userId,
        action: intent.action,
        payloadBodies: plan.payloadBodies,
        callbackUrl,
        publicAppUrl: publicOrigin,
        attemptId,
        vaultVersion: settings?.vault_version ?? 1,
        testCredential: testCredential
          ? { username: testCredential.username, password: testCredential.password }
          : storedTestCredential,
        vaultKey,
        movementDate: plan.date,
        movementSides: plan.sides,
        launchGroups: intent.action === 'entrada' || intent.action === 'entrada_lote' ? intent.launchGroups : undefined,
        movementId: plan.movementId,
        itemIds: plan.itemIds,
      });
      return { ok: true, issued };
    }).immediate();

    if (!outcome.ok) return reply.status(outcome.status).send(apiError(outcome.message, outcome.code));
    return reply.status(201).send(outcome.issued);
  });

  fastify.post('/bridge-tickets/redeem', async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'no-store');
    const token = bridgeTicketFromHeaders(request.headers);
    if (token === null) return reply.status(401).send(apiError(TICKET_MISSING_MESSAGE, AERO_TICKET_ERROR_CODES.MISSING));
    const key = vaultKeyForRequest();
    if (key === null) return vaultNotConfigured(reply);
    let redeemed: RedeemBridgeTicketResult;
    try {
      redeemed = redeemBridgeTicket(fastify.db, token, key);
    } catch {
      return reply.status(503).send(apiError(VAULT_UNREADABLE_MESSAGE, AERO_VAULT_ERROR_CODES.NOT_CONFIGURED));
    }
    if (!redeemed.ok) {
      if (redeemed.code === 'AERO_TICKET_NOT_FOUND') {
        return reply.status(404).send(apiError(TICKET_NOT_FOUND_MESSAGE, AERO_TICKET_ERROR_CODES.NOT_FOUND));
      }
      if (redeemed.code === 'AERO_BRIDGE_INVALID_DESTINATION') {
        return reply.status(400).send(apiError(INVALID_DESTINATION_MESSAGE, AERO_TICKET_ERROR_CODES.INVALID_DESTINATION));
      }
      return reply.status(410).send(apiError(TICKET_UNUSABLE_MESSAGE, AERO_TICKET_ERROR_CODES.UNUSABLE));
    }
    return reply.send(redeemed.envelope);
  });

  fastify.post(
    '/bridge-tickets/result',
    {
      bodyLimit: 3 * 1024 * 1024,
      errorHandler: (error, _request, reply) => {
        if (error.statusCode === 413 || (error as { code?: string }).code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
          return reply.status(413).send(apiError('El resultado supera el límite de 2 MB.', AERO_TICKET_ERROR_CODES.TOO_LARGE));
        }
        throw error;
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header('Cache-Control', 'no-store');
      const token = bridgeTicketFromHeaders(request.headers);
      if (token === null) return reply.status(401).send(apiError(TICKET_MISSING_MESSAGE, AERO_TICKET_ERROR_CODES.MISSING));
      const parsed = AeroBridgeTicketResultBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send(apiError('El cuerpo debe incluir el campo data.', AERO_BRIDGE_ERROR_CODES.INVALID_PAYLOADS));
      }
      let serialized: string;
      try {
        serialized = JSON.stringify(parsed.data.data);
      } catch {
        return reply.status(400).send(apiError('El cuerpo no se puede serializar a JSON.', AERO_BRIDGE_ERROR_CODES.INVALID_PAYLOADS));
      }
      if (Buffer.byteLength(serialized, 'utf8') > AERO_BRIDGE_RESULT_MAX_BYTES) {
        return reply.status(413).send(apiError('El resultado supera el límite de 2 MB.', AERO_TICKET_ERROR_CODES.TOO_LARGE));
      }
      const stored = storeBridgeTicketResult(fastify.db, token, parsed.data.data);
      if (!stored.ok) {
        if (stored.code === 'AERO_TICKET_RESULT_CONFLICT') {
          return reply.status(409).send(apiError('El resultado del intento ya fue registrado.', AERO_TICKET_ERROR_CODES.RESULT_CONFLICT));
        }
        if (stored.code === 'AERO_TICKET_RESULT_NOT_REDEEMED') {
          return reply.status(409).send(apiError('El ticket todavía no fue canjeado; no se puede guardar su resultado.', AERO_TICKET_ERROR_CODES.RESULT_NOT_REDEEMED));
        }
        if (stored.code === 'AERO_TICKET_RESULT_EXPIRED') {
          return reply.status(410).send(apiError('La ventana de 15 minutos para guardar el resultado venció.', AERO_TICKET_ERROR_CODES.RESULT_EXPIRED));
        }
        return reply.status(404).send(apiError(TICKET_NOT_FOUND_MESSAGE, AERO_TICKET_ERROR_CODES.NOT_FOUND));
      }
      return reply.send({ ok: true, attemptId: stored.attemptId, snapshotId: stored.snapshotId });
    },
  );

  fastify.get('/bridge-tickets/last-result', { preHandler: operatorGuard }, async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'no-store');
    const query = request.query as { action?: unknown; attemptId?: unknown };
    const rawAction = typeof query?.action === 'string' ? query.action.trim() : '';
    if (!isBridgeAction(rawAction)) {
      return reply.status(400).send(apiError(INVALID_ACTION_MESSAGE, AERO_BRIDGE_ERROR_CODES.INVALID_ACTION));
    }
    if (typeof query.attemptId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(query.attemptId)) {
      return reply.status(400).send(apiError('Falta el attemptId del intento; no se devuelve el último resultado de otro viaje.', AERO_BRIDGE_ERROR_CODES.INVALID_PAYLOADS));
    }
    const result = readLastBridgeTicketResult(fastify.db, request.user!.sub, rawAction, query.attemptId);
    if (!result.ok) {
      return reply.status(404).send(apiError('No se encontró el resultado de ese intento dentro de los últimos 15 minutos.', AERO_TICKET_ERROR_CODES.RESULT_NOT_FOUND));
    }
    return reply.send({ data: result.data, attemptId: result.attemptId, action: result.action });
  });
}
