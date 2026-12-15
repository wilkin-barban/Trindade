import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { apiError, MASSAS_ERROR_CODES } from '../../utils/api-error.js';
import { getSaoPauloDateString } from '../../utils/date.js';
import {
  createMassaLaunches,
  findMassaProduct,
  massaLaunchDate,
  massaLaunchOwnerId,
  deleteMassaLaunch,
  massasLaunchDayView,
  massasLaunchHistory,
  updateMassaLaunch,
} from './massas.service.js';
import {
  MassasLaunchCreateBodySchema,
  MassasLaunchUpdateBodySchema,
} from './massas.schema.js';
import { canImportSeat } from './massas-import-policy.js';
import { normalizeOperatorName, resolveOperatorLink, resolveSeatOwnerUserId } from './massas-operator.js';
import { massasReportDayView } from './massas-report.service.js';

const dateQuery = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD').optional(),
});

const paramId = z.object({
  id: z.coerce.number().int().positive(),
});

export async function massasRoutes(fastify: FastifyInstance) {
  fastify.get('/', { preHandler: [fastify.authenticate] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = dateQuery.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send(apiError('Data inválida', MASSAS_ERROR_CODES.INVALID_DATE_FORMAT));
    }
    const targetDate = parsed.data.date ?? getSaoPauloDateString();
    return reply.send(massasLaunchDayView(fastify.db, targetDate));
  });

  // The day as the report reads it: launches here plus the tablet production that reconciles with nothing.
  // `/` keeps answering the launches alone, because that screen is about typing, not about counting.
  fastify.get('/report', { preHandler: [fastify.authenticate] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = dateQuery.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send(apiError('Data inválida', MASSAS_ERROR_CODES.INVALID_DATE_FORMAT));
    }
    const targetDate = parsed.data.date ?? getSaoPauloDateString();
    return reply.send(massasReportDayView(fastify.db, targetDate));
  });

  fastify.get('/history', { preHandler: [fastify.authenticate] }, async (request: FastifyRequest, reply: FastifyReply) => {
    // `?days=N` acota cuántos días con lanzamientos se devuelven; la tira de fechas no necesita la historia entera.
    const raw = (request.query as { days?: unknown } | undefined)?.days;
    let days: number | undefined;
    if (raw !== undefined) {
      const parsed = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 366) {
        return reply
          .status(400)
          .send(apiError('Dias inválidos: use um inteiro entre 1 e 366', MASSAS_ERROR_CODES.INVALID_LAUNCH_DATA));
      }
      days = parsed;
    }
    return reply.send({ days: massasLaunchHistory(fastify.db, { days }) });
  });

  fastify.post('/', { preHandler: [fastify.authenticate] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = MassasLaunchCreateBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send(apiError('Dados de lançamento inválidos', MASSAS_ERROR_CODES.INVALID_LAUNCH_DATA, parsed.error.format()));
    }

    const { date, product_code, boxes, items, ent_lan: bodyEntLan, operator_name: bodyOperatorName } = parsed.data;
    const targetDate = date ?? getSaoPauloDateString();

    const todayInSaoPaulo = getSaoPauloDateString();
    if (targetDate > todayInSaoPaulo) {
      return reply.status(400).send(apiError('Não é possível lançar em datas futuras', MASSAS_ERROR_CODES.FUTURE_DATE));
    }

    const targetItems = items ?? (product_code && boxes ? [{ product_code, boxes }] : bodyEntLan !== undefined ? [{}] : []);

    if (targetItems.length === 0) {
      return reply.status(400).send(apiError('Envie uma lista de itens ou informe produto e caixas', MASSAS_ERROR_CODES.EMPTY_ITEMS));
    }

    // One seat is one product line: a request that names a single seat for several items would store the
    // same seat on lines it cannot belong to, so it is refused instead of guessed.
    if (bodyEntLan !== undefined && targetItems.length > 1) {
      return reply
        .status(400)
        .send(
          apiError(
            'Um único ent_lan não pode descrever vários itens: envie ent_lan no item a que pertence',
            MASSAS_ERROR_CODES.INVALID_LAUNCH_DATA,
          ),
        );
    }

    // Importación ent_lan: el asiento exacto de hoy, lado E y con procedencia manda.
    // Producto/cajas/operador se derivan de él; cualquier campo contradictorio rechaza
    // todo el batch sin crear filas. Un asiento legacy sin snapshot no se importa hasta
    // volver a leerse con procedencia.
    type SeatItem = { product_code: string; boxes: number; ent_lan: number | null; operatorName: string | null };
    const seatItems: SeatItem[] = [];
    for (const item of targetItems) {
      const entLan = item.ent_lan ?? bodyEntLan ?? null;
      const claimedOperator = item.operator_name ?? bodyOperatorName ?? null;
      if (entLan === null) {
        seatItems.push({
          product_code: item.product_code!,
          boxes: item.boxes!,
          ent_lan: null,
          operatorName: claimedOperator,
        });
        continue;
      }
      const seat = fastify.db.prepare(
        `SELECT movement_date, product_code, quantity, entry_date, operator_name, movement_type, last_snapshot_id
           FROM aero_movements WHERE ent_lan = ? ORDER BY movement_date DESC, id DESC`,
      ).all(entLan) as Array<{
        movement_date: string;
        product_code: string;
        quantity: number;
        entry_date: string;
        operator_name: string;
        movement_type: string;
        last_snapshot_id: number | null;
      }>;
      const exactRows = seat.filter((row) =>
        row.movement_date === targetDate &&
        row.entry_date === targetDate &&
        row.movement_type === 'E' &&
        row.last_snapshot_id !== null &&
        (item.product_code === undefined ||
          row.product_code.replace(/^0+/, '') === item.product_code.replace(/^0+/, '')),
      );
      const exact = exactRows.length === 1 ? exactRows[0] : undefined;
      const product = exact ? findMassaProduct(exact.product_code.replace(/^0+/, '')) : undefined;
      const derivedBoxes = exact && product ? exact.quantity / product.unitsPerBox : Number.NaN;
      const mismatch =
        targetDate !== todayInSaoPaulo ||
        exact === undefined ||
        product === undefined ||
        !Number.isInteger(derivedBoxes) ||
        derivedBoxes <= 0 ||
        (item.boxes !== undefined && item.boxes !== derivedBoxes) ||
        (claimedOperator !== null &&
          normalizeOperatorName(claimedOperator) !== normalizeOperatorName(exact.operator_name) &&
          !(
            resolveOperatorLink(fastify.db, claimedOperator).status === 'linked' &&
            resolveOperatorLink(fastify.db, exact.operator_name).status === 'linked' &&
            (resolveOperatorLink(fastify.db, claimedOperator) as { userId: number }).userId ===
              (resolveOperatorLink(fastify.db, exact.operator_name) as { userId: number }).userId
          ));
      if (mismatch) {
        return reply.status(409).send(apiError(
          'Este asiento del ERP no coincide con el espejo de hoy o no tiene procedencia verificable; vuelva a leer los movimientos antes de importar.',
          MASSAS_ERROR_CODES.SEAT_MISMATCH,
        ));
      }
      seatItems.push({
        product_code: product!.code,
        boxes: derivedBoxes,
        ent_lan: entLan,
        operatorName: exact!.operator_name,
      });
    }
    if (new Set(seatItems.flatMap((item) => (item.ent_lan === null ? [] : [item.ent_lan]))).size !==
        seatItems.filter((item) => item.ent_lan !== null).length) {
      return reply.status(409).send(apiError(
        'El mismo asiento del ERP viene repetido en la importación.',
        MASSAS_ERROR_CODES.SEAT_MISMATCH,
      ));
    }

    // A worker imports only what the ERP already attributes to them; an administrator imports anybody's.
    // The owner comes from the mirrored seat rather than from the body, so naming somebody else in
    // `operator_name` cannot hand a worker boxes that are not theirs. A seat the mirror never saw has no
    // owner here, and an owner nobody can prove is an administrator's to import.
    // Every seat in the body is checked, not just the first: the array is the unit the API accepts, so one
    // authorized seat at the front must not carry somebody else's seats in behind it. No seat means no
    // import, and a manual launch is the asker's own work that the owner rule never touches.
    // A seat with no proven owner is not a permission problem: it is a seat whose operator Trindade cannot
    // name, and the service answers that with its own code so the screen can offer to create the operator.
    // Only somebody else's seat -- an owner the mirror knows and the asker is not -- is refused here.
    const claimedSeats = seatItems.flatMap((item) => (item.ent_lan === null ? [] : [item.ent_lan]));
    const refusedSeat = claimedSeats.find((seat) => {
      const ownerUserId = resolveSeatOwnerUserId(fastify.db, seat);
      return (
        ownerUserId !== null &&
        !canImportSeat({ ownerUserId, userId: request.user!.sub, isAdmin: request.user?.role === 'Administrador' })
      );
    });
    if (refusedSeat !== undefined) {
      return reply
        .status(403)
        .send(apiError('Este lançamento pertence a outro operário', MASSAS_ERROR_CODES.FORBIDDEN));
    }

    // A manual launch has no seat to prove whose work it is, so the body's name is the only claim it makes.
    // Left alone, that claim let any worker store boxes under another operator's account: `ownerFor` resolves
    // the name and writes the row with that user's id. A worker may therefore name only themselves; an
    // administrator keeps the faculty, because fixing somebody else's line is the office's job.
    // An unknown name is not a permission problem -- the service still answers OPERATOR_NOT_LINKED for it.
    const refusedOperator =
      request.user?.role === 'Administrador'
        ? undefined
        : seatItems.find((item) => {
            if (item.ent_lan !== null) return false;
            const link = resolveOperatorLink(fastify.db, item.operatorName);
            if (link.status === 'missing') return false;
            return link.userId !== request.user!.sub;
          });
    if (refusedOperator !== undefined) {
      return reply
        .status(403)
        .send(
          apiError(
            'Só um administrador pode lançar em nome de outro operário',
            MASSAS_ERROR_CODES.FORBIDDEN,
          ),
        );
    }

    try {
      const created = createMassaLaunches(fastify.db, {
        date: targetDate,
        userId: request.user!.sub,
        // Only the body's own name; each item carries its own inside `items`.
        operatorName: bodyOperatorName ?? null,
        items: seatItems,
      });
      return reply.status(201).send({ created });
    } catch (error) {
      const code = (error as unknown as { code?: string })?.code;
      if (code === 'HISTORY_FROZEN') {
        // The day closed at midnight: no role reopens it, and the answer says so instead of blaming the body.
        return reply
          .status(409)
          .send(
            apiError(
              'O histórico de massas é somente leitura: dias passados não podem ser alterados',
              MASSAS_ERROR_CODES.HISTORY_FROZEN,
            ),
          );
      }
      if (code === 'ALREADY_IMPORTED') {
        return reply
          .status(409)
          .send(apiError('Este lançamento do ERP já foi importado', MASSAS_ERROR_CODES.ALREADY_IMPORTED));
      }
      if (code === 'OPERATOR_NOT_LINKED') {
        return reply
          .status(409)
          .send(
            apiError(
              'O operador deste lançamento do ERP não está vinculado no Trindade: cadastre o operário antes de importar',
              MASSAS_ERROR_CODES.OPERATOR_NOT_LINKED,
            ),
          );
      }
      if (code === 'OPERATOR_INACTIVE') {
        return reply
          .status(409)
          .send(
            apiError(
              'O operador deste lançamento do ERP está inativo no Trindade: reative o operário antes de importar',
              MASSAS_ERROR_CODES.OPERATOR_INACTIVE,
            ),
          );
      }
      // The service's sentence is for the log, not for the operator: the payload carries the Portuguese
      // reason and the code, so a refusal never reaches the screen in English.
      return reply.status(400).send(apiError('Não foi possível registrar o lançamento', MASSAS_ERROR_CODES.CREATE_FAILED));
    }
  });

  fastify.put('/:id', { preHandler: [fastify.authenticate] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsedParam = paramId.safeParse(request.params);
    if (!parsedParam.success) {
      return reply.status(400).send(apiError('Lançamento inválido', MASSAS_ERROR_CODES.INVALID_ID));
    }

    const parsedBody = MassasLaunchUpdateBodySchema.safeParse(request.body);
    if (!parsedBody.success) {
      return reply.status(400).send(apiError('Quantidade de caixas inválida', MASSAS_ERROR_CODES.INVALID_BOXES, parsedBody.error.format()));
    }

    try {
      const updated = updateMassaLaunch(fastify.db, {
        id: parsedParam.data.id,
        userId: request.user!.sub,
        userRole: request.user?.role,
        boxes: parsedBody.data.boxes,
      });
      return reply.send(updated);
    } catch (error) {
      const code = (error as unknown as { code?: string })?.code;
      if (code === 'NOT_FOUND') {
        return reply.status(404).send(apiError('Lançamento não encontrado', MASSAS_ERROR_CODES.NOT_FOUND));
      }
      if (code === 'FORBIDDEN') {
        return reply.status(403).send(apiError('Este lançamento pertence a outro operário', MASSAS_ERROR_CODES.FORBIDDEN));
      }
      if (code === 'RECONCILED') {
        return reply
          .status(409)
          .send(apiError('Esta produção já foi conciliada com o ERP e não pode ser alterada', MASSAS_ERROR_CODES.RECONCILED));
      }
      if (code === 'HISTORY_FROZEN') {
        return reply
          .status(409)
          .send(apiError('O histórico de massas é somente leitura: dias passados não podem ser alterados', MASSAS_ERROR_CODES.HISTORY_FROZEN));
      }
      return reply.status(400).send(apiError('Não foi possível atualizar o lançamento', MASSAS_ERROR_CODES.UPDATE_FAILED));
    }
  });

  fastify.delete('/:id', { preHandler: [fastify.authenticate] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsedParam = paramId.safeParse(request.params);
    if (!parsedParam.success) {
      return reply.status(400).send(apiError('Lançamento inválido', MASSAS_ERROR_CODES.INVALID_ID));
    }

    try {
      deleteMassaLaunch(fastify.db, {
        id: parsedParam.data.id,
        userId: request.user!.sub,
        userRole: request.user?.role,
      });
      return reply.send({ ok: true });
    } catch (error) {
      const code = (error as unknown as { code?: string })?.code;
      if (code === 'NOT_FOUND') {
        return reply.status(404).send(apiError('Lançamento não encontrado', MASSAS_ERROR_CODES.NOT_FOUND));
      }
      if (code === 'FORBIDDEN') {
        return reply.status(403).send(apiError('Este lançamento pertence a outro operário', MASSAS_ERROR_CODES.FORBIDDEN));
      }
      if (code === 'RECONCILED') {
        return reply
          .status(409)
          .send(apiError('Esta produção já foi conciliada com o ERP e não pode ser alterada', MASSAS_ERROR_CODES.RECONCILED));
      }
      if (code === 'HISTORY_FROZEN') {
        return reply
          .status(409)
          .send(apiError('O histórico de massas é somente leitura: dias passados não podem ser alterados', MASSAS_ERROR_CODES.HISTORY_FROZEN));
      }
      return reply.status(400).send(apiError('Não foi possível excluir o lançamento', MASSAS_ERROR_CODES.DELETE_FAILED));
    }
  });
}

