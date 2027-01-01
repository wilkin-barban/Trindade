import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { PasswordInput } from '../../components/ui/password-input';
import {
  deleteAdminAeroVaultSettings,
  fetchAdminAeroVaultSettings,
  requestAeroBridgeTicket,
  saveAdminAeroVaultSettings,
  type AeroVaultSettings,
} from '../../lib/aero-vault';
import { aeroBridgeCallbackFor, buildAeroBridgeTriggerUrl } from '../../lib/aero-integration';
import { markAeroBridgePending } from '../../lib/aero-watchdog';
import { saoPauloToday } from '../../lib/date';
import { saveAeroPendingTest } from '../../lib/aero-test';
import { AERO_PLANT_WS_URL } from '../../lib/aero-vault';
import { AdminErpCredentialConfirmDialog } from './AdminErpCredentialConfirmDialog';
import { AeroDeviceBanner } from '../../components/aero/AeroDeviceBanner';
import { useAeroDeviceGate } from '../../contexts/DeviceContext';

/**
 * Credencial Aero32 de un trabajador, colocada por el Administrador.
 *
 * La senha guardada nunca se muestra: el campo arranca vacío y vacío conserva
 * la actual. Guardar/borrar/testar exige la contraseña de cuenta del admin;
 * el test viaja por ticket Scriptable como el propio y el veredicto vuelve a
 * la pestaña Integración. El teléfono del trabajador la recibe al login/sync.
 */
