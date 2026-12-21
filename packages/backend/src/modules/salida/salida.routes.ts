import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { existsSync } from 'node:fs';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { apiError } from '../../utils/api-error.js';
import { getSaoPauloDateString } from '../../utils/date.js';
import { SALIDA_PRODUCTS, findSalidaProduct } from './salida.catalog.js';
import { CreateSalidaBodySchema, SALIDA_ERROR_CODES, SalidaDispatchClaimBodySchema, SalidaDispatchReleaseBodySchema, SalidaErpResultBodySchema } from './salida.schema.js';
import * as service from './salida.service.js';
import { checkSalidaErpResultVerdict, claimSalidaMovement, releaseSalidaMovement } from './salida-dispatch.service.js';
import { appendLocalAeroLog } from '../integration/aero.log.service.js';
import { AeroPayloadError, buildAutoReadBody, buildSalidaPayloadPlan } from '../integration/aero.payloads.service.js';
import { issueAeroReadAttempt } from '../integration/aero.movements.service.js';
import { newAeroAttemptId } from '../integration/aero.tickets.service.js';
import {
  applySalidaItemOutcomes,
  recordDispatchUnits,
  resolveDispatchUnitsOnRelease,
} from '../integration/aero.dispatch-units.service.js';

const SALIDA_UNCERTAIN_MESSAGE =
  'Este envio pode já ter sido gravado no ERP e ainda não foi verificado. ' +
  'Verifique no ERP antes de reenviar, para não duplicar.';
import {
  findIdempotentReplay,
  IdempotencyConflictError,
  parseIdempotencyKey,
  runIdempotent,
} from '../idempotency/idempotency.service.js';
import {
  ERP_LOCK_ERROR_CODES,
  ErpLockedError,
  parseAdminOverride,
} from '../erp-lock/erp-lock.service.js';

/**
 * The salida (baixa) endpoints, mounted at /api/salida.
 *
 * Every route but the public photo belongs to any authenticated account: the beta was a delivery decision, not a
 * rule of the plant, and it is over. The guard is declared per route rather than as a plugin hook so the
 * unauthenticated photo route cannot inherit it by accident.
 *
 * The service owns the rules; this file owns the wire. A refusal carries a semantic code so the page can
 * branch on the reason instead of matching a sentence.
 */
export interface SalidaRouteOptions {
  photosDir: string;
  publicBaseUrl?: string;
}

const MAX_PHOTO_SIZE = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'] as const;

/**
 * The brands an iPhone hands to a browser. `heic` and its variants are HEVC stills; `mif1`/`msf1` are the generic
 * HEIF container the same encoder also writes. The two families are one header apart, so only the brand separates
 * them.
 */
const HEIC_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs'] as const;
const HEIF_BRANDS = ['mif1', 'msf1'] as const;

/**
 * Content sniffing for the formats the upload accepts.
 *
 * The declared MIME type comes from the browser and a browser can be told anything, so the bytes are what
 * decide. Duplicated from `reports.routes.ts` on purpose: the two modules share a rule, not a lifecycle, and a
 * shared private helper between them would tie the reports module to a surface it does not own.
 */
function detectImageMime(data: Buffer): string | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (
    data.length >= 8 &&
    data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString('ascii') === 'RIFF' &&
    data.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  // ISO base media file: `ftyp` at bytes 4..8, the brand at 8..12.
  if (data.length >= 12 && data.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = data.subarray(8, 12).toString('ascii');
    if ((HEIC_BRANDS as readonly string[]).includes(brand)) return 'image/heic';
    if ((HEIF_BRANDS as readonly string[]).includes(brand)) return 'image/heif';
  }
  return null;
}

/** The extension is derived from the detected type, never from the name the client sent. */
function extensionForMime(mimeType: string): string {
  if (mimeType === 'image/png') return '.png';
  if (mimeType === 'image/webp') return '.webp';
  if (mimeType === 'image/heic') return '.heic';
  if (mimeType === 'image/heif') return '.heif';
  return '.jpg';
}

const dateQuery = z.object({ date: z.string().optional() });

/** A path parameter read as the identifier it claims to be, or `null` when it is not one. */
function parseId(raw: string): number | null {
  const id = Number.parseInt(raw, 10);
  return Number.isSafeInteger(id) && id > 0 && String(id) === String(raw).trim() ? id : null;
}

