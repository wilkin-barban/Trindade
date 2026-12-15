import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import { readAeroBatchResult } from './aero-feedback';

const here = dirname(fileURLToPath(import.meta.url));
const BRIDGE_SOURCE = readFileSync(resolve(here, '..', '..', 'scriptable', 'Aero32Bridge.js'), 'utf8');

interface MockOutcome {
  response?: string;
  json?: unknown;
  error?: Error;
  statusCode?: number;
}

interface BridgeRunOptions {
  redeemStatus?: number;
  redeemResponse?: string;
  resultStatus?: number;
  resultError?: Error;
  ticket?: string;
  ticketUrl?: string;
}

interface BridgeRunResult {
  openedUrl: string | null;
  storedResult: unknown;
  completed: boolean;
  calls: Array<{ url: string; body: string | null }>;
  alerts: string[];
  requests: Array<{ url: string; allowInsecureRequest: boolean }>;
}

async function runBridgeScript(
  envelope: Record<string, unknown>,
  erpResponder: (body: string | null, index: number, url: string) => MockOutcome,
  options: BridgeRunOptions = {},
): Promise<BridgeRunResult> {
  let openedUrl: string | null = null;
  let storedResult: unknown = undefined;
  let completed = false;
  const calls: Array<{ url: string; body: string | null }> = [];
  const alerts: string[] = [];
  const requests: Array<{ url: string; allowInsecureRequest: boolean }> = [];
  let erpCallIndex = 0;

  class MockRequest {
    url: string;
    method = 'GET';
    headers: Record<string, string> = {};
    body: string | null = null;
    allowInsecureRequest = false;
    timeoutInterval = 10;
    response: { statusCode?: number } | null = null;

    constructor(url: string) {
      this.url = url;
    }

    async loadJSON() {
      if (this.url.includes('/bridge-tickets/redeem')) {
        return envelope;
      }
      throw new Error(`Unexpected JSON request to ${this.url}`);
    }

    async loadString() {
      requests.push({ url: this.url, allowInsecureRequest: this.allowInsecureRequest });
      if (this.url.includes('/bridge-tickets/redeem')) {
        this.response = { statusCode: options.redeemStatus ?? 200 };
        return options.redeemResponse ?? JSON.stringify(envelope);
      }
      if (this.url.includes('/bridge-tickets/result')) {
        this.response = { statusCode: options.resultStatus ?? 200 };
        if (options.resultError) throw options.resultError;
        storedResult = JSON.parse(this.body ?? 'null');
        return '{"ok":true}';
      }
      calls.push({ url: this.url, body: this.body });
      const outcome = erpResponder(this.body, erpCallIndex, this.url);
      erpCallIndex += 1;
      if (outcome.error) {
        throw outcome.error;
      }
      this.response = { statusCode: outcome.statusCode ?? 200 };
      if (outcome.json !== undefined) {
        return JSON.stringify(outcome.json);
      }
      return outcome.response ?? '';
    }
  }

  class MockAlert {
    title = '';
    message = '';
    addAction() {}
    present() {
      alerts.push(this.message);
      return Promise.resolve(0);
    }
  }

  const context = {
    args: {
      queryParameters: {
        ticket: options.ticket ?? 'A'.repeat(43),
        ticketUrl:
          options.ticketUrl ??
          'https://trindademasas.duckdns.org/api/integration/aero/bridge-tickets/redeem',
      },
    },
    Request: MockRequest,
    Alert: MockAlert,
    Safari: {
      open(url: string) {
        openedUrl = url;
      },
    },
    Script: {
      complete() {
        completed = true;
      },
    },
    encodeURIComponent,
  };

  const wrapped = `(async () => {\n${BRIDGE_SOURCE}\n})()`;
  await vm.runInNewContext(wrapped, context);
  return { openedUrl, storedResult, completed, calls, alerts, requests };
}


