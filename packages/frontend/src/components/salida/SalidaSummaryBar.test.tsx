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
    const bar = screen.getByTestId('salida-summary-bar');
    expect(bar.className).toContain('fixed');
    expect(bar.className).not.toContain('sticky');
    expect(bar.className).toContain('bottom-[var(--daily-nav-height)]');
    expect(bar.className).not.toContain('safe-bottom-bar');
    expect(bar.className).toContain('sm:static');
  });
  it('hides the reason once there is something to launch', () => {
    render(<SalidaSummaryBar productCount={2} totalUnits={10} submitting={false} disabled={false} onLaunch={() => {}} />);
    expect(screen.queryByTestId('salida-launch-disabled-reason')).toBeNull();
  });
});
