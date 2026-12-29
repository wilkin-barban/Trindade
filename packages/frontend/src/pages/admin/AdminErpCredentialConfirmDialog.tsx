import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { PasswordInput } from '../../components/ui/password-input';

/**
 * Confirmación propia para resetear o borrar la credencial ERP de un trabajador.
 *
 * Antes el reset preguntaba con `window.confirm` + `window.prompt`: en el iPhone el
 * prompt muestra la contraseña del administrador en claro mientras se tipea, no tiene
 * diseño propio y un rechazo del servidor caía en el banner general, lejos del campo.
 * Este diálogo es el de producto (`Dialog`: foco atrapado, Escape, retorno de foco),
 * la contraseña va en un campo `type="password"` enmascarado y el error se lee inline,
 * con el diálogo abierto para corregir y reintentar sin empezar de nuevo.
 *
 * Dos usos, un solo marco: el reset pide la contraseña acá (`passwordLabel`), porque en
 * la tabla no hay campo; el borrado desde Editar usuario ya la tiene tipeada y
 * enmascarada en la sección, así que solo confirma. En 390px los botones ocupan el
 * ancho completo con 48px de alto y el campo conserva 16px de texto (sin zoom de iOS).
 */
export function AdminErpCredentialConfirmDialog({
  title,
  description,
  confirmLabel,
  busyLabel,
  busy,
  error,
  passwordLabel,
  passwordRequired,
  testId,
  onCancel,
  onConfirm,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  busyLabel: string;
  busy: boolean;
  /** Rechazo del servidor, para leerlo inline sin cerrar el diálogo. */
  error: string;
  /** Con etiqueta, el diálogo pide la contraseña del administrador; sin ella, solo confirma. */
  passwordLabel?: string;
  passwordRequired?: string;
  testId: string;
  onCancel: () => void;
  onConfirm: (password: string) => void;
}) {
  const { t } = useTranslation();
  const uid = useId().replace(/:/g, '');
  const titleId = `${testId}-title-${uid}`;
  const descriptionId = `${testId}-description-${uid}`;
  const passwordId = `${testId}-password-${uid}`;
  const errorId = `${testId}-error-${uid}`;
  const [password, setPassword] = useState('');
  const [localError, setLocalError] = useState('');
  const shownError = localError || error;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (passwordLabel && !password) {
      setLocalError(passwordRequired ?? '');
      return;
    }
    setLocalError('');
    onConfirm(password);
  }

  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) onCancel();
      }}
      labelledBy={titleId}
      describedBy={descriptionId}
      panelTestId={testId}
      panelClassName="relative mx-4 max-h-[85dvh] w-full max-w-md overflow-y-auto rounded-lg bg-white shadow-xl"
    >
      <form onSubmit={submit} className="space-y-4 p-5 sm:p-6" noValidate>
        <div>
          <h3 id={titleId} className="text-lg font-semibold text-gray-900">
            {title}
          </h3>
          <p id={descriptionId} className="mt-2 text-sm leading-relaxed text-gray-700">
            {description}
          </p>
        </div>

        {passwordLabel && (
          <div className="space-y-1">
            <label className="block text-sm font-medium text-gray-700" htmlFor={passwordId}>
              {passwordLabel}
            </label>
            <PasswordInput
              id={passwordId}
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                setLocalError('');
              }}
              autoComplete="current-password"
              disabled={busy}
              aria-invalid={shownError ? true : undefined}
              aria-describedby={shownError ? errorId : undefined}
              className="h-12 min-h-[48px] text-base"
              data-testid={`${testId}-password`}
            />
          </div>
        )}

        {shownError && (
          <p
            id={errorId}
            role="alert"
            className="rounded-md border border-red-300 bg-red-50 p-3 text-sm leading-relaxed text-red-900"
            data-testid={`${testId}-error`}
          >
            {shownError}
          </p>
        )}

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onCancel}
            className="h-12 min-h-[48px] w-full whitespace-normal px-4 sm:w-auto"
            data-testid={`${testId}-cancel`}
          >
            {t('ui.cancel')}
          </Button>
          <Button
            type="submit"
            variant="destructive"
            disabled={busy}
            className="h-12 min-h-[48px] w-full whitespace-normal px-4 sm:w-auto"
            data-testid={`${testId}-confirm`}
          >
            {busy ? busyLabel : confirmLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
