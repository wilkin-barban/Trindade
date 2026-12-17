import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n/config';
import { Dialog } from '../../components/ui/dialog';
import { AdminErpCredentialConfirmDialog } from './AdminErpCredentialConfirmDialog';

/**
 * El diálogo que reemplaza `window.confirm`/`window.prompt` en el reset y el borrado
 * de la credencial ERP: contraseña enmascarada, error inline sin cerrar, botones de
 * 48px a ancho completo en móvil y Escape que solo cierra el diálogo de arriba
 * cuando el borrado se abre dentro del diálogo de Editar usuario.
 */
describe('AdminErpCredentialConfirmDialog', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('pt-BR');
  });

  function renderReset(overrides: Partial<Parameters<typeof AdminErpCredentialConfirmDialog>[0]> = {}) {
    const props = {
      title: 'Redefinir a credencial ERP de jaime?',
      description: 'A credencial Aero32 guardada será apagada, sem mostrar o valor.',
      confirmLabel: 'Redefinir credencial ERP',
      busyLabel: 'Salvando…',
      busy: false,
      error: '',
      passwordLabel: 'Sua senha de administrador do Trindade',
      passwordRequired: 'Informe sua senha de administrador para continuar.',
      testId: 'admin-erp-reset-dialog',
      onCancel: vi.fn(),
      onConfirm: vi.fn(),
      ...overrides,
    };
    render(<AdminErpCredentialConfirmDialog {...props} />);
    return props;
  }

  it('asks the admin password in a masked field and submits it', () => {
    const props = renderReset();
    const dialog = screen.getByRole('dialog', { name: 'Redefinir a credencial ERP de jaime?' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    const password = screen.getByLabelText('Sua senha de administrador do Trindade');
    expect(password).toHaveAttribute('type', 'password');
    expect(password).toHaveAttribute('autocomplete', 'current-password');
    // El foco arranca en el campo: es lo único que falta para confirmar.
    expect(password).toHaveFocus();

    fireEvent.change(password, { target: { value: 'admin-pass' } });
    fireEvent.click(screen.getByTestId('admin-erp-reset-dialog-confirm'));
    expect(props.onConfirm).toHaveBeenCalledWith('admin-pass');
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  it('shows the missing-password error inline and does not submit', () => {
    const props = renderReset();
    fireEvent.click(screen.getByTestId('admin-erp-reset-dialog-confirm'));

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Informe sua senha de administrador para continuar.');
    expect(screen.getByLabelText('Sua senha de administrador do Trindade')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  it('keeps the server error inline, tied to the field, for a retry', () => {
    renderReset({ error: 'Não foi possível redefinir a credencial ERP. Confira sua senha.' });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Confira sua senha');
    const password = screen.getByLabelText('Sua senha de administrador do Trindade');
    expect(password.getAttribute('aria-describedby')).toBe(alert.id);
    expect(screen.getByTestId('admin-erp-reset-dialog')).toBeInTheDocument();
  });

  it('cancels without confirming and offers 48px full-width actions', () => {
    const props = renderReset();
    const cancel = screen.getByTestId('admin-erp-reset-dialog-cancel');
    const confirm = screen.getByTestId('admin-erp-reset-dialog-confirm');
    for (const button of [cancel, confirm]) {
      expect(button.className).toContain('min-h-[48px]');
      expect(button.className).toContain('w-full');
    }
    fireEvent.click(cancel);
    expect(props.onCancel).toHaveBeenCalledTimes(1);
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  it('disables both actions while busy so the request cannot be sent twice', () => {
    renderReset({ busy: true });
    expect(screen.getByTestId('admin-erp-reset-dialog-confirm')).toBeDisabled();
    expect(screen.getByTestId('admin-erp-reset-dialog-confirm')).toHaveTextContent('Salvando…');
    expect(screen.getByTestId('admin-erp-reset-dialog-cancel')).toBeDisabled();
    expect(screen.getByLabelText('Sua senha de administrador do Trindade')).toBeDisabled();
  });

  it('confirms a delete without a password field when the section already holds it', () => {
    const onConfirm = vi.fn();
    render(
      <AdminErpCredentialConfirmDialog
        title="Apagar credencial ERP"
        description="Apagar a credencial ERP desta pessoa?"
        confirmLabel="Apagar credencial ERP"
        busyLabel="Salvando…"
        busy={false}
        error=""
        testId="admin-worker-erp-delete-dialog"
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />,
    );
    expect(screen.queryByLabelText(/senha de administrador/i)).not.toBeInTheDocument();
    // Sin campo, el foco seguro es Cancelar, no la acción destructiva.
    expect(screen.getByTestId('admin-worker-erp-delete-dialog-cancel')).toHaveFocus();
    fireEvent.click(screen.getByTestId('admin-worker-erp-delete-dialog-confirm'));
    expect(onConfirm).toHaveBeenCalledWith('');
  });

  it('Escape closes only the top dialog when nested inside the edit-user dialog', () => {
    const onOuterClose = vi.fn();
    const onInnerCancel = vi.fn();
    render(
      <Dialog open onClose={onOuterClose} labelledBy="edit-user-title">
        <h2 id="edit-user-title">Editar Funcionário</h2>
        <AdminErpCredentialConfirmDialog
          title="Apagar credencial ERP"
          description="Apagar a credencial ERP desta pessoa?"
          confirmLabel="Apagar credencial ERP"
          busyLabel="Salvando…"
          busy={false}
          error=""
          testId="admin-worker-erp-delete-dialog"
          onCancel={onInnerCancel}
          onConfirm={vi.fn()}
        />
      </Dialog>,
    );

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onInnerCancel).toHaveBeenCalledTimes(1);
    expect(onOuterClose).not.toHaveBeenCalled();
  });
});
