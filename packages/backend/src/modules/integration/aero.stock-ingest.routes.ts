import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { apiError } from '../../utils/api-error.js';
import {
  AERO_STOCK_INGEST_ERROR_CODES,
  STOCK_SNAPSHOT_INGEST_SCOPE,
  StockSnapshotIngestBodySchema,
} from './aero.stock-ingest.schema.js';
import {
  ingestStockSnapshot,
  serviceTokensTableExists,
  verifyServiceToken,
} from './aero.stock-ingest.service.js';

/**
 * La ingesta de saldos del agente in situ: el único POST de máquina del espejo.
 *
 * No va por JWT: quien publica no es una persona sino el agente que lee el ERP en la PC de la
 * empresa, y su credencial es el token de servicio dedicado, con alcance limitado a este único
 * POST. Un JWT de operario no publica saldos y el token de servicio no hace nada más en toda la
 * API: cada credencial queda encerrada en su camino. El cuerpo se valida entero antes de tocar la
 * base, y el saldo lo deriva el servidor de los componentes — el agente manda la lectura cruda.
 */
export async function aeroStockIngestRoutes(fastify: FastifyInstance) {
  fastify.post(
    '/stock-snapshots',
    { bodyLimit: 8 * 1024 * 1024 },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!serviceTokensTableExists(fastify.db)) {
        return reply.status(503).send(
          apiError(
            'A tabela de tokens de serviço não existe: rode as migrações',
            AERO_STOCK_INGEST_ERROR_CODES.NOT_MIGRATED,
          ),
        );
      }
      const header = request.headers.authorization;
      const presented =
        typeof header === 'string' && header.startsWith('Bearer ')
          ? header.slice('Bearer '.length)
          : undefined;
      const verdict = verifyServiceToken(fastify.db, presented, STOCK_SNAPSHOT_INGEST_SCOPE);
      if (!verdict.ok) {
        if (verdict.reason === 'scope') {
          return reply.status(403).send(
            apiError(
              'Este token de serviço não tem o alcance de ingesta de saldos',
              AERO_STOCK_INGEST_ERROR_CODES.FORBIDDEN_SCOPE,
            ),
          );
        }
        return reply.status(401).send(
          apiError(
            'Token de serviço ausente, inválido ou revogado',
            AERO_STOCK_INGEST_ERROR_CODES.UNAUTHORIZED,
          ),
        );
      }
      const parsed = StockSnapshotIngestBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send(
          apiError(
            'Instantânea de saldo inválida',
            AERO_STOCK_INGEST_ERROR_CODES.INVALID_SNAPSHOT,
            parsed.error.flatten(),
          ),
        );
      }
      const result = ingestStockSnapshot(fastify.db, parsed.data);
      return reply.status(201).send(result);
    },
  );
}
