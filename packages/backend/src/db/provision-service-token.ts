import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { readSchemaReport } from './schema-version.js';
import {
  createServiceToken,
  serviceTokensTableExists,
} from '../modules/integration/aero.stock-ingest.service.js';
import { STOCK_SNAPSHOT_INGEST_SCOPE } from '../modules/integration/aero.stock-ingest.schema.js';

/**
 * Emite el token de servicio de la ingesta de saldos.
 *
 * El token se imprime UNA vez por esta salida y no queda en ningún archivo: la base guarda solo su
 * hash. Quien lo emite lo copia al agente en el acto; si se pierde, se revoca y se emite otro.
 * Como el provisionamiento del administrador, exige la base en la revisión vigente y la imprime el
 * operador, nunca el arranque del servidor.
 *
 * Uso: provision-service-token <ruta-de-la-base> <nombre> [alcance]
 */
const databasePath = process.argv[2];
const name = process.argv[3];
const scope = process.argv[4] ?? STOCK_SNAPSHOT_INGEST_SCOPE;

if (!databasePath || !name) {
  console.error('Usage: provision-service-token <database-path> <name> [scope]');
  process.exitCode = 1;
} else if (!existsSync(databasePath)) {
  console.error(`provision-service-token: no database at ${databasePath}`);
  process.exitCode = 1;
} else {
  const db = new Database(databasePath);
  try {
    if (readSchemaReport(db).verdict !== 'current') {
      console.error('provision-service-token: la base no está en la revisión vigente');
      process.exitCode = 1;
    } else if (!serviceTokensTableExists(db)) {
      console.error('provision-service-token: falta la tabla de tokens (migración 28)');
      process.exitCode = 1;
    } else {
      const { record, token } = createServiceToken(db, { name, scope });
      console.log(`token de servicio creado: id=${record.id} nombre=${record.name} alcance=${record.scope}`);
      console.log('token (se muestra una sola vez; la base guarda solo su hash):');
      console.log(token);
    }
  } finally {
    db.close();
  }
}
