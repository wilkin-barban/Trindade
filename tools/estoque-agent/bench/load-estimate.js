/**
 * ESTIMACIÓN DE LABORATORIO — no es una medición del ERP.
 *
 * Ejercita el lector real (`FirebirdErpReader`) contra un `query` falso en memoria con un
 * universo sintético de 964 productos (el tamaño del maestro visto en el tráfico del
 * 2026-12-30), para dejar preparada la cuenta que el lunes se medirá de verdad con el
 * instrumento de fases (`onPhase`) contra el Firebird de la empresa:
 *
 *   - el conteo exacto de consultas por pasada: 3N+2 (con N=964 → 2.894);
 *   - el coste de secuenciación del propio lector (lo único medible sin el servidor);
 *   - la proyección aritmética contra el límite de 4 minutos de la tarea programada:
 *     la pasada cabe si la latencia media por consulta queda por debajo de ~83 ms.
 *
 * Nada de esto afirma cuánto tarda el ERP real: eso lo dirá la primera pasada manual
 * del lunes, con el instrumento de tiempos por fase ya integrado en el lector.
 */
import { FirebirdErpReader } from '../src/firebird.js';
import {
  AVG_COST_SQL,
  LOTS_SQL,
  MOVEMENTS_SQL,
  PRODUCT_CODES_SQL,
  SALDO_DETAIL_SQL,
} from '../src/queries.js';

const N = 964;
const TASK_LIMIT_MS = 4 * 60 * 1000;
const codes = Array.from({ length: N }, (_, i) => String(i + 1).padStart(6, '0'));

const detailRow = Array(29).fill(null);
detailRow[12] = 0; // EST_OUT
detailRow[13] = 100; // EST_QUA
detailRow[14] = 'PRODUCTO SINTETICO';
detailRow[28] = 'UN';

function fakeQuery(latencyMs) {
  const sleep = latencyMs > 0
    ? () => new Promise((resolve) => setTimeout(resolve, latencyMs))
    : () => Promise.resolve();
  return async (sql) => {
    await sleep();
    if (sql === PRODUCT_CODES_SQL) return codes.map((c) => [c]);
    if (sql === SALDO_DETAIL_SQL) return [detailRow];
    if (sql === AVG_COST_SQL) return [['PRODUCTO SINTETICO', 1, 1.23]];
    if (sql === LOTS_SQL) return [['10', 'P', 100, 100, '2026-01-01', '2026-12-31']];
    if (sql === MOVEMENTS_SQL) return [];
    throw new Error(`consulta inesperada en el banco: ${sql.slice(0, 60)}`);
  };
}

async function runScenario(latencyMs) {
  const phases = [];
  const reader = new FirebirdErpReader({}, fakeQuery(latencyMs));
  const started = performance.now();
  await reader.readSnapshot('2026-12-30', '2026-12-30T11:29:00.000Z', (phase, ms, { consultas }) => {
    phases.push({ phase, ms, consultas });
  });
  const totalMs = performance.now() - started;
  const totalQueries = phases.reduce((acc, p) => acc + p.consultas, 0);
  return { totalMs, totalQueries, phases };
}

console.log('ESTIMACIÓN DE LABORATORIO — lector real, servidor falso en memoria. NO es el ERP.');
console.log(`universo sintético: ${N} productos · límite de la tarea: ${TASK_LIMIT_MS / 1000} s por pasada\n`);

const zero = await runScenario(0);
console.log(`latencia 0 ms/consulta → ${zero.totalQueries} consultas en ${zero.totalMs.toFixed(0)} ms`);
for (const p of zero.phases) {
  console.log(`  fase ${p.phase}: ${p.consultas} consultas, ${p.ms.toFixed(0)} ms`);
}
const expected = 3 * N + 2;
console.log(`conteo esperado 3·${N}+2 = ${expected} → ${zero.totalQueries === expected ? 'COINCIDE' : 'NO COINCIDE'}`);
const overheadPerQuery = zero.totalMs / zero.totalQueries;
console.log(`sobrecoste del lector por consulta: ${overheadPerQuery.toFixed(3)} ms\n`);

console.log('proyección aritmética (consultas × (latencia supuesta + sobrecoste medido)):');
for (const latency of [1, 5, 10, 25, 50]) {
  const projected = zero.totalQueries * (latency + overheadPerQuery);
  const fits = projected < TASK_LIMIT_MS ? 'cabe' : 'NO cabe';
  console.log(`  latencia ${String(latency).padStart(2)} ms → ${(projected / 1000).toFixed(1)} s por pasada → ${fits} en el límite de 4 min`);
}
const breakEven = TASK_LIMIT_MS / zero.totalQueries - overheadPerQuery;
console.log(`\npunto de equilibrio: la pasada cabe si la latencia media por consulta es < ${breakEven.toFixed(1)} ms.`);
console.log('La cifra que manda es la del lunes: primera pasada manual con el instrumento de fases contra el ERP real.');
