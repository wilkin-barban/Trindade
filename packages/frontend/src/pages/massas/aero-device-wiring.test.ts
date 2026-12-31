import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

/**
 * Where the device rule is enforced, read as source.
 *
 * The behaviour of the detection is covered in `lib/device-detection.test.ts`; what is asserted here is that
 * every screen that can move the plant's integration actually asks the shared device gate and revalidates
 * before asking for a bridge ticket. The failure this guards against is quiet and expensive: a control left
 * live on a desktop looks like it works, the operator taps it, and the browser blocks the request with an
 * error that reads like a broken ERP.
 */
const panel = readFileSync(new URL('./AeroIntegrationPanel.tsx', import.meta.url), 'utf8');
const launch = readFileSync(new URL('../MassasLaunchPage.tsx', import.meta.url), 'utf8');
const history = readFileSync(new URL('../MassasHistoryPage.tsx', import.meta.url), 'utf8');
const unified = readFileSync(new URL('./MassasUnifiedTable.tsx', import.meta.url), 'utf8');
const reports = readFileSync(new URL('../ReportsPage.tsx', import.meta.url), 'utf8');
const receipts = readFileSync(
  new URL('../../components/reports/ReceiptsSection.tsx', import.meta.url),
  'utf8',
);
const estoque = readFileSync(new URL('../EstoquePage.tsx', import.meta.url), 'utf8');
const salidaHistory = readFileSync(new URL('../salida/SalidaHistoryPage.tsx', import.meta.url), 'utf8');
const salidaLaunch = readFileSync(new URL('../salida/SalidaLaunchPage.tsx', import.meta.url), 'utf8');
const movementCard = readFileSync(
  new URL('../../components/salida/SalidaMovementCard.tsx', import.meta.url),
  'utf8',
);
const adminWorkerErp = readFileSync(
  new URL('../admin/AdminWorkerErpCredentialSection.tsx', import.meta.url),
  'utf8',
);

function guardBefore(source: string, functionMarker: string, target: string, label: string): void {
  const start = source.indexOf(functionMarker);
  assert.ok(start >= 0, `missing function ${label}`);
  const end = source.indexOf('\n  };', start);
  const block = source.slice(start, end > 0 ? end : source.length);
  const guard = block.indexOf('deviceLimited');
  const request = block.indexOf(target);
  assert.ok(guard >= 0, `${label} must revalidate deviceLimited before ${target}`);
  assert.ok(request >= 0, `${label} must still call ${target}`);
  assert.ok(guard < request, `${label} must check deviceLimited before ${target}`);
}

describe('integration panel honours the shared device gate', () => {
  it('asks who is holding the phone instead of assuming a supported one', () => {
    assert.ok(panel.includes('useAeroDeviceGate()'));
    assert.ok(panel.includes('<AeroDeviceBanner device={device} />'));
  });

  it('disables every write control on a system that cannot reach the ERP', () => {
    for (const control of ['aero-test', 'aero-save', 'aero-shortcut-open']) {
      const index = panel.indexOf(`data-testid="${control}"`);
      assert.ok(index > 0, `missing control ${control}`);
      // The attributes of a button are written above its test id, so the disabled rule lives before it.
      const before = panel.slice(Math.max(0, index - 300), index);
      assert.ok(before.includes('deviceLimited'), `${control} must follow the device rule`);
    }
    const clear = panel.indexOf('onClick={handleClear}');
    assert.ok(clear > 0, 'the clear control is still wired');
    assert.ok(panel.slice(clear, clear + 400).includes('deviceLimited'));
  });

  it('keeps the fields visible and explains the lock instead of hiding them', () => {
    assert.ok(panel.includes("t('massas.aero.deviceLocked')"));
    const banner = panel.indexOf('<AeroDeviceBanner device={device} />');
    const body = panel.indexOf('aero-integration-body');
    assert.ok(banner > 0 && banner < body, 'the banner sits above the fields it explains');
  });
});

