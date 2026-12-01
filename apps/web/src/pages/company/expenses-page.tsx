import { CheckCircle2, Download, ExternalLink, Eye, FileUp, Pencil, Receipt, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { DriversAccessCard } from '@/components/expenses/drivers-access-card';
import { BreakdownList, ExpenseBars, openStoredFile, ReviewBadge, saveBlob, useCategoryLabel, useExpenseError, useMoney } from '@/components/expenses/expense-ui';
import { MyExpensesHistory } from '@/components/expenses/my-expenses';
import { ReviewExpenseDialog } from '@/components/expenses/review-dialog';
import { UploadExpensesDialog } from '@/components/expenses/upload-dialog';
import { Kpi } from '@/components/domain/kpi';
import { Plate } from '@/components/domain/plate';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useResource } from '@/hooks/use-resource';
import { api, type ExpenseInvoice, type ExpenseReviewStatus } from '@/lib/api';
import { formatDate, formatMonth } from '@/lib/format';

const thisMonth = (tz?: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date()).slice(0, 7);

/**
 * Gastos y rendiciones: el supervisor y el gerente suben boletas y facturas (PDF se lee solo;
 * foto se completa a mano). El gasto del supervisor lo aprueba el gerente; el de los
 * conductores, su supervisor. Solo lo aprobado suma al gasto del mes.
 */
