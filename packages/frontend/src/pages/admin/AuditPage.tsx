import { useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { api } from '../../api/client';
import { Card, CardContent } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { LoadingSpinner } from '../../components/ui/loading-spinner';
import { DateField } from '../../components/ui/date-field';

// ---- Types ----

interface AuditLogEntry {
  id: number;
  user_id: number | null;
  display_name: string | null;
  action: string;
  entity_type: string;
  entity_id: number | null;
  ip_address: string | null;
  details: string | null;
  created_at: string;
}

interface AuditPageResponse {
  logs: AuditLogEntry[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

interface AuditOptionsResponse {
  actions: string[];
  entityTypes: string[];
}

function formatDate(iso: string, locale: string = 'pt-BR'): string {
  try {
    const formattedIso = iso.replace(' ', 'T');
    const withZ = formattedIso.endsWith('Z') ? formattedIso : formattedIso + 'Z';
    const d = new Date(withZ);
    return d.toLocaleString(locale, {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

function parseDetails(details: string | null): Record<string, unknown> | null {
  if (!details) return null;
  try {
    return JSON.parse(details);
  } catch {
    return null;
  }
}

// ---- Empty state for role guard ----

function AccessDenied() {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-center py-16">
      <div className="text-center">
        <p className="text-lg font-medium text-gray-500">{t('audit.accessDenied.title')}</p>
        <p className="text-sm text-gray-400 mt-1">{t('audit.accessDenied.description')}</p>
      </div>
    </div>
  );
}

// ---- Main Component ----

export function AuditPage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const isAdmin = user?.role === 'Administrador';

  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Filters
  const [actionFilter, setActionFilter] = useState('');
  const [entityTypeFilter, setEntityTypeFilter] = useState('');
  const [userIdFilter, setUserIdFilter] = useState('');
  const [fromFilter, setFromFilter] = useState('');
  const [toFilter, setToFilter] = useState('');

  // Temporary inputs to avoid API call spam
  const [actionInput, setActionInput] = useState('');
  const [entityTypeInput, setEntityTypeInput] = useState('');
  const [userIdInput, setUserIdInput] = useState('');
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');

  // The real actions and entity types come from the backend: a fixed list missed values the database already had.
  const [actionOptions, setActionOptions] = useState<string[]>([]);
  const [entityTypeOptions, setEntityTypeOptions] = useState<string[]>([]);

  const limit = 20;

  const fetchLogs = useCallback(
    async (requestedPage: number) => {
      if (!isAdmin) return;
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams();
        params.set('page', String(requestedPage));
        params.set('limit', String(limit));
        if (actionFilter) params.set('action', actionFilter);
        if (entityTypeFilter) params.set('entityType', entityTypeFilter);
        if (userIdFilter) params.set('userId', userIdFilter);
        if (fromFilter) params.set('from', fromFilter);
        if (toFilter) params.set('to', toFilter);

        const data = await api.get<AuditPageResponse>(
          `/admin/audit?${params.toString()}`
        );
        setLogs(data.logs);
        setTotal(data.total);
        setPage(data.page);
        setTotalPages(data.totalPages);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('audit.errors.fetchLogs'));
      } finally {
        setLoading(false);
      }
    },
    [actionFilter, entityTypeFilter, userIdFilter, fromFilter, toFilter, isAdmin]
  );

  const fetchOptions = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const data = await api.get<AuditOptionsResponse>('/admin/audit/options');
      setActionOptions(Array.isArray(data?.actions) ? data.actions : []);
      setEntityTypeOptions(Array.isArray(data?.entityTypes) ? data.entityTypes : []);
    } catch {
      // The filters stay usable with the values seen in the loaded logs; the table is still the priority.
    }
  }, [isAdmin]);

  useEffect(() => {
    fetchLogs(1);
  }, [fetchLogs]);

  useEffect(() => {
    void fetchOptions();
  }, [fetchOptions]);

  // Check role
  if (!user || user.role !== 'Administrador') {
    return <AccessDenied />;
  }

  function handleApplyFilters() {
    setActionFilter(actionInput);
    setEntityTypeFilter(entityTypeInput);
    setUserIdFilter(userIdInput);
    setFromFilter(fromInput);
    setToFilter(toInput);
  }

  function handleClearFilters() {
    setActionInput('');
    setEntityTypeInput('');
    setUserIdInput('');
    setFromInput('');
    setToInput('');
    setActionFilter('');
    setEntityTypeFilter('');
    setUserIdFilter('');
    setFromFilter('');
    setToFilter('');
  }

  const actionValues = actionOptions.length > 0
    ? actionOptions
    : Array.from(new Set(logs.map((log) => log.action)));
  const entityTypeValues = entityTypeOptions.length > 0
    ? entityTypeOptions
    : Array.from(new Set(logs.map((log) => log.entity_type)));

  return (
    <div>
      {/* Qué es esta pantalla antes de qué hay en ella: el título, una línea que dice para qué sirve y cuánto
          hay registrado. En el teléfono el total vivía al pie de la tabla, y una pantalla que empieza en una
          tabla sin decir cuántos registros hay se lee como si no hubiera ninguno. */}
      <Card className="mb-4" data-testid="audit-header">
        <CardContent className="pt-6">
          <h3 className="text-lg font-semibold text-gray-800">{t('audit.title')}</h3>
          <p className="mt-1 text-sm text-gray-500">{t('audit.subtitle')}</p>
          <p
            className="mt-2 text-sm font-medium tabular-nums text-gray-700"
            data-testid="audit-total-logs"
          >
            {t('audit.totalLogs', { total })}
          </p>
        </CardContent>
      </Card>

      {/* Filters: one column on a phone and four on a desktop. Each control fills its column and clears 44px,
          which is the floor for a tap target on a phone held in the plant; the buttons sit side by side only
          when there is room for both. */}
      <Card className="mb-4" data-testid="audit-filters">
        <CardContent className="pt-6">
          <h4 className="mb-3 text-sm font-semibold text-gray-800">{t('audit.filters.title')}</h4>
          <div
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
            data-testid="audit-filters-grid"
          >
            <div className="space-y-1">
              <label
                htmlFor="audit-filter-action"
                className="block text-xs font-medium text-gray-600"
              >
                {t('audit.filters.action')}
              </label>
              <select
                id="audit-filter-action"
                value={actionInput}
                onChange={(e) => setActionInput(e.target.value)}
                className="min-h-[44px] w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-base sm:text-sm"
              >
                <option value="">{t('audit.actions.all')}</option>
                {actionValues.map((value) => (
                  <option key={value} value={value}>
                    {t(`audit.actions.${value}`, { defaultValue: value })}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="audit-filter-entity"
                className="block text-xs font-medium text-gray-600"
              >
                {t('audit.filters.entity')}
              </label>
              <select
                id="audit-filter-entity"
                value={entityTypeInput}
                onChange={(e) => setEntityTypeInput(e.target.value)}
                className="min-h-[44px] w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-base sm:text-sm"
              >
                <option value="">{t('audit.entities.all')}</option>
                {entityTypeValues.map((value) => (
                  <option key={value} value={value}>
                    {t(`audit.entities.${value}`, { defaultValue: value })}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="audit-filter-user-id"
                className="block text-xs font-medium text-gray-600"
              >
                {t('audit.filters.userId')}
              </label>
              <input
                id="audit-filter-user-id"
                type="number"
                value={userIdInput}
                onChange={(e) => setUserIdInput(e.target.value)}
                placeholder={t('audit.filters.userIdPlaceholder')}
                className="min-h-[44px] w-full rounded-md border border-gray-300 px-3 py-2 text-base sm:text-sm"
              />
            </div>

            <div className="space-y-1">
              <span className="block text-xs font-medium text-gray-600">{t('audit.filters.from')}</span>
              <DateField
                id="audit-filter-from"
                label={t('audit.filters.from')}
                value={fromInput}
                onChange={setFromInput}
                className="w-full"
              />
            </div>

            <div className="space-y-1">
              <span className="block text-xs font-medium text-gray-600">{t('audit.filters.to')}</span>
              <DateField
                id="audit-filter-to"
                label={t('audit.filters.to')}
                value={toInput}
                onChange={setToInput}
                className="w-full"
              />
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <Button
                size="sm"
                onClick={handleApplyFilters}
                className="min-h-[44px] w-full sm:w-auto"
              >
                {t('audit.filters.filter')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={handleClearFilters}
                className="min-h-[44px] w-full sm:w-auto"
              >
                {t('audit.filters.clear')}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {error && (
        <div
          role="alert"
          className="p-3 mb-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded-md flex flex-wrap items-center justify-between gap-3"
        >
          <span>{error}</span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => fetchLogs(page)}
            className="min-h-[44px]"
          >
            {t('audit.errors.retry')}
          </Button>
        </div>
      )}

      {/* Table */}
      <Card>
        <CardContent className="pt-4">
          {loading ? (
            <div className="flex items-center justify-center py-8">
              <LoadingSpinner />
            </div>
          ) : logs.length === 0 ? (
            <p className="text-center text-gray-400 py-8">{t('audit.table.empty')}</p>
          ) : (
            <>
              <div className="overflow-x-auto w-full">
                <table className="responsive-card-table w-full text-sm min-w-[750px]">
                  <thead>
                    <tr className="border-b text-left text-xs text-gray-500 uppercase">
                      <th className="py-2 pr-2 w-36">{t('audit.table.dateTime')}</th>
                      <th className="py-2 pr-2">{t('audit.table.user')}</th>
                      <th className="py-2 pr-2">{t('audit.table.action')}</th>
                      <th className="py-2 pr-2">{t('audit.table.entity')}</th>
                      <th className="py-2 pr-2">{t('audit.table.entityId')}</th>
                      <th className="py-2">{t('audit.table.details')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logs.map((log) => {
                      const details = parseDetails(log.details);
                      return (
                        <tr key={log.id} className="border-b last:border-0 hover:bg-gray-50">
                          <td className="py-2 pr-2 text-xs font-mono whitespace-nowrap">
                            {formatDate(log.created_at, i18n.language)}
                          </td>
                          <td className="py-2 pr-2">
                            <span className="font-medium">{log.display_name ?? (log.user_id != null ? `#${log.user_id}` : '—')}</span>
                          </td>
                          <td className="py-2 pr-2">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
                              log.action === 'login' ? 'bg-green-100 text-green-800' :
                              log.action === 'logout' ? 'bg-gray-100 text-gray-800' :
                              log.action === 'create' || log.action === 'upload' ? 'bg-blue-100 text-blue-800' :
                              log.action === 'update' ? 'bg-yellow-100 text-yellow-800' :
                              log.action === 'delete' ? 'bg-red-100 text-red-800' :
                              'bg-gray-100 text-gray-800'
                            }`}>
                              {t(`audit.actions.${log.action}`, { defaultValue: log.action })}
                            </span>
                          </td>
                          <td className="py-2 pr-2 text-xs">{t(`audit.entities.${log.entity_type}`, { defaultValue: log.entity_type })}</td>
                          <td className="py-2 pr-2 text-xs font-mono">
                            {log.entity_id ?? '—'}
                          </td>
                          <td className="py-2 text-xs text-gray-500 max-w-xs truncate">
                            {details ? (
                              <span title={JSON.stringify(details)}>
                                {Object.entries(details)
                                  .slice(0, 2)
                                  .map(([k, v]) => `${k}: ${v}`)
                                  .join(', ')}
                              </span>
                            ) : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Pagination: con 0 registros el vacío ya lo dice; «Página 1 de 1 — 0» solo duplica. */}
              {total > 0 && (
              <div className="flex items-center justify-between pt-4 border-t mt-2" data-testid="audit-pagination">
                <span className="text-xs text-gray-500">
                  {total} {total === 1 ? t('audit.pagination.record') : t('audit.pagination.records')} — {t('audit.pagination.pageOf', { page, totalPages })}
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={page <= 1}
                    onClick={() => fetchLogs(page - 1)}
                  >
                    {t('audit.pagination.previous')}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={page >= totalPages}
                    onClick={() => fetchLogs(page + 1)}
                  >
                    {t('audit.pagination.next')}
                  </Button>
                </div>
              </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
