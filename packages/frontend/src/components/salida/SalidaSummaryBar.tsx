import { useTranslation } from 'react-i18next';
import { Send } from 'lucide-react';
import { Button } from '../ui/button';

/**
 * The bar that says what is about to leave, and the only button that sends it.
 *
 * On a phone it is fixed right above the daily navigation, because the operator types down a list of
 * twenty-one products and the total has to stay in front of them; from `sm` up it is a static card, since a
 * desktop window is tall enough that a floating bar would only cover the last row of the grid. It used to be
 * `sticky` inside the scrolling `main`, which added that container's bottom padding to its offset and left
 * it 103px above the navigation with products showing through the gap; the shared height it now anchors to
 * lives in index.css.
 */
export function SalidaSummaryBar({
  productCount,
  totalUnits,
  submitting,
  disabled,
  onLaunch,
}: {
  productCount: number;
  totalUnits: number;
  submitting: boolean;
  disabled: boolean;
  onLaunch: () => void;
}) {
  const { t } = useTranslation();

  return (
    <div
      className="fixed inset-x-0 bottom-[var(--daily-nav-height)] z-10 border-t border-gray-200 bg-white/95 px-4 py-2.5 backdrop-blur sm:static sm:rounded-xl sm:border sm:py-3 sm:shadow-sm"
      data-testid="salida-summary-bar"
      role="group"
      aria-label={t('salida.summaryTitle')}
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <dl className="flex items-center gap-6">
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wide text-gray-500">
              {t('salida.summaryProducts')}
            </dt>
            <dd className="text-lg font-bold leading-6 tabular-nums text-gray-900" data-testid="salida-summary-products">
              {productCount}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wide text-gray-500">
              {t('salida.summaryUnits')}
            </dt>
            <dd className="text-lg font-bold leading-6 tabular-nums text-gray-900" data-testid="salida-summary-units">
              {totalUnits} {t('salida.unitsShort')}
            </dd>
          </div>
        </dl>

        <div className="flex flex-col gap-1 sm:items-end">
        <Button
          type="button"
          onClick={onLaunch}
          disabled={disabled || submitting}
          className="min-h-[48px] w-full bg-amber-600 px-6 font-semibold text-white hover:bg-amber-700 max-sm:min-h-[48px] sm:w-auto"
          data-testid="salida-launch"
        >
          <Send className="h-4 w-4" />
          {submitting ? t('salida.launching') : t('salida.launch')}
          {productCount > 0 && ` (${productCount})`}
        </Button>
        {disabled && !submitting && (
          <p className="text-xs font-medium text-gray-700" data-testid="salida-launch-disabled-reason">
            {t('ui.launchDisabledReason')}
          </p>
        )}
        </div>
      </div>
    </div>
  );
}
