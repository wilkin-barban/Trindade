import { useTranslation } from 'react-i18next';
import { CheckCircle2, Circle } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import type { CategoryType, FormState } from './CategorySection';
import { reportProgress } from '../../lib/report-progress';

/**
 * Indicador de progreso del informe (Fase D4): cuántas secciones están
 * completas y cuáles faltan, antes de bajar hasta Guardar. Es lectura del
 * mismo formulario; no bloquea ni cambia lo que se envía.
 */
export function ReportProgress({
  categories,
  form,
  excludeRootIds = [],
}: {
  categories: readonly CategoryType[];
  form: FormState;
  excludeRootIds?: readonly number[];
}) {
  const { t, i18n } = useTranslation();
  const sections = reportProgress(categories, form, excludeRootIds);
  if (sections.length === 0) return null;
  const doneSections = sections.filter((section) => section.complete).length;
  const percent = Math.round((doneSections / sections.length) * 100);
  const isSpanish = i18n.language?.startsWith('es');

  return (
    <Card className="mb-6" data-testid="report-progress">
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-baseline justify-between gap-2">
          <span>{t('reports.progressTitle')}</span>
          <span className="text-sm font-medium text-gray-600" data-testid="report-progress-summary">
            {t('reports.progressSections', { done: doneSections, total: sections.length })}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div
          role="progressbar"
          aria-label={t('reports.progressTitle')}
          aria-valuemin={0}
          aria-valuemax={sections.length}
          aria-valuenow={doneSections}
          className="h-2.5 overflow-hidden rounded-full bg-gray-200"
        >
          <div
            className="h-full rounded-full bg-green-600 transition-all"
            style={{ width: `${percent}%` }}
            data-testid="report-progress-bar"
          />
        </div>
        <ul className="flex flex-wrap gap-2">
          {sections.map((section) => (
            <li
              key={section.categoryId}
              data-testid={`report-progress-section-${section.categoryId}`}
              data-complete={section.complete ? 'true' : 'false'}
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium ${
                section.complete
                  ? 'border-green-300 bg-green-50 text-green-900'
                  : 'border-gray-300 bg-white text-gray-700'
              }`}
            >
              {section.complete ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-green-700" aria-hidden="true" />
              ) : (
                <Circle className="h-4 w-4 shrink-0 text-gray-400" aria-hidden="true" />
              )}
              <span>{isSpanish && section.nameEs ? section.nameEs : section.namePt}</span>
              <span className="text-xs text-gray-500">
                {t('reports.progressTasks', { done: section.done, total: section.total })}
              </span>
              <span className="sr-only">
                {section.complete ? t('reports.progressComplete') : t('reports.progressPending')}
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
