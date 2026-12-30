import {
  AVG_COST_SQL,
  LOTS_SQL,
  MOVEMENTS_SQL,
  PRODUCT_CODES_SQL,
  SALDO_DETAIL_COLUMNS,
  SALDO_DETAIL_SQL,
} from './queries.js';

/**
 * El lector del ERP: la interfaz que el ciclo consume y su implementación Firebird.
 *
 * La interfaz es lo que los tests simulan: `readSnapshot(today)` devuelve la lectura cruda ya
 * formada como el cuerpo de la ingesta (componentes por separado; el saldo lo deriva el servidor).
 * La implementación habla con Firebird 3050 como lo hace el cliente del ERP: las mismas consultas
 * de stock contra /aero32/aerosml/aerosml.gdb (Firebird 2.5.8, dialecto 1). El cliente del ERP
 * adjunta la base con charset ISO8859_1; acá se pide UTF8 al servidor para que Firebird
 * translitere el texto, porque node-firebird@1.1.x decodifica los strings como UTF8 y no expone
 * el dialecto en el DPB. Los buffers crudos del ERP se decodifican en el borde — ningún texto
 * del ERP pasa de largo sin convertirse.
 *
 * ⚠ La autenticación contra Firebird sigue pendiente (ver config.js y README.md): las credenciales
 * llegan por configuración y este módulo no supone ningún usuario concreto.
 */

/**
 * El guard de solo lectura: todo lo que el agente manda al Firebird del ERP tiene que ser un SELECT
 * simple. La librería 1.x no expone la marca read-only en la transacción, así que la garantía se
 * arma con dos piezas — este guard rechaza cualquier sentencia que no sea SELECT, y la transacción
 * se deshace siempre (rollback, nunca commit): nada de lo que el agente ejecute puede quedar escrito
 * ni dejar bloqueos vivos en la base de la empresa.
 */
export function assertSelectOnly(sql) {
  if (typeof sql !== 'string' || !/^\s*select\b/i.test(sql) || sql.includes(';')) {
    const preview = typeof sql === 'string' ? sql.slice(0, 80) : String(sql);
    throw new Error(`consulta rechazada: el lector del ERP solo ejecuta SELECT simple (${preview})`);
  }
  return sql;
}

/** Decodifica un valor que llega del ERP: los campos de bytes crudos pueden venir como Buffer. */
export function decodeErpValue(value) {
  if (Buffer.isBuffer(value)) return value.toString('latin1');
  return value;
}

/** Los códigos y nombres del ERP vienen con relleno de espacios: se recorta en el borde. */
export function cleanErpText(value) {
  const decoded = decodeErpValue(value);
  return typeof decoded === 'string' ? decoded.trimEnd() : decoded;
}

function datePart(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const text = String(value ?? '');
  return text.slice(0, 10);
}

