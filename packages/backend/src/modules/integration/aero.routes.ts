import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { apiError } from '../../utils/api-error.js';
import { AERO_ERROR_CODES, AeroDispatchClaimSchema, AeroDispatchReleaseSchema, AeroLogAttemptSchema, AeroLogBodySchema, AeroLogClientSchema } from './aero.schema.js';
import { appendAeroLog } from './aero.log.service.js';
import {
  AERO_MOVEMENTS_ERROR_CODES,
  AeroMovementsFromReadAttemptBodySchema,
  AeroMovementsFromTicketBodySchema,
  AeroMovementsReadAttemptBodySchema,
} from './aero.movements.schema.js';
import {
  aeroMovementsTableExists,
  findAeroSnapshotByAttempt,
  ingestAeroReadAttempt,
  ingestBridgeTicketMovements,
  issueAeroReadAttempt,
  listAeroMovements,
  type AeroMovementsRefusal,
  type AeroSnapshotResult,
} from './aero.movements.service.js';
import { movementLenses } from '../reports/receipts.service.js';
import { aeroVaultRoutes } from './aero.vault.routes.js';
import { aeroStockRoutes } from './aero.stock.routes.js';
import { aeroStockIngestRoutes } from './aero.stock-ingest.routes.js';
import { AERO_BRIDGE_ERROR_CODES } from './aero.vault.schema.js';
import {
  claimLaunchesForDispatch,
  purgeExpiredDispatchClaims,
  releaseDispatchClaim,
  type DispatchOutcome,
} from '../massas/massas-dispatch.service.js';
import { bridgeTicketByAttempt, newAeroAttemptId } from './aero.tickets.service.js';
import { recordDispatchUnits, resolveDispatchUnitsOnRelease } from './aero.dispatch-units.service.js';

const UNCERTAIN_MESSAGE =
  'Este envio pode já ter sido gravado no ERP e ainda não foi verificado. ' +
  'Verifique no ERP antes de reenviar, para não duplicar.';
import { AeroPayloadError, buildAutoReadBody, buildMassasPayloadPlan } from './aero.payloads.service.js';

/** El endpoint cuyo reclamo se audita cuando no concede: el mismo camino que registra este plugin. */
const DISPATCH_CLAIMS_DESTINATION = '/api/integration/aero/dispatch-claims';

/**
 * Los dos códigos con los que la auditoría nombra un reclamo que no concedió sin un rechazo reconocible.
 *
 * Los rechazos con causa se auditan con el código que ya contesta la ruta (`AERO_BRIDGE_ALREADY_SENT`,
 * `AERO_BRIDGE_IN_FLIGHT`), para que un grep por el código encuentre la respuesta y su línea. Estos dos existen
 * porque no había ninguno: una respuesta sin `claimed` para el lanzamiento y un fallo del propio reclamo.
 */
const DISPATCH_CLAIM_AUDIT_CODES = {
  NOT_CLAIMED: 'AERO_DISPATCH_NOT_CLAIMED',
  GATE_FAILED: 'AERO_DISPATCH_CLAIM_FAILED',
} as const;

/**
 * Lo que hay que saber de un reclamo que no concedió, tal como lo va a leer el operador.
 *
 * `claimed` y `refused` son `null` cuando no hubo cuerpo: decir «lista vacía» de una respuesta que nunca llegó
 * sería inventar el dato que se está buscando.
 */
interface DispatchClaimDiagnosis {
  /** Los lanzamientos que la petición nombraba. */
  launchIds: readonly number[];
  /** Lo que el cuerpo llevaba en `claimed`. */
  claimed: readonly number[] | null;
  /** Lo que el cuerpo llevaba en `refused`. */
  refused: readonly { launchId: number; reason: string }[] | null;
  /** El motivo concreto, en las palabras con las que se va a leer el log. */
  cause: 'not-claimed' | 'already-sent' | 'in-flight' | 'uncertain' | 'internal-error';
  /** El código por el que se filtra: el de la respuesta cuando lo tiene, el propio cuando no. */
  error: string;
  /** El código HTTP de la respuesta que el teléfono va a intentar interpretar. */
  httpStatus: number;
}

