import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Lock } from 'lucide-react';
import { Button } from './button';
import { Dialog } from './dialog';
import { ERP_LOCK_MESSAGE_KEYS, type ErpLockState } from '../../lib/erp-lock';

/**
 * El flujo explícito del Administrador para pasar por encima de un bloqueo
 * ERP (Fase 3, 8A): dice qué estado bloquea, advierte que la acción queda en
 * auditoría y exige un motivo no vacío. Sin motivo no hay confirmación; el
 * motivo viaja después en `X-Override-Reason` (ver lib/erp-lock). Este
 * diálogo solo se abre para administradores: a una cuenta común se le muestra
 * la frase del bloqueo, sin camino de override.
 */
export function AdminOverrideDialog({
  open,
  lockState,
  subject,
  busy = false,
  onClose,
  onConfirm,
  panelTestId = 'admin-override-dialog',
}: {
  open: boolean;
  /** El estado conocido, o `null` cuando el bloqueo lo reveló el servidor. */
  lockState: ErpLockState | null;
  /** Qué registro se va a tocar, en palabras del operario. */
  subject?: string;
  busy?: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => void;
  panelTestId?: string;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    if (open) {
      setReason('');
      setMissing(false);
    }
  }, [open]);

  const confirm = () => {
    const trimmed = reason.trim();
    if (!trimmed) {
      setMissing(true);
      return;
    }
    onConfirm(trimmed);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      labelledBy="admin-override-title"
      describedBy="admin-override-body"
      panelTestId={panelTestId}
    >
      <div className="w-full max-w-md space-y-4 p-6">
        <h2 id="admin-override-title" className="flex items-center gap-2 text-lg font-bold text-gray-900">
          <Lock className="h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
          {t('erpLock.overrideTitle')}
        </h2>
        <div id="admin-override-body" className="space-y-2 text-sm text-gray-600">
          {subject && <p className="font-medium text-gray-800">{subject}</p>}
          <p>{lockState ? t(ERP_LOCK_MESSAGE_KEYS[lockState]) : t('api.erpLocked')}</p>
          <p>{t('erpLock.overrideBody')}</p>
        </div>
        <div className="space-y-1.5">
          <label htmlFor="admin-override-reason" className="block text-xs font-semibold text-gray-600">
            {t('erpLock.overrideReasonLabel')}
          </label>
          <textarea
            id="admin-override-reason"
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              if (event.target.value.trim()) setMissing(false);
            }}
            placeholder={t('erpLock.overrideReasonPlaceholder')}
            rows={3}
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-base shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 sm:text-sm"
            data-testid="admin-override-reason"
          />
          {missing && (
            <p role="alert" className="text-xs font-medium text-red-600" data-testid="admin-override-required">
              {t('erpLock.overrideRequired')}
            </p>
          )}
        </div>
        <div className="flex flex-col-reverse gap-3 pt-1 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={busy}
            className="min-h-[44px] w-full sm:w-auto"
            data-testid="admin-override-cancel"
          >
            {t('ui.cancel')}
          </Button>
          <Button
            type="button"
            onClick={confirm}
            disabled={busy}
            className="min-h-[44px] w-full bg-amber-600 font-semibold text-white hover:bg-amber-700 sm:w-auto"
            data-testid="admin-override-confirm"
          >
            {t('erpLock.overrideConfirm')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
