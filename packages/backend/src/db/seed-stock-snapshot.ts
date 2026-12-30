import Database from 'better-sqlite3';
import { existsSync, readFileSync } from 'node:fs';
import {
  recordStockSnapshot,
  stockBalanceTablesExist,
  type StockBalanceInput,
  type StockLotInput,
} from '../modules/integration/aero.stock.service.js';

/**
 * Siembra la lectura de saldo extraída de la captura del ERP del 2026-12-30.
 *
 * Es una herramienta del banco desechable del prototipo, no un camino de producción: el dataset
 * trae lo que el ERP respondió en la ventana 08:23–08:29 (-03) de la pasada de Wilkin, decodificado
 * del tráfico Firebird, y la instantánea queda marcada con su procedencia real (`seed_capture`) y el
 * momento de la captura. La ingesta viva, cuando exista, entrará por el endpoint del agente in situ
 * con procedencia `in_situ_agent`; esta siembra no la suplanta.
 *
 * Uso: tsx src/db/seed-stock-snapshot.ts <dataset.json> [ruta-de-la-base]
 *      DATABASE_PATH=... tsx src/db/seed-stock-snapshot.ts <dataset.json>
 */

interface DatasetProduct {
  codigo: string;
  descripcion?: string;
  unidad?: string;
  est_qua?: number;
  est_out?: number;
  saldo?: number;
  costo_medio?: number;
  total_valorado?: number;
  saldo_consulta_saldo?: number;
  sin_fila_en_consulta_saldo?: boolean;
}

interface Dataset {
  productos: Record<string, DatasetProduct>;
  lotes: Record<
    string,
    { lot_cod: string; lot_tip: string; pro_qtd: number; pro_sal: number; dta_fab: string; dta_vct: string }[]
  >;
  movimientos_ent_lan: {
    ent_lan: number;
    tipo: string;
    usuario: string;
    fecha: string;
    pro_cod: string;
    pro_des: string;
    cantidad: number;
  }[];
}

/** El momento de la copia parcial de la captura del que salió el dataset (11:26 UTC). */
const CAPTURED_AT = '2026-12-30T11:26:00.000Z';
const MOVEMENT_DATE = '2026-12-30';

const datasetPath = process.argv[2];
const databasePath = process.argv[3] ?? process.env.DATABASE_PATH ?? 'data/trindade.db';

if (!datasetPath || !existsSync(datasetPath)) {
  console.error('seed-stock-snapshot: falta el dataset o no existe la ruta indicada');
  process.exitCode = 1;
} else if (!existsSync(databasePath)) {
  console.error(`seed-stock-snapshot: no hay base en ${databasePath}`);
  process.exitCode = 1;
} else {
  const dataset = JSON.parse(readFileSync(datasetPath, 'utf8')) as Dataset;
  const db = new Database(databasePath);
  try {
    if (!stockBalanceTablesExist(db)) {
      console.error('seed-stock-snapshot: la base no tiene las tablas de saldo (migración 27)');
      process.exitCode = 1;
    } else {
      const existing = db
        .prepare("SELECT COUNT(*) AS n FROM aero_stock_snapshots WHERE source = 'seed_capture'")
        .get() as { n: number };
      if (existing.n > 0) {
        console.log('seed-stock-snapshot: ya hay una instantánea seed_capture; no se duplica');
      } else {
        const balances: StockBalanceInput[] = [];
        for (const product of Object.values(dataset.productos)) {
          if (product.sin_fila_en_consulta_saldo) continue;
          if (typeof product.est_qua === 'number' && typeof product.est_out === 'number') {
            balances.push({
              productCode: product.codigo,
              productName: product.descripcion ?? product.codigo,
              unit: product.unidad ?? null,
              estQua: product.est_qua,
              estOut: product.est_out,
              avgCost: product.costo_medio ?? null,
              valuedTotal: product.total_valorado ?? null,
            });
          } else if (typeof product.saldo_consulta_saldo === 'number') {
            balances.push({
              productCode: product.codigo,
              productName: product.descripcion ?? product.codigo,
              unit: product.unidad ?? null,
              saldo: product.saldo_consulta_saldo,
            });
          }
        }
        const lots: StockLotInput[] = Object.entries(dataset.lotes).flatMap(([code, rows]) =>
          rows.map((row) => ({
            productCode: code,
            lotCode: row.lot_cod,
            lotType: row.lot_tip,
            quantity: row.pro_qtd,
            balance: row.pro_sal,
            madeOn: row.dta_fab.slice(0, 10),
            expiresOn: row.dta_vct.slice(0, 10),
          })),
        );
        const { snapshotId, rawHash } = recordStockSnapshot(db, {
          source: 'seed_capture',
          capturedAt: CAPTURED_AT,
          balances,
          lots,
          rawPayload: { productos: dataset.productos, lotes: dataset.lotes },
        });

        const insertMovement = db.prepare(
          `INSERT OR IGNORE INTO aero_movements
             (movement_date, ent_lan, product_code, product_desc, quantity, entry_date, operator_name, movement_type, synced_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        let movements = 0;
        for (const seat of dataset.movimientos_ent_lan) {
          const result = insertMovement.run(
            MOVEMENT_DATE,
            seat.ent_lan,
            seat.pro_cod,
            seat.pro_des,
            seat.cantidad,
            MOVEMENT_DATE,
            seat.usuario,
            seat.tipo === 'Entrada' ? 'E' : 'S',
            CAPTURED_AT,
          );
          movements += Number(result.changes);
        }
        console.log(
          `seed-stock-snapshot: instantánea ${snapshotId} con ${balances.length} saldos, ${lots.length} lotes y ${movements} asientos ENT_LAN; raw_hash=${rawHash}`,
        );
      }
    }
  } finally {
    db.close();
  }
}