/**
 * Deja la línea que explica un reclamo de despacho que no concedió el lanzamiento.
 *
 * Por qué existe: hubo un toque que terminó en «Sem resposta do ERP» sin crear reclamo y no se pudo reproducir.
 * El teléfono resume como `NO_ANSWER` toda respuesta del reclamo que no reconoce -- un 5xx, un 2xx que no nombra
 * el lanzamiento en `claimed`, un 409 con un código que no es ninguno de los dos esperados -- así que la única
 * evidencia de ese envío era la frase en la pantalla. Desde acá cada una de esas salidas deja el motivo, el
 * código HTTP, lo que el cuerpo traía, el cliente y el intento (`X-Trindade-Attempt`), en el mismo archivo que
 * el resto de la auditoría. El camino que concede no escribe nada: la auditoría de un envío normal no cambia.
 */
function auditDispatchClaimWithoutGrant(
  request: FastifyRequest,
  diagnosis: DispatchClaimDiagnosis,
): void {
  const rawClient = request.headers['x-trindade-client'];
  const parsedClient = typeof rawClient === 'string' ? AeroLogClientSchema.safeParse(rawClient) : null;
  const rawAttempt = request.headers['x-trindade-attempt'];
  const parsedAttempt = typeof rawAttempt === 'string' ? AeroLogAttemptSchema.safeParse(rawAttempt) : null;
  const claimedCount =
    diagnosis.claimed === null ? 'no-body' : `${diagnosis.claimed.length}/${diagnosis.launchIds.length}`;
  const refusedReasons =
    diagnosis.refused === null
      ? 'no-body'
      : diagnosis.refused.map((refusal) => refusal.reason).join(',') || 'none';

  // El diagnóstico no puede cambiar la respuesta: si el archivo de auditoría no se puede escribir, el reclamo tiene
  // que contestar lo mismo que contestaría sin instrumentación -- un 409 sigue siendo 409, una concesión parcial sigue
  // siendo 201 --. Se avisa por el log del proceso y se sigue.
  try {
    appendAeroLog({
      ts: new Date().toISOString(),
      event: 'launch_sync',
      phase: 'result',
      user: request.user!.username,
      role: request.user!.role,
      client: parsedClient?.success ? parsedClient.data : null,
      destinationUrl: DISPATCH_CLAIMS_DESTINATION,
      httpStatus: diagnosis.httpStatus,
      payload: {
        launchIds: diagnosis.launchIds,
        claimed: diagnosis.claimed,
        refused: diagnosis.refused,
      },
      response: null,
      error: diagnosis.error,
      // Un solo lanzamiento se puede filtrar por `launchId`; con varios la lista queda en el payload y la fila no
      // se atribuye a uno de ellos.
      launchId: diagnosis.launchIds.length === 1 ? diagnosis.launchIds[0] : null,
      note: `dispatch_claim_no_grant · cause=${diagnosis.cause} · claimed=${claimedCount} · refused=${refusedReasons}`,
      attemptId: parsedAttempt?.success ? parsedAttempt.data : null,
      durationMs: null,
    });
  } catch (err) {
    request.log.warn(`The dispatch-claim diagnosis could not be written to the audit log: ${err instanceof Error ? err.message : String(err)}`);
  }
}


/**
 * Integración Aero en /api/integration/aero.
 *
 * Android directo reclama con launchGroups y recibe payloadBodies del servidor más un
 * read-attempt para la auto-lectura. El espejo sólo se escribe desde un ticket web o un
 * read-attempt Android, parseando la respuesta cruda en el servidor.
 */