export async function salidaRoutes(fastify: FastifyInstance, options: SalidaRouteOptions) {
  const { photosDir, publicBaseUrl } = options;
  // Any authenticated account reaches the module; anonymity does not.
  const signedIn: preHandlerHookHandler[] = [fastify.authenticate];

  const invalidId = (reply: FastifyReply) =>
    reply.status(400).send(apiError('Identificador inválido', SALIDA_ERROR_CODES.INVALID_ID));

  const idempotencyConflict = (reply: FastifyReply) =>
    reply.status(409).send(apiError(
      'Esta chave de idempotência já foi usada com outra intenção. Gere uma nova chave para uma nova intenção.',
      'idempotency.conflict',
    ));

  const erpLocked = (reply: FastifyReply, reasons: readonly string[], absolute = false) =>
    reply.status(409).send(apiError(
      absolute
        ? 'Este movimento já está conciliado no ERP e não pode ser excluído, nem com desbloqueio de administrador.'
        : 'Este movimento já está no ERP ou sendo enviado e não pode ser alterado sem override de administrador.',
      ERP_LOCK_ERROR_CODES.LOCKED,
      { reasons: [...reasons], ...(absolute ? { absolute: true } : {}) },
    ));

  // ---- Catalog ----

  /**
   * GET /catalog
   *
   * The fixed 21 products, in the plant's order. Served from here so the screen does not carry a second copy
   * of a list that is invariable: a duplicated catalogue is the one that drifts.
   */
  fastify.get('/catalog', { preHandler: signedIn }, async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.send({ products: SALIDA_PRODUCTS });
  });

  // ---- Movements ----

  /**
   * POST /
   *
   * The launch. The movement is persisted before any attempt against the ERP, which is the invariant the
   * whole module exists for: a failed WebService leaves a `Pendente` movement in the history, never a lost
   * load. The date is the plant's today and the operator is the session.
   */
  fastify.post('/', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = CreateSalidaBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send(apiError('Dados inválidos: informe de 1 a 21 produtos com quantidade inteira maior que zero',
          SALIDA_ERROR_CODES.INVALID_ITEMS, parsed.error.flatten()));
    }

    const unknown = parsed.data.items.find((item) => findSalidaProduct(item.code) === undefined);
    if (unknown) {
      return reply
        .status(400)
        .send(apiError('Produto fora da lista fixa de salidas', SALIDA_ERROR_CODES.UNKNOWN_PRODUCT,
          { code: unknown.code }));
    }

    const idempotencyKey = parseIdempotencyKey(request.headers);
    if (!idempotencyKey.ok) {
      return reply.status(400).send(apiError(
        'Envie a chave de idempotência (Idempotency-Key, UUID) e reutilize a mesma ao tentar de novo.',
        idempotencyKey.code,
      ));
    }
    let outcome;
    try {
      outcome = runIdempotent(fastify.db, {
        userId: request.user!.sub,
        action: 'salida.create',
        key: idempotencyKey.key,
        payload: parsed.data,
        status: 201,
        create: () => ({
          movement: service.createSalidaMovement(fastify.db, {
            items: parsed.data.items,
            userId: request.user!.sub,
            publicBaseUrl,
          }),
        }),
      });
    } catch (error) {
      if (error instanceof IdempotencyConflictError) return idempotencyConflict(reply);
      throw error;
    }
    const movement = outcome.body.movement;
    if (outcome.replayed) return reply.status(outcome.status).send(outcome.body);

    // The movement is already stored, so the line records a fact. A log that cannot be written is a warning:
    // turning a saved baixa into a 500 would tell the operator to launch it again and duplicate the movement.
    try {
      appendLocalAeroLog({
        event: 'salida_create',
        user: request.user!.username,
        role: request.user!.role,
        destinationUrl: 'local://salida',
        payload: {
          movementId: movement.id,
          movementDate: movement.movement_date,
          itemCount: movement.items.length,
          totalUnits: movement.total_units,
          blocks: [...new Set(movement.items.map((item) => item.block))],
        },
        note: 'local=salida · action=create',
      });
    } catch (error) {
      request.log.warn(`Failed to append the salida_create audit line: ${String(error)}`);
    }

    return reply.status(outcome.status).send(outcome.body);
  });

  /**
   * GET /?date=YYYY-MM-DD
   *
   * One plant day. Without a date it answers the plant's today rather than the server's, because the server
   * may be anywhere and the day the operator means is the day in São Paulo.
   */
  fastify.get('/', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = dateQuery.safeParse(request.query);
    const raw = parsed.success ? parsed.data.date : undefined;
    if (raw !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      return reply
        .status(400)
        .send(apiError('Data inválida: use AAAA-MM-DD', SALIDA_ERROR_CODES.INVALID_DATE_FORMAT));
    }

    const date = raw ?? getSaoPauloDateString();
    return reply.send({ date, movements: service.listSalidaMovements(fastify.db, { date, publicBaseUrl }) });
  });

  /**
   * GET /history
   *
   * The days that carry launches, newest first, each with its movements. Read-only: nothing in this module
   * edits or deletes a movement, so this is the only form the past has here.
   */
  fastify.get('/history', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    // `?days=N` acota cuántos días se construyen; la pantalla muestra uno y no necesita la historia entera.
    const raw = (request.query as { days?: unknown } | undefined)?.days;
    let days: number | undefined;
    if (raw !== undefined) {
      const parsed = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 366) {
        return reply
          .status(400)
          .send(apiError('Dias inválidos: use um inteiro entre 1 e 366', SALIDA_ERROR_CODES.INVALID_DATE_FORMAT));
      }
      days = parsed;
    }
    return reply.send({ days: service.salidaHistory(fastify.db, { publicBaseUrl, days }) });
  });

  /**
   * POST /:id/erp-result
   *
   * Records the outcome of sending this movement to the ERP, atado al plan del servidor.
   *
   * The trip to the ERP is its own state, separate from whether the ERP seat has been mirrored yet.
   * Persists erp_status, erp_message, and erp_sent_at. El cuerpo exige el `attemptId` del claim
   * vigente (titular o Administrador): sin plan no hay veredicto, un claim liberado o reemplazado
   * no prueba el viaje, el veredicto no retrocede (`sent` terminal, `partial` no vuelve a
   * `failed`) y `sent` exige que la cadena reclamada cubra todos los items salvo completar tras
   * un `partial`/`sent` previo. Registrar no consume el claim: el viaje siguiente de una baja
   * multi-viaje renueva con este mismo attempt como `previousAttemptId`, y quien libera lo hace
   * después de registrar. Only a movement of the plant's today accepts the verdict: the same
   * `hoy` that freezes a movement's photos, so a trip that comes back days later cannot rewrite
   * a day that has already been read.
   */
  fastify.post('/:id/erp-result', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const movementId = parseId((request.params as { id: string }).id);
    if (movementId === null) return invalidId(reply);
    if (!service.salidaMovementExists(fastify.db, movementId)) {
      return reply.status(404).send(apiError('Movimento não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    // Reenviar escribe en la empresa a nombre de quien lanzó la baja: sólo el dueño del movimiento o un
    // administrador pueden registrar el veredicto. El asiento de otro operario se lee, no se reenvía.
    const owner = service.salidaMovementOwnerId(fastify.db, movementId);
    const isAdmin = request.user!.role === 'Administrador';
    if (!isAdmin && (owner === null || owner !== request.user!.sub)) {
      return reply
        .status(403)
        .send(
          apiError(
            'Somente quem lançou o movimento ou um administrador pode registrar o resultado do ERP.',
            SALIDA_ERROR_CODES.NOT_OWNER,
          ),
        );
    }

    const parsed = SalidaErpResultBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send(
          apiError(
            'Dados inválidos: informe status válido (sent, partial, failed)',
            SALIDA_ERROR_CODES.INVALID_ERP_RESULT,
            parsed.error.flatten(),
          ),
        );
    }

    // El resultado pertenece al día de planta del movimiento, con la misma noción de «hoy» que congela sus fotos:
    // un reintento que vuelve días después escribía el desenlace en un histórico que ya se leyó y se firmó. La
    // propiedad se preguntó antes, porque un movimiento ajeno es de otro operario antes que de otro día.
    const movementDate = service.salidaMovementDate(fastify.db, movementId);
    if (movementDate !== null && movementDate !== getSaoPauloDateString()) {
      return reply
        .status(409)
        .send(
          apiError(
            'Movimento de outro dia: o resultado do ERP só pode ser registrado hoje.',
            SALIDA_ERROR_CODES.OUTSIDE_TODAY,
          ),
        );
    }

    // Verificación y escritura en una transacción inmediata: entre comprobar el attempt y
    // guardar no puede colarse un claim nuevo que reemplace al que prueba este viaje.
    const outcome = fastify.db.transaction(() => {
      const check = checkSalidaErpResultVerdict(fastify.db, movementId, {
        attemptId: parsed.data.attemptId,
        userId: request.user!.sub,
        isAdmin,
        status: parsed.data.status,
      });
      if (!check.ok) return { check, movement: null };
      const claimRow = fastify.db
        .prepare('SELECT item_ids FROM salida_movement_dispatches WHERE movement_id = ?')
        .get(movementId) as { item_ids: string | null } | undefined;
      let claimedItemIds: number[] = [];
      try {
        const parsedIds = JSON.parse(claimRow?.item_ids ?? '[]') as unknown;
        claimedItemIds = Array.isArray(parsedIds)
          ? parsedIds.filter((id): id is number => Number.isInteger(id) && id > 0)
          : [];
      } catch {
        claimedItemIds = [];
      }
      const listed = [
        ...(parsed.data.sentItemIds ?? []),
        ...(parsed.data.failedItemIds ?? []),
        ...(parsed.data.uncertainItemIds ?? []),
      ];
      if (!listed.every((id) => claimedItemIds.includes(id))) {
        return {
          check: { ok: false as const, reason: 'attempt-mismatch' as const },
          movement: null,
        };
      }
      const movement = service.recordSalidaErpResult(fastify.db, {
        movementId,
        status: parsed.data.status,
        message: parsed.data.message,
        publicBaseUrl,
      });
      applySalidaItemOutcomes(fastify.db, {
        movementId,
        status: parsed.data.status,
        sentItemIds: parsed.data.sentItemIds,
        failedItemIds: parsed.data.failedItemIds,
        uncertainItemIds: parsed.data.uncertainItemIds,
        claimedItemIds,
      });
      return { check, movement };
    }).immediate();

    if (!outcome.check.ok) {
      if (outcome.check.reason === 'regression') {
        return reply
          .status(409)
          .send(
            apiError(
              'Este movimento já foi registrado no ERP e o resultado não pode ser alterado.',
              SALIDA_ERROR_CODES.ERP_CONFIRMED,
            ),
          );
      }
      return reply
        .status(409)
        .send(
          apiError(
            outcome.check.reason === 'sent-not-covered'
              ? 'O envio reclamado não cobre todos os itens deste movimento; não pode ser registrado como enviado.'
              : 'O resultado não corresponde ao envio reclamado deste movimento. Reclame o envio antes de registrar o resultado.',
            SALIDA_ERROR_CODES.ERP_RESULT_ATTEMPT_MISMATCH,
          ),
        );
    }

    const movement = outcome.movement;

    if (!movement) {
      return reply.status(404).send(apiError('Movimento não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    return reply.status(200).send({ movement });
  });

  // ---- Dispatch claim ----

  /**
   * POST /:id/dispatch-claim
   *
   * Reclama el reenvío de esta baja al ERP para una sola cuenta.
   *
   * La escritura al ERP la hace el cliente, así que el servidor no puede impedir que el ERP reciba una petición:
   * lo que puede es no dejar que dos clientes crean a la vez que les toca. El reclamo vence solo (`DISPATCH_TTL_MS`),
   * y el llamador lo suelta cuando su viaje no escribió nada.
   *
   * Sólo el día de planta: el pasado es lectura, y un reclamo sobre ayer habilitaría la escritura que el veredicto
   * después rechaza, dejando el documento en la empresa sin registro en Trindade.
   */
  fastify.post('/:id/dispatch-claim', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const movementId = parseId((request.params as { id: string }).id);
    if (movementId === null) return invalidId(reply);
    if (!service.salidaMovementExists(fastify.db, movementId)) {
      return reply.status(404).send(apiError('Movimento não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
    }
    const parsed = SalidaDispatchClaimBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send(apiError('Informe de 1 a 8 itemIds válidos', SALIDA_ERROR_CODES.INVALID_ITEMS, parsed.error.flatten()));
    }
    const isAdmin = request.user!.role === 'Administrador';
    const movementDate = service.salidaMovementDate(fastify.db, movementId);
    if (movementDate !== null && movementDate !== getSaoPauloDateString()) {
      return reply.status(409).send(apiError('Movimento de outro dia: o reenvio ao ERP só vale para hoje.', SALIDA_ERROR_CODES.OUTSIDE_TODAY));
    }
    let plan;
    try {
      plan = buildSalidaPayloadPlan(fastify.db, movementId, parsed.data.itemIds, { userId: request.user!.sub, isAdmin });
    } catch (error) {
      if (error instanceof AeroPayloadError) {
        const code = error.status === 403 ? SALIDA_ERROR_CODES.NOT_OWNER : error.status === 404 ? SALIDA_ERROR_CODES.NOT_FOUND : SALIDA_ERROR_CODES.INVALID_ITEMS;
        return reply.status(error.status).send(apiError(error.message, code));
      }
      throw error;
    }
    const attemptId = newAeroAttemptId();
    const outcome = fastify.db.transaction(() => {
      const claim = claimSalidaMovement(fastify.db, movementId, request.user!.sub, {
        attemptId,
        itemIds: plan.itemIds,
        previousAttemptId: parsed.data.previousAttemptId,
        isAdmin,
      });
      if (!claim.claimed) return { claim, readAttempt: null };
      const readAttempt = issueAeroReadAttempt(fastify.db, { userId: request.user!.sub, date: plan.date!, sides: ['S'] });
      recordDispatchUnits(fastify.db, {
        attemptId,
        kind: 'salida',
        source: 'android_claim',
        userId: request.user!.sub,
        movementDate: plan.date!,
        side: 'S',
        units: plan.units,
        status: 'uncertain',
        readAttemptId: readAttempt.attemptId,
      });
      return { claim, readAttempt };
    }).immediate();
    if (!outcome.claim.claimed || !outcome.readAttempt) {
      const reason = outcome.claim.claimed === false ? outcome.claim.reason : null;
      return reply.status(409).send(apiError(
        reason === 'uncertain'
          ? SALIDA_UNCERTAIN_MESSAGE
          : reason === 'already-sent'
            ? 'Este item já está no ERP.'
            : reason === 'items-overlap'
              ? 'Um dos itens já viajou no intento anterior desta baixa.'
              : 'Esta baixa já está sendo enviada ao ERP. Aguarde a resposta antes de tentar de novo.',
        reason === 'uncertain' ? SALIDA_ERROR_CODES.ERP_UNCERTAIN : SALIDA_ERROR_CODES.DISPATCH_IN_FLIGHT,
      ));
    }
    return reply.status(200).send({
      movement_id: movementId,
      attemptId,
      claimed_at: outcome.claim.claimedAt,
      expires_at: outcome.claim.expiresAt,
      renewed: outcome.claim.renewed,
      claimedItemIds: outcome.claim.claimedItemIds,
      itemIds: plan.itemIds,
      endpoint: 'saidasitem',
      payloadBodies: plan.payloadBodies,
      date: plan.date,
      readAttemptId: outcome.readAttempt.attemptId,
      readEndpoint: outcome.readAttempt.endpoint,
      readBody: buildAutoReadBody(plan.date!, 'S'),
      readExpiresAt: outcome.readAttempt.expiresAt,
    });
  });

  /**
   * POST /:id/dispatch-release
   *
   * Suelta el reclamo sólo si quien pide es titular del attempt o Administrador.
   */
  fastify.post('/:id/dispatch-release', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const movementId = parseId((request.params as { id: string }).id);
    if (movementId === null) return invalidId(reply);
    if (!service.salidaMovementExists(fastify.db, movementId)) {
      return reply.status(404).send(apiError('Movimento não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
    }
    const parsed = SalidaDispatchReleaseBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send(apiError('Informe attemptId', SALIDA_ERROR_CODES.INVALID_ITEMS, parsed.error.flatten()));
    }
    const isAdmin = request.user!.role === 'Administrador';
    const current = fastify.db.prepare('SELECT user_id, attempt_id FROM salida_movement_dispatches WHERE movement_id = ?').get(movementId) as
      | { user_id: number; attempt_id: string | null }
      | undefined;
    if (current && (current.attempt_id !== parsed.data.attemptId || (current.user_id !== request.user!.sub && !isAdmin))) {
      return reply.status(409).send(apiError(
        'Só o titular do intento ou um administrador pode liberar este reclamo.',
        SALIDA_ERROR_CODES.DISPATCH_IN_FLIGHT,
      ));
    }
    const released = current
      ? releaseSalidaMovement(fastify.db, movementId, { userId: request.user!.sub, isAdmin, attemptId: parsed.data.attemptId })
      : false;
    // Aunque el claim ya haya vencido y sido purgado, el titular puede
    // afirmar el rechazo cierto de su intento y resolver sus unidades.
    resolveDispatchUnitsOnRelease(fastify.db, {
      attemptId: parsed.data.attemptId,
      movementId,
      userId: request.user!.sub,
      isAdmin,
    });
    return reply.status(200).send({ movement_id: movementId, released });
  });

  // ---- Photos ----

  /**
   * GET /:id/photos
   *
   * The photos of one movement. The count is what the screen needs to know whether the add button still
   * applies, so the list is the whole answer.
   */
  fastify.get('/:id/photos', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const movementId = parseId((request.params as { id: string }).id);
    if (movementId === null) return invalidId(reply);
    if (!service.salidaMovementExists(fastify.db, movementId)) {
      return reply.status(404).send(apiError('Movimento não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
    }
    return reply.send({ photos: service.listSalidaPhotos(fastify.db, movementId, publicBaseUrl) });
  });

  /**
   * POST /:id/photos
   *
   * One optional photo of an existing movement, uploaded after the movement exists so a launch is never held
   * back by a camera. The limit is three, and it is answered as 409 because the movement is valid and only the
   * count refuses.
   */
  fastify.post('/:id/photos', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const movementId = parseId((request.params as { id: string }).id);
    if (movementId === null) return invalidId(reply);
    if (!service.salidaMovementExists(fastify.db, movementId)) {
      return reply.status(404).send(apiError('Movimento não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
    }
    // Cualquier cuenta con sesión anexa fotos a un movimiento de la planta, sea o no quien lo lanzó: la evidencia
    // fotográfica de una baja es del turno, no del operario, y quien está en el depósito puede ser otro. Lo que
    // sí se conserva es el día: la foto pertenece al movimiento de hoy y el pasado es de sólo lectura.
    const movementDate = service.salidaMovementDate(fastify.db, movementId);
    if (movementDate !== getSaoPauloDateString()) {
      return reply
        .status(409)
        .send(apiError('Movimento de outro dia: fotos só podem ser anexadas hoje.', SALIDA_ERROR_CODES.HISTORY_FROZEN));
    }

    const idempotencyKey = parseIdempotencyKey(request.headers);
    if (!idempotencyKey.ok) {
      return reply.status(400).send(apiError(
        'Envie a chave de idempotência (Idempotency-Key, UUID) e reutilize a mesma ao tentar de novo.',
        idempotencyKey.code,
      ));
    }

    let data: Buffer | undefined;
    let mimeType: string | undefined;
    let fileTooLarge = false;

    try {
      const file = await request.file();
      if (!file) {
        return reply.status(400).send(apiError('Nenhum arquivo enviado', SALIDA_ERROR_CODES.INVALID_PHOTO));
      }
      const chunks: Buffer[] = [];
      for await (const chunk of file.file) chunks.push(chunk);
      fileTooLarge = Boolean((file.file as unknown as { truncated?: boolean }).truncated);
      data = Buffer.concat(chunks);
      mimeType = file.mimetype;
    } catch (error) {
      const failure = error as { code?: string; statusCode?: number };
      if (failure?.code === 'FST_REQ_FILE_TOO_LARGE' || failure?.statusCode === 413) {
        return reply
          .status(413)
          .send(apiError('Arquivo muito grande. O tamanho máximo é 5MB.', SALIDA_ERROR_CODES.PHOTO_TOO_LARGE));
      }
      fastify.log.error(error);
      return reply.status(400).send(apiError('Falha ao processar o arquivo', SALIDA_ERROR_CODES.INVALID_PHOTO));
    }

    if (fileTooLarge || (data && data.length > MAX_PHOTO_SIZE)) {
      return reply
        .status(413)
        .send(apiError('Arquivo muito grande. O tamanho máximo é 5MB.', SALIDA_ERROR_CODES.PHOTO_TOO_LARGE));
    }

    if (!data || data.length === 0) {
      return reply.status(400).send(apiError('Arquivo vazio', SALIDA_ERROR_CODES.INVALID_PHOTO));
    }

    if (!mimeType || !ALLOWED_MIME_TYPES.includes(mimeType as (typeof ALLOWED_MIME_TYPES)[number])) {
      return reply
        .status(415)
        .send(
          apiError(
            'Formato inválido. Envie apenas imagens JPEG, PNG, WebP, HEIC ou HEIF.',
            SALIDA_ERROR_CODES.INVALID_PHOTO,
          ),
        );
    }

    const detected = detectImageMime(data);
    if (!detected || detected !== mimeType) {
      return reply
        .status(415)
        .send(
          apiError(
            'Arquivo inválido. O conteúdo não corresponde a uma imagem JPEG, PNG, WebP, HEIC ou HEIF.',
            SALIDA_ERROR_CODES.INVALID_PHOTO,
          ),
        );
    }

    // La intención es movimiento + bytes: la misma foto reintentada con la misma
    // clave devuelve la fila guardada aunque el movimiento ya se haya bloqueado.
    const photoPayload = {
      movementId,
      mimeType: detected,
      sha256: createHash('sha256').update(data).digest('hex'),
    };
    try {
      const replay = findIdempotentReplay<{ photo: unknown }>(fastify.db, {
        userId: request.user!.sub,
        action: 'salida.photo.create',
        key: idempotencyKey.key,
        payload: photoPayload,
      });
      if (replay) return reply.status(replay.status).send(replay.body);
    } catch (error) {
      if (error instanceof IdempotencyConflictError) return idempotencyConflict(reply);
      throw error;
    }

    // Fase 4: la foto es control visual de la empresa, no forma parte del ERP. Anexarla tras
    // lanzar/conciliar no edita productos ni cantidades, así que el bloqueo ERP (claim, enviado,
    // parcial, conciliado) no aplica aquí; ese bloqueo sigue intacto para borrar el movimiento.
    if (service.countSalidaPhotos(fastify.db, movementId) >= service.MAX_SALIDA_PHOTOS) {
      return reply
        .status(409)
        .send(apiError('Limite de 3 fotos por movimento atingido.', SALIDA_ERROR_CODES.PHOTO_LIMIT));
    }

    const storedName = `${randomUUID()}${extensionForMime(detected)}`;
    try {
      await writeFile(join(photosDir, storedName), data);
    } catch (error) {
      fastify.log.error(error);
      return reply.status(500).send(apiError('Falha ao salvar o arquivo', SALIDA_ERROR_CODES.INVALID_PHOTO));
    }

    let photo;
    let replayedPhoto = false;
    try {
      const outcome = runIdempotent(fastify.db, {
        userId: request.user!.sub,
        action: 'salida.photo.create',
        key: idempotencyKey.key,
        payload: photoPayload,
        status: 201,
        create: () => {
          const saved = service.saveSalidaPhoto(fastify.db, {
            movementId,
            filePath: storedName,
            fileSize: data!.length,
            mimeType: detected,
            publicBaseUrl,
          });
          return { photo: saved };
        },
      });
      photo = outcome.body.photo;
      replayedPhoto = outcome.replayed;
      if (replayedPhoto) {
        // Carrera con el mismo reintento: el archivo de esta copia sobra.
        try {
          const written = join(photosDir, storedName);
          if (existsSync(written)) await unlink(written);
        } catch {
          fastify.log.warn(`Failed to delete duplicate salida photo: ${storedName}`);
        }
        return reply.status(outcome.status).send(outcome.body);
      }
    } catch (error) {
      if (error instanceof IdempotencyConflictError) {
        try {
          const written = join(photosDir, storedName);
          if (existsSync(written)) await unlink(written);
        } catch {
          fastify.log.warn(`Failed to delete orphan salida photo: ${storedName}`);
        }
        return idempotencyConflict(reply);
      }
      // A file with no row is a file nobody will ever read: it is removed before the failure is reported.
      try {
        const written = join(photosDir, storedName);
        if (existsSync(written)) await unlink(written);
      } catch {
        fastify.log.warn(`Failed to delete orphan salida photo: ${storedName}`);
      }
      // The third photo may have been stored by a parallel upload between the count above and this insert: the
      // storage is the one that decides, and its refusal reads to the worker exactly like the early one.
      if (error instanceof service.SalidaPhotoLimitError) {
        return reply
          .status(409)
          .send(apiError('Limite de 3 fotos por movimento atingido.', SALIDA_ERROR_CODES.PHOTO_LIMIT));
      }
      throw error;
    }

    // Optional photo of a stored movement: same rule as the launch, the row is the fact and the line follows it.
    try {
      appendLocalAeroLog({
        event: 'salida_photo',
        user: request.user!.username,
        role: request.user!.role,
        destinationUrl: 'local://salida',
        payload: {
          movementId,
          photoId: photo.id,
          fileSize: photo.file_size,
          mimeType: photo.mime_type,
        },
        note: 'local=salida · action=photo',
      });
    } catch (error) {
      request.log.warn(`Failed to append the salida_photo audit line: ${String(error)}`);
    }

    return reply.status(201).send({ photo });
  });

  /**
   * GET /photos/:photoId
   *
   * The bytes of one photo to a signed-in client, which is the same credential the movement card already has.
   */
  fastify.get('/photos/:photoId', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const photoId = parseId((request.params as { photoId: string }).photoId);
    if (photoId === null) return invalidId(reply);

    const photo = service.getSalidaPhotoById(fastify.db, photoId);
    if (!photo) {
      return reply.status(404).send(apiError('Foto não encontrada', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    const filePath = join(photosDir, photo.file_path);
    if (!existsSync(filePath)) {
      return reply.status(404).send(apiError('Arquivo da foto não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    try {
      const bytes = await readFile(filePath);
      return reply
        .header('Content-Type', photo.mime_type)
        .header('Cache-Control', 'private, no-store')
        .send(bytes);
    } catch {
      return reply.status(500).send(apiError('Falha ao ler o arquivo', SALIDA_ERROR_CODES.INVALID_PHOTO));
    }
  });

  /**
   * DELETE /photos/:photoId
   *
   * Removes the row first and the file after, best effort: a surviving file with no row is garbage, while a
   * row whose file is gone is a broken card. The movement itself is never touched.
   */
  fastify.delete('/photos/:photoId', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const photoId = parseId((request.params as { photoId: string }).photoId);
    if (photoId === null) return invalidId(reply);

    const stored = service.getSalidaPhotoById(fastify.db, photoId);
    if (!stored) {
      return reply.status(404).send(apiError('Foto não encontrada', SALIDA_ERROR_CODES.NOT_FOUND));
    }
    // El borrado sigue la misma regla que la carga: cualquier cuenta con sesión, sólo dentro del día del
    // movimiento. Borrar la foto de otro no expone nada que la tarjeta no muestre, y la evidencia de hoy se
    // corrige entre todos los que están en el depósito.
    const photoDate = service.salidaMovementDate(fastify.db, stored.movement_id);
    if (photoDate !== getSaoPauloDateString()) {
      return reply
        .status(409)
        .send(apiError('Movimento de outro dia: fotos só podem ser apagadas hoje.', SALIDA_ERROR_CODES.HISTORY_FROZEN));
    }

    // Quitar la foto visual tampoco es edición ERP: mismo criterio que anexarla. El movimiento
    // conciliado sigue sin poder borrarse; la evidencia de hoy se corrige entre el turno.
    const deleted = service.deleteSalidaPhoto(fastify.db, photoId);
    if (!deleted) {
      return reply.status(404).send(apiError('Foto não encontrada', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    try {
      const filePath = join(photosDir, deleted.file_path);
      if (existsSync(filePath)) await unlink(filePath);
    } catch {
      fastify.log.warn(`Failed to delete salida photo file: ${deleted.file_path}`);
    }

    return reply.send({ success: true });
  });

  /**
   * DELETE /:movementId
   *
   * Retira un borrador local. El movimiento conciliado o ya enviado al ERP no se toca: la respuesta 409 explica
   * por qué y la tarjeta no ofrece la acción. Las fotos se borran después de sus filas, igual que en la ruta de
   * una foto: un archivo sin fila es basura, una fila sin archivo es una tarjeta rota.
   */
  fastify.delete('/:movementId', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const movementId = parseId((request.params as { movementId: string }).movementId);
    if (movementId === null) return invalidId(reply);

    // El pasado es de sólo lectura, también para el borrado del movimiento entero: ayer ya se leyó y se firmó,
    // y las fotos de ayer ya estaban congeladas por su propia ruta. Sin esto, el dueño borraba desde acá lo que
    // la pantalla y la ruta de fotos le negaban.
    const movementDate = service.salidaMovementDate(fastify.db, movementId);
    if (movementDate !== null && movementDate !== getSaoPauloDateString()) {
      return reply
        .status(409)
        .send(apiError('Movimento de outro dia: só o de hoje pode ser excluído.', SALIDA_ERROR_CODES.HISTORY_FROZEN));
    }

    const override = parseAdminOverride(request.headers, request.user?.role === 'Administrador');
    if (!override.ok) return reply.status(override.status).send(apiError(override.message, override.code));

    try {
      const { photos } = service.deleteSalidaMovement(fastify.db, {
        id: movementId,
        userId: request.user!.sub,
        userRole: request.user?.role,
        override: override.override,
        ipAddress: request.ip,
      });

      for (const filePath of photos) {
        try {
          if (existsSync(join(photosDir, filePath))) await unlink(join(photosDir, filePath));
        } catch {
          fastify.log.warn(`Failed to delete salida photo file: ${filePath}`);
        }
      }

      try {
        appendLocalAeroLog({
          event: 'salida_delete',
          user: request.user!.username,
          role: request.user!.role,
          destinationUrl: 'local://salida',
          payload: { movementId, photoCount: photos.length },
          note: 'local=salida · action=delete',
        });
      } catch (error) {
        request.log.warn(`Failed to append the salida_delete audit line: ${String(error)}`);
      }

      return reply.send({ success: true });
    } catch (error) {
      if (error instanceof ErpLockedError) return erpLocked(reply, error.reasons, error.absolute);
      const code = (error as unknown as { code?: string })?.code;
      if (code === 'NOT_FOUND') {
        return reply.status(404).send(apiError('Movimento não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
      }
      if (code === 'NOT_OWNER') {
        return reply
          .status(403)
          .send(apiError('Este movimento pertence a outro operário', SALIDA_ERROR_CODES.NOT_OWNER));
      }
      fastify.log.error(error);
      return reply.status(400).send(apiError('Não foi possível excluir o movimento', SALIDA_ERROR_CODES.DELETE_FAILED));
    }
  });

  /**
   * GET /photos/public/:token
   *
   * The one route without a session, and the token is the credential: it is what a share sheet hands to
   * somebody who has none. Nothing is listed here and the token is never logged.
   */
  fastify.get('/photos/public/:token', async (request: FastifyRequest, reply: FastifyReply) => {
    const { token } = request.params as { token: string };
    if (!token || token.length < 16) {
      return reply.status(404).send(apiError('Foto não encontrada', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    const photo = service.getSalidaPhotoByPublicToken(fastify.db, token);
    if (!photo) {
      return reply.status(404).send(apiError('Foto não encontrada', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    const filePath = join(photosDir, photo.file_path);
    if (!existsSync(filePath)) {
      return reply.status(404).send(apiError('Arquivo da foto não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    try {
      const bytes = await readFile(filePath);
      return reply
        .header('Content-Type', photo.mime_type)
        .header('Cache-Control', 'private, no-store')
        .send(bytes);
    } catch {
      return reply.status(500).send(apiError('Falha ao ler o arquivo', SALIDA_ERROR_CODES.INVALID_PHOTO));
    }
  });
}
