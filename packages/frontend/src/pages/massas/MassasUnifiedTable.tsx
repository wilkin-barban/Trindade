import { useMemo } from 'react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Edit2, Trash2, Check, X, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { MassaIndividualLaunch } from '../../lib/massas';
import { useTranslation } from 'react-i18next';
import { CloudUpload, Loader2, Search, UserPlus } from 'lucide-react';
import { MassasBalanceBar } from './MassasBalanceBar';
import { erpLockMessageKey, massasLockIsAbsolute, type ErpLockState } from '../../lib/erp-lock';
import { Lock } from 'lucide-react';
import {
  canCreateOperatorRow,
  canManagePendingRow,
  canSendPendingRow,
  seatNeedsReactivation,
  seatOwnerStatus,
  canImportRow,
  massasBalance,
  type AeroImportRequest,
  type MassasRowState,
  type MassasUnifiedRow,
} from '../../lib/massas-unified';

interface MassasUnifiedTableProps {
  rows: MassasUnifiedRow[];
  launches?: MassaIndividualLaunch[];
  readOnly?: boolean;
  editingLaunchId?: number | null;
  editingBoxes?: string;
  editingBusy?: boolean;
  onStartEdit?: (launch: MassaIndividualLaunch) => void;
  onCancelEdit?: () => void;
  onSaveEdit?: (id: number) => void;
  onEditBoxesChange?: (value: string) => void;
  onDelete?: (id: number) => void;
  deletingId?: number | null;
  date: string;
  /** Who is reading, so the import action follows the same rule the backend enforces. */
  currentUserId?: number;
  isAdmin?: boolean;
  canSync?: boolean;
  /**
   * True on a system where the integration cannot run. The actions stay visible and disabled, with the
   * banner above explaining which devices do work: a button that disappears reads as a feature that does
   * not exist, and the operator has no way to learn otherwise.
   */
  deviceLimited?: boolean;
  /**
   * Sends this row's launch to the ERP.
   *
   * It takes the row because the envelope is built from its product, its boxes and its operator: the day's
   * movements read is a different trip with a different endpoint, and the header keeps that one.
   */
  onSendToErp?: (row: MassasUnifiedRow) => void;
  /**
   * Preguntarle al ERP si esta producción ya tiene su asiento.
   *
   * Igual que en Salida: es una lectura del día, no un veredicto que se escriba a mano. La pantalla la ofrece sólo
   * para hoy y sólo en una fila local sin asiento.
   */
  onVerifyErp?: (row: MassasUnifiedRow) => void;
  onImport?: (request: AeroImportRequest) => void;
  importingEntLan?: number | null;
  onCreateOperator?: (row: MassasUnifiedRow) => void;
  creatingOperatorEntLan?: number | null;
  /**
   * Fase 3 (8A): launches the ERP already holds — reconciled, or inside the trip
   * already claimed by the queue. A locked launch is not offered for edit/delete
   * to a non-admin; an admin still gets the buttons, and the page routes them
   * through the audited override confirmation before anything is sent.
   */
  lockedLaunchIds?: ReadonlyMap<number, ErpLockState>;
}

const STATE_LABEL: Record<MassasRowState, string> = {
  reconciled: 'massas.unified.stateReconciled',
  pendingErp: 'massas.unified.statePending',
  erpOnly: 'massas.unified.stateErpOnly',
};

const STATE_CLASS: Record<MassasRowState, string> = {
  reconciled: 'bg-green-100 text-green-800 border border-green-200',
  pendingErp: 'bg-amber-100 text-amber-800 border border-amber-200',
  erpOnly: 'bg-sky-100 text-sky-800 border border-sky-200',
};

/**
 * The plant's day as one table.
 *
 * The two screens used to be two tabs, and the operator had to guess which list held the truth. Here every
 * box is one row with its real state, so the answer is on the row itself: paired, owed to Delphi, or typed on
 * the company tablet and waiting to be brought in.
 *
 * A row only offers what can actually be done: an importable seat gets the import, a pending launch can be
 * acknowledged on this phone (the mark belongs to the device that carried the boxes), and the day's sending
 * stays the header action because the shortcut travels the whole day at once.
 */