export async function aeroIntegrationRoutes(fastify: FastifyInstance) {
  await fastify.register(aeroVaultRoutes);
  await fastify.register(aeroStockRoutes);
  await fastify.register(aeroStockIngestRoutes);

  fastify.post('/log', { preHandler: [fastify.authenticate] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = AeroLogBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send(apiError('Evento de integração inválido', AERO_ERROR_CODES.INVALID_AERO_LOG, parsed.error.flatten()));
    }
    const body = parsed.data;
    appendAeroLog({
      ts: new Date().toISOString(),
      event: body.event,
      phase: body.phase ?? null,
      user: request.user!.username,
      role: request.user!.role,
      destinationUrl: body.destinationUrl,
      httpStatus: body.httpStatus ?? null,
      payload: body.payload ?? null,
      response: body.response ?? null,
      error: body.error ?? null,
      launchId: body.launchId ?? null,
      note: body.note ?? null,
      client: body.client ?? null,
      attemptId: body.attemptId ?? null,
      durationMs: body.durationMs ?? null,
      appVersion: body.appVersion,
      buildNumber: body.buildNumber,
    });
    return reply.status(200).send({ ok: true });
  });

  fastify.get('/movements', { preHandler: [fastify.authenticate] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const date = (request.query as { date?: unknown } | undefined)?.date;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return reply.status(400).send(apiError('Data inválida: use AAAA-MM-DD', AERO_MOVEMENTS_ERROR_CODES.INVALID_DATE_FORMAT));
    }
    if (!aeroMovementsTableExists(fastify.db)) {
      return reply.status(503).send(apiError('A tabela espelho do ERP não existe: rode as migrações', AERO_MOVEMENTS_ERROR_CODES.NOT_MIGRATED));
    }
    return reply.send({ date, movements: listAeroMovements(fastify.db, date) });
  });

  function snapshotReply(reply: FastifyReply, result: AeroSnapshotResult | AeroMovementsRefusal) {
    if ('code' in result) return reply.status(result.status).send(apiError(result.error, result.code));
    const lenses = movementLenses(result.movements);
    return reply.status(201).send({
      saved: result.saved,
      skipped: result.skipped,
      ...lenses,
      snapshotId: result.snapshotId,
      sourceKind: result.sourceKind,
      attemptId: result.attemptId,
      date: result.date,
      sides: result.sides,
    });
  }

  /** Snapshot transformado legacy: rechazado; la procedencia ahora es obligatoria. */
  fastify.post('/movements', { preHandler: [fastify.authenticate] }, async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.status(400).send(apiError(
      'El espejo ya no acepta snapshots transformados: use /movements/from-ticket o un read-attempt con la respuesta cruda del ERP.',
      AERO_MOVEMENTS_ERROR_CODES.PROVENANCE_REQUIRED,
    ));
  });

  fastify.post('/movements/read-attempts', { preHandler: [fastify.authenticate] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = AeroMovementsReadAttemptBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send(apiError('Informe date y sides válidos', AERO_MOVEMENTS_ERROR_CODES.INVALID_MOVEMENTS, parsed.error.flatten()));
    }
    try {
      const attempt = issueAeroReadAttempt(fastify.db, {
        userId: request.user!.sub,
        date: parsed.data.date,
        sides: parsed.data.sides,
      });
      return reply.status(201).send(attempt);
    } catch (error) {
      if (error instanceof AeroPayloadError) return reply.status(error.status).send(apiError(error.message, error.code));
      throw error;
    }
  });

  fastify.post(
    '/movements/from-read-attempt',
    { preHandler: [fastify.authenticate], bodyLimit: 3 * 1024 * 1024 },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = AeroMovementsFromReadAttemptBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send(apiError('Informe attemptId y rawResult', AERO_MOVEMENTS_ERROR_CODES.INVALID_MOVEMENTS, parsed.error.flatten()));
      }
      const result = ingestAeroReadAttempt(fastify.db, {
        userId: request.user!.sub,
        isAdmin: request.user!.role === 'Administrador',
        attemptId: parsed.data.attemptId,
        rawResult: parsed.data.rawResult,
      });
      return snapshotReply(reply, result);
    },
  );

  fastify.post('/movements/from-ticket', { preHandler: [fastify.authenticate] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = AeroMovementsFromTicketBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send(apiError('Informe attemptId', AERO_MOVEMENTS_ERROR_CODES.INVALID_MOVEMENTS, parsed.error.flatten()));
    }
    const ticket = bridgeTicketByAttempt(fastify.db, parsed.data.attemptId);
    if (!ticket) {
      return reply.status(404).send(apiError('Intento de ticket no encontrado', AERO_MOVEMENTS_ERROR_CODES.ATTEMPT_NOT_FOUND));
    }
    if (ticket.user_id !== request.user!.sub && request.user!.role !== 'Administrador') {
      return reply.status(403).send(apiError('Este intento pertenece a otro operário', AERO_MOVEMENTS_ERROR_CODES.ATTEMPT_FORBIDDEN));
    }
    const existing = findAeroSnapshotByAttempt(fastify.db, parsed.data.attemptId);
    if (existing) return snapshotReply(reply, existing);
    const result = ingestBridgeTicketMovements(fastify.db, ticket);
    if (result === null) {
      return reply.status(409).send(apiError(
        'El ticket todavía no tiene una lectura ERP guardada para ingerir.',
        AERO_MOVEMENTS_ERROR_CODES.RAW_INVALID,
      ));
    }
    return snapshotReply(reply, result);
  });

  fastify.post('/dispatch-claims/release', { preHandler: [fastify.authenticate] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = AeroDispatchReleaseSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send(apiError('Informe launchIds y attemptId', 'AERO_DISPATCH_INVALID', parsed.error.flatten()));
    }
    const launchIds = parsed.data.launchIds;
    if (new Set(launchIds).size !== launchIds.length) {
      return reply.status(400).send(apiError('Os lançamentos informados são repetidos', AERO_BRIDGE_ERROR_CODES.INVALID_PAYLOADS));
    }
    const userId = request.user!.sub;
    const isAdmin = request.user!.role === 'Administrador';
    const outcome = fastify.db.transaction(() => {
      for (const launchId of launchIds) {
        const exists = fastify.db.prepare('SELECT 1 AS ok FROM massa_launches WHERE id = ?').get(launchId);
        if (!exists) return { ok: false as const, status: 404, code: AERO_BRIDGE_ERROR_CODES.NOT_FOUND, message: 'Um dos lançamentos não existe' };
      }
      const claims = launchIds.map((launchId) => ({
        launchId,
        claim: fastify.db.prepare('SELECT user_id, attempt_id FROM massa_launch_dispatches WHERE launch_id = ?').get(launchId) as
          | { user_id: number; attempt_id: string | null }
          | undefined,
      }));
      const blocked = claims.find(({ claim }) => claim && (claim.attempt_id !== parsed.data.attemptId || (claim.user_id !== userId && !isAdmin)));
      if (blocked) {
        return { ok: false as const, status: 409, code: AERO_BRIDGE_ERROR_CODES.IN_FLIGHT, message: 'Só o titular do intento ou um Administrador pode liberar este reclamo.' };
      }
      const released = claims
        .filter(({ claim }) => claim !== undefined)
        .map(({ launchId }) => launchId)
        .filter((launchId) => releaseDispatchClaim(fastify.db, launchId, { userId, isAdmin, attemptId: parsed.data.attemptId }));
      // Liberar afirma que ese viaje provablemente no escribió (rechazo
      // definitivo Android o ticket web nunca canjeado); una unidad web ya
      // canjeada no se resuelve acá y sigue incierta hasta verificar.
      resolveDispatchUnitsOnRelease(fastify.db, { attemptId: parsed.data.attemptId, launchIds, userId, isAdmin });
      return { ok: true as const, released };
    }).immediate();
    if (!outcome.ok) return reply.status(outcome.status).send(apiError(outcome.message, outcome.code));
    return reply.status(200).send({ released: outcome.released });
  });

  fastify.post('/dispatch-claims', { preHandler: [fastify.authenticate] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = AeroDispatchClaimSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send(apiError('Informe launchGroups válidos', 'AERO_DISPATCH_INVALID', parsed.error.flatten()));
    }
    const userId = request.user!.sub;
    const isAdmin = request.user!.role === 'Administrador';
    let plan;
    try {
      plan = buildMassasPayloadPlan(fastify.db, parsed.data.launchGroups, { userId, isAdmin });
    } catch (error) {
      if (error instanceof AeroPayloadError) {
        auditDispatchClaimWithoutGrant(request, {
          launchIds: parsed.data.launchGroups.flat(),
          claimed: [],
          refused: [],
          cause: 'not-claimed',
          error: error.code,
          httpStatus: error.status,
        });
        return reply.status(error.status).send(apiError(error.message, error.code));
      }
      throw error;
    }
    const attemptId = newAeroAttemptId();
    type Outcome =
      | { ok: true; dispatch: DispatchOutcome; readAttempt: ReturnType<typeof issueAeroReadAttempt> }
      | { ok: false; dispatch: DispatchOutcome };
    let outcome: Outcome;
    try {
      outcome = fastify.db.transaction((): Outcome => {
        purgeExpiredDispatchClaims(fastify.db);
        const dispatch = claimLaunchesForDispatch(fastify.db, plan.launchIds, userId, {
          attemptId,
          previousAttemptId: parsed.data.previousAttemptId,
          isAdmin,
        });
        if (dispatch.refused.length > 0) return { ok: false, dispatch };
        const readAttempt = issueAeroReadAttempt(fastify.db, { userId, date: plan.date!, sides: ['E'] });
        // El plan viaja en esta respuesta: desde acá el desenlace es incierto
        // hasta el rechazo cierto liberado o una lectura posterior.
        recordDispatchUnits(fastify.db, {
          attemptId,
          kind: 'massas',
          source: 'android_claim',
          userId,
          movementDate: plan.date!,
          side: 'E',
          units: plan.units,
          status: 'uncertain',
          readAttemptId: readAttempt.attemptId,
        });
        return { ok: true, dispatch, readAttempt };
      }).immediate();
    } catch (error) {
      auditDispatchClaimWithoutGrant(request, {
        launchIds: plan.launchIds,
        claimed: null,
        refused: null,
        cause: 'internal-error',
        error: DISPATCH_CLAIM_AUDIT_CODES.GATE_FAILED,
        httpStatus: 500,
      });
      throw error;
    }
    if (!outcome.ok) {
      const refusal = outcome.dispatch.refused[0];
      const code = refusal.reason === 'not-found'
        ? AERO_BRIDGE_ERROR_CODES.NOT_FOUND
        : refusal.reason === 'already-sent'
          ? AERO_BRIDGE_ERROR_CODES.ALREADY_SENT
          : refusal.reason === 'uncertain'
            ? AERO_BRIDGE_ERROR_CODES.UNCERTAIN
            : AERO_BRIDGE_ERROR_CODES.IN_FLIGHT;
      auditDispatchClaimWithoutGrant(request, {
        launchIds: plan.launchIds,
        claimed: outcome.dispatch.claimed,
        refused: outcome.dispatch.refused,
        cause: refusal.reason === 'not-found' ? 'not-claimed' : refusal.reason,
        error: code,
        httpStatus: refusal.reason === 'not-found' ? 404 : 409,
      });
      return reply.status(refusal.reason === 'not-found' ? 404 : 409).send(apiError(
        refusal.reason === 'not-found'
          ? 'Um dos lançamentos não existe'
          : refusal.reason === 'already-sent'
            ? 'Este lançamento já está no ERP.'
            : refusal.reason === 'uncertain'
              ? UNCERTAIN_MESSAGE
              : 'Este lançamento já está sendo enviado por outro dispositivo.',
        code,
      ));
    }
    return reply.status(201).send({
      attemptId,
      claimed: outcome.dispatch.claimed,
      renewed: outcome.dispatch.renewed,
      expiresAt: outcome.dispatch.expiresAt,
      endpoint: 'entradasitem',
      payloadBodies: plan.payloadBodies,
      date: plan.date,
      readAttemptId: outcome.readAttempt.attemptId,
      readEndpoint: outcome.readAttempt.endpoint,
      readBody: buildAutoReadBody(plan.date!, 'E'),
      readExpiresAt: outcome.readAttempt.expiresAt,
    });
  });
}
