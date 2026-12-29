/**
 * The credit that travels with the application.
 *
 * Kept in one place so the signed-out screen and everything behind the session say the same thing, and
 * quiet enough that it never competes with the work it stands under.
 */
import { useTranslation } from 'react-i18next';

export function DeveloperCredit() {
  const { t } = useTranslation();
  return (
    <div className="text-xs sm:text-xs text-gray-400 leading-tight text-center select-none opacity-80" data-testid="developer-credit">
      <div>{t('ui.developedBy', { name: 'Wilkin Barban Rosabal' })}</div>
      <div>E-mail: wilkin.barban@gmail.com</div>
    </div>
  );
}