export function MassasUnifiedTable({
  rows,
  launches = [],
  readOnly = false,
  editingLaunchId = null,
  editingBoxes = '',
  editingBusy = false,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onEditBoxesChange,
  onDelete,
  deletingId = null,
  date,
  currentUserId,
  isAdmin = false,
  canSync = false,
  deviceLimited = false,
  onSendToErp,
  onVerifyErp,
  onImport,
  importingEntLan = null,
  onCreateOperator,
  creatingOperatorEntLan = null,
  lockedLaunchIds,
}: MassasUnifiedTableProps) {
  const { t } = useTranslation();
  const balance = massasBalance(rows);
  const launchesById = useMemo(() => {
    const index = new Map<number, MassaIndividualLaunch>();
    for (const launch of launches) {
      if (!index.has(launch.id)) index.set(launch.id, launch);
    }
    return index;
  }, [launches]);

  return (
    <section data-testid="massas-unified" className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold text-gray-900">{t('massas.unified.title', 'Produção do dia')}</h2>
        <p className="text-xs text-gray-500">
          {t('massas.unified.subtitle', 'Trindade e tablet da empresa, cada caixa contada uma vez.')}
        </p>
      </div>

      <MassasBalanceBar
        produced={balance.produced}
        registered={balance.registered}
        difference={balance.difference}
      />

      {rows.length === 0 ? (
        <p className="text-sm text-gray-600" data-testid="massas-unified-empty">
          {t('massas.unified.empty', 'Nenhuma massa lançada neste dia.')}
        </p>
      ) : (
        <ul className="space-y-3" data-testid="massas-unified-rows">
          {rows.map((row) => {
            const children = row.launchIds.map((id) => launchesById.get(id)).filter((launch): launch is MassaIndividualLaunch => launch !== undefined);
            const busy = importingEntLan !== null && row.entLans.includes(importingEntLan);
            return (
              <li
                key={row.key}
                data-testid={`massas-unified-row-${row.key}`}
                data-state={row.state}
                className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm transition-colors"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-2">
                  <div className="min-w-0 w-full sm:w-auto sm:flex-1">
                    <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-gray-900">
                      <span className="truncate">{row.operatorName}</span>
                      <span className={`shrink-0 rounded px-1.5 py-0.5 text-xs font-semibold ${STATE_CLASS[row.state]}`}>
                        {t(row.erpDispatchState === 'uncertain' ? 'massas.unified.stateUncertain' : STATE_LABEL[row.state])}
                      </span>
                    </p>
                    <p className="mt-0.5 truncate text-sm text-gray-600">{row.productName}</p>
                    <p className="mt-0.5 text-xs tabular-nums text-gray-500">
                      {row.boxes} cx · {row.units} un
                    </p>
                    {/* The number alone could read as closed boxes; the note says the last one is open, and
                        only when there is a remainder to explain. */}
                    {row.erpDispatchState === 'uncertain' && (
                      <p className="mt-0.5 text-xs font-medium text-amber-700" data-testid={`massas-uncertain-${row.key}`}>
                        {t('massas.unified.uncertain')}
                      </p>
                    )}
                    {row.erpDispatchState === 'confirmed' && (
                      <p className="mt-0.5 text-xs font-medium text-amber-700" data-testid={`massas-confirmed-${row.key}`}>
                        {t('massas.unified.confirmed')}
                      </p>
                    )}
                    {row.openBoxUnits > 0 && (
                      <p className="mt-0.5 text-xs text-amber-700" data-testid={`massas-open-box-${row.key}`}>
                        {t('massas.unified.openBox')}
                      </p>
                    )}
                  </div>

                  <div className="flex w-full flex-col items-stretch gap-1.5 sm:w-auto sm:shrink-0 sm:items-end">
                    {row.state === 'erpOnly' &&
                      onImport &&
                      // A partial seat never reaches the button: importing it would invent units the ERP
                      // never counted. `canImportRow` already says so; the row asks explicitly too.
                      row.importable &&
                      canImportRow(row, { userId: currentUserId, isAdmin }) && (
                        <button
                          type="button"
                          onClick={() =>
                            onImport({
                              entLan: row.entLans[0],
                              operatorName: row.operatorName,
                              productCode: row.productCode,
                              boxes: row.boxes,
                              date,
                            })
                          }
                          disabled={busy || deviceLimited}
                          className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 text-xs font-semibold text-white disabled:opacity-50 sm:w-auto sm:justify-start"
                          data-testid={`massas-import-${row.entLans[0]}`}
                        >
                          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CloudUpload className="h-4 w-4" />}
                          {t('massas.unified.import', 'Importar')}
                        </button>
                      )}
                    {row.state === 'erpOnly' &&
                      onCreateOperator &&
                      canCreateOperatorRow(row, { isAdmin }) && (
                        <button
                          type="button"
                          onClick={() => onCreateOperator(row)}
                          disabled={creatingOperatorEntLan === row.entLans[0] || deviceLimited}
                          className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 sm:w-auto sm:justify-start"
                          data-testid={`massas-create-operator-${row.entLans[0]}`}
                        >
                          {creatingOperatorEntLan === row.entLans[0] ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <UserPlus className="h-4 w-4" />
                          )}
                          {t('massas.unified.createOperator', { name: row.operatorName })}
                        </button>
                      )}
                    {/* A deactivated operator is a different problem from an unregistered one: the login
                        exists, so the fix is reactivating the account, not creating it again. */}
                    {row.state === 'erpOnly' && seatNeedsReactivation(row) && (
                      <span
                        className="w-full text-left text-xs text-amber-600 sm:max-w-[9rem] sm:w-auto sm:text-right"
                        data-testid={`massas-reactivate-${row.entLans[0]}`}
                      >
                        {t('massas.unified.operatorInactive', 'Operador inativo: reative em Admin › Operários')}
                      </span>
                    )}
                    {row.state === 'erpOnly' &&
                      !isAdmin &&
                      row.importable &&
                      seatOwnerStatus(row) === 'missing' && (
                        <span className="w-full text-left text-xs text-gray-500 sm:max-w-[9rem] sm:w-auto sm:text-right">
                          {t('massas.unified.operatorNotLinked', 'Operador não vinculado')}
                        </span>
                      )}
                    {/* The seat itself says why it cannot come in, whoever is reading: the reason is the
                        ERP's boxes, not the viewer's role. */}
                    {row.state === 'erpOnly' && !row.importable && (
                      <span className="w-full text-left text-xs text-gray-500 sm:max-w-[9rem] sm:w-auto sm:text-right">
                        {t('massas.unified.notWholeBoxes', 'Não fecha caixas inteiras')}
                      </span>
                    )}

                    {row.state === 'pendingErp' && canManagePendingRow(row, { userId: currentUserId, isAdmin }) && (
                      <>
                        {onVerifyErp && row.erpDispatchState !== 'reconciled' && (
                          <button
                            type="button"
                            onClick={() => onVerifyErp(row)}
                            disabled={!canSync || deviceLimited}
                            className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-gray-300 px-3 text-xs font-semibold text-gray-700 disabled:opacity-50 sm:w-auto sm:justify-start"
                            data-testid="massas-unified-verify"
                          >
                            <Search className="h-4 w-4" />
                            {t('massas.unified.verify', 'Verificar no ERP')}
                          </button>
                        )}
                        {onSendToErp && canSendPendingRow(row, { userId: currentUserId, isAdmin }) && (
                          <button
                            type="button"
                            onClick={() => onSendToErp(row)}
                            disabled={!canSync || deviceLimited}
                            className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg bg-amber-600 px-3 text-xs font-semibold text-white disabled:opacity-50 sm:w-auto sm:justify-start"
                            data-testid="massas-unified-send"
                          >
                            <CloudUpload className="h-4 w-4" />
                            {t('massas.unified.send', 'Enviar ao ERP')}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
                {children.length > 0 && (
                      <div className="mt-2 space-y-2">
                        {children.map((launch) => {
                          const reconciled = row.state === 'reconciled';
                          const lockState = lockedLaunchIds?.get(launch.id) ?? (reconciled ? 'reconciled' : null);
                          const ownerOrAdmin = currentUserId === launch.user_id || isAdmin;
                          // Locked: only an admin may proceed, and only through the page's override
                          // confirmation. A non-admin sees why, with no dead button to tap.
                          // Absolute lock (seat already in the ERP): nobody proceeds, admin
                          // included -- the row shows only «Bloqueado pelo ERP».
                          const canManage = ownerOrAdmin && (!lockState || (isAdmin && !massasLockIsAbsolute(lockState)));
                          const isEditing = editingLaunchId === launch.id;
                          return (
                            <div key={launch.id} data-testid={`massas-launch-detail-${launch.id}`} className="border-t border-gray-100 pt-2">
                              <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
                                <span>#{launch.id}</span>
                                <span>{t('massas.user')}: <strong>{launch.display_name || launch.username}</strong></span>
                                <span>{new Date(launch.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                              </div>
                              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                                {isEditing && !readOnly ? (
                                  <div className="flex items-center gap-2">
                                    <Input type="number" min="1" step="1" inputMode="numeric" value={editingBoxes}
                                      onChange={(event) => onEditBoxesChange?.(event.target.value)} className="h-9 w-20 text-center font-bold" />
                                    <span className="text-xs text-gray-500">cx</span>
                                    <Button size="sm" onClick={() => onSaveEdit?.(launch.id)} disabled={editingBusy || !editingBoxes || parseInt(editingBoxes, 10) <= 0} title={t('massas.save')}><Check className="h-4 w-4" /></Button>
                                    <Button size="sm" variant="outline" onClick={() => onCancelEdit?.()} title={t('massas.cancel')}><X className="h-4 w-4" /></Button>
                                  </div>
                                ) : (
                                  <>
                                    {children.length > 1 && <div className="text-sm font-bold">{launch.boxes} cx · {launch.units} un
                                      {row.unitsPerBox > 0 && launch.units % row.unitsPerBox > 0 && <p className="text-xs text-amber-700">{t('massas.unified.openBox')}</p>}
                                    </div>}
                                    {!readOnly && (canManage ? (
                                      <div className={lockState ? 'flex w-full flex-col items-stretch gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:justify-end' : 'flex flex-wrap items-center justify-end gap-1'}>
                                        {lockState && (
                                          <span data-testid={`massas-locked-${launch.id}`} title={t(erpLockMessageKey(lockState))} className="inline-flex items-center gap-1 text-xs text-amber-700"><Lock className="h-3.5 w-3.5" />{t('erpLock.lockedLabel')}</span>
                                        )}
                                        {lockState ? (
                                          <>
                                            <Button size="sm" variant="outline" onClick={() => onStartEdit?.(launch)} className="min-h-[48px] w-full justify-center whitespace-normal border-red-300 bg-red-50 px-3 text-center text-sm font-semibold leading-snug text-red-700 hover:bg-red-100 sm:w-auto" data-testid={`massas-override-edit-${launch.id}`}><span className="min-w-0 break-words">{t('erpLock.overrideEdit')}</span></Button>
                                            <Button size="sm" variant="outline" onClick={() => onDelete?.(launch.id)} disabled={deletingId === launch.id} className="min-h-[48px] w-full justify-center whitespace-normal border-red-300 bg-red-50 px-3 text-center text-sm font-semibold leading-snug text-red-700 hover:bg-red-100 sm:w-auto" data-testid={`massas-override-delete-${launch.id}`}><span className="min-w-0 break-words">{t('erpLock.overrideDelete')}</span></Button>
                                          </>
                                        ) : (
                                          <>
                                            <Button size="sm" variant="ghost" onClick={() => onStartEdit?.(launch)} className="h-11 w-11 p-0" title={t('massas.edit')}><Edit2 className="h-4 w-4" /></Button>
                                            <Button size="sm" variant="ghost" onClick={() => onDelete?.(launch.id)} disabled={deletingId === launch.id} className="h-11 w-11 p-0" title={t('massas.delete')}><Trash2 className="h-4 w-4" /></Button>
                                          </>
                                        )}
                                      </div>
                                    ) : lockState ? (
                                      <span data-testid={reconciled ? `massas-settled-${launch.id}` : `massas-locked-${launch.id}`} title={t(erpLockMessageKey(lockState))} className="inline-flex max-w-full items-center gap-1 text-xs text-amber-700"><Lock className="h-3.5 w-3.5 shrink-0" /><span>{t(erpLockMessageKey(lockState))}</span></span>
                                    ) : (
                                      <span title={t('massas.unified.otherOperator')} className="inline-flex items-center gap-1 text-xs text-gray-500"><ShieldAlert className="h-3.5 w-3.5" />{launch.username}</span>
                                    ))}
                                  </>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

