import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SalidaSummaryBar } from './SalidaSummaryBar';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'es' } }),
}));

describe('SalidaSummaryBar (D2)', () => {
  it('shows why launch is disabled and keeps the bar above the daily nav', () => {
    render(<SalidaSummaryBar productCount={0} totalUnits={0} submitting={false} disabled onLaunch={() => {}} />);
    expect(screen.getByTestId('salida-launch')).toHaveProperty('disabled', true);
    expect(screen.getByTestId('salida-launch-disabled-reason').textContent).toContain('ui.launchDisabledReason');
    expect(screen.getByTestId('salida-summary-bar').className).toContain('safe-bottom-bar');
  });
  it('hides the reason once there is something to launch', () => {
    render(<SalidaSummaryBar productCount={2} totalUnits={10} submitting={false} disabled={false} onLaunch={() => {}} />);
    expect(screen.queryByTestId('salida-launch-disabled-reason')).toBeNull();
  });
});
