import { useEffect, useState, useCallback, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { api, ApiClientError, markPasswordChangedNotice, type UserHistoryCounts } from '../../api/client';
import { MessageDialog } from '../../components/ui/message-dialog';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { PasswordInput } from '../../components/ui/password-input';
import { Dialog } from '../../components/ui/dialog';
import { LoadingSpinner } from '../../components/ui/loading-spinner';
import { passwordIssue, passwordIssueKey } from '../../lib/password-policy';
import { cleanPhone, filterPhoneInput } from '../../lib/phone';
import { ROLE_ID } from '../../lib/roles';
import { AeroIntegrationPanel } from '../massas/AeroIntegrationPanel';
import { AdminWorkerErpCredentialSection } from './AdminWorkerErpCredentialSection';
import { AdminErpCredentialConfirmDialog } from './AdminErpCredentialConfirmDialog';
import { fetchAeroVaultSettings } from '../../lib/aero-vault';
import {
  aeroSettingsEditable,
  loadAeroSettings,
  saveAeroSettings,
  type AeroSettings,
} from '../../lib/aero-integration';
import { useKeyedIdempotencyIntents, useKeyedSyncGuards, useSyncGuard } from '../../lib/use-submission-guard';
import { AlertTriangle, Search, X } from 'lucide-react';

/**
 * The hint under a new-password field.
 *
 * The server enforces 15 visible graphemes, 72 UTF-8 bytes and the curated weak list; the
 * form used to demand 8 characters with an uppercase letter and a digit, which the server
 * never required and which said nothing about the byte limit. One component keeps both
 * password fields on the real rule, and the message names the specific problem.
 */
function PasswordHint({ password }: { password: string }) {
  const { t } = useTranslation();
  if (!password) return null;
  const issue = passwordIssue(password);
  if (!issue) return null;
  return (
    <p className="flex items-start gap-1.5 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded p-2 mt-1">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{t(passwordIssueKey(issue))}</span>
    </p>
  );
}

// ---- Types ----

type CategoryType = 'check' | 'temperature' | 'check_assai' | 'check_normal';

interface Category {
  id: number;
  name_pt: string;
  name_es: string;
  category_type: CategoryType;
  sort_order: number;
  is_active: number;
}

interface Task {
  id: number;
  category_id: number;
  name_pt: string;
  name_es: string;
  is_active: number;
  created_by_user_id: number | null;
  category_name?: string;
  task_type?: CategoryType;
  temperature_readings: number;
}

/** The per-type history a driver carries, as the driver list and the `DRIVER_HAS_HISTORY` refusal report it. */
interface DriverHistoryCounts {
  loading_schedules: number;
  total: number;
}

interface Driver {
  id: number;
  name: string;
  license_plate: string | null;
  phone: string | null;
  driver_type: 'casa' | 'fletero';
  is_active: number;
  created_by_user_id: number | null;
  /** True when the driver has loading schedules: history, so the server refuses the deletion. */
  has_history?: boolean;
  history_counts?: DriverHistoryCounts;
}

interface Vehicle {
  id: number;
  description: string;
  license_plate: string;
  is_active: number;
}

interface User {
  id: number;
  username: string;
  display_name: string;
  role_id: number;
  role_name?: string;
  is_active: number;
  /** True while the server-issued temporary password is still in force for this account. */
  must_change_password?: boolean;
  /** True when the account carries history (reports, massas launches, salida movements): it cannot be deleted. */
  has_history?: boolean;
  history_counts?: UserHistoryCounts;
  erp_credential_configured?: boolean;
}

/** What creating or resetting an account answers: the user, and the one-time temporary password. */
interface TemporaryPasswordResponse {
  user: { id: number; username: string; must_change_password?: boolean };
  temporary_password: string;
}

type TabKey = 'categories' | 'tasks' | 'drivers' | 'vehicles' | 'timeSlots' | 'workers' | 'integration' | 'profile';

interface Tab {
  key: TabKey;
  labelKey: string;
}

function getTabs(t: (key: string) => string): Tab[] {
  return [
    { key: 'categories', labelKey: 'admin.tabs.categories' },
    { key: 'tasks', labelKey: 'admin.tabs.tasks' },
    { key: 'drivers', labelKey: 'admin.tabs.drivers' },
    { key: 'vehicles', labelKey: 'admin.tabs.vehicles' },
    { key: 'timeSlots', labelKey: 'admin.tabs.timeSlots' },
    { key: 'workers', labelKey: 'admin.tabs.workers' },
    { key: 'integration', labelKey: 'admin.tabs.integration' },
    { key: 'profile', labelKey: 'admin.tabs.profile' },
  ];
}

// ---- Inline form component ----

/** Las seis pestañas que crean algo. El nombre viaja hasta el `data-testid` del diálogo. */
export type AdminFormTab = 'categories' | 'tasks' | 'drivers' | 'vehicles' | 'timeSlots' | 'workers';

/**
 * El marco del alta y de la edición en Administração.
 *
 * Las seis pestañas que crean algo abren su formulario en un diálogo, no debajo del botón: el `Dialog` que ya usa
 * el resto de la aplicación pone el foco, cierra con Escape y devuelve el foco al abridor, y la pantalla de atrás
 * queda intacta mientras el operador escribe. El título dice qué se está haciendo -- `Nuevo` o `Editar` -- y los
 * dos botones son siempre los mismos: `Aceptar` envía el formulario de la pestaña, `Cancelar` lo cierra sin tocar
 * nada.
 */
function AdminFormDialog({
  tab,
  title,
  onClose,
  children,
}: {
  tab: AdminFormTab;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const titleId = `admin-${tab}-modal-title`;
  return (
    <Dialog
      open
      onClose={onClose}
      labelledBy={titleId}
      panelTestId={`admin-${tab}-modal`}
    >
      <div className="max-h-[85vh] w-full max-w-md overflow-y-auto p-6">
        <h2 id={titleId} className="mb-4 text-lg font-bold text-gray-900">
          {title}
        </h2>
        {children}
      </div>
    </Dialog>
  );
}

function InlineForm({
  fields,
  onSubmit,
  onCancel,
  title,
  tab,
  loading,
  acceptLabel,
  cancelLabel,
  savingLabel,
  children,
}: {
  fields: { label: string; name: string; type?: string; value: string; onChange: (v: string) => void; required?: boolean; disabled?: boolean }[];
  onSubmit: (e: FormEvent) => void;
  onCancel: () => void;
  title: string;
  tab: AdminFormTab;
  loading: boolean;
  acceptLabel: string;
  cancelLabel: string;
  savingLabel: string;
  children?: React.ReactNode;
}) {
  return (
    <AdminFormDialog tab={tab} title={title} onClose={onCancel}>
      <form onSubmit={onSubmit} className="space-y-3">
        {fields.map((f) => (
          <div key={f.name} className="space-y-1">
            <label className="block text-xs font-medium text-gray-600">{f.label}</label>
            <Input
              type={f.type ?? 'text'}
              value={f.value}
              onChange={(e) => f.onChange(e.target.value)}
              required={f.required !== false}
              disabled={f.disabled}
            />
          </div>
        ))}
        {children}
        <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onCancel}
            className="min-h-[44px] sm:min-h-0"
            data-testid={`admin-${tab}-cancel`}
          >
            {cancelLabel}
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={loading}
            className="min-h-[44px] sm:min-h-0"
            data-testid={`admin-${tab}-accept`}
          >
            {loading ? savingLabel : acceptLabel}
          </Button>
        </div>
      </form>
    </AdminFormDialog>
  );
}

// ---- Empty state for role guard ----

function AccessDenied({ t }: { t: (key: string) => string }) {
  return (
    <div className="flex items-center justify-center py-16">
      <div className="text-center">
        <p className="text-lg font-medium text-gray-500">{t('admin.accessDenied')}</p>
        <p className="text-sm text-gray-400 mt-1">{t('admin.accessDeniedDesc')}</p>
      </div>
    </div>
  );
}

// ---- Badge component ----

function Badge({ active, activeLabel, inactiveLabel }: { active: number; activeLabel: string; inactiveLabel: string }) {
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
        active ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'
      }`}
    >
      {active ? activeLabel : inactiveLabel}
    </span>
  );
}

/** The history counts a refused user deletion carries, wherever the error exposed them. */
function historyCountsOfError(err: unknown): UserHistoryCounts | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const candidate = err as {
    historyCounts?: UserHistoryCounts;
    body?: { history_counts?: UserHistoryCounts };
    details?: { history_counts?: UserHistoryCounts };
  };
  return candidate.historyCounts ?? candidate.body?.history_counts ?? candidate.details?.history_counts;
}

/**
 * The sentence a `USER_HAS_HISTORY` refusal shows: the real counts, by type, instead of the generic
 * in-use line. Each type is its own pluralised key, so «1 relatório» and «6 lançamentos de massas»
 * both read correctly in either language.
 */
/** El detalle por tipo de la historia («6 lançamentos de massas, 1 relatório, 2 saídas»). */
function historyCountsDetails(
  translate: (key: string, options?: Record<string, unknown>) => string,
  counts: UserHistoryCounts,
): string {
  const parts: string[] = [];
  if (counts.massa_launches > 0) parts.push(translate('admin.workers.historyMassaLaunches', { count: counts.massa_launches }));
  if (counts.reports > 0) parts.push(translate('admin.workers.historyReports', { count: counts.reports }));
  if (counts.salida_movements > 0) parts.push(translate('admin.workers.historySalidaMovements', { count: counts.salida_movements }));
  return parts.join(', ');
}

function userHistoryDeleteMessage(
  translate: (key: string, options?: Record<string, unknown>) => string,
  counts: UserHistoryCounts,
): string {
  const details = historyCountsDetails(translate, counts);
  const detail = details.length > 0
    ? translate('admin.workers.deleteHasHistory', { details })
    : translate('admin.workers.deleteBlockedHistory');
  return `${detail} ${translate('admin.workers.deleteHasHistoryHint')}`;
}

/** The history counts a refused driver deletion carries, wherever the error exposed them. */
function driverHistoryCountsOfError(err: unknown): DriverHistoryCounts | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const candidate = err as {
    body?: { history_counts?: DriverHistoryCounts };
    details?: { history_counts?: DriverHistoryCounts };
  };
  return candidate.body?.history_counts ?? candidate.details?.history_counts;
}

/**
 * The sentence a `DRIVER_HAS_HISTORY` refusal shows: the real counts, by type, instead of the
 * generic in-use line, plus the way out the server points to (deactivate instead).
 */
function driverHistoryDeleteMessage(
  translate: (key: string, options?: Record<string, unknown>) => string,
  counts: DriverHistoryCounts,
): string {
  const detail = counts.loading_schedules > 0
    ? translate('admin.drivers.deleteHasHistory', {
        details: translate('admin.drivers.historySchedules', { count: counts.loading_schedules }),
      })
    : translate('admin.drivers.deleteBlockedHistory');
  return `${detail} ${translate('admin.drivers.deleteHasHistoryHint')}`;}

// ---- Main Component ----

export function AdminDashboard() {
  const { t, i18n } = useTranslation();
  const { user, logout } = useAuth();
  const isSpanish = i18n.language?.startsWith('es');

  const isAdmin = user?.role === 'Administrador';
  const isWorker = user?.role === 'Trabalhador';
  // La integración la ve todo el mundo: el operario configura sus credenciales y el atajo desde su teléfono.
  // Profile is for every signed-in account, administrators included: it is where a person changes
  // their own password, and the workers tab no longer offers a password field for oneself.
  const TABS = getTabs(t).filter((tab) =>
    isWorker ? ['tasks', 'drivers', 'integration', 'profile'].includes(tab.key) : true
  );

  // La pestaña puede llegar pedida por la URL: el atajo de iOS vuelve del ERP a `?tab=integration`, y si la
  // página lo ignorara el operario aterrizaría en Categorías con un veredicto que nadie dibujó.
  const [activeTab, setActiveTab] = useState<TabKey>(() => {
    const requested = new URLSearchParams(window.location.search).get('tab');
    const allowed = TABS.some((tab) => tab.key === requested);
    if (allowed) return requested as TabKey;
    return isWorker ? 'tasks' : 'categories';
  });
  const [aeroSettings, setAeroSettings] = useState<AeroSettings>(loadAeroSettings);
  const aeroSettingsAccess = aeroSettingsEditable(user ? { username: user.username, role: user.role } : null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [reloadCount, setReloadCount] = useState(0);

  /**
   * The vault, read where the panel is shown.
   *
   * The password lives encrypted in the API, so this tab cannot answer «configurado» from local storage: it
   * asks. What it caches afterwards is only the address and the user, which are not secrets and let the next
   * reload draw the panel before the server answers.
   */
  useEffect(() => {
    if (activeTab !== 'integration') return;
    let cancelled = false;
    void (async () => {
      try {
        const vault = await fetchAeroVaultSettings();
        if (cancelled || !vault.configured) return;
        setAeroSettings((current) =>
          saveAeroSettings({
            ...current,
            wsUrl: vault.wsUrl ?? current.wsUrl,
            username: vault.username ?? current.username,
            hasPassword: vault.hasPassword,
          }),
        );
      } catch {
        // El panel tiene su propio estado de error y su reintento: acá no se duplica la frase.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTab]);

  // Data stores
  const [categories, setCategories] = useState<Category[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [timeSlots, setTimeSlots] = useState<string[]>([]);
  const [workers, setWorkers] = useState<User[]>([]);
  // Búsqueda de las listas de Admin (D4): filtra en el cliente lo ya cargado,
  // sin acentos y sin pedir nada nuevo al servidor.
  const [adminSearch, setAdminSearch] = useState('');

  // Form state
  const [showForm, setShowForm] = useState(false);
  const [formLoading, setFormLoading] = useState(false);
  const formGuard = useSyncGuard();
  const actionGuards = useKeyedSyncGuards();
  const createIntents = useKeyedIdempotencyIntents();
  const [editingId, setEditingId] = useState<number | null>(null);
  const isEditingOwnUser = activeTab === 'workers' && editingId !== null && editingId === user?.id;

  // Category form
  const [catNamePt, setCatNamePt] = useState('');
  const [catNameEs, setCatNameEs] = useState('');
  const [catSortOrder, setCatSortOrder] = useState('0');
  const [catType, setCatType] = useState<CategoryType>('check');

  // Task form
  const [taskCatId, setTaskCatId] = useState('');
  const [taskNamePt, setTaskNamePt] = useState('');
  const [taskNameEs, setTaskNameEs] = useState('');
  const [taskTemperatureReadings, setTaskTemperatureReadings] = useState('1');

  // Driver form
  const [driverName, setDriverName] = useState('');
  const [driverPhone, setDriverPhone] = useState('');
  const [driverType, setDriverType] = useState<'casa' | 'fletero'>('fletero');

  // Vehicle form
  const [vehDesc, setVehDesc] = useState('');
  const [vehPlate, setVehPlate] = useState('');

  // Time slot form
  const [slotInput, setSlotInput] = useState('');

  // Worker form
  const [workerUsername, setWorkerUsername] = useState('');
  const [workerDisplayName, setWorkerDisplayName] = useState('');
  const [workerRoleId, setWorkerRoleId] = useState(String(ROLE_ID.worker));
  const [workerIsActive, setWorkerIsActive] = useState('1');

  // Profile form
  const [profileUsername, setProfileUsername] = useState('');
  const [profileDisplayName, setProfileDisplayName] = useState('');
  const [profileOriginalDisplayName, setProfileOriginalDisplayName] = useState('');
  const [profileCurrentPassword, setProfileCurrentPassword] = useState('');
  const [profileNewPassword, setProfileNewPassword] = useState('');

  // Delete confirmation state
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [definitiveTarget, setDefinitiveTarget] = useState<User | null>(null);
  const [deleteEntity, setDeleteEntity] = useState<'categories' | 'tasks' | 'drivers' | 'vehicles' | 'users' | ''>('');
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [deleteLabel, setDeleteLabel] = useState('');

  // The temporary password the server just issued, shown once in its dialog and kept nowhere else.
  const [temporaryDialog, setTemporaryDialog] = useState<{ username: string; password: string } | null>(null);
  // Resetting another account's password asks first: it revokes that person's sessions.
  const [resetConfirm, setResetConfirm] = useState<{ id: number; username: string } | null>(null);
  const [resettingPassword, setResettingPassword] = useState(false);
  // Resetear la credencial ERP de otro pide la contraseña del admin en un diálogo propio:
  // el prompt del navegador la mostraba en claro en el iPhone (auditoría de diseño P1).
  const [erpResetTarget, setErpResetTarget] = useState<{ id: number; username: string } | null>(null);
  const [erpResetBusy, setErpResetBusy] = useState(false);
  const [erpResetError, setErpResetError] = useState('');

  // ---- Data Fetching ----

  const loadTab = useCallback(async (tab: TabKey) => {
    if (!user || (!isAdmin && !isWorker)) return;
    setLoading(true);
    setError('');
    try {
      switch (tab) {
        case 'categories': {
          if (!isAdmin && !isWorker) return;
          const data = await api.get<{ categories: Category[] }>('/admin/categories');
          setCategories(data.categories);
          break;
        }
        case 'tasks': {
          const [taskData, categoryData] = await Promise.all([
            api.get<{ tasks: Task[] }>('/admin/tasks'),
            api.get<{ categories: Category[] }>('/admin/categories'),
          ]);
          setTasks(taskData.tasks);
          setCategories(categoryData.categories);
          break;
        }
        case 'drivers': {
          const data = await api.get<{ drivers: Driver[] }>('/admin/drivers');
          setDrivers(data.drivers);
          break;
        }
        case 'vehicles': {
          if (!isAdmin) return;
          const data = await api.get<{ vehicles: Vehicle[] }>('/admin/vehicles');
          setVehicles(data.vehicles);
          break;
        }
        case 'timeSlots': {
          if (!isAdmin) return;
          const data = await api.get<{ timeSlots: string[] }>('/admin/time-slots');
          setTimeSlots(data.timeSlots);
          break;
        }
        case 'workers': {
          if (!isAdmin) return;
          const data = await api.get<{ users: User[] }>('/admin/users');
          setWorkers(data.users);
          break;
        }
        case 'profile': {
          const data = await api.get<{ user: { username: string; display_name: string } }>('/auth/profile');
          setProfileUsername(data.user.username);
          setProfileDisplayName(data.user.display_name);
          setProfileOriginalDisplayName(data.user.display_name);
          break;
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.loadingError'));
    } finally {
      setLoading(false);
    }
  }, [t, user, isAdmin, isWorker]);

  useEffect(() => {
    if (isWorker && !['tasks', 'drivers', 'integration', 'profile'].includes(activeTab)) {
      setActiveTab('tasks');
      return;
    }
    loadTab(activeTab);
  }, [activeTab, reloadCount, loadTab, isWorker]);

  useEffect(() => {
    if (error) {
      const timer = setTimeout(() => setError(''), 10000);
      return () => clearTimeout(timer);
    }
  }, [error]);

  useEffect(() => {
    if (success) {
      const timer = setTimeout(() => setSuccess(''), 10000);
      return () => clearTimeout(timer);
    }
  }, [success]);

  // Check role
  if (!user || (!isAdmin && !isWorker)) {
    return <AccessDenied t={t} />;
  }

  // ---- Helpers ----

  function resetFormFields() {
    setCatNamePt('');
    setCatNameEs('');
    setCatSortOrder('0');
    setTaskCatId('');
    setTaskNamePt('');
    setTaskNameEs('');
    setTaskTemperatureReadings('1');
    setCatType('check');
    setDriverType('fletero');
    setDriverName('');
    setDriverPhone('');
    setVehDesc('');
    setVehPlate('');
    setSlotInput('');
    setWorkerUsername('');
    setWorkerDisplayName('');
    setWorkerRoleId('2');
    setWorkerIsActive('1');
    setProfileCurrentPassword('');
    setProfileNewPassword('');
  }

  function handleCancel() {
    setShowForm(false);
    setEditingId(null);
    resetFormFields();
  }

  function reloadData() {
    setShowForm(false);
    setEditingId(null);
    resetFormFields();
    setReloadCount((c) => c + 1);
  }

  function startEditCategory(cat: Category) {
    setEditingId(cat.id);
    setCatNamePt(cat.name_pt);
    setCatNameEs(cat.name_es);
    setCatSortOrder(cat.sort_order.toString());
    setCatType(cat.category_type || 'check');
    setShowForm(true);
  }

  function canEditTask(task: Task) {
    return isAdmin || (isWorker && task.created_by_user_id === user.id);
  }

  /**
   * Who may delete this driver, mirroring the server rule: a fletero, any role that operates the
   * panel; a casa driver, only an administrator. History blocks it for everyone, with the reason
   * shown under the row.
   */
  function canDeleteDriver(driver: Driver) {
    if (driver.has_history) return false;
    return isAdmin || driver.driver_type === 'fletero';
  }

  function canEditDriver(driver: Driver) {
    return isAdmin || (isWorker && driver.driver_type === 'fletero' && driver.created_by_user_id === user.id);
  }

  function startEditTask(task: Task) {
    if (!canEditTask(task)) return;
    setEditingId(task.id);
    setTaskCatId(task.category_id.toString());
    setTaskNamePt(task.name_pt);
    setTaskNameEs(task.name_es);
    setTaskTemperatureReadings(String(task.temperature_readings ?? 1));
    setShowForm(true);
  }

  function startEditDriver(driver: Driver) {
    if (!canEditDriver(driver)) return;
    setEditingId(driver.id);
    setDriverName(driver.name);
    setDriverPhone(driver.phone ?? '');
    setDriverType(driver.driver_type || 'fletero');
    setShowForm(true);
  }

  function startEditVehicle(veh: Vehicle) {
    setEditingId(veh.id);
    setVehDesc(veh.description);
    setVehPlate(veh.license_plate);
    setShowForm(true);
  }

  function startEditWorker(w: User) {
    setEditingId(w.id);
    setWorkerUsername(w.username);
    setWorkerDisplayName(w.display_name);
    setWorkerRoleId(w.role_id.toString());
    setWorkerIsActive(w.is_active.toString());
    setShowForm(true);
  }

  function triggerDelete(entity: 'categories' | 'tasks' | 'drivers' | 'vehicles' | 'users', id: number, label: string) {
    setDeleteEntity(entity);
    setDeleteId(id);
    setDeleteLabel(label);
    setDeleteConfirmOpen(true);
  }

  async function confirmDelete() {
    if (!deleteEntity || deleteId === null) return;
    const guard = actionGuards(`admin-delete:${deleteEntity}:${deleteId}`);
    if (!guard.tryAcquire()) return;
    setError('');
    setSuccess('');
    try {
      await api.del(`/admin/${deleteEntity}/${deleteId}`);
      setSuccess(t('admin.deleteSuccess'));
      reloadData();
    } catch (err: any) {
      if (err && err.status === 400 && deleteEntity === 'users' && err.code === 'USER_HAS_HISTORY') {
        // The list may have been stale: the server counted the history at deletion time, and its counts
        // are the truth the operator acts on, not the generic in-use sentence.
        const counts = historyCountsOfError(err);
        setError(counts ? userHistoryDeleteMessage(t, counts) : t('admin.workers.deleteBlockedHistory'));
      } else if (err && err.status === 400 && deleteEntity === 'drivers' && err.code === 'DRIVER_HAS_HISTORY') {
        // The list may have been stale: the server counted the history at deletion time, and its
        // counts are the truth the operator acts on, not the generic in-use sentence.
        const counts = driverHistoryCountsOfError(err);
        setError(counts ? driverHistoryDeleteMessage(t, counts) : t('admin.drivers.deleteBlockedHistory'));
      } else if (err && err.status === 403 && deleteEntity === 'drivers' && err.code === 'DRIVER_CASA_ADMIN_ONLY') {
        setError(t('admin.drivers.deleteBlockedCasa'));      } else if (err && err.status === 400) {
        setError(t('admin.deleteConstraintError'));
      } else {
        setError(t('ui.error'));
      }
    } finally {
      guard.release();
      setDeleteConfirmOpen(false);
      setDeleteEntity('');
      setDeleteId(null);
      setDeleteLabel('');
    }
  }

  async function confirmDefinitiveDelete() {
    if (!definitiveTarget) return;
    const target = definitiveTarget;
    const guard = actionGuards(`admin-delete-definitive:${target.id}`);
    if (!guard.tryAcquire()) return;
    setError('');
    setSuccess('');
    try {
      await api.del(`/admin/users/${target.id}/definitive`);
      setSuccess(t('admin.workers.deleteDefinitiveSuccess'));
      reloadData();
    } catch (err: any) {
      if (err && err.status === 400 && err.code === 'USER_MUST_BE_DEACTIVATED') {
        // La lista puede estar desactualizada: el servidor manda, y su mensaje es el que se muestra.
        setError(err.message || t('admin.workers.deleteDefinitiveMustDeactivate'));
      } else if (err && err.status === 400) {
        setError(t('admin.deleteConstraintError'));
      } else {
        setError(t('ui.error'));
      }
    } finally {
      guard.release();
      setDefinitiveTarget(null);
    }
  }

  async function toggleActive(entity: string, id: number, currentActive: number) {
    const guard = actionGuards(`admin-toggle:${entity}:${id}`);
    if (!guard.tryAcquire()) return;
    try {
      await api.patch(`/admin/${entity}/${id}`, { is_active: currentActive === 1 ? 0 : 1 });
      reloadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.statusError'));
    } finally {
      guard.release();
    }
  }

  // ---- Submit Handlers ----

  async function handleCreateCategory(e: FormEvent) {
    e.preventDefault();
    const namePt = catNamePt.trim();
    const nameEs = catNameEs.trim();
    if (editingId) {
      if (!namePt && !nameEs) {
        setError(t('api.invalidInput'));
        return;
      }
    } else if (isSpanish ? !nameEs : !namePt) {
      setError(t('api.invalidInput'));
      return;
    }
    if (!formGuard.tryAcquire()) return;
    setFormLoading(true);
    setError('');
    setSuccess('');
    try {
      const sortOrder = parseInt(catSortOrder, 10);
      const payload: any = {
        category_type: catType,
        sort_order: isNaN(sortOrder) ? 0 : sortOrder,
      };
      if (editingId) {
        payload.name_pt = namePt;
        payload.name_es = nameEs;
      } else if (isSpanish) {
        payload.name_es = nameEs;
      } else {
        payload.name_pt = namePt;
      }

      if (editingId) {
        await api.patch(`/admin/categories/${editingId}`, payload);
      } else {
        const intent = createIntents('admin-create:categories');
        await api.post('/admin/categories', payload, { headers: intent.headersFor(payload) });
        intent.succeed();
      }
      reloadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : t('admin.saveCategoryError'));
    } finally {
      setFormLoading(false);
      formGuard.release();
    }
  }

  async function handleCreateTask(e: FormEvent) {
    e.preventDefault();
    const catId = parseInt(taskCatId, 10);
    if (!taskCatId || isNaN(catId) || catId <= 0) {
      setError(t('api.invalidInput'));
      return;
    }
    const namePt = taskNamePt.trim();
    const nameEs = taskNameEs.trim();
    if (editingId) {
      if (!namePt && !nameEs) {
        setError(t('api.invalidInput'));
        return;
      }
    } else if (isSpanish ? !nameEs : !namePt) {
      setError(t('api.invalidInput'));
      return;
    }
    if (!formGuard.tryAcquire()) return;
    setFormLoading(true);
    setError('');
    setSuccess('');
    try {
      const payload: any = {
        category_id: catId,
      };
      const category = categories.find((item) => item.id === catId);
      if (category?.category_type === 'temperature') {
        const readings = parseInt(taskTemperatureReadings, 10);
        payload.temperature_readings = isNaN(readings) || readings < 1 ? 1 : readings;
      }
      const isEditing = Boolean(editingId);
      if (editingId) {
        payload.name_pt = namePt;
        payload.name_es = nameEs;
      } else if (isSpanish) {
        payload.name_es = nameEs;
      } else {
        payload.name_pt = namePt;
      }

      if (editingId) {
        await api.patch(`/admin/tasks/${editingId}`, payload);
      } else {
        const intent = createIntents('admin-create:tasks');
        await api.post('/admin/tasks', payload, { headers: intent.headersFor(payload) });
        intent.succeed();
      }
      setSuccess(t(isEditing ? 'admin.taskUpdateSuccess' : 'admin.taskCreateSuccess'));
      reloadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : t('admin.saveTaskError'));
    } finally {
      setFormLoading(false);
      formGuard.release();
    }
  }

  async function handleCreateDriver(e: FormEvent) {
    e.preventDefault();
    const trimmedName = driverName.trim();
    if (!trimmedName) {
      setError(t('api.invalidInput'));
      return;
    }
    if (!formGuard.tryAcquire()) return;
    setFormLoading(true);
    setError('');
    setSuccess('');
    try {
      const isEditing = Boolean(editingId);
      if (editingId) {
        await api.patch(`/admin/drivers/${editingId}`, {
          name: trimmedName,
          // An emptied field on an edit removes the number, which is why it is null here and undefined on
          // a create: the endpoint treats null as "remove it" and an omitted key as "leave it alone".
          phone: !isWorker && driverType === 'casa' ? null : cleanPhone(driverPhone) || null,
          driver_type: isWorker ? 'fletero' : driverType,
        });
      } else {
        const driverBody = {
          name: trimmedName,
          phone: !isWorker && driverType === 'casa' ? null : cleanPhone(driverPhone) || undefined,
          driver_type: isWorker ? 'fletero' : driverType,
        };
        const intent = createIntents('admin-create:drivers');
        await api.post('/admin/drivers', driverBody, { headers: intent.headersFor(driverBody) });
        intent.succeed();
      }
      setSuccess(t(isEditing ? 'admin.driverUpdateSuccess' : 'admin.driverCreateSuccess'));
      reloadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : t('admin.saveDriverError'));
    } finally {
      setFormLoading(false);
      formGuard.release();
    }
  }

  async function handleCreateVehicle(e: FormEvent) {
    e.preventDefault();
    const trimmedDesc = vehDesc.trim();
    const trimmedPlate = vehPlate.trim();
    if (!trimmedPlate) {
      setError(t('api.invalidInput'));
      return;
    }
    if (!formGuard.tryAcquire()) return;
    setFormLoading(true);
    setError('');
    setSuccess('');
    try {
      if (editingId) {
        await api.patch(`/admin/vehicles/${editingId}`, {
          description: trimmedDesc,
          license_plate: trimmedPlate,
        });
      } else {
        const vehicleBody = {
          description: trimmedDesc,
          license_plate: trimmedPlate,
        };
        const intent = createIntents('admin-create:vehicles');
        await api.post('/admin/vehicles', vehicleBody, { headers: intent.headersFor(vehicleBody) });
        intent.succeed();
      }
      reloadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : t('admin.saveVehicleError'));
    } finally {
      setFormLoading(false);
      formGuard.release();
    }
  }

  async function handleCreateWorker(e: FormEvent) {
    e.preventDefault();
    const trimmedUsername = workerUsername.trim();
    const trimmedDisplayName = workerDisplayName.trim();
    if (!editingId && (!trimmedUsername || !trimmedDisplayName)) {
      setError(t('api.invalidInput'));
      return;
    }
    if (editingId && !trimmedDisplayName) {
      setError(t('api.invalidInput'));
      return;
    }
    if (!formGuard.tryAcquire()) return;
    setFormLoading(true);
    setError('');
    setSuccess('');
    try {
      if (editingId) {
        const payload: any = {
          display_name: trimmedDisplayName,
        };

        if (!isEditingOwnUser) {
          payload.username = trimmedUsername;
          const roleId = parseInt(workerRoleId, 10);
          payload.role_id = isNaN(roleId) ? ROLE_ID.worker : roleId;
          const isActive = parseInt(workerIsActive, 10);
          payload.is_active = isNaN(isActive) ? 1 : isActive;
        }
        await api.patch(`/admin/users/${editingId}`, payload);
        reloadData();
      } else {
        const roleId = parseInt(workerRoleId, 10);
        // No password is chosen here: the server issues the temporary and returns it once.
        const userBody = {
          username: trimmedUsername,
          display_name: trimmedDisplayName,
          role_id: isNaN(roleId) ? ROLE_ID.worker : roleId,
        };
        const intent = createIntents('admin-create:users');
        const created = await api.post<TemporaryPasswordResponse>('/admin/users', userBody, {
          headers: intent.headersFor(userBody),
        });
        intent.succeed();
        reloadData();
        if (created?.temporary_password) {
          setTemporaryDialog({
            username: created.user?.username || trimmedUsername,
            password: created.temporary_password,
          });
        } else {
          setError(t('admin.workers.temporaryMissing'));
        }
      }
    } catch (err: any) {
      if (err instanceof ApiClientError) {
        if (
          err.message.includes('UNIQUE') ||
          err.message.includes('userAlreadyExists') ||
          err.message.includes('já está em uso') ||
          err.message.includes('ya está en uso') ||
          err.status === 409
        ) {
          setError(t('admin.workers.userAlreadyExists'));
        } else if (err.status === 400) {
          setError(t('api.invalidInput'));
        } else {
          setError(err.message || t('admin.saveWorkerError'));
        }
      } else {
        setError(t('admin.saveWorkerError'));
      }
    } finally {
      setFormLoading(false);
      formGuard.release();
    }
  }


  /**
   * Resets another account's password after confirmation.
   *
   * The server issues the temporary, flags the account and revokes its sessions; the password comes
   * back once and is shown in its dialog. One's own account is never reset from here -- the endpoint
   * refuses it, and Profile is where a person changes their own password.
   */
  async function confirmResetPassword() {
    if (!resetConfirm) return;
    const guard = actionGuards(`admin-reset:${resetConfirm.id}`);
    if (!guard.tryAcquire()) return;
    setResettingPassword(true);
    setError('');
    setSuccess('');
    try {
      const reset = await api.post<TemporaryPasswordResponse>(
        `/admin/users/${resetConfirm.id}/reset-password`,
      );
      const username = reset?.user?.username || resetConfirm.username;
      setResetConfirm(null);
      reloadData();
      if (reset?.temporary_password) {
        setTemporaryDialog({ username, password: reset.temporary_password });
      } else {
        setError(t('admin.workers.temporaryMissing'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.workers.resetPasswordError'));
    } finally {
      setResettingPassword(false);
      guard.release();
    }
  }

  function openErpReset(worker: User) {
    setErpResetError('');
    setErpResetTarget({ id: worker.id, username: worker.username });
  }

  /**
   * Borra la credencial ERP guardada de un trabajador, reautenticando al admin.
   *
   * La contraseña llega del diálogo propio, enmascarada; un rechazo se lee inline en
   * ese mismo diálogo, que queda abierto para corregirla, y solo el éxito lo cierra.
   */
  async function confirmErpReset(password: string) {
    if (!erpResetTarget || erpResetBusy) return;
    const guard = actionGuards(`admin-erp-reset:${erpResetTarget.id}`);
    if (!guard.tryAcquire()) return;
    setErpResetBusy(true);
    setErpResetError('');
    try {
      await api.del(`/integration/aero/settings/users/${erpResetTarget.id}`, {
        body: JSON.stringify({ current_password: password }),
      });
      const targetId = erpResetTarget.id;
      setWorkers((current) => current.map((w) => w.id === targetId ? { ...w, erp_credential_configured: false } : w));
      setErpResetTarget(null);
      setError('');
      setSuccess(t('admin.workers.erpResetDone'));
    } catch {
      setErpResetError(t('admin.workers.erpResetError'));
    } finally {
      setErpResetBusy(false);
      guard.release();
    }
  }

  async function handleProfileSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    const displayNameChanged = profileDisplayName.trim() !== profileOriginalDisplayName.trim();
    const passwordChanged = Boolean(profileCurrentPassword || profileNewPassword);
    if (passwordChanged) {
      if (!profileCurrentPassword || !profileNewPassword) {
        setError(t('auth.changePasswordError'));
        return;
      }
      if (profileNewPassword === profileCurrentPassword) {
        setError(t('auth.passwordMustDiffer'));
        return;
      }
      const issue = passwordIssue(profileNewPassword);
      if (issue) {
        setError(t(passwordIssueKey(issue)));
        return;
      }
    }
    if (!formGuard.tryAcquire()) return;
    setFormLoading(true);
    try {
      if (displayNameChanged) {
        await api.patch('/auth/profile', {
          display_name: profileDisplayName,
        });
      }

      if (passwordChanged) {
        await api.post('/auth/change-password', {
          currentPassword: profileCurrentPassword,
          newPassword: profileNewPassword,
        });
      }

      if (displayNameChanged && passwordChanged) {
        setSuccess(t('admin.profile.profileAndPasswordSuccess'));
      } else if (passwordChanged) {
        setSuccess(t('admin.profile.passwordSuccess'));
      } else if (displayNameChanged) {
        setSuccess(t('admin.profile.saveSuccess'));
      } else {
        setSuccess(t('admin.profile.saveSuccess'));
      }

      setProfileOriginalDisplayName(profileDisplayName);
      setProfileCurrentPassword('');
      setProfileNewPassword('');
      if (passwordChanged) {
        // The change revoked every session, this one included: sign out and let the login explain.
        markPasswordChangedNotice();
        logout();
        return;
      }
      setReloadCount((c) => c + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.profile.saveError'));
    } finally {
      setFormLoading(false);
      formGuard.release();
    }
  }

  async function handleAddTimeSlot(e: FormEvent) {
    e.preventDefault();
    if (!slotInput.trim()) return;
    const updated = [...timeSlots, slotInput.trim()].sort();
    if (!formGuard.tryAcquire()) return;
    setFormLoading(true);
    try {
      await api.put('/admin/time-slots', { time_slots: updated });
      reloadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.updateTimeSlotsError'));
    } finally {
      setFormLoading(false);
      formGuard.release();
      setSlotInput('');
    }
  }

  async function handleRemoveTimeSlot(slot: string) {
    const updated = timeSlots.filter((s) => s !== slot);
    if (!formGuard.tryAcquire()) return;
    setFormLoading(true);
    try {
      await api.put('/admin/time-slots', { time_slots: updated });
      reloadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.removeTimeSlotError'));
    } finally {
      setFormLoading(false);
      formGuard.release();
    }
  }

  const searchNeedle = adminSearch.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const matchesSearch = (...values: (string | number | null | undefined)[]) =>
    searchNeedle === '' ||
    values.some((value) =>
      String(value ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes(searchNeedle),
    );
  const visibleCategories = categories.filter((cat) => matchesSearch(cat.name_pt, cat.name_es, cat.id));
  const visibleTasks = tasks.filter((task) => matchesSearch(task.name_pt, task.name_es, task.category_name, task.id));
  const visibleDrivers = drivers.filter((d) => matchesSearch(d.name, d.phone, d.license_plate, d.id));
  const visibleVehicles = vehicles.filter((v) => matchesSearch(v.description, v.license_plate, v.id));
  const visibleTimeSlots = timeSlots.filter((slot) => matchesSearch(slot));
  const visibleWorkers = workers.filter((w) => matchesSearch(w.display_name, w.username, w.role_name, w.id));
  const searchEmptyText = (emptyKey: string) =>
    searchNeedle === '' ? t(emptyKey) : t('admin.searchNoResults', { query: adminSearch.trim() });

  // ---- Render ----

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <LoadingSpinner />
      </div>
    );
  }

  return (
    <div>
      <h3 className="text-lg font-semibold text-gray-800 mb-4">{isWorker ? t('admin.limitedTitle') : t('admin.title')}</h3>

      {/* Tabs: en el teléfono la fila se desplaza y el degradado del borde derecho avisa de que
          hay más pestañas fuera de cuadro; el relleno derecho deja ver la última entera al llegar. */}
      <div className="relative mb-4">
        <div className="flex overflow-x-auto flex-nowrap gap-2 border-b pb-2 -mx-4 pl-4 pr-12 sm:mx-0 sm:px-0 scrollbar-none">
        {TABS.map((tab) => (
          <button
            key={tab.key}
            onClick={() => {
              setActiveTab(tab.key);
              // La pestaña ya vive en el estado: dejarla en la URL haría que un refresco la repitiera como si
              // fuera un pedido nuevo.
              if (new URLSearchParams(window.location.search).has('tab')) {
                window.history.replaceState({}, '', window.location.pathname);
              }
              handleCancel();
              setAdminSearch('');
            }}
            data-testid={`admin-tab-${tab.key}`}
            className={`min-h-[44px] px-3 py-1.5 text-sm rounded-md transition-colors shrink-0 ${
              activeTab === tab.key
                ? 'bg-blue-100 text-blue-700 font-medium'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            {t(tab.labelKey)}
          </button>
        ))}
        </div>
        <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-r from-transparent to-gray-50 sm:hidden" />
      </div>

      {error && (
        <div role="alert" aria-live="assertive" className="p-3 mb-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded-md">
          {error}
        </div>
      )}
      {success && (
        <div role="alert" aria-live="assertive" className="p-3 mb-4 text-sm text-green-700 bg-green-50 border border-green-200 rounded-md">
          {success}
        </div>
      )}

      {/* Add button: only the tabs that have something to create. Integração ERP is configuration, and the
          button there promised a form that does not exist. It always opens the dialog: cancelar vive adentro. */}
      {!['profile', 'integration'].includes(activeTab) && (
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 flex-1 sm:max-w-sm">
          <label htmlFor="admin-list-search" className="mb-1 block text-sm font-medium text-gray-700">
            {t('admin.searchLabel')}
          </label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" aria-hidden="true" />
            <Input
              id="admin-list-search"
              type="search"
              value={adminSearch}
              onChange={(event) => setAdminSearch(event.target.value)}
              placeholder={t('admin.searchPlaceholder')}
              className="min-h-[44px] pl-9 pr-11"
              data-testid="admin-list-search"
            />
            {adminSearch !== '' && (
              <button
                type="button"
                onClick={() => setAdminSearch('')}
                aria-label={t('admin.searchClear')}
                title={t('admin.searchClear')}
                data-testid="admin-list-search-clear"
                className="absolute right-0 top-0 inline-flex h-full min-h-[44px] w-11 items-center justify-center rounded-r-lg text-gray-600 hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        <Button
          size="sm"
          onClick={() => {
            handleCancel();
            setShowForm(true);
          }}
          data-testid={`admin-${activeTab}-new`}
        >
          {t('admin.addNew')}
        </Button>
      </div>
      )}

      {/* Category form */}
      {showForm && activeTab === 'categories' && (
        <InlineForm
          tab="categories"
          title={editingId ? t('admin.edit') : t('admin.addNew')}
          acceptLabel={t('admin.accept')}
          cancelLabel={t('admin.cancel')}
          savingLabel={t('admin.saving')}
          fields={[
            ...(editingId
              ? [
                  { label: t('admin.form.namePtBr'), name: 'name_pt', value: catNamePt, onChange: setCatNamePt },
                  { label: t('admin.form.nameEs'), name: 'name_es', value: catNameEs, onChange: setCatNameEs },
                ]
              : [
                  isSpanish
                    ? { label: t('admin.form.nameEs'), name: 'name_es', value: catNameEs, onChange: setCatNameEs }
                    : { label: t('admin.form.namePtBr'), name: 'name_pt', value: catNamePt, onChange: setCatNamePt },
                ]),
            { label: t('admin.form.order'), name: 'sort_order', type: 'number', value: catSortOrder, onChange: setCatSortOrder },
          ]}
          onSubmit={handleCreateCategory}
          onCancel={handleCancel}
          loading={formLoading}
        >
          <div className="space-y-1">
            <label className="block text-xs font-medium text-gray-600">{t('admin.form.type') || 'Tipo'}</label>
            <select
              value={catType}
              onChange={(e) => setCatType(e.target.value as CategoryType)}
              className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm bg-white"
            >
              <option value="check">{t('admin.taskTypes.check') || 'Check'}</option>
              <option value="temperature">{t('admin.taskTypes.temperature') || 'Temperatura'}</option>
              <option value="check_assai">{t('admin.taskTypes.check_assai') || 'Check Assaí'}</option>
              <option value="check_normal">{t('admin.taskTypes.check_normal') || 'Check Normal'}</option>
            </select>
          </div>
        </InlineForm>
      )}

      {/* Task form */}
      {showForm && activeTab === 'tasks' && (
        <InlineForm
          tab="tasks"
          title={editingId ? t('admin.edit') : t('admin.addNew')}
          acceptLabel={t('admin.accept')}
          cancelLabel={t('admin.cancel')}
          savingLabel={t('admin.saving')}
          fields={[
            ...(editingId
              ? [
                  { label: t('admin.form.namePtBr'), name: 'name_pt', value: taskNamePt, onChange: setTaskNamePt },
                  { label: t('admin.form.nameEs'), name: 'name_es', value: taskNameEs, onChange: setTaskNameEs },
                ]
              : [
                  isSpanish
                    ? { label: t('admin.form.nameEs'), name: 'name_es', value: taskNameEs, onChange: setTaskNameEs }
                    : { label: t('admin.form.namePtBr'), name: 'name_pt', value: taskNamePt, onChange: setTaskNamePt },
                ]),
          ]}
          onSubmit={handleCreateTask}
          onCancel={handleCancel}
          loading={formLoading}
        >
          <div className="space-y-1">
            <label className="block text-xs font-medium text-gray-600">{t('admin.form.categoryId')}</label>
            <select
              value={taskCatId}
              onChange={(e) => setTaskCatId(e.target.value)}
              required
              className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm bg-white"
            >
              <option value="">{i18n.language === 'es' ? 'Seleccione una categoría' : 'Selecione uma categoria'}</option>
              {categories.map((c) => {
                const catName = i18n.language === 'es' ? c.name_es : c.name_pt;
                return (
                  <option key={c.id} value={c.id.toString()}>
                    {catName}
                  </option>
                );
              })}
            </select>
          </div>
          {categories.find((category) => category.id === parseInt(taskCatId))?.category_type === 'temperature' && (
            <div className="space-y-1">
              <label className="block text-xs font-medium text-gray-600">{t('admin.form.temperatureReadings')}</label>
              <select
                value={taskTemperatureReadings}
                onChange={(e) => setTaskTemperatureReadings(e.target.value)}
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm bg-white"
                data-testid="temperature-readings-select"
              >
                <option value="1">1</option>
                <option value="2">2</option>
                <option value="3">3</option>
              </select>
            </div>
          )}
        </InlineForm>
      )}

      {/* Driver form */}
      {showForm && activeTab === 'drivers' && (
        <InlineForm
          tab="drivers"
          title={editingId ? t('admin.edit') : t('admin.addNew')}
          acceptLabel={t('admin.accept')}
          cancelLabel={t('admin.cancel')}
          savingLabel={t('admin.saving')}
          fields={[
            { label: t('admin.form.name'), name: 'name', value: driverName, onChange: setDriverName },
            {
              label: t('admin.form.phone'),
              name: 'phone',
              value: driverType === 'casa' ? '' : driverPhone,
              disabled: driverType === 'casa',
              onChange: (value: string) => setDriverPhone(filterPhoneInput(value)),
              // The number is optional, and this form makes every field required unless told otherwise:
              // without this, the browser would refuse to save a driver whose number nobody has yet.
              required: false,
            },
          ]}
          onSubmit={handleCreateDriver}
          onCancel={handleCancel}
          loading={formLoading}
        >
          <div className="space-y-1">
            <label className="block text-xs font-medium text-gray-600">{t('admin.form.type') || 'Tipo'}</label>
            <select
              value={driverType}
              onChange={(e) => setDriverType(e.target.value as 'casa' | 'fletero')}
              className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm bg-white"
            >
              <option value="fletero">{t('admin.driverTypes.fletero') || 'Terceirizado (Fletero)'}</option>
              {isAdmin && <option value="casa">{t('admin.driverTypes.casa') || 'Próprio (Casa)'}</option>}
            </select>
          </div>
        </InlineForm>
      )}

      {/* Vehicle form */}
      {showForm && activeTab === 'vehicles' && (
        <InlineForm
          tab="vehicles"
          title={editingId ? t('admin.edit') : t('admin.addNew')}
          acceptLabel={t('admin.accept')}
          cancelLabel={t('admin.cancel')}
          savingLabel={t('admin.saving')}
          fields={[
            { label: t('admin.form.description'), name: 'description', value: vehDesc, onChange: setVehDesc },
            { label: t('admin.form.plate'), name: 'license_plate', value: vehPlate, onChange: setVehPlate },
          ]}
          onSubmit={handleCreateVehicle}
          onCancel={handleCancel}
          loading={formLoading}
        />
      )}

      {/* Time Slot form */}
      {showForm && activeTab === 'timeSlots' && (
        <AdminFormDialog tab="timeSlots" title={t('admin.addNew')} onClose={handleCancel}>
          <form onSubmit={handleAddTimeSlot} className="space-y-3">
            <div className="space-y-1">
              <label className="block text-xs font-medium text-gray-600">{t('admin.form.newTimeSlot')}</label>
              <Input
                type="text"
                placeholder="HH:MM"
                value={slotInput}
                onChange={(e) => setSlotInput(e.target.value)}
                required
              />
            </div>
            <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleCancel}
                className="min-h-[44px] sm:min-h-0"
                data-testid="admin-timeSlots-cancel"
              >
                {t('admin.cancel')}
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={formLoading}
                className="min-h-[44px] sm:min-h-0"
                data-testid="admin-timeSlots-accept"
              >
                {formLoading ? t('admin.saving') : t('admin.accept')}
              </Button>
            </div>
          </form>
        </AdminFormDialog>
      )}

      {/* Worker form */}
      {showForm && activeTab === 'workers' && (
        <AdminFormDialog
          tab="workers"
          title={editingId ? t('admin.edit') : t('admin.addNew')}
          onClose={handleCancel}
        >
        <form onSubmit={handleCreateWorker} className="space-y-3">
          <div className="space-y-1">
            <label className="block text-xs font-medium text-gray-600">{t('admin.workers.form.username')}</label>
            <Input
              type="text"
              value={workerUsername}
              onChange={(e) => setWorkerUsername(e.target.value)}
              required
              disabled={isEditingOwnUser}
            />
          </div>
          <div className="space-y-1">
            <label className="block text-xs font-medium text-gray-600">{t('admin.workers.form.displayName')}</label>
            <Input
              type="text"
              value={workerDisplayName}
              onChange={(e) => setWorkerDisplayName(e.target.value)}
              required
            />
          </div>
          {!editingId && (
            <p className="rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">
              {t('admin.workers.temporaryOnCreate')}
            </p>
          )}
          {editingId && isEditingOwnUser && (
            <p className="rounded-md border border-gray-200 bg-gray-50 p-2 text-xs text-gray-600">
              {t('admin.workers.ownPasswordInProfile')}
            </p>
          )}
          {editingId && !isEditingOwnUser && (
            <div className="space-y-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-[44px] w-full sm:min-h-0"
                data-testid="admin-workers-reset-password"
                onClick={() => setResetConfirm({ id: editingId, username: workerUsername })}
              >
                {t('admin.workers.resetPassword')}
              </Button>
              <p className="text-xs text-gray-500">{t('admin.workers.resetPasswordHint')}</p>
            </div>
          )}
          {editingId && !isEditingOwnUser && isAdmin && (
            <AdminWorkerErpCredentialSection
              userId={editingId}
              initialConfigured={workers.find((w) => w.id === editingId)?.erp_credential_configured ?? false}
              onConfiguredChange={(configured) =>
                setWorkers((current) =>
                  current.map((w) => (w.id === editingId ? { ...w, erp_credential_configured: configured } : w)),
                )
              }
            />
          )}
          {!isEditingOwnUser && (
            <div className="space-y-1">
              <label className="block text-xs font-medium text-gray-600">{t('admin.workers.form.role')}</label>
              <select
                value={workerRoleId}
                onChange={(e) => setWorkerRoleId(e.target.value)}
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm bg-white"
              >
                <option value={String(ROLE_ID.worker)}>{t('admin.workers.form.roleWorker')}</option>
                <option value={String(ROLE_ID.admin)}>{t('admin.workers.form.roleAdmin')}</option>
              </select>
            </div>
          )}
          {editingId && !isEditingOwnUser && (
            <div className="space-y-1">
              <label className="block text-xs font-medium text-gray-600">{t('admin.table.status')}</label>
              <select
                value={workerIsActive}
                onChange={(e) => setWorkerIsActive(e.target.value)}
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm bg-white"
              >
                <option value="1">{t('admin.statusActive')}</option>
                <option value="0">{t('admin.statusInactive')}</option>
              </select>
            </div>
          )}
          <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCancel}
              className="min-h-[44px] sm:min-h-0"
              data-testid="admin-workers-cancel"
            >
              {t('admin.cancel')}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={formLoading}
              className="min-h-[44px] sm:min-h-0"
              data-testid="admin-workers-accept"
            >
              {formLoading ? t('admin.saving') : t('admin.accept')}
            </Button>
          </div>
        </form>
        </AdminFormDialog>
      )}



      {/* Profile form */}
      {activeTab === 'profile' && (
        <form onSubmit={handleProfileSubmit} className="space-y-3 p-4 bg-gray-50 rounded-lg border mb-4">
          <div className="space-y-1">
            <label className="block text-xs font-medium text-gray-600">{t('auth.username')}</label>
            <Input value={profileUsername} disabled readOnly />
          </div>
          <div className="space-y-1">
            <label className="block text-xs font-medium text-gray-600">{t('admin.workers.form.displayName')}</label>
            <Input value={profileDisplayName} onChange={(e) => setProfileDisplayName(e.target.value)} required />
          </div>
          <div className="space-y-1">
            <label className="block text-xs font-medium text-gray-600">{t('auth.currentPassword')}</label>
            <PasswordInput value={profileCurrentPassword} onChange={(e) => setProfileCurrentPassword(e.target.value)} />
          </div>
          <div className="space-y-1">
            <label className="block text-xs font-medium text-gray-600">{t('auth.newPassword')}</label>
            <PasswordInput value={profileNewPassword} onChange={(e) => setProfileNewPassword(e.target.value)} />
            <PasswordHint password={profileNewPassword} />
          </div>
          <Button type="submit" size="sm" disabled={formLoading}>{formLoading ? t('admin.saving') : t('ui.save')}</Button>
        </form>
      )}

      {/* Integração ERP / Aero32: configuración, credenciales y atajo, fuera de la pantalla de producción. */}
      {activeTab === 'integration' && (
        <div data-testid="admin-integration-tab" className="space-y-3">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">{t('admin.integration.title')}</h2>
            <p className="text-xs text-gray-500">{t('admin.integration.subtitle')}</p>
          </div>
          <AeroIntegrationPanel
            settings={aeroSettings}
            onSettingsSaved={setAeroSettings}
            canEditUrl={aeroSettingsAccess.wsUrl}
            canEditCredentials={aeroSettingsAccess.credentials}
          />
        </div>
      )}

      {/* Data tables */}
      <Card className={`admin-list-shell${activeTab === 'integration' ? ' hidden' : ''}`}>
        <CardContent className="admin-list-content pt-4">
          {/* Categories */}
          {activeTab === 'categories' && (
            <div className="overflow-x-auto w-full">
              <table className="responsive-card-table admin-entity-table w-full text-sm min-w-[650px]">
                <thead>
                  <tr className="border-b text-left text-xs text-gray-500 uppercase">
                    <th className="py-2 pr-2">{t('admin.table.namePtBr')}</th>
                    <th className="py-2 pr-2">{t('admin.table.nameEs')}</th>
                    <th className="py-2 pr-2">{t('admin.table.type') || t('admin.form.type')}</th>
                    <th className="py-2 pr-2">{t('admin.table.order')}</th>
                    <th className="py-2 pr-2">{t('admin.table.status')}</th>
                    <th className="py-2">{t('admin.table.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleCategories.map((cat) => (
                    <tr key={cat.id} className="border-b last:border-0 hover:bg-gray-50">
                      <td className={`py-2 pr-2 ${isSpanish ? 'admin-card-secondary' : 'admin-card-title'}`} data-label={t('admin.table.namePtBr')}>{cat.name_pt}</td>
                      <td className={`py-2 pr-2 ${isSpanish ? 'admin-card-title' : 'admin-card-secondary'}`} data-label={t('admin.table.nameEs')}>{cat.name_es}</td>
                      <td className="admin-card-meta py-2 pr-2 text-xs" data-label={t('admin.table.type')}>
                        {cat.category_type === 'temperature'
                          ? (t('admin.taskTypes.temperature') || 'Temperatura')
                          : cat.category_type === 'check_assai'
                          ? (t('admin.taskTypes.check_assai') || 'Check Assaí')
                          : cat.category_type === 'check_normal'
                          ? (t('admin.taskTypes.check_normal') || 'Check Normal')
                          : (t('admin.taskTypes.check') || 'Check')}
                      </td>
                      <td className="admin-card-meta admin-card-meta-last py-2 pr-2" data-label={t('admin.table.order')}>{cat.sort_order}</td>
                      <td className="admin-card-status py-2 pr-2">
                        <Badge active={cat.is_active} activeLabel={t('admin.statusActive')} inactiveLabel={t('admin.statusInactive')} />
                      </td>
                      <td className="py-2">
                        <div className="admin-card-actions flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => startEditCategory(cat)}
                          >
                            {t('admin.edit')}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => toggleActive('categories', cat.id, cat.is_active)}
                          >
                            {cat.is_active ? t('admin.deactivate') : t('admin.activate')}
                          </Button>
                          <Button
                            size="sm"
                            variant="destructive"
                            className="admin-card-action-destructive"
                            onClick={() => triggerDelete('categories', cat.id, isSpanish && cat.name_es ? cat.name_es : cat.name_pt)}
                          >
                            {t('ui.delete')}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {visibleCategories.length === 0 && (
                    <tr><td colSpan={6} className="py-4 text-center text-gray-400">{searchEmptyText('admin.empty.categories')}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* Tasks */}
          {activeTab === 'tasks' && (
            <div className="overflow-x-auto w-full">
              <table className="responsive-card-table admin-entity-table w-full text-sm min-w-[600px]">
                <thead>
                  <tr className="border-b text-left text-xs text-gray-500 uppercase">
                    <th className="py-2 pr-2">{t('admin.table.category')}</th>
                    <th className="py-2 pr-2">
                      {isSpanish ? t('admin.table.nameEs') : t('admin.table.namePtBr')}
                    </th>
                    <th className="py-2 pr-2">{t('admin.table.type')}</th>
                    <th className="py-2 pr-2">{t('admin.table.temperatureReadings')}</th>
                    <th className="py-2 pr-2">{t('admin.table.status')}</th>
                    <th className="py-2">{t('admin.table.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleTasks.map((task) => {
                    const taskName = isSpanish && task.name_es ? task.name_es : task.name_pt;
                    const cat = categories.find((c) => c.id === task.category_id);
                    const categoryName = cat
                      ? (isSpanish && cat.name_es ? cat.name_es : cat.name_pt)
                      : (task.category_name ?? `#${task.category_id}`);

                    return (
                      <tr key={task.id} className="border-b last:border-0 hover:bg-gray-50">
                        <td className="admin-card-secondary py-2 pr-2 text-xs text-gray-500" data-label={t('admin.table.category')}>{categoryName}</td>
                        <td className="admin-card-title py-2 pr-2">{taskName}</td>
                        <td className={`py-2 pr-2 text-xs ${task.task_type === 'temperature' ? 'admin-card-meta' : 'admin-card-meta admin-card-meta-last'}`} data-label={t('admin.table.type')}>
                          {task.task_type === 'temperature'
                            ? (t('admin.taskTypes.temperature') || 'Temperatura')
                            : task.task_type === 'check_assai'
                            ? (t('admin.taskTypes.check_assai') || 'Check Assaí')
                            : task.task_type === 'check_normal'
                            ? (t('admin.taskTypes.check_normal') || 'Check Normal')
                            : (t('admin.taskTypes.check') || 'Check')}
                        </td>
                        <td className={`py-2 pr-2 text-xs ${task.task_type === 'temperature' ? 'admin-card-meta admin-card-meta-last' : 'admin-card-mobile-hidden'}`} data-label={t('admin.table.temperatureReadings')}>{task.task_type === 'temperature' ? task.temperature_readings : '—'}</td>
                        <td className="admin-card-status py-2 pr-2">
                          <Badge active={task.is_active} activeLabel={t('admin.statusActive')} inactiveLabel={t('admin.statusInactive')} />
                        </td>
                        <td className="py-2">
                          <div className="admin-card-actions flex items-center gap-2">
                            {canEditTask(task) ? (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => startEditTask(task)}
                              >
                                {t('admin.edit')}
                              </Button>
                            ) : (
                              <span className="text-xs text-gray-400">{t('admin.readOnly')}</span>
                            )}
                            {isAdmin && (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => toggleActive('tasks', task.id, task.is_active)}
                                >
                                  {task.is_active ? t('admin.deactivate') : t('admin.activate')}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  className="admin-card-action-destructive"
                                  onClick={() => triggerDelete('tasks', task.id, taskName)}
                                >
                                  {t('ui.delete')}
                                </Button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {visibleTasks.length === 0 && (
                    <tr><td colSpan={6} className="py-4 text-center text-gray-400">{searchEmptyText('admin.empty.tasks')}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* Drivers */}
          {activeTab === 'drivers' && (
            <div className="overflow-x-auto w-full">
              <table className="responsive-card-table admin-entity-table w-full text-sm min-w-[550px]">
                <thead>
                  <tr className="border-b text-left text-xs text-gray-500 uppercase">
                    <th className="py-2 pr-2">{t('admin.table.id')}</th>
                    <th className="py-2 pr-2">{t('admin.table.name')}</th>
                    <th className="py-2 pr-2">{t('admin.table.phone')}</th>
                    <th className="py-2 pr-2">{t('admin.table.type') || t('admin.form.type')}</th>
                    <th className="py-2 pr-2">{t('admin.table.status')}</th>
                    <th className="py-2">{t('admin.table.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleDrivers.map((d) => (
                    <tr key={d.id} className="border-b last:border-0 hover:bg-gray-50">
                      <td className={`py-2 pr-2 ${d.phone ? 'admin-card-meta' : 'admin-card-meta admin-card-meta-last'}`} data-label={t('admin.table.id')}>{d.id}</td>
                      <td className="admin-card-title py-2 pr-2">{d.name}</td>
                      {/* Blank when nobody has the number yet, which is what the column is for: the
                          difference between a driver the operator can reach and one they cannot. */}
                      <td className={`py-2 pr-2 ${d.phone ? 'admin-card-meta' : 'admin-card-mobile-hidden'}`} data-label={t('admin.table.phone')}>{d.phone || ''}</td>
                      <td className="admin-card-meta admin-card-meta-last py-2 pr-2 text-xs" data-label={t('admin.table.type')}>
                        {d.driver_type === 'casa'
                          ? (t('admin.driverTypes.casa') || 'Casa')
                          : (t('admin.driverTypes.fletero') || 'Fletero')}
                      </td>
                      <td className="admin-card-status py-2 pr-2">
                        <Badge active={d.is_active} activeLabel={t('admin.statusActive')} inactiveLabel={t('admin.statusInactive')} />
                      </td>
                      <td className="py-2">
                        <div className="admin-card-actions flex items-center gap-2">
                          {canEditDriver(d) ? (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => startEditDriver(d)}
                            >
                              {t('admin.edit')}
                            </Button>
                          ) : (
                            <span className="text-xs text-gray-400">{t('admin.readOnly')}</span>
                          )}
                          {isAdmin && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => toggleActive('drivers', d.id, d.is_active)}
                            >
                              {d.is_active ? t('admin.deactivate') : t('admin.activate')}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="destructive"
                            className="admin-card-action-destructive"
                            data-testid={`admin-driver-delete-${d.id}`}
                            disabled={!canDeleteDriver(d)}
                            onClick={() => triggerDelete('drivers', d.id, d.name)}
                          >
                            {t('ui.delete')}
                          </Button>
                        </div>
                        {d.has_history ? (
                          <p
                            className="mt-1 text-xs font-medium text-gray-700"
                            data-testid={`admin-driver-delete-disabled-reason-${d.id}`}
                          >
                            {t('admin.drivers.deleteBlockedHistory')}
                          </p>
                        ) : d.driver_type === 'casa' && !isAdmin ? (
                          <p
                            className="mt-1 text-xs font-medium text-gray-700"
                            data-testid={`admin-driver-delete-disabled-reason-${d.id}`}
                          >
                            {t('admin.drivers.deleteBlockedCasa')}
                          </p>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                  {visibleDrivers.length === 0 && (
                    <tr><td colSpan={6} className="py-4 text-center text-gray-400">{searchEmptyText('admin.empty.drivers')}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* Vehicles */}
          {activeTab === 'vehicles' && (
            <div className="overflow-x-auto w-full">
              <table className="responsive-card-table admin-entity-table w-full text-sm min-w-[550px]">
                <thead>
                  <tr className="border-b text-left text-xs text-gray-500 uppercase">
                    <th className="py-2 pr-2">{t('admin.table.id')}</th>
                    <th className="py-2 pr-2">{t('admin.table.description')}</th>
                    <th className="py-2 pr-2">{t('admin.table.plate')}</th>
                    <th className="py-2 pr-2">{t('admin.table.status')}</th>
                    <th className="py-2">{t('admin.table.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleVehicles.map((v) => (
                    <tr key={v.id} className="border-b last:border-0 hover:bg-gray-50">
                      <td className="admin-card-meta py-2 pr-2" data-label={t('admin.table.id')}>{v.id}</td>
                      <td className="admin-card-title py-2 pr-2">{v.description}</td>
                      <td className="admin-card-meta admin-card-meta-last py-2 pr-2" data-label={t('admin.table.plate')}>{v.license_plate}</td>
                      <td className="admin-card-status py-2 pr-2">
                        <Badge active={v.is_active} activeLabel={t('admin.statusActive')} inactiveLabel={t('admin.statusInactive')} />
                      </td>
                      <td className="py-2">
                        <div className="admin-card-actions flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => startEditVehicle(v)}
                          >
                            {t('admin.edit')}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => toggleActive('vehicles', v.id, v.is_active)}
                          >
                            {v.is_active ? t('admin.deactivate') : t('admin.activate')}
                          </Button>
                          <Button
                            size="sm"
                            variant="destructive"
                            className="admin-card-action-destructive"
                            onClick={() => triggerDelete('vehicles', v.id, v.description)}
                          >
                            {t('ui.delete')}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {visibleVehicles.length === 0 && (
                    <tr><td colSpan={5} className="py-4 text-center text-gray-400">{searchEmptyText('admin.empty.vehicles')}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* Time Slots */}
          {activeTab === 'timeSlots' && (
            <div>
              {visibleTimeSlots.length === 0 ? (
                <p className="text-center text-gray-400 py-4">{searchEmptyText('admin.empty.timeSlots')}</p>
              ) : (
                <ul className="space-y-1">
                  {visibleTimeSlots.map((slot) => (
                    <li key={slot} className="flex items-center justify-between py-2 px-3 bg-gray-50 rounded">
                      <span className="text-sm font-mono">{slot}</span>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-red-600 hover:text-red-800"
                        onClick={() => handleRemoveTimeSlot(slot)}
                      >
                        {t('admin.remove')}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {/* Workers */}
          {activeTab === 'workers' && (
            <div className="overflow-x-auto w-full">
              <table className="responsive-card-table admin-entity-table w-full text-sm min-w-[600px]">
                <thead>
                  <tr className="border-b text-left text-xs text-gray-500 uppercase">
                    <th className="py-2 pr-2">{t('admin.workers.table.username')}</th>
                    <th className="py-2 pr-2">{t('admin.workers.table.displayName')}</th>
                    <th className="py-2 pr-2">{t('admin.workers.table.role')}</th>
                    <th className="py-2 pr-2">{t('admin.workers.table.status')}</th>
                    <th className="py-2">{t('admin.workers.table.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleWorkers.map((w) => (
                    <tr key={w.id} className="border-b last:border-0 hover:bg-gray-50">
                      <td className="admin-card-secondary py-2 pr-2" data-label={t('admin.workers.table.username')}>{w.username}</td>
                      <td className="admin-card-title py-2 pr-2">{w.display_name}</td>
                      <td className="admin-card-meta admin-card-meta-last py-2 pr-2" data-label={t('admin.workers.table.role')}>
                        {w.role_id === ROLE_ID.admin ? t('admin.workers.form.roleAdmin') : t('admin.workers.form.roleWorker')}
                      </td>
                      <td className="admin-card-status py-2 pr-2">
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge active={w.is_active} activeLabel={t('admin.statusActive')} inactiveLabel={t('admin.statusInactive')} />
                          <span
                            data-testid={`admin-worker-erp-${w.id}`}
                            className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${w.erp_credential_configured ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-600'}`}
                          >
                            {w.erp_credential_configured ? t('admin.workers.erpConfigured') : t('admin.workers.erpNotConfigured')}
                          </span>
                          {w.must_change_password && (
                            <span
                              data-testid={`admin-worker-must-change-${w.id}`}
                              className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800"
                            >
                              {t('admin.workers.mustChangePassword')}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2">
                        {/* En el teléfono estas acciones van en rejilla (index.css): en una fila
                            flex las etiquetas se pisaban. En escritorio sigue siendo la fila. */}
                        <div className="admin-card-actions flex items-center gap-2">
                          {(() => {
                            const isCurrentUser = w.id === user.id;
                            return (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => startEditWorker(w)}
                                >
                                  {t('admin.edit')}
                                </Button>
                                {!isCurrentUser && (
                                  <>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => toggleActive('users', w.id, w.is_active)}
                                    >
                                      {w.is_active ? t('admin.deactivate') : t('admin.activate')}
                                    </Button>
                                    {w.erp_credential_configured && (
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        className="admin-card-action-wide"
                                        data-testid={`admin-worker-erp-reset-${w.id}`}
                                        onClick={() => openErpReset(w)}
                                      >
                                        {t('admin.workers.erpReset')}
                                      </Button>
                                    )}
                                    {w.has_history && !w.is_active ? (
                                      <Button
                                        size="sm"
                                        variant="destructive"
                                        className="admin-card-action-destructive"
                                        data-testid={`admin-worker-delete-definitive-${w.id}`}
                                        onClick={() => setDefinitiveTarget(w)}
                                      >
                                        {t('admin.workers.deleteDefinitive')}
                                      </Button>
                                    ) : (
                                      <Button
                                        size="sm"
                                        variant="destructive"
                                        className="admin-card-action-destructive"
                                        data-testid={`admin-worker-delete-${w.id}`}
                                        disabled={Boolean(w.has_history)}
                                        onClick={() => triggerDelete('users', w.id, w.username)}
                                      >
                                        {t('ui.delete')}
                                      </Button>
                                    )}
                                  </>
                                )}
                              </>
                            );
                          })()}
                        </div>
                        {/* Ojo: `is_active` es un número (0/1). Encadenarlo tal cual con `&&`
                            hacía que React pintara el propio 0 como texto bajo el botón
                            definitivo del inactivo con historia (el «0» suelto del 30/12/2026);
                            por eso el operando va convertido a booleano. */}
                        {w.has_history && Boolean(w.is_active) && w.id !== user.id && (
                          <p
                            className="mt-1 text-xs font-medium text-gray-700"
                            data-testid={`admin-worker-delete-disabled-reason-${w.id}`}
                          >
                            {t('admin.workers.deleteBlockedActiveHistory')}
                          </p>
                        )}
                      </td>
                    </tr>
                  ))}
                  {visibleWorkers.length === 0 && (
                    <tr><td colSpan={5} className="py-4 text-center text-gray-400">{searchEmptyText('admin.workers.empty')}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* The one-time temporary password, from a create or a reset. Closing it forgets it here. */}
      <MessageDialog
        open={temporaryDialog !== null}
        tone="success"
        title={t('admin.workers.temporaryTitle')}
        message={temporaryDialog ? t('admin.workers.temporaryBody', {
          username: temporaryDialog.username,
          password: temporaryDialog.password,
        }) : ''}
        onClose={() => setTemporaryDialog(null)}
        testId="admin-temporary-password"
      />

      {/* Reset confirmation: it revokes the other person's sessions, so it is never one stray click. */}
      {resetConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-white rounded-lg p-6 max-w-sm w-full shadow-xl border" data-testid="admin-reset-password-confirm">
            <h3 className="text-lg font-semibold text-gray-900 mb-2">
              {t('admin.workers.resetPasswordTitle', { username: resetConfirm.username })}
            </h3>
            <p className="text-sm text-gray-600 mb-4">
              {t('admin.workers.resetPasswordConfirm')}
            </p>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={resettingPassword}
                onClick={() => setResetConfirm(null)}
              >
                {t('ui.cancel')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={resettingPassword}
                data-testid="admin-reset-password-accept"
                onClick={() => void confirmResetPassword()}
              >
                {resettingPassword ? t('admin.saving') : t('admin.workers.resetPassword')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Reset de credencial ERP: diálogo propio con la contraseña enmascarada y error inline. */}
      {erpResetTarget && (
        <AdminErpCredentialConfirmDialog
          title={t('admin.workers.erpResetTitle', { username: erpResetTarget.username })}
          description={t('admin.workers.erpResetConfirm')}
          confirmLabel={t('admin.workers.erpReset')}
          busyLabel={t('admin.saving')}
          busy={erpResetBusy}
          error={erpResetError}
          passwordLabel={t('admin.workers.erpResetPasswordLabel')}
          passwordRequired={t('admin.workers.erpCredential.currentRequired')}
          testId="admin-erp-reset-dialog"
          onCancel={() => {
            if (erpResetBusy) return;
            setErpResetTarget(null);
            setErpResetError('');
          }}
          onConfirm={(password) => void confirmErpReset(password)}
        />
      )}

      {/* Delete confirmation modal */}
      {deleteConfirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-white rounded-lg p-6 max-w-sm w-full shadow-xl border">
            <h3 className="text-lg font-semibold text-gray-900 mb-2">
              {t('ui.delete')}
            </h3>
            <p className="text-sm text-gray-600 mb-4">
              {t('ui.deleteConfirm')}
              {deleteLabel && <span className="block mt-2 font-medium text-gray-800">"{deleteLabel}"</span>}
            </p>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setDeleteConfirmOpen(false)}
              >
                {t('ui.cancel')}
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={confirmDelete}
              >
                {t('ui.deletePermanently') || t('ui.delete')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Definitive delete confirmation: its own dialog, with the history the name snapshot will keep. */}
      {definitiveTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div
            className="bg-white rounded-lg p-6 max-w-sm w-full shadow-xl border"
            data-testid="admin-worker-delete-definitive-dialog"
          >
            <h3 className="text-lg font-semibold text-gray-900 mb-2">
              {t('admin.workers.deleteDefinitiveTitle')}
            </h3>
            <p className="text-sm text-gray-600 mb-4">
              {t('admin.workers.deleteDefinitiveBody', {
                details: historyCountsDetails(
                  t,
                  definitiveTarget.history_counts ?? { reports: 0, massa_launches: 0, salida_movements: 0, total: 0 },
                ),
              })}
              <span className="block mt-2 font-medium text-gray-800">"{definitiveTarget.display_name}"</span>
            </p>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setDefinitiveTarget(null)}
              >
                {t('ui.cancel')}
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={confirmDefinitiveDelete}
              >
                {t('admin.workers.deleteDefinitive')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
