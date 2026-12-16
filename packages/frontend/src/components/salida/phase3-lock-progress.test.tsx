import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SalidaMovementCard } from './SalidaMovementCard';
import { AdminOverrideDialog } from '../ui/admin-override-dialog';
import type { SalidaMovement, SalidaOutbox } from '../../lib/salida';

/**
 * Fase 3 web (8A/10A): la tarjeta dice el bloqueo y el progreso multi-viaje
 * sin ofrecer reenvío ciego, y el override admin exige motivo.
 */
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}:${Object.values(options).join('/')}` : key,
    i18n: { language: 'es' },
  }),
}));

const movement: SalidaMovement = {
  id: 7,
  movement_date: '2026-11-13',
  user_id: 1,
  username: 'wilkin',
  display_name: 'Wilkin',
  created_at: '2026-11-13T11:00:00.000Z',
  items: Array.from({ length: 19 }, (_, index) => ({
    id: index + 1,
    product_code: `P${index + 1}`,
    product_name: `Producto ${index + 1}`,
    block: 'embalagens' as const,
    quantity: 1,
    position: index,
  })),
  photos: [],
  total_units: 19,
  reconciliation: { status: 'partial', ent_lans: [1], matched_item_ids: [1, 2, 3, 4, 5, 6, 7, 8] },
  erp: { status: 'partial', message: null, sentAt: '2026-11-13T11:01:00.000Z' },
};

const outbox: SalidaOutbox = {
  movementId: 7,
  date: '2026-11-13',
  trips: [
    { action: 'saida', itemIds: [9, 10, 11, 12, 13, 14, 15, 16] },
    { action: 'saida', itemIds: [17, 18, 19] },
  ],
  startedAt: '2026-11-13T11:00:00.000Z',
  retryState: 'ready',
  attemptId: 'attempt-1',
  claimedItemIds: [1, 2, 3, 4, 5, 6, 7, 8],
  totalTrips: 3,
  completedTrips: 1,
};

describe('Fase 3: Salida lock + multi-trip progress', () => {
  it('shows truthful progress and the lock, and continues instead of resending blind', () => {
    render(
      <SalidaMovementCard
        movement={movement}
        timeLabel="11:00"
        onShare={vi.fn()}
        onResend={vi.fn()}
        queuedRetry={outbox}
        lockState="partial"
      />,
    );
    expect(screen.getByTestId('salida-trip-progress-7')).toHaveTextContent('salida.tripProgress:2/3/8/19/11');
    expect(screen.getByTestId('salida-locked-7')).toHaveTextContent('erpLock.partial');
    expect(screen.getByTestId('salida-resend-7')).toHaveTextContent('salida.tripContinue');
    // Sin onDelete (no-admin): ningún botón de borrado sobre un registro bloqueado.
    expect(screen.queryByTestId('salida-delete-7')).not.toBeInTheDocument();
  });

  it('an uncertain trip offers verify-first and no resend', () => {
    render(
      <SalidaMovementCard
        movement={{ ...movement, reconciliation: { status: 'pending', ent_lans: [], matched_item_ids: [] }, erp: null }}
        timeLabel="11:00"
        onShare={vi.fn()}
        onResend={vi.fn()}
        onVerifyErp={vi.fn()}
        queuedRetry={{ ...outbox, retryState: 'review', currentTripPayloads: 8 }}
        lockState="claim_active"
      />,
    );
    expect(screen.getByTestId('salida-trip-uncertain-7')).toHaveTextContent('salida.tripUncertain');
    expect(screen.getByTestId('salida-verify-7')).toHaveTextContent('salida.tripVerifyFirst');
    expect(screen.queryByTestId('salida-resend-7')).not.toBeInTheDocument();
  });
});

describe('Fase 3: admin override dialog', () => {
  it('requires a reason and only then confirms with it', () => {
    const onConfirm = vi.fn();
    render(
      <AdminOverrideDialog open lockState="reconciled" subject="Masa · 4" onClose={vi.fn()} onConfirm={onConfirm} />,
    );
    fireEvent.click(screen.getByTestId('admin-override-confirm'));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByTestId('admin-override-required')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('admin-override-reason'), { target: { value: '  corrección de planta  ' } });
    fireEvent.click(screen.getByTestId('admin-override-confirm'));
    expect(onConfirm).toHaveBeenCalledWith('corrección de planta');
  });
});
