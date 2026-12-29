import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

/**
 * «Enviar ao ERP» sends the row, and sends it as its operator.
 *
 * The pending row used to call the same handler as the header's sync, so the button asked the plant for the
 * day's movements and returned without writing anything: the launch stayed pending and the operator had no
 * way to know the trip had gone to the wrong endpoint. The row's trip is `entradasitem` (a `launch_sync`),
 * and its `ENT_USU` is the launch's operator, never whoever configured the phone.
 */
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const unified = read('./MassasUnifiedTable.tsx');
const collective = read('./MassasCollectiveTable.tsx');
const history = read('../MassasHistoryPage.tsx');

describe('the pending row sends its own launch', () => {
  it('gives the row its own action instead of reusing the day sync', () => {
    assert.match(unified, /onSendToErp\?: \(row: MassasUnifiedRow\) => void/);
    assert.match(unified, /onClick=\{\(\) => onSendToErp\(row\)\}/);
    // The old wiring: the row's button called the movements read, which never reaches `entradasitem`.
    assert.equal(/onClick=\{onSync\}/.test(unified), false, 'the row must not reuse the movements sync');
    assert.match(collective, /onSendToErp=\{onSendToErp\}/);
  });

  it('hands the page the pending row and trips the launch envelope', () => {
    assert.match(history, /handleSendPendingLaunch/);
    assert.match(history, /const handleSendPendingLaunch = useCallback\(/);
    assert.match(history, /pendingLaunchQueueItem\(\{/);
    // The row's operator and its launches are what make the envelope traceable back to the person.
    assert.match(history, /operatorName: row\.operatorName/);
    assert.match(history, /launchIds: row\.launchIds/);
    assert.match(history, /triggerAeroSync\(queue\)/);
    // The automatic movements read remains available without a manual header button.
    assert.match(history, /void handleSyncFromErp\(\)/);
    assert.doesNotMatch(history, /data-testid="massas-sync-erp"/);
  });

  it('declares launch groups; the server signs ENT_USU from the launch owner', () => {
    assert.match(history, /launchGroups: trip\.launchGroups/);
    assert.doesNotMatch(history, /buildEntradaItemPayload/);
  });
});
