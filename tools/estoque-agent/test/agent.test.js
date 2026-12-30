import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCycle, withinPlantHours } from '../src/agent.js';
import { buildSnapshot, cleanErpText, FirebirdErpReader } from '../src/firebird.js';

/**
 * El agente contra un Firebird simulado y un servidor HTTP local.
 *
 * Las filas del lector falso tienen la forma de la captura del 2026-12-30 (producto 005000,
 * EST_QUA 5591, EST_OUT 0, costo medio 7,5): lo que se afirma es que el ciclo forma la instantánea
 * con esos componentes, la publica con el token de servicio y — lo importante — que cuando algo
 * falla no publica nada y no deja estado escrito en ningún sitio.
 */

const CONFIG = {
  apiUrl: '',
  serviceToken: 'trnd_svc_token-de-prueba',
  plantHours: { startHour: 6, endHour: 18, weekdays: [1, 2, 3, 4, 5] },
};

// Miércoles 2026-12-30 10:00 en America/Sao_Paulo = 13:00 UTC, dentro del horario de planta.
const PLANT_TIME = new Date('2026-12-30T13:00:00Z');
// Sábado 2027-01-02 10:00 -03 = 13:00 UTC, fuera del horario de planta.
const WEEKEND = new Date('2027-01-02T13:00:00Z');

function detailRow() {
  const row = new Array(30).fill(null);
  row[12] = 0; // EST_OUT
  row[13] = 5591; // EST_QUA
  row[14] = 'MASSA PARA PASTEL ROLO 1 KG';
  row[28] = 'Unidade';
  return row;
}

function fakeReader(overrides = {}) {
  return {
    async readSnapshot(today, capturedAt) {
      return buildSnapshot({
        detailRows: new Map([['005000', detailRow()]]),
        avgCostByCode: new Map([['005000', 7.5]]),
        lotsByCode: new Map([
          ['005000', [['10', 'P', 100, 100, '2021-10-19', '2021-10-19']]],
        ]),
        movementRows: [
          [37184, 149176, 'Entrada', 16, 'ENTRADA DE PRODUTO ACABADO', 'WILKIN', '2026-12-30', '001047', 'MASSA PARA PASTEL ROLO 2 KG', 162, 'APL'],
        ],
        capturedAt,
        today,
        ...overrides,
      });
    },
  };
}

async function captureServer(status = 201) {
  const received = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      received.push({ method: req.method, url: req.url, headers: req.headers, body: JSON.parse(body || '{}') });
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ snapshotId: 9, balances: 1, lots: 1, movements: 1, rawHash: 'x'.repeat(64) }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, received, url: `http://127.0.0.1:${server.address().port}` };
}

