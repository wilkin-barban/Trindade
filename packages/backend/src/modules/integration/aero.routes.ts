import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { apiError } from '../../utils/api-error.js';
import { AERO_ERROR_CODES, AeroLogAttemptSchema, AeroLogBodySchema, AeroLogClientSchema } from './aero.schema.js';
import { appendAeroLog } from './aero.log.service.js';
import { AERO_MOVEMENTS_ERROR_CODES, AeroMovementsBodySchema } from './aero.movements.schema.js';
import {
  aeroMovementsTableExists,
  listAeroMovements,
  saveAeroMovements,
} from './aero.movements.service.js';
import { movementLenses } from '../reports/receipts.service.js';
import { aeroVaultRoutes } from './aero.vault.routes.js';
import { AERO_BRIDGE_ERROR_CODES } from './aero.vault.schema.js';
import {
  claimLaunchesForDispatch,
  purgeExpiredDispatchClaims,
  releaseDispatchClaim,
  type DispatchOutcome,
} from '../massas/massas-dispatch.service.js';
import { massaLaunchOwnerId } from '../massas/massas.service.js';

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
  cause: 'not-claimed' | 'already-sent' | 'in-flight' | 'internal-error';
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
 * Integration module — Fastify plugin, registered at /api/integration/aero.
 *
 * Two things live here. The audit trail is write-only, because the log is inspected by an operator over
 * SSH and not by the browser: every signed-in operator appends to it, because every operator can dispatch
 * a launch from their own phone and the plant needs the real author of each line. The ERP mirror is read by
 * the whole plant: the bridge can only run on one phone, and every other device reads the snapshot it left
 * behind.
 *
 * The vault and its bridge tickets are registered here, as a child plugin, so they share this prefix: the paths
 * are /settings, /bridge-tickets and /bridge-tickets/redeem inside /api/integration/aero.
 */
