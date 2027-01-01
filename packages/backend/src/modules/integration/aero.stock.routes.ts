import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { apiError } from '../../utils/api-error.js';
import {
  AERO_STOCK_ERROR_CODES,
  StockCodeParamSchema,
  StockLotsQuerySchema,
  StockMovementsQuerySchema,
} from './aero.stock.schema.js';
import {
  listLatestStockBalancesWithMatches,
  listStockLots,
  listStockMovements,
  listStockValuedListing,
  stockBalanceForCode,
  stockBalanceTablesExist,
} from './aero.stock.service.js';

/**
 * La lectura del saldo espejado del ERP, dentro de /api/integration/aero.
 *
 * Todo es lectura y todo va por JWT, igual que `GET /movements`: la planta lee el saldo que la
 * última instantánea trajo, con su `synced_at` a la vista, y ninguna de estas rutas escribe ni en
 * el espejo ni — menos — en el ERP. Sin la migración 27 la respuesta es 503, como en el espejo de
 * movimientos: una tabla que no existe no es un saldo en cero.
 */
export async function aeroStockRoutes(fastify: FastifyInstance) {
  function requireTables(reply: FastifyReply): boolean {
    if (stockBalanceTablesExist(fastify.db)) return true;
    reply
      .status(503)
      .send(
        apiError(
          'As tabelas de saldo do ERP não existem: rode as migrações',
          AERO_STOCK_ERROR_CODES.NOT_MIGRATED,
        ),
      );
    return false;
  }

  fastify.get(
    '/stock-balances',
    { preHandler: [fastify.authenticate] },
    async (_request: FastifyRequest, reply: FastifyReply) => {
      if (!requireTables(reply)) return reply;
      const { snapshot, balances, matches } = listLatestStockBalancesWithMatches(fastify.db);
      return reply.send({ snapshot, balances, matches });
    },
  );

  fastify.get(
    '/stock-balances/:code',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!requireTables(reply)) return reply;
      const parsed = StockCodeParamSchema.safeParse(request.params);
      if (!parsed.success) {
        return reply
          .status(400)
          .send(apiError('Código de produto inválido', AERO_STOCK_ERROR_CODES.INVALID_CODE));
      }
      const { snapshot, balance } = stockBalanceForCode(fastify.db, parsed.data.code);
      if (!balance) {
        return reply.status(404).send(
          apiError(
            'Nenhum saldo do ERP para este produto na última leitura',
            AERO_STOCK_ERROR_CODES.NOT_FOUND,
          ),
        );
      }
      return reply.send({ snapshot, balance });
    },
  );

  fastify.get(
    '/stock-listing',
    { preHandler: [fastify.authenticate] },
    async (_request: FastifyRequest, reply: FastifyReply) => {
      if (!requireTables(reply)) return reply;
      const { snapshot, listing, totalValue } = listStockValuedListing(fastify.db);
      return reply.send({ snapshot, listing, totalValue });
    },
  );

  fastify.get(
    '/stock-lots',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!requireTables(reply)) return reply;
      const parsed = StockLotsQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply
          .status(400)
          .send(apiError('Informe o código do produto', AERO_STOCK_ERROR_CODES.INVALID_CODE));
      }
      const { snapshot, lots, totalBalance } = listStockLots(fastify.db, parsed.data.code);
      return reply.send({ snapshot, code: parsed.data.code, lots, totalBalance });
    },
  );

  fastify.get(
    '/stock-movements',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!requireTables(reply)) return reply;
      const parsed = StockMovementsQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.status(400).send(
          apiError('Data inválida: use AAAA-MM-DD', AERO_STOCK_ERROR_CODES.INVALID_DATE_FORMAT),
        );
      }
      const movements = listStockMovements(fastify.db, parsed.data.date);
      return reply.send({ date: parsed.data.date, seatKind: 'ENT_LAN', movements });
    },
  );
}