function addDays(isoDate, days) {
  const date = new Date(`${isoDate}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Forma la lectura a partir de las filas crudas. Es función pura para que los tests la ejerciten
 * con las filas de la captura sin tocar un Firebird.
 */
export function buildSnapshot({ detailRows, avgCostByCode, lotsByCode, movementRows, capturedAt, today }) {
  const balances = [];
  for (const [code, row] of detailRows) {
    balances.push({
      productCode: code,
      productName: cleanErpText(row[SALDO_DETAIL_COLUMNS.productName]) || code,
      unit: cleanErpText(row[SALDO_DETAIL_COLUMNS.unitName]) || null,
      estQua: row[SALDO_DETAIL_COLUMNS.estQua],
      estOut: row[SALDO_DETAIL_COLUMNS.estOut],
      avgCost: avgCostByCode.get(code) ?? null,
    });
  }
  const lots = [];
  for (const [code, rows] of lotsByCode) {
    for (const row of rows) {
      lots.push({
        productCode: code,
        lotCode: String(cleanErpText(row[0])),
        lotType: cleanErpText(row[1]) || null,
        quantity: row[2],
        balance: row[3],
        madeOn: row[4] ? datePart(row[4]) : null,
        expiresOn: row[5] ? datePart(row[5]) : null,
      });
    }
  }
  const movements = (movementRows ?? []).map((row) => ({
    movementDate: datePart(row[6]),
    entLan: row[0],
    productCode: String(cleanErpText(row[7])),
    productDesc: cleanErpText(row[8]) || '',
    quantity: row[9],
    entryDate: datePart(row[6]),
    operatorName: cleanErpText(row[5]) || '',
    movementType: String(row[2]).toLowerCase().startsWith('saida') ? 'S' : 'E',
  }));
  return { capturedAt, balances, lots, movements };
}

/**
 * El lector real. `query` es inyectable para los tests; en producción se construye sobre
 * node-firebird con una conexión por ciclo (adjuntar, leer, desadjuntar: el agente no deja
 * conexiones colgadas en el servidor de la empresa).
 */
export class FirebirdErpReader {
  constructor(firebirdConfig, query) {
    this.config = firebirdConfig;
    this.query = (sql, params) => query(assertSelectOnly(sql), params);
  }

  async readSnapshot(today, capturedAt) {
    const codeRows = await this.query(PRODUCT_CODES_SQL, []);
    const codes = codeRows.map((row) => String(cleanErpText(row[0])));
    const detailRows = new Map();
    const avgCostByCode = new Map();
    const lotsByCode = new Map();
    for (const code of codes) {
      const detail = await this.query(SALDO_DETAIL_SQL, [today, today, code]);
      if (detail.length > 0) detailRows.set(code, detail[0]);
      const cost = await this.query(AVG_COST_SQL, [code]);
      if (cost.length > 0 && typeof cost[0][2] === 'number') avgCostByCode.set(code, cost[0][2]);
      const lots = await this.query(LOTS_SQL, [code]);
      if (lots.length > 0) lotsByCode.set(code, lots);
    }
    const tomorrow = addDays(today, 1);
    const movementRows = await this.query(MOVEMENTS_SQL, [today, tomorrow, today, tomorrow]);
    return buildSnapshot({ detailRows, avgCostByCode, lotsByCode, movementRows, capturedAt, today });
  }
}

/**
 * Construye el lector real sobre node-firebird. La librería se carga aquí y solo aquí: el resto
 * del agente (y todos los tests) vive sin ella.
 */
export async function createFirebirdReader(firebirdConfig, { firebirdModule } = {}) {
  const Firebird = firebirdModule ?? (await import('node-firebird')).default;
  const options = {
    host: firebirdConfig.host,
    port: firebirdConfig.port,
    database: firebirdConfig.database,
    user: firebirdConfig.user,
    password: firebirdConfig.password,
    lowercase_keys: false,
    pageSize: 4096,
    // node-firebird 1.1.x decodifica los strings con UTF8 fijo; pedir UTF8 hace que Firebird
    // translitere la base (cuyo cliente adjunta en ISO8859_1) sin romper los acentos.
    encoding: 'UTF8',
  };
  const attach = () =>
    new Promise((resolve, reject) => {
      Firebird.attach(options, (err, db) => (err ? reject(err) : resolve(db)));
    });
  const openTransaction = (db) =>
    new Promise((resolve, reject) => {
      db.transaction(Firebird.ISOLATION_READ_COMMITTED, (err, transaction) =>
        err ? reject(err) : resolve(transaction),
      );
    });
  const query = (transaction) => (sql, params) =>
    new Promise((resolve, reject) => {
      transaction.query(sql, params, (err, result) => (err ? reject(err) : resolve(result ?? [])));
    });
  return {
    async readSnapshot(today, capturedAt) {
      const db = await attach();
      try {
        const transaction = await openTransaction(db);
        let outcome;
        let failure;
        try {
          outcome = await new FirebirdErpReader(firebirdConfig, query(transaction)).readSnapshot(
            today,
            capturedAt,
          );
        } catch (err) {
          failure = err;
        }
        // La transacción se deshace siempre: el lector nunca confirma nada en la base del ERP.
        await new Promise((resolve) => transaction.rollback(() => resolve()));
        if (failure) throw failure;
        return outcome;
      } finally {
        await new Promise((resolve) => db.detach(() => resolve()));
      }
    },
  };
}
