import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({
  saves: [] as Array<{ userId: number; username: string; password?: string; currentPassword: string }>,
  tickets: [] as unknown[],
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
    deleteAdminAeroVaultSettings: async () => undefined,
    requestAeroBridgeTicket: async (input: unknown) => {
      calls.tickets.push(input);
      throw new Error('stop before Scriptable navigation in test');
    },
  };
});

const { AdminWorkerErpCredentialSection } = await import('./AdminWorkerErpCredentialSection');

describe('AdminWorkerErpCredentialSection', () => {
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
});