// ---- Valid Fase 2 envelope fixtures: pinned origin/ERP, certified bodies, steps mirror+read ----
const ORIGIN = 'https://trindademasas.duckdns.org';
const RESULT_URL = `${ORIGIN}/api/integration/aero/bridge-tickets/result`;
const HEADERS = {
  Authorization: 'Basic d2lsa2luOnNlY3JldA==',
  'Content-Type': 'application/json',
  Accept: 'application/json',
};
const DATE = '2026-12-15';

function callbackFor(action: string, path = '/massas-history'): string {
  return `${ORIGIN}${path}?aero_attempt=attempt-1&aero_action=${action}&aero_data=`;
}
function masasBody(code: string, id: number): string {
  return JSON.stringify({
    PRO_COD: code,
    PRO_DES: 'MASSA',
    PRO_QTD: 1500,
    PRO_CST: '000',
    ENT_DTA: DATE,
    ENT_USU: 'WILKIN',
    ENT_SER: 'APL',
    ENT_DTANOT: DATE,
    ENT_DTMOVI: DATE,
    ENT_OBS: `Trindade #${id}`,
    LOTES: [],
  });
}
function saidaBody(code: string): string {
  return JSON.stringify({
    PRO_COD: code,
    PRO_DES: 'INSUMO',
    PRO_QTD: 100,
    PED_DTA: DATE,
    PED_USU: 'WILKIN',
    PED_SER: 'APL',
    PED_DTANOT: DATE,
    PED_OBS: 'Saida de insumos via Trindade',
    LOTES: [],
  });
}
function movimentosBody(side: 'E' | 'S'): string {
  return JSON.stringify({
    _method: 'PATCH',
    CODFOR: null,
    NOMUSU: null,
    CODPRO: null,
    DTINI: DATE,
    DTFIM: DATE,
    ENTSAI: side,
  });
}
function writeEnvelope(action: 'entrada' | 'entrada_lote' | 'saida', bodies: string[]) {
  const url =
    action === 'saida'
      ? 'http://192.168.25.250:1453/api/saidasitem'
      : 'http://192.168.25.250:1453/api/entradasitem';
  const path = action === 'saida' ? '/salida-history' : '/massas-history';
  const multi = bodies.length > 1;
  return {
    attemptId: 'attempt-1',
    url,
    method: 'POST',
    headers: HEADERS,
    body: bodies[0],
    ...(multi ? { bodies } : {}),
    callback: callbackFor(action, path),
    resultUrl: RESULT_URL,
    steps: [
      { url, method: 'POST', headers: HEADERS, body: bodies[0], ...(multi ? { bodies } : {}) },
      {
        url: 'http://192.168.25.250:1453/api/movimentoitem?_method=PATCH',
        method: 'POST',
        headers: HEADERS,
        body: movimentosBody(action === 'saida' ? 'S' : 'E'),
      },
    ],
  };
}
function movimentosEnvelope(sides: Array<'E' | 'S'>) {
  const bodies = sides.map(movimentosBody);
  return {
    attemptId: 'attempt-1',
    url: 'http://192.168.25.250:1453/api/movimentoitem?_method=PATCH',
    method: 'POST',
    headers: HEADERS,
    body: bodies[0],
    ...(bodies.length > 1 ? { bodies } : {}),
    callback: callbackFor('movimentos', '/reports'),
    resultUrl: RESULT_URL,
  };
}

