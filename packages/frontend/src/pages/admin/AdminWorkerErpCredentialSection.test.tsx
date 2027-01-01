import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n/config';
import { DeviceProvider } from '../../contexts/DeviceContext';

const calls = vi.hoisted(() => ({
  saves: [] as Array<{ userId: number; username: string; password?: string; currentPassword: string }>,
  tickets: [] as unknown[],
  deletes: [] as Array<{ userId: number; currentPassword: string }>,
  failDelete: false,
}));

vi.mock('../../lib/aero-vault', async () => {
  const actual = await vi.importActual<typeof import('../../lib/aero-vault')>('../../lib/aero-vault');
  return {
    ...actual,
    fetchAdminAeroVaultSettings: async () => ({
      configured: true,
      wsUrl: 'http://192.168.25.250:1453/api',
      username: 'JAIME',
      hasPassword: true,
      vaultVersion: 2,
      updatedAt: '2026-12-16T11:00:00.000Z',
    }),
    saveAdminAeroVaultSettings: async (
      userId: number,
      input: { username: string; password?: string; currentPassword: string },
    ) => {
      calls.saves.push({ userId, ...input });
      return {
        configured: true,
        wsUrl: 'http://192.168.25.250:1453/api',
        username: input.username,
        hasPassword: true,
        vaultVersion: 3,
        updatedAt: '2026-12-16T11:05:00.000Z',
      };
    },
    deleteAdminAeroVaultSettings: async (userId: number, currentPassword: string) => {
      calls.deletes.push({ userId, currentPassword });
      if (calls.failDelete) throw new Error('wrong admin password');
      return undefined;
    },
    requestAeroBridgeTicket: async (input: unknown) => {
      calls.tickets.push(input);
      throw new Error('stop before Scriptable navigation in test');
    },
  };
});

const { AdminWorkerErpCredentialSection } = await import('./AdminWorkerErpCredentialSection');