export function AdminWorkerErpCredentialSection({
  userId,
  initialConfigured,
  onConfiguredChange,
}: {
  userId: number;
  initialConfigured: boolean;
  onConfiguredChange: (configured: boolean) => void;
}) {
  const { t } = useTranslation();
  const { device, deviceLimited } = useAeroDeviceGate();
  const [settings, setSettings] = useState<AeroVaultSettings | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | 'delete' | null>(null);
  // El borrado confirma en diálogo propio, no con window.confirm: la contraseña del
  // admin ya está tipeada y enmascarada en esta sección, y un rechazo se lee inline.
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleteDialogError, setDeleteDialogError] = useState('');
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    void fetchAdminAeroVaultSettings(userId)
      .then((loaded) => {
        if (!alive) return;
        setSettings(loaded);
        setUsername(loaded.username ?? '');
        onConfiguredChange(loaded.configured);
      })
      .catch(() => {
        if (alive) setNotice({ tone: 'error', text: t('admin.workers.erpCredential.loadError') });
      });
    return () => {
      alive = false;
    };
    // onConfiguredChange es estable en la práctica; recargar por usuario basta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const configured = settings?.configured ?? initialConfigured;

  async function save() {
    if (!username.trim() || !currentPassword || (!configured && !password)) {
      setNotice({ tone: 'error', text: t('admin.workers.erpCredential.incomplete') });
      return;
    }
    setBusy('save');
    setNotice(null);
    try {
      const saved = await saveAdminAeroVaultSettings(userId, {
        username: username.trim(),
        password,
        currentPassword,
      });
      setSettings(saved);
      setUsername(saved.username ?? username.trim());
      setPassword('');
      setCurrentPassword('');
      onConfiguredChange(saved.configured);
      setNotice({ tone: 'ok', text: t('admin.workers.erpCredential.saved') });
    } catch {
      setNotice({ tone: 'error', text: t('admin.workers.erpCredential.saveError') });
    } finally {
      setBusy(null);
    }
  }

  function requestRemove() {
    if (!currentPassword) {
      setNotice({ tone: 'error', text: t('admin.workers.erpCredential.currentRequired') });
      return;
    }
    setDeleteDialogError('');
    setDeleteConfirmOpen(true);
  }

  async function confirmRemove() {
    if (busy !== null) return;
    setBusy('delete');
    setNotice(null);
    setDeleteDialogError('');
    try {
      await deleteAdminAeroVaultSettings(userId, currentPassword);
      setSettings({
        configured: false,
        wsUrl: null,
        username: null,
        hasPassword: false,
        vaultVersion: null,
        updatedAt: null,
      });
      setUsername('');
      setPassword('');
      setCurrentPassword('');
      onConfiguredChange(false);
      setDeleteConfirmOpen(false);
      setNotice({ tone: 'ok', text: t('admin.workers.erpCredential.deleted') });
    } catch {
      // Inline en el diálogo, que queda abierto: la contraseña se corrige ahí mismo.
      setDeleteDialogError(t('admin.workers.erpCredential.deleteError'));
    } finally {
      setBusy(null);
    }
  }

  function cancelRemove() {
    if (busy === 'delete') return;
    setDeleteConfirmOpen(false);
    // Si hubo un rechazo, la frase no se pierde al cerrar: queda en el aviso de la sección.
    if (deleteDialogError) setNotice({ tone: 'error', text: deleteDialogError });
    setDeleteDialogError('');
  }

  async function test() {
    const typed = password.trim() !== '' || username.trim() !== (settings?.username ?? '');
    if (!username.trim() || !currentPassword || (!configured && !password) || (typed && !password)) {
      setNotice({ tone: 'error', text: t('admin.workers.erpCredential.incomplete') });
      return;
    }
    if (deviceLimited) {
      setNotice({ tone: 'error', text: t('aeroDevice.actionBlocked') });
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setNotice({ tone: 'error', text: t('massas.aero.offline') });
      return;
    }
    setBusy('test');
    setNotice(null);
    try {
      const ticket = await requestAeroBridgeTicket({
        action: 'test',
        callbackPath: aeroBridgeCallbackFor('test', '/admin?tab=integration'),
        targetUserId: userId,
        ...(typed
          ? {
              testCredential: {
                username: username.trim(),
                password,
                current_password: currentPassword,
              },
            }
          : { current_password: currentPassword }),
      });
      setCurrentPassword('');
      saveAeroPendingTest({
        destinationUrl: AERO_PLANT_WS_URL,
        startedAt: new Date().toISOString(),
        reason: 'mixed_content',
        attemptId: ticket.attemptId,
      });
      markAeroBridgePending({ action: 'test', date: saoPauloToday(), attemptId: ticket.attemptId });
      setNotice({ tone: 'ok', text: t('massas.aero.testShortcutOpening') });
      window.location.href = buildAeroBridgeTriggerUrl({ ticket: ticket.ticket, ticketUrl: ticket.ticketUrl });
    } catch {
      setBusy(null);
      setNotice({ tone: 'error', text: t('admin.workers.erpCredential.testError') });
    }
  }

  return (
    <section
      className="space-y-3 rounded-lg border-2 border-gray-200 bg-gray-50 p-3"
      data-testid={`admin-worker-erp-credential-${userId}`}
    >
      {deviceLimited && <AeroDeviceBanner device={device} />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-bold text-gray-900">{t('admin.workers.erpCredential.title')}</h4>
        <span
          className={`inline-flex rounded px-2 py-1 text-xs font-semibold ${
            configured ? 'bg-green-100 text-green-900' : 'bg-gray-200 text-gray-700'
          }`}
          data-testid="admin-worker-erp-status"
        >
          {configured ? t('admin.workers.erpConfigured') : t('admin.workers.erpNotConfigured')}
        </span>
      </div>
      <p className="text-xs leading-relaxed text-gray-600">{t('admin.workers.erpCredential.hint')}</p>
      <div className="space-y-1">
        <label className="block text-sm font-medium text-gray-700" htmlFor={`admin-erp-username-${userId}`}>
          {t('admin.workers.erpCredential.username')}
        </label>
        <Input
          id={`admin-erp-username-${userId}`}
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          autoComplete="off"
          data-testid="admin-worker-erp-username"
        />
      </div>
      <div className="space-y-1">
        <label className="block text-sm font-medium text-gray-700" htmlFor={`admin-erp-password-${userId}`}>
          {t('admin.workers.erpCredential.password')}
        </label>
        <PasswordInput
          id={`admin-erp-password-${userId}`}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="new-password"
          placeholder={configured ? t('admin.workers.erpCredential.passwordKeep') : undefined}
          data-testid="admin-worker-erp-password"
        />
      </div>
      <div className="space-y-1">
        <label className="block text-sm font-medium text-gray-700" htmlFor={`admin-erp-current-${userId}`}>
          {t('admin.workers.erpCredential.currentPassword')}
        </label>
        <PasswordInput
          id={`admin-erp-current-${userId}`}
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
          autoComplete="current-password"
          data-testid="admin-worker-erp-current-password"
        />
      </div>
      {notice && (
        <p
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={`rounded-md border p-2 text-sm ${
            notice.tone === 'error'
              ? 'border-red-300 bg-red-50 text-red-900'
              : 'border-green-300 bg-green-50 text-green-900'
          }`}
          data-testid="admin-worker-erp-notice"
        >
          {notice.text}
        </p>
      )}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Button
          type="button"
          className="h-12 min-h-[48px] w-full whitespace-normal"
          disabled={busy !== null}
          onClick={() => void save()}
          data-testid="admin-worker-erp-save"
        >
          {busy === 'save' ? t('admin.saving') : t('admin.workers.erpCredential.save')}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-12 min-h-[48px] w-full whitespace-normal"
          disabled={busy !== null || deviceLimited}
          aria-describedby={deviceLimited ? 'aero-device-banner' : undefined}
          onClick={() => void test()}
          data-testid="admin-worker-erp-test"
        >
          {busy === 'test' ? t('massas.aero.testing') : t('massas.aero.test')}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-12 min-h-[48px] w-full whitespace-normal text-red-700"
          disabled={busy !== null || !configured}
          onClick={requestRemove}
          data-testid="admin-worker-erp-delete"
        >
          {t('admin.workers.erpCredential.delete')}
        </Button>
      </div>
      {deleteConfirmOpen && (
        <AdminErpCredentialConfirmDialog
          title={t('admin.workers.erpCredential.delete')}
          description={t('admin.workers.erpCredential.deleteConfirm')}
          confirmLabel={t('admin.workers.erpCredential.delete')}
          busyLabel={t('admin.saving')}
          busy={busy === 'delete'}
          error={deleteDialogError}
          testId="admin-worker-erp-delete-dialog"
          onCancel={cancelRemove}
          onConfirm={() => void confirmRemove()}
        />
      )}
    </section>
  );
}