export function ExpensesPage() {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const session = useSession();
  const toast = useToast();
  const errorOf = useExpenseError();
  const categoryLabel = useCategoryLabel();
  const isAdmin = session.user.role === 'ADMIN';
  const [month, setMonth] = useState(() => thisMonth(session.tenant?.timezone));
  const [person, setPerson] = useState('');
  /** '' = toda la flota; UUID = un cliente final / grupo; 'none' = sin grupo. */
  const [group, setGroup] = useState('');
  /** Solo Admin: supervisor (su zona = los vehículos que maneja). */
  const [supervisor, setSupervisor] = useState('');
  /** Un móvil elegido en "Gasto por móvil": baja al detalle de sus facturas e historial. */
  const [unit, setUnit] = useState('');
  /** '' = todos; un estado; 'approvable' = las que me toca aprobar. */
  const [status, setStatus] = useState<'' | ExpenseReviewStatus | 'approvable'>('');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [queue, setQueue] = useState<ExpenseInvoice[]>([]);
  const [queueTotal, setQueueTotal] = useState(0);
  const [editing, setEditing] = useState<ExpenseInvoice | null>(null);
  const [deleting, setDeleting] = useState<ExpenseInvoice | null>(null);
  const [busy, setBusy] = useState(false);
  /** Recarga "Mis gastos" del supervisor. */
  const [mineKey, setMineKey] = useState(0);

  const filters = { uploadedById: person || undefined, groupId: group || undefined, supervisorId: supervisor || undefined, vehicleId: unit || undefined };
  const summary = useResource(() => api.getExpenseSummary({ month, ...filters }), [month, person, group, supervisor, unit]);
  const list = useResource(
    () => api.listExpenses({ month, ...filters, ...(status === 'approvable' ? { approvable: true } : status ? { status } : {}) }),
    [month, person, group, supervisor, unit, status],
  );
  const vehicles = useResource(() => api.listVehicles(), []);
  const groups = useResource(() => api.listVehicleGroups(), []);
  const groupList = groups.data?.groups ?? [];
  const users = useResource(() => (isAdmin ? api.listUsers() : Promise.resolve([])), [isAdmin]);
  const reload = () => {
    void summary.reload();
    void list.reload();
    setMineKey((k) => k + 1);
  };

  const s = summary.data;
  const money = useMoney(s?.currency ?? 'CLP');
  const m = s?.monthTotals;
  const prev = s?.months.at(-2);
  const delta = m && prev && prev.total > 0 ? Math.round(((m.total - prev.total) / prev.total) * 100) : null;
  const fleet = vehicles.data?.filter((v) => !v.archivedAt) ?? [];
  const unitName = (id: string) => {
    const v = fleet.find((x) => x.id === id);
    return v ? [v.unitLabel, v.identifier].filter(Boolean).join(' · ') : '';
  };
  const reviewing = queue[0] ?? editing;

  const downloadZip = async () => {
    setBusy(true);
    try {
      saveBlob(await api.downloadExpensesZip(month, person || undefined, group || undefined), `facturas_${month}.zip`);
    } catch (e) {
      toast(errorOf(e), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const startQueue = (items: ExpenseInvoice[]) => {
    setQueue(items);
    setQueueTotal(items.length);
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api.deleteExpense(deleting.id);
      toast(t('expenses.deleted'));
      setDeleting(null);
      reload();
    } catch (e) {
      toast(errorOf(e), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const nextInQueue = () => {
    if (queue.length) setQueue((q) => q.slice(1));
    else setEditing(null);
    reload();
  };

  return (
    <>
      <PageHeader
        title={t('expenses.title')}
        subtitle={isAdmin ? t('expenses.subtitleAdmin') : t('expenses.subtitleSupervisor')}
        actions={
          <>
            <Button variant="outline" onClick={() => void downloadZip()} disabled={busy || !list.data?.length} title={t('expenses.downloadZipHelp')}>
              <Download aria-hidden="true" />
              {t('expenses.downloadZip')}
            </Button>
            <Button onClick={() => setUploadOpen(true)}>
              <FileUp aria-hidden="true" />
              {t('expenses.upload')}
            </Button>
          </>
        }
      />

      <div className="mb-6 flex flex-wrap items-end gap-4">
        <Field label={t('expenses.month')} className="w-48">
          {(p) => <Input {...p} type="month" value={month} max={s?.currentMonth} onChange={(e) => e.target.value && setMonth(e.target.value)} />}
        </Field>
        {groupList.length ? (
          <Field label={t('groups.group')} className="w-64">
            {(p) => (
              <Select {...p} value={group} onChange={(e) => { setGroup(e.target.value); setUnit(''); }}>
                <option value="">{t('groups.allGroups')}</option>
                {groupList.map((g) => (
                  <option key={g.id} value={g.id}>{g.name}</option>
                ))}
                <option value="none">{t('groups.generalExpense')}</option>
              </Select>
            )}
          </Field>
        ) : null}
        {isAdmin ? (
          <Field label={t('groups.supervisor')} className="w-64">
            {(p) => (
              <Select {...p} value={supervisor} onChange={(e) => { setSupervisor(e.target.value); setUnit(''); }}>
                <option value="">{t('groups.allSupervisors')}</option>
                {(users.data ?? [])
                  .filter((u) => u.role === 'SUBADMIN' && u.isActive)
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.firstName} {u.lastName}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
        ) : null}
        <Field label={t('rendicion.statusFilter')} className="w-56">
          {(p) => (
            <Select {...p} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
              <option value="">{t('rendicion.allStatuses')}</option>
              <option value="approvable">{t('rendicion.approvableOnly')}</option>
              {(['PENDING_REVIEW', 'SUBMITTED', 'CONFIRMED', 'REJECTED'] as const).map((st) => (
                <option key={st} value={st}>{t(`expenses.statusLabel.${st}`)}</option>
              ))}
            </Select>
          )}
        </Field>
        {isAdmin ? (
          <Field label={t('expenses.person')} className="w-64">
            {(p) => (
              <Select {...p} value={person} onChange={(e) => setPerson(e.target.value)}>
                <option value="">{t('expenses.everyone')}</option>
                {(users.data ?? [])
                  .filter((u) => u.role === 'ADMIN' || u.role === 'SUBADMIN' || u.role === 'WORKER')
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.firstName} {u.lastName}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
        ) : null}
      </div>

      {summary.error ? (
        <Callout tone="danger" role="alert" className="mb-6">
          {errorOf(summary.error)}
        </Callout>
      ) : null}

      {s?.toApprove && s.toApprove.count > 0 ? (
        <Callout tone="info" className="mb-6" title={t('rendicion.toApproveTitle', { count: s.toApprove.count })}>
          <span className="flex flex-wrap items-center gap-3">
            {isAdmin ? t('rendicion.toApproveBodyAdmin') : t('rendicion.toApproveBodySupervisor')}
            <Button size="sm" onClick={async () => startQueue(await api.listExpenses({ approvable: true }))}>
              <CheckCircle2 aria-hidden="true" />
              {t('rendicion.approveNow')}
            </Button>
          </span>
        </Callout>
      ) : null}

      {s && s.pendingReview.count > 0 ? (
        <Callout tone="warn" className="mb-6" title={t('expenses.pendingTitle', { count: s.pendingReview.count })}>
          <span className="flex flex-wrap items-center gap-3">
            {t('expenses.pendingBody')}
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                const [drafts, rejected] = await Promise.all([api.listExpenses({ status: 'PENDING_REVIEW' }), api.listExpenses({ status: 'REJECTED' })]);
                startQueue([...rejected, ...drafts].filter((e) => e.uploadedById === session.user.id));
              }}
            >
              {t('expenses.reviewNow')}
            </Button>
          </span>
        </Callout>
      ) : null}

      {!isAdmin ? (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>{t('rendicion.myHistoryTitle')}</CardTitle>
          </CardHeader>
          <CardBody>
            <p className="mb-3 text-sm text-ink-muted">{t('rendicion.myHistoryHint')}</p>
            <MyExpensesHistory refreshKey={mineKey} onOpen={setEditing} onDelete={setDeleting} />
          </CardBody>
        </Card>
      ) : null}

      {!s || !m ? (
        <Spinner />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi
              label={t('expenses.total')}
              value={money(m.total)}
              detail={delta === null ? (prev ? t('expenses.noPrevious', { month: formatMonth(prev.month, lng) }) : undefined) : t('expenses.vsPrevious', { sign: delta > 0 ? '+' : '', pct: delta, month: formatMonth(prev!.month, lng) })}
              tone={m.total > 0 ? 'neutral' : 'neutral'}
              icon={<Receipt aria-hidden="true" className="size-4" />}
              className="col-span-2 lg:col-span-1 [&_dd:first-of-type]:text-4xl"
            />
            <Kpi label={t('expenses.net')} value={money(m.net)} className="[&_dd:first-of-type]:text-3xl" />
            <Kpi label={t('expenses.taxWithRate', { rate: Math.round(s.taxRate * 100) })} value={money(m.tax)} tone="warn" className="[&_dd:first-of-type]:text-3xl" />
            <Kpi
              label={t('expenses.invoices', { count: m.count }).replace(/^\d+\s/, '')}
              value={m.count}
              detail={m.exempt || m.otherTaxes ? `${t('expenses.exempt')} ${money(m.exempt)} · ${t('expenses.otherTaxes')} ${money(m.otherTaxes)}` : undefined}
              className="[&_dd:first-of-type]:text-3xl"
            />
          </dl>

          <div className="mt-6 grid gap-6 xl:grid-cols-[1.6fr_1fr]">
            <Card>
              <CardHeader>
                <CardTitle>{t('expenses.chartTitle')}</CardTitle>
              </CardHeader>
              <CardBody>
                <ExpenseBars data={s.months} currency={s.currency} selected={month} onSelect={setMonth} />
              </CardBody>
            </Card>
            <div className="grid gap-6">
              {groupList.length && !group && s.byGroup?.length ? (
                <Card>
                  <CardHeader>
                    <CardTitle>{t('groups.expensesByGroup')}</CardTitle>
                  </CardHeader>
                  <CardBody>
                    <p className="mb-3 text-xs text-ink-muted">{t('groups.expensesByGroupHelp')}</p>
                    <BreakdownList
                      currency={s.currency}
                      items={s.byGroup.map((g) => ({ key: g.groupId ?? 'none', label: g.name ?? t('groups.generalExpense'), total: g.total, count: g.count }))}
                    />
                  </CardBody>
                </Card>
              ) : null}
              {s.byCategory.length ? (
                <Card>
                  <CardHeader>
                    <CardTitle>{t('expenses.byCategory')}</CardTitle>
                  </CardHeader>
                  <CardBody>
                    <BreakdownList currency={s.currency} items={s.byCategory.map((c) => ({ key: c.category, label: t(`expenses.category_.${c.category}`), total: c.total, count: c.count }))} />
                  </CardBody>
                </Card>
              ) : null}
              {isAdmin && s.byUploader.length ? (
                <Card>
                  <CardHeader>
                    <CardTitle>{t('expenses.byUploader')}</CardTitle>
                  </CardHeader>
                  <CardBody>
                    <BreakdownList currency={s.currency} items={s.byUploader.map((u) => ({ key: u.userId, label: u.name, total: u.total, count: u.count }))} />
                  </CardBody>
                </Card>
              ) : null}
              {s.byVehicle.length ? (
                <Card>
                  <CardHeader>
                    <CardTitle>{t('groups.byUnit')}</CardTitle>
                  </CardHeader>
                  <CardBody>
                    {unit ? (
                      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-semibold">{t('groups.viewingUnit', { name: unitName(unit) })}</span>
                        <Button size="sm" variant="ghost" onClick={() => setUnit('')}>{t('groups.clearUnit')}</Button>
                      </div>
                    ) : (
                      <p className="mb-3 text-xs text-ink-muted">{t('groups.byUnitHelp')}</p>
                    )}
                    <BreakdownList
                      currency={s.currency}
                      onSelect={unit ? undefined : (key) => key !== 'general' && setUnit(key)}
                      items={s.byVehicle.map((v) => {
                        const diff = v.total - (v.previousTotal ?? 0);
                        return {
                          key: v.vehicleId ?? 'general',
                          label: v.identifier ? (
                            <span className="inline-flex items-center gap-2">
                              {v.unitLabel ? <span>{v.unitLabel}</span> : null}
                              <Plate size="sm">{v.identifier}</Plate>
                            </span>
                          ) : (
                            t('expenses.general')
                          ),
                          total: v.total,
                          count: v.count,
                          detail: !v.previousTotal ? (
                            <span className="text-ink-muted">{t('groups.newThisMonth')}</span>
                          ) : (
                            <span className={diff > 0 ? 'font-semibold text-danger' : 'text-ink-muted'}>
                              {t('groups.vsPrev', { sign: diff > 0 ? '+' : diff < 0 ? '−' : '', amount: money(Math.abs(diff)) })}
                            </span>
                          ),
                        };
                      })}
                    />
                  </CardBody>
                </Card>
              ) : null}
            </div>
          </div>
        </>
      )}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>{t('expenses.listTitle', { month: formatMonth(month, lng) })}</CardTitle>
        </CardHeader>
        <CardBody>
          {!list.data ? (
            <Spinner />
          ) : !list.data.length ? (
            <EmptyState
              action={
                <Button onClick={() => setUploadOpen(true)}>
                  <FileUp aria-hidden="true" />
                  {t('expenses.upload')}
                </Button>
              }
            >
              {t('expenses.empty')}
            </EmptyState>
          ) : (
            <Table label={t('expenses.listTitle', { month: formatMonth(month, lng) })}>
              <thead>
                <tr>
                  <Th>{t('expenses.date')}</Th>
                  <Th>{t('expenses.supplier')}</Th>
                  <Th>{t('expenses.vehicle')}</Th>
                  <Th>{t('expenses.category')}</Th>
                  <Th className="text-right">{t('expenses.net')}</Th>
                  <Th className="text-right">{t('expenses.tax')}</Th>
                  <Th className="text-right">{t('expenses.total')}</Th>
                  <Th>{t('expenses.status')}</Th>
                  <Th>
                    <span className="sr-only">{t('expenses.actions')}</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((e) => (
                  <Tr key={e.id}>
                    <Td className="whitespace-nowrap">{e.issueDate ? formatDate(e.issueDate, lng) : <span className="text-ink-muted">{t('expenses.noDate')}</span>}</Td>
                    <Td>
                      <span className="block font-semibold">{e.supplierName ?? '—'}</span>
                      <span className="block text-xs text-ink-muted">
                        {t(`expenses.docType.${e.documentType}`)} {e.documentNumber ? `N° ${e.documentNumber}` : ''}
                        {e.supplierTaxId ? ` · ${e.supplierTaxId}` : ''}
                        {e.uploadedById !== session.user.id ? ` · ${t('expenses.uploadedBy', { name: e.uploadedByName })}` : ''}
                      </span>
                    </Td>
                    <Td>
                      {e.vehicleIdentifier ? <Plate size="sm">{e.vehicleIdentifier}</Plate> : <span className="text-sm text-ink-muted">{t('expenses.general')}</span>}
                      {e.groupName ? <span className="block text-xs text-ink-muted">{e.groupName}</span> : null}
                    </Td>
                    <Td className="whitespace-nowrap">{categoryLabel(e)}</Td>
                    <Td className="text-right tabular">{money(e.netAmount)}</Td>
                    <Td className="text-right tabular">{money(e.taxAmount)}</Td>
                    <Td className="text-right font-semibold tabular">
                      {e.documentType === 'NOTA_CREDITO' && e.totalAmount ? `−${money(e.totalAmount)}` : money(e.totalAmount)}
                    </Td>
                    <Td>
                      <ReviewBadge status={e.reviewStatus} />
                    </Td>
                    <Td>
                      <span className="flex justify-end gap-1">
                        <Button size="icon" variant="ghost" aria-label={`${t('expenses.viewPdf')}: ${e.supplierName ?? ''}`} onClick={() => void openStoredFile(e.fileKey)}>
                          <ExternalLink aria-hidden="true" />
                        </Button>
                        <ExpenseActionButton expense={e} onOpen={() => setEditing(e)} />
                        {e.can?.delete ?? true ? (
                          <Button size="icon" variant="ghost" aria-label={`${t('expenses.delete')}: ${e.supplierName ?? ''}`} onClick={() => setDeleting(e)}>
                            <Trash2 aria-hidden="true" />
                          </Button>
                        ) : null}
                      </span>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      {session.user.role !== 'WORKER' ? <DriversAccessCard className="mt-6" /> : null}

      <UploadExpensesDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        vehicles={fleet}
        groups={groupList}
        onUploaded={(items) => {
          startQueue(items);
          reload();
        }}
      />
      <ReviewExpenseDialog
        expense={reviewing}
        vehicles={fleet}
        position={queue.length && queueTotal > 1 ? { current: queueTotal - queue.length + 1, total: queueTotal } : undefined}
        onClose={nextInQueue}
        onSaved={nextInQueue}
      />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t('expenses.deleteTitle')}
        description={t('expenses.deleteBody')}
        confirmLabel={t('expenses.delete')}
        destructive
        busy={busy}
        onConfirm={() => void remove()}
      />
    </>
  );
}

/** Botón principal de cada fila según lo que puede hacer quien mira (lo calcula la API). */
export function ExpenseActionButton({ expense: e, onOpen }: { expense: ExpenseInvoice; onOpen: () => void }) {
  const { t } = useTranslation();
  const can = e.can ?? { edit: true, submit: e.reviewStatus !== 'CONFIRMED', approve: false, delete: true };
  if (can.approve) {
    return (
      <Button size="sm" onClick={onOpen}>
        <CheckCircle2 aria-hidden="true" />
        {t('rendicion.approve')}
      </Button>
    );
  }
  if (can.submit) {
    return (
      <Button size="sm" variant="primary" onClick={onOpen}>
        <Pencil aria-hidden="true" />
        {t('expenses.review')}
      </Button>
    );
  }
  return (
    <Button size="sm" variant="outline" onClick={onOpen}>
      {can.edit ? <Pencil aria-hidden="true" /> : <Eye aria-hidden="true" />}
      {can.edit ? t('expenses.edit') : t('rendicion.viewTitle')}
    </Button>
  );
}