describe('el ciclo del agente', () => {
  it('publica la instantánea formada desde la lectura, con el token de servicio', async () => {
    const { server, received, url } = await captureServer();
    try {
      const config = { ...CONFIG, apiUrl: url };
      const outcome = await runCycle(config, fakeReader(), { now: PLANT_TIME, log: { log() {} } });
      assert.equal(outcome.posted, true);
      assert.equal(received.length, 1);
      const request = received[0];
      assert.equal(request.method, 'POST');
      assert.equal(request.url, '/api/integration/aero/stock-snapshots');
      assert.equal(request.headers.authorization, 'Bearer trnd_svc_token-de-prueba');
      const balance = request.body.balances[0];
      assert.deepEqual(balance, {
        productCode: '005000',
        productName: 'MASSA PARA PASTEL ROLO 1 KG',
        unit: 'Unidade',
        estQua: 5591,
        estOut: 0,
        avgCost: 7.5,
      });
      // La lectura manda componentes, nunca un saldo: derivarlo es del servidor.
      assert.equal('saldo' in balance, false);
      assert.equal(request.body.lots.length, 1);
      assert.equal(request.body.movements[0].entLan, 37184);
      assert.equal(request.body.movements[0].movementType, 'E');
    } finally {
      server.close();
    }
  });

  it('si la lectura del ERP falla, no publica nada', async () => {
    const { server, received, url } = await captureServer();
    try {
      const config = { ...CONFIG, apiUrl: url };
      const broken = {
        async readSnapshot() {
          throw new Error('Firebird no responde');
        },
      };
      await assert.rejects(() => runCycle(config, broken, { now: PLANT_TIME, log: { log() {} } }));
      assert.equal(received.length, 0);
    } finally {
      server.close();
    }
  });

  it('si la publicación falla, el ciclo falla y no queda estado escrito', async () => {
    const { server, url } = await captureServer(500);
    const dir = mkdtempSync(join(tmpdir(), 'agente-estoque-'));
    const previousCwd = process.cwd();
    try {
      process.chdir(dir);
      const config = { ...CONFIG, apiUrl: url };
      await assert.rejects(() => runCycle(config, fakeReader(), { now: PLANT_TIME, log: { log() {} } }));
      assert.deepEqual(readdirSync(dir), []);
    } finally {
      process.chdir(previousCwd);
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fuera del horario de planta no lee ni publica', async () => {
    let reads = 0;
    const counting = {
      async readSnapshot() {
        reads += 1;
        return { balances: [{}] };
      },
    };
    const outcome = await runCycle({ ...CONFIG, apiUrl: 'http://127.0.0.1:1' }, counting, {
      now: WEEKEND,
      log: { log() {} },
    });
    assert.equal(outcome.posted, false);
    assert.equal(outcome.reason, 'outside-plant-hours');
    assert.equal(reads, 0);
    assert.equal(withinPlantHours(CONFIG, PLANT_TIME), true);
    assert.equal(withinPlantHours(CONFIG, WEEKEND), false);
  });

  it('una lectura vacía no se publica: una instantánea sin saldos es peor que ninguna', async () => {
    const { server, received, url } = await captureServer();
    try {
      const empty = { async readSnapshot() { return { capturedAt: '', balances: [], lots: [], movements: [] }; } };
      await assert.rejects(() =>
        runCycle({ ...CONFIG, apiUrl: url }, empty, { now: PLANT_TIME, log: { log() {} } }),
      );
      assert.equal(received.length, 0);
    } finally {
      server.close();
    }
  });
});

describe('el lector con el Firebird simulado', () => {
  it('replaya la batería de consultas de la captura por producto', async () => {
    const calls = [];
    const query = async (sql, params) => {
      calls.push({ sql, params });
      if (sql.includes('FROM SALDOESTOQUE')) return [['005000']];
      if (sql.includes('PRO_ULCDTA')) return [detailRow()];
      if (sql.includes('CUSTOMEDIO')) return [[null, 7.5, 7.5]];
      if (sql.includes('RASTREAMENTO_LOTE')) return [['10', 'P', 100, 100, '2021-10-19', '2021-10-19']];
      if (sql.includes('entradadet')) return [];
      return [];
    };
    const reader = new FirebirdErpReader({}, query);
    const snapshot = await reader.readSnapshot('2026-12-30', '2026-12-30T13:00:00.000Z');
    assert.equal(snapshot.balances[0].estQua, 5591);
    assert.equal(snapshot.balances[0].avgCost, 7.5);
    assert.equal(snapshot.lots.length, 1);
    const detailCall = calls.find((call) => call.sql.includes('PRO_ULCDTA'));
    assert.deepEqual(detailCall.params, ['2026-12-30', '2026-12-30', '005000']);
  });

  it('transcodifica el texto del ERP en el borde (WIN1252 como latin1, sin relleno)', () => {
    assert.equal(cleanErpText(Buffer.from('PRODUÇÃO   ', 'latin1')), 'PRODUÇÃO');
    assert.equal(cleanErpText('005000  '), '005000');
  });
});