describe('Aero32Bridge batch resilience', () => {
  it('keeps entrada_lote batch parseable when item 1+ fails with a network timeout', async () => {
    const bodies = [masasBody('000060', 1), masasBody('005000', 2), masasBody('001047', 3)];
    const result = await runBridgeScript(writeEnvelope('entrada_lote', bodies), (_body, idx) => {
      if (idx === 0) return { json: { success: true, data: { ENT_LAN: 101 } } };
      if (idx === 1) return { error: new Error('The request timed out.') };
      if (idx === 2) return { json: { success: true, data: { ENT_LAN: 103 } } };
      return { json: { success: true, data: [] } };
    });
    assert.equal(result.completed, true);
    assert.equal(
      result.openedUrl,
      `${ORIGIN}/massas-history?aero_attempt=attempt-1&aero_action=entrada_lote&aero_data=&aero_result=stored&aero_bridge=2.3.0`,
    );
    const data = (result.storedResult as { data: { launch: unknown; read: unknown } }).data;
    const outcome = readAeroBatchResult(data.launch, 3);
    assert.equal(outcome.state, 'partial');
    assert.equal(outcome.ok, 2);
    assert.equal(outcome.failed, 1);
    assert.deepEqual(outcome.failedIndexes, [1]);
    assert.equal(outcome.message, 'The request timed out.');
    // allowInsecure: false redeem/result, true only validated ERP.
    assert.deepEqual(
      result.requests.map((r) => r.allowInsecureRequest),
      [false, true, true, true, true, false],
    );
  });

  it('keeps saida batch parseable when item 1+ returns non-JSON HTML', async () => {
    const bodies = [saidaBody('001356'), saidaBody('001355'), saidaBody('001900')];
    const result = await runBridgeScript(writeEnvelope('saida', bodies), (_body, idx) => {
      if (idx === 1) return { response: '<html>502 Bad Gateway</html>' };
      return { json: { success: true, message: 'Despesa lançada com sucesso' } };
    });
    const data = (result.storedResult as { data: { launch: unknown } }).data;
    const outcome = readAeroBatchResult(data.launch, 3);
    assert.equal(outcome.state, 'partial');
    assert.equal(outcome.ok, 2);
    assert.deepEqual(outcome.failedIndexes, [1]);
  });

  it('aborts a first-item timeout as erp_timeout with endpoint and uncertainty', async () => {
    const bodies = [masasBody('000060', 1), masasBody('005000', 2)];
    const result = await runBridgeScript(writeEnvelope('entrada_lote', bodies), () => ({
      error: new Error('The request timed out.'),
    }));
    assert.equal(result.calls.length, 1);
    assert.equal(result.storedResult, undefined);
    assert.ok(result.openedUrl?.includes('aero_error=erp_timeout'));
    assert.ok(result.openedUrl?.includes('aero_body_index=0'));
    assert.ok(result.openedUrl?.includes('aero_uncertain=1'));
    assert.ok(result.openedUrl?.includes('aero_bridge=2.3.0'));
    assert.ok(decodeURIComponent(result.openedUrl ?? '').includes('http://192.168.25.250:1453/api/entradasitem'));
  });

  it('merges two-side movimentos into one stored result', async () => {
    const result = await runBridgeScript(movimentosEnvelope(['E', 'S']), (_body, idx) =>
      idx === 0
        ? { json: { success: true, data: [{ ENT_LAN: 1 }], skipped: 1 } }
        : { json: { success: true, data: [{ ENT_LAN: 2 }], skipped: 2 } },
    );
    assert.deepEqual((result.storedResult as { data: unknown }).data, {
      success: true,
      data: [{ ENT_LAN: 1 }, { ENT_LAN: 2 }],
      skipped: 3,
    });
  });

  it('runs saida write plus S read in one trip and preserves launch when read fails', async () => {
    const result = await runBridgeScript(writeEnvelope('saida', [saidaBody('001356')]), (_body, idx) =>
      idx === 0
        ? { json: { success: true, message: 'Gravado com sucesso' } }
        : { error: new Error('The request timed out.') },
    );
    const data = (result.storedResult as { data: { launch: unknown; read: Record<string, unknown> } }).data;
    assert.deepEqual(data.launch, { success: true, message: 'Gravado com sucesso' });
    assert.equal(data.read.code, 'erp_timeout');
    assert.equal(data.read.side, 'S');
    assert.equal(data.read.endpoint, 'http://192.168.25.250:1453/api/movimentoitem');
  });

  it('names the failed movimentos side and HTTP status', async () => {
    const result = await runBridgeScript(movimentosEnvelope(['E', 'S']), (_body, idx) =>
      idx === 0
        ? { json: { success: true, data: [{ ENT_LAN: 1 }] } }
        : { response: '<html>502 Bad Gateway</html>', statusCode: 502 },
    );
    const data = (result.storedResult as { data: Record<string, unknown> }).data;
    assert.equal(data.code, 'movements_side_failed');
    assert.equal(data.side, 'S');
    assert.equal(data.httpStatus, 502);
  });

  it('does not claim stored when Trindade refuses the bridge result', async () => {
    const result = await runBridgeScript(
      writeEnvelope('saida', [saidaBody('001356')]),
      () => ({ json: { success: true, message: 'Gravado com sucesso' } }),
      { resultStatus: 409 },
    );
    assert.ok(result.openedUrl?.includes('aero_error=result_not_stored'));
    assert.ok(result.openedUrl?.includes('aero_http_status=409'));
    assert.ok(result.openedUrl?.includes('aero_uncertain=1'));
    assert.equal(result.openedUrl?.includes('aero_result=stored'), false);
  });

  it('returns ticket redeem HTTP failure through the known callback', async () => {
    const result = await runBridgeScript(
      writeEnvelope('saida', [saidaBody('001356')]),
      () => ({ json: { success: true } }),
      { redeemStatus: 410 },
    );
    assert.equal(result.calls.length, 0);
    assert.ok(result.openedUrl?.includes('aero_error=ticket_redeem_failed'));
    assert.ok(result.openedUrl?.includes('aero_http_status=410'));
  });
});