describe('ERP screens share the gate and revalidate before a ticket', () => {
  it('shows the banner on every page that can dispatch to the ERP', () => {
    for (const [name, source] of [
      ['/massas-launch', launch],
      ['/massas-history', history],
      ['/reports', reports],
      ['/estoque', estoque],
      ['/salida-history', salidaHistory],
      ['/salida', salidaLaunch],
      ['admin worker credential', adminWorkerErp],
    ] as const) {
      assert.ok(source.includes('useAeroDeviceGate()'), `${name} must use the shared device gate`);
      assert.ok(source.includes('<AeroDeviceBanner device={device} />'), `${name} must render the banner`);
    }
  });

  it('keeps desktop controls disabled and explains the device', () => {
    assert.ok(reports.includes('disabled={deviceLimited}'));
    assert.ok(reports.includes('aero-device-banner'));
    assert.ok(reports.includes("const canSyncErp = aeroSettingsReady(aeroSettings) && !deviceLimited"));
    assert.ok(receipts.includes('useAeroDeviceGate()'));
    assert.ok(receipts.includes("const canSync = !readOnly && aeroSettingsReady(settings) && !deviceLimited"));
    assert.ok(receipts.includes('aria-describedby={deviceLimited ? \'aero-device-banner\' : undefined}'));
    assert.ok(estoque.includes('disabled={syncing || deviceLimited}'));
    assert.ok(estoque.includes('aero-device-banner'));
    assert.ok(adminWorkerErp.includes('disabled={busy !== null || deviceLimited}'));
    assert.ok(movementCard.includes('disabled={verifying || deviceLimited}'));
    assert.ok(movementCard.includes('disabled={resending || deviceLimited}'));
    assert.ok(salidaHistory.includes('deviceLimited={deviceLimited}'));
    assert.ok(launch.includes('const syncable = aeroAllowed && aeroSettingsReady(aeroSettings) && !deviceLimited'));
  });

  it('revalidates the handler before asking the server for a bridge ticket', () => {
    guardBefore(launch, 'const triggerAeroSync = useCallback(', 'requestAeroBridgeTicket(', 'MassasLaunchPage triggerAeroSync');
    guardBefore(history, 'const triggerAeroSync = useCallback(', 'requestAeroBridgeTicket(', 'MassasHistoryPage triggerAeroSync');
    guardBefore(history, 'const handleSyncFromErp = async', 'requestAeroBridgeTicket(', 'MassasHistoryPage handleSyncFromErp');
    guardBefore(reports, 'const handleSyncErpMovements = useCallback(', 'triggerAeroMovementsSync(', 'ReportsPage handleSyncErpMovements');
    guardBefore(estoque, 'const handleSyncErp = useCallback(', 'triggerAeroMovementsSync(', 'EstoquePage handleSyncErp');
    guardBefore(salidaHistory, 'const verifyMovement = async', 'triggerAeroMovementsSync(', 'SalidaHistoryPage verifyMovement');
    guardBefore(salidaHistory, 'const resendToErp = async', 'requestAeroBridgeTicket(', 'SalidaHistoryPage resendToErp');
    guardBefore(salidaLaunch, 'const sendNextTrip = useCallback(', 'requestAeroBridgeTicket(', 'SalidaLaunchPage sendNextTrip');
    guardBefore(adminWorkerErp, 'async function test()', 'requestAeroBridgeTicket(', 'AdminWorkerErpCredentialSection test');
    guardBefore(panel, 'const handleTest = async () => {', 'requestAeroBridgeTicket(', 'AeroIntegrationPanel handleTest');
    guardBefore(receipts, 'const handleSync = useCallback(', 'triggerAeroMovementsSync(', 'ReceiptsSection handleSync');
  });
});

describe('launch screen honours the device', () => {
  it('shows the banner before the controls it explains', () => {
    const banner = launch.indexOf('<AeroDeviceBanner device={device} />');
    assert.ok(banner > 0);
    assert.ok(history.includes('<AeroDeviceBanner device={device} />'));
  });

  it('disables dispatch on a desktop and offers no history sync button', () => {
    assert.ok(launch.includes('deviceLimited'));
    assert.ok(!history.includes('data-testid="massas-sync-erp"'));
    assert.ok(history.includes('deviceLimited={deviceLimited}'));
  });

  it('carries the rule into the table, where the send button lives', () => {
    assert.ok(unified.includes('disabled={!canSync || deviceLimited}'));
    assert.ok(unified.includes('disabled={busy || deviceLimited}'));
  });
});