describe('AdminWorkerErpCredentialSection', () => {
  beforeEach(async () => {
    calls.saves.length = 0;
    calls.tickets.length = 0;
    calls.deletes.length = 0;
    calls.failDelete = false;
    await i18n.changeLanguage('pt-BR');
  });

  it('shows configured state without the password and saves a replacement with admin reauth', async () => {
    const onConfiguredChange = vi.fn();
    render(
      <AdminWorkerErpCredentialSection
        userId={42}
        initialConfigured
        onConfiguredChange={onConfiguredChange}
      />,
    );

    expect(await screen.findByTestId('admin-worker-erp-status')).toBeInTheDocument();
    expect(screen.getByTestId('admin-worker-erp-username')).toHaveValue('JAIME');
    expect(screen.getByTestId('admin-worker-erp-password')).toHaveValue('');

    fireEvent.change(screen.getByTestId('admin-worker-erp-password'), {
      target: { value: 'nova-senha-erp' },
    });
    fireEvent.change(screen.getByTestId('admin-worker-erp-current-password'), {
      target: { value: 'admin-pass' },
    });
    const save = screen.getByTestId('admin-worker-erp-save');
    expect(save.className).toContain('w-full');
    expect(save.className).toContain('min-h-[48px]');
    fireEvent.click(save);

    await waitFor(() => expect(calls.saves).toHaveLength(1));
    expect(calls.saves[0]).toEqual({
      userId: 42,
      username: 'JAIME',
      password: 'nova-senha-erp',
      currentPassword: 'admin-pass',
    });
    await waitFor(() => expect(screen.getByTestId('admin-worker-erp-password')).toHaveValue(''));
    expect(screen.getByTestId('admin-worker-erp-current-password')).toHaveValue('');
    expect(onConfiguredChange).toHaveBeenCalledWith(true);
  });

  it('tests the stored worker credential by targetUserId with admin reauth', async () => {
    render(
      <AdminWorkerErpCredentialSection
        userId={42}
        initialConfigured
        onConfiguredChange={vi.fn()}
      />,
    );
    await screen.findByTestId('admin-worker-erp-status');
    fireEvent.change(screen.getByTestId('admin-worker-erp-current-password'), {
      target: { value: 'admin-pass' },
    });
    fireEvent.click(screen.getByTestId('admin-worker-erp-test'));
    await waitFor(() => expect(calls.tickets.length).toBeGreaterThan(0));
    expect(calls.tickets.at(-1)).toMatchObject({
      action: 'test',
      targetUserId: 42,
      current_password: 'admin-pass',
    });
  });

  it('deletes only after the own confirmation dialog, never window.confirm', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    const promptSpy = vi.spyOn(window, 'prompt');
    const onConfiguredChange = vi.fn();
    render(
      <AdminWorkerErpCredentialSection
        userId={42}
        initialConfigured
        onConfiguredChange={onConfiguredChange}
      />,
    );
    await screen.findByTestId('admin-worker-erp-status');
    fireEvent.change(screen.getByTestId('admin-worker-erp-current-password'), {
      target: { value: 'admin-pass' },
    });
    fireEvent.click(screen.getByTestId('admin-worker-erp-delete'));

    // El diálogo pregunta antes de borrar nada.
    expect(await screen.findByTestId('admin-worker-erp-delete-dialog')).toBeInTheDocument();
    expect(calls.deletes).toHaveLength(0);
    fireEvent.click(screen.getByTestId('admin-worker-erp-delete-dialog-confirm'));

    await waitFor(() => expect(calls.deletes).toEqual([{ userId: 42, currentPassword: 'admin-pass' }]));
    await waitFor(() =>
      expect(screen.queryByTestId('admin-worker-erp-delete-dialog')).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('admin-worker-erp-notice')).toHaveTextContent('Credencial ERP apagada.');
    expect(onConfiguredChange).toHaveBeenCalledWith(false);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(promptSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
    promptSpy.mockRestore();
  });

  it('keeps a rejected delete inline in the dialog and surfaces it on cancel', async () => {
    calls.failDelete = true;
    render(
      <AdminWorkerErpCredentialSection
        userId={42}
        initialConfigured
        onConfiguredChange={vi.fn()}
      />,
    );
    await screen.findByTestId('admin-worker-erp-status');
    fireEvent.change(screen.getByTestId('admin-worker-erp-current-password'), {
      target: { value: 'senha-errada' },
    });
    fireEvent.click(screen.getByTestId('admin-worker-erp-delete'));
    fireEvent.click(await screen.findByTestId('admin-worker-erp-delete-dialog-confirm'));

    const alert = await screen.findByTestId('admin-worker-erp-delete-dialog-error');
    expect(alert).toHaveTextContent('Não foi possível apagar a credencial ERP');
    expect(screen.getByTestId('admin-worker-erp-delete-dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('admin-worker-erp-delete-dialog-cancel'));
    await waitFor(() =>
      expect(screen.queryByTestId('admin-worker-erp-delete-dialog')).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('admin-worker-erp-notice')).toHaveTextContent(
      'Não foi possível apagar a credencial ERP',
    );
  });

  it('H-02: no desktop o teste de credencial fica desabilitado com banner e não pede ticket', async () => {
    render(
      <DeviceProvider device={{ family: 'desktop', osName: 'Windows', isMobile: false }}>
        <AdminWorkerErpCredentialSection
          userId={42}
          initialConfigured
          onConfiguredChange={vi.fn()}
        />
      </DeviceProvider>,
    );
    await screen.findByTestId('admin-worker-erp-status');
    const testButton = screen.getByTestId('admin-worker-erp-test');
    expect(testButton).toBeDisabled();
    expect(testButton).toHaveAttribute('aria-describedby', 'aero-device-banner');
    expect(screen.getByTestId('aero-device-banner')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('admin-worker-erp-current-password'), {
      target: { value: 'admin-pass' },
    });
    fireEvent.click(testButton);
    expect(calls.tickets).toHaveLength(0);
  });
});