describe('Aero32Bridge v2.3.0 pins', () => {
  it('rejects an untrusted ticketUrl or short ticket with zero Request/Safari', async () => {
    for (const options of [
      { ticketUrl: 'https://evil.example/api/integration/aero/bridge-tickets/redeem' },
      { ticket: 'short' },
      { ticketUrl: `${ORIGIN}/api/integration/aero/bridge-tickets/redeem?x=1` },
    ]) {
      const result = await runBridgeScript(movimentosEnvelope(['E']), () => ({ json: { success: true } }), options);
      assert.equal(result.requests.length, 0);
      assert.equal(result.calls.length, 0);
      assert.equal(result.openedUrl, null);
      assert.ok(result.alerts[0]?.includes('bridge_untrusted_ticket_url'));
    }
  });

  it('rejects a tampered envelope before any ERP POST, without uncertain', async () => {
    const valid = writeEnvelope('saida', [saidaBody('001356')]);
    const tampered: Array<Record<string, unknown>> = [
      { ...valid, url: 'http://192.168.25.250:1453/api/entradasitem' },
      { ...valid, resultUrl: 'https://evil.example/result' },
      { ...valid, headers: { ...HEADERS, 'X-Extra': '1' } },
      { ...valid, attemptId: 'other' },
      { ...valid, extra: true },
      { ...valid, body: JSON.stringify({ PRO_COD: '001356' }) },
      {
        ...valid,
        steps: [valid.steps[0], { ...valid.steps[1], body: movimentosBody('E') }],
      },
      { ...valid, callback: `${ORIGIN}/evil?aero_attempt=attempt-1&aero_action=saida&aero_data=` },
    ];
    for (const envelope of tampered) {
      const result = await runBridgeScript(envelope, () => ({ json: { success: true } }));
      assert.equal(result.calls.length, 0, JSON.stringify(envelope));
      const said = `${result.openedUrl ?? ''} ${result.alerts.join(' ')}`;
      assert.ok(said.includes('bridge_envelope_rejected'), said);
      assert.equal(said.includes('aero_uncertain'), false);
    }
  });

  it('alerts instead of opening Safari when the callback itself is invalid', async () => {
    const valid = movimentosEnvelope(['E']);
    const result = await runBridgeScript(
      { ...valid, callback: 'https://evil.example/reports?aero_attempt=attempt-1&aero_action=movimentos&aero_data=' },
      () => ({ json: { success: true } }),
    );
    assert.equal(result.calls.length, 0);
    assert.equal(result.openedUrl, null);
    assert.ok(result.alerts[0]?.includes('bridge_envelope_rejected'));
  });
});