export async function aeroIntegrationRoutes(fastify: FastifyInstance) {
  await fastify.register(aeroVaultRoutes);

  /**
   * POST /api/integration/aero/log
   *
   * Appends one line to `logs/aero-integration.log`. Any authenticated user may append: the identity
   * written on the line is the one the token resolved to against the database, never one sent in the
   * body, so opening the write does not open the identity. The body is validated strictly, so a client
   * cannot smuggle credentials either.
   */
  fastify.post(
    '/log',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = AeroLogBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .status(400)
          .send(
            apiError(
              'Evento de integração inválido',
              AERO_ERROR_CODES.INVALID_AERO_LOG,
              parsed.error.flatten(),
            ),
          );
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
    },
  );

  /**
   * GET /api/integration/aero/movements?date=YYYY-MM-DD
   *
   * The day's seats as the ERP reported them. Any signed-in operator reads this: the mirror is a copy of
   * what the company already recorded, and hiding it would force each phone to run the shortcut.
   */
  fastify.get(
    '/movements',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const date = (request.query as { date?: unknown } | undefined)?.date;
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return reply
          .status(400)
          .send(apiError('Data inválida: use AAAA-MM-DD', AERO_MOVEMENTS_ERROR_CODES.INVALID_DATE_FORMAT));
      }

      if (!aeroMovementsTableExists(fastify.db)) {
        return reply
          .status(503)
          .send(
            apiError(
              'A tabela espelho do ERP não existe: rode as migrações',
              AERO_MOVEMENTS_ERROR_CODES.NOT_MIGRATED,
            ),
          );
      }

      return reply.send({ date, movements: listAeroMovements(fastify.db, date) });
    },
  );

  /**
   * POST /api/integration/aero/dispatch-claims/release
   *
   * Suelta el reclamo de un envío que no llegó al ERP.
   *
   * El cliente avisa cuando el viaje falló — host caído, credenciales rechazadas — para que la fila se pueda
   * reintentar de inmediato en vez de esperar el vencimiento con el mensaje «otro dispositivo lo está enviando».
   * Es idempotente: liberar lo que no está reclamado no es un error.
   */
  fastify.post(
    '/dispatch-claims/release',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = request.body as { launchIds?: unknown } | undefined;
      const launchIds = Array.isArray(body?.launchIds)
        ? body.launchIds.filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0)
        : [];
      for (const launchId of launchIds) releaseDispatchClaim(fastify.db, launchId);
      return reply.status(200).send({ released: launchIds });
    },
  );

  /**
   * POST /api/integration/aero/dispatch-claims
   *
   * Reclama el despacho de uno o más lanzamientos antes de escribirlos en el ERP.
   *
   * El teléfono Android escribe en Aero32 directamente, sin pasar por el puente, así que el ticket no lo cubre.
   * Sin este paso, la guarda del servidor sólo protegería a los dos clientes que usan el puente y un envío desde
   * el teléfono seguiría pudiendo duplicar el asiento que un Administrador manda desde la web -- que es el caso
   * del 2026-11-30. El reclamo es el mismo: uno por lanzamiento, con vencimiento, y la respuesta dice cuál quedó
   * fuera y por qué.
   *
   * Desde A2, toda respuesta que no concede el lanzamiento deja además una línea de auditoría con la causa, el
   * código HTTP, lo que el cuerpo traía y el intento del cliente: el teléfono resume esas respuestas como
   * «Sem resposta do ERP» y hasta ahora el servidor no dejaba rastro de por qué no había reclamado nada.
   */
  fastify.post(
    '/dispatch-claims',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = request.body as { launchIds?: unknown } | undefined;
      const launchIds = Array.isArray(body?.launchIds)
        ? body.launchIds.filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0)
        : [];
      if (launchIds.length === 0) {
        return reply.status(400).send(apiError('Nenhum lançamento informado', 'AERO_DISPATCH_INVALID'));
      }

      const userId = request.user!.sub;
      const isAdmin = request.user!.role === 'Administrador';
      const foreign = launchIds.find((launchId) => {
        const owner = massaLaunchOwnerId(fastify.db, launchId);
        return owner !== null && owner !== userId && !isAdmin;
      });
      if (foreign !== undefined) {
        return reply
          .status(403)
          .send(apiError('Este lançamento pertence a outro operário', AERO_BRIDGE_ERROR_CODES.FORBIDDEN));
      }

      // Se purga lo vencido antes de reclamar: la tabla sólo crecía y nadie la barría. La purga va dentro del
      // mismo `try`: si la tabla no está, el teléfono ve un 5xx y merece la misma línea que un reclamo caído.
      let outcome: DispatchOutcome;
      try {
        purgeExpiredDispatchClaims(fastify.db);
        outcome = claimLaunchesForDispatch(fastify.db, launchIds, userId);
      } catch (error) {
        auditDispatchClaimWithoutGrant(request, {
          launchIds,
          claimed: null,
          refused: null,
          cause: 'internal-error',
          error: DISPATCH_CLAIM_AUDIT_CODES.GATE_FAILED,
          httpStatus: 500,
        });
        throw error;
      }

      const refusal = outcome.refused[0];
      if (refusal) {
        const alreadySent = refusal.reason === 'already-sent';
        const code = alreadySent ? AERO_BRIDGE_ERROR_CODES.ALREADY_SENT : AERO_BRIDGE_ERROR_CODES.IN_FLIGHT;
        auditDispatchClaimWithoutGrant(request, {
          launchIds,
          claimed: outcome.claimed,
          refused: outcome.refused,
          cause: refusal.reason,
          error: code,
          httpStatus: 409,
        });
        return reply
          .status(409)
          .send(
            apiError(
              alreadySent ? 'Este lançamento já está no ERP.' : 'Este lançamento já está sendo enviado por outro dispositivo.',
              code,
            ),
          );
      }

      // Un 201 con la lista vacía decía «adelante» a un cliente que no reclamó nada: los ids inexistentes pasan
      // la guarda de propiedad y el servicio los saltea. Se contesta el hecho, no un éxito vacío.
      if (outcome.claimed.length === 0) {
        auditDispatchClaimWithoutGrant(request, {
          launchIds,
          claimed: outcome.claimed,
          refused: outcome.refused,
          cause: 'not-claimed',
          error: DISPATCH_CLAIM_AUDIT_CODES.NOT_CLAIMED,
          httpStatus: 409,
        });
        return reply
          .status(409)
          .send(apiError('Nenhum lançamento desta remessa existe no Trindade.', AERO_BRIDGE_ERROR_CODES.ALREADY_SENT));
      }

      // Un 2xx que no nombra todos los lanzamientos pedidos es la concesión a medias: el teléfono lee el éxito y
      // viaja al ERP con una fila que nunca se reclamó. La respuesta se queda como está -- cambiarla es otra
      // decisión -- pero la línea deja de esconder que el reclamo no cubrió la remesa entera.
      const ungranted = launchIds.filter((launchId) => !outcome.claimed.includes(launchId));
      if (ungranted.length > 0) {
        auditDispatchClaimWithoutGrant(request, {
          launchIds,
          claimed: outcome.claimed,
          refused: outcome.refused,
          cause: 'not-claimed',
          error: DISPATCH_CLAIM_AUDIT_CODES.NOT_CLAIMED,
          httpStatus: 201,
        });
      }

      return reply.status(201).send({ claimed: outcome.claimed });
    },
  );

  /**
   * POST /api/integration/aero/movements
   *
   * Stores the answer the bridge brought back for one day. Authenticated, like the read, and validated
   * strictly: the body is whatever came out of a phone, and a seat this module cannot describe is refused
   * instead of stored. The mirror is a cache of the company's records, never an authority over them.
   */
  fastify.post(
    '/movements',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = AeroMovementsBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .status(400)
          .send(
            apiError(
              'Movimentações inválidas',
              AERO_MOVEMENTS_ERROR_CODES.INVALID_MOVEMENTS,
              parsed.error.flatten(),
            ),
          );
      }

      if (!aeroMovementsTableExists(fastify.db)) {
        return reply
          .status(503)
          .send(
            apiError(
              'A tabela espelho do ERP não existe: rode as migrações',
              AERO_MOVEMENTS_ERROR_CODES.NOT_MIGRATED,
            ),
          );
      }

      const saved = saveAeroMovements(fastify.db, parsed.data);
      if (typeof saved !== 'number') {
        // A past day is frozen by the calendar, not by the clock. The refusal is audited with the date so
        // an operator reading the log sees which night a phone kept trying to rewrite.
        //
        // The client is the caller's declaration, not an assumption. This route used to write `android`
        // unconditionally, which turned any other caller into a false Android line.
        const rawClient = request.headers['x-trindade-client'];
        const parsedClient =
          typeof rawClient === 'string' ? AeroLogClientSchema.safeParse(rawClient) : null;
        // The attempt belongs to the caller, like the client: the web page writes it down before leaving
        // for the shortcut and sends it back on the return. Inventing one here would pair the refusal with
        // a request that never existed.
        const rawAttempt = request.headers['x-trindade-attempt'];
        const parsedAttempt =
          typeof rawAttempt === 'string' ? AeroLogAttemptSchema.safeParse(rawAttempt) : null;
        appendAeroLog({
          ts: new Date().toISOString(),
          event: 'read_history',
          phase: 'result',
          user: request.user!.username,
          role: request.user!.role,
          destinationUrl: '/api/integration/aero/movements',
          httpStatus: 409,
          payload: { date: parsed.data.date },
          response: null,
          error: saved.code,
          launchId: null,
          note: 'sync_refused',
          client: parsedClient?.success ? parsedClient.data : null,
          attemptId: parsedAttempt?.success ? parsedAttempt.data : null,
          durationMs: null,
        });
        return reply.status(409).send(apiError(saved.error, saved.code));
      }

      // The day is stored whole and counted twice: each screen asks the lens it cares about, so counting
      // here keeps the catalogue in one place instead of a copy on the phone.
      const lenses = movementLenses(parsed.data.movements);

      // The write leaves its line, not only the refusals. Any authenticated account may replace a day's mirror
      // -- the phones and the web both bring results correlated by ticket -- so the log is the only place that
      // says who replaced it and with how much. Without this line a mirror could change and nobody could tell
      // which device did it.
      const rawWriteClient = request.headers['x-trindade-client'];
      const writeClient = typeof rawWriteClient === 'string' ? AeroLogClientSchema.safeParse(rawWriteClient) : null;
      const rawWriteAttempt = request.headers['x-trindade-attempt'];
      const writeAttempt =
        typeof rawWriteAttempt === 'string' ? AeroLogAttemptSchema.safeParse(rawWriteAttempt) : null;
      appendAeroLog({
        ts: new Date().toISOString(),
        event: 'read_history',
        phase: 'result',
        user: request.user!.username,
        role: request.user!.role,
        client: writeClient?.success ? writeClient.data : 'web',
        destinationUrl: '/api/integration/aero/movements',
        httpStatus: 201,
        note: `date=${parsed.data.date} · movements=${parsed.data.movements.length} · stored=${saved}`,
        attemptId: writeAttempt?.success ? writeAttempt.data : null,
        durationMs: null,
        payload: null,
        response: null,
        error: null,
        launchId: null,
      });

      return reply.status(201).send({ saved, ...lenses });
    },
  );
}
