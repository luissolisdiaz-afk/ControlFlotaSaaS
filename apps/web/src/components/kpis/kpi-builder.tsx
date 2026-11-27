import {
  DEFAULT_WORK_DAYS,
  KPI_ALERT_SEVERITIES,
  KPI_ALERT_SOURCES,
  KPI_CATALOG,
  KPI_DIRECTIONS,
  KPI_DOCUMENT_TYPES,
  KPI_DRIVING_EVENT_TYPES,
  KPI_EXPENSE_CATEGORIES,
  KPI_FINE_SEVERITIES,
  KPI_METRICS,
  KPI_PERIODS,
  KPI_PRESETS,
} from '@kpis/kpi-rules';
import { Pencil, Plus, Target, Trash2, UserPlus, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card, CardBody } from '@/components/ui/card';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { EmptyState, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import type { KpiDefinition, KpiDefinitionInput, KpiFilters, KpiMetric, User, VehicleGroup } from '@/lib/api';
import { api } from '@/lib/api';
import { fullName } from '@/lib/format';
import { useKpiFormat } from './kpi-format';

/** Etiquetas de los valores de cada filtro (reusa las traducciones existentes). */
const FILTER_VALUES = {
  expenseCategories: { values: KPI_EXPENSE_CATEGORIES, label: (v: string) => `expenses.category_.${v}` },
  alertSeverities: { values: KPI_ALERT_SEVERITIES, label: (v: string) => `enums.alertSeverity.${v}` },
  alertSources: { values: KPI_ALERT_SOURCES, label: (v: string) => `enums.alertSource.${v}` },
  documentTypes: { values: KPI_DOCUMENT_TYPES, label: (v: string) => `enums.docType.${v}` },
  fineSeverities: { values: KPI_FINE_SEVERITIES, label: (v: string) => `scoring.fine.severities.${v}` },
  drivingEventTypes: { values: KPI_DRIVING_EVENT_TYPES, label: (v: string) => `scoring.event.type.${v}` },
} as const;
type ListFilter = keyof typeof FILTER_VALUES;

const emptyForm = (): Required<Omit<KpiDefinitionInput, 'description' | 'defaultTarget'>> & { description: string; defaultTarget: string } => ({
  name: '',
  description: '',
  metric: 'EXPENSE_TOTAL',
  filters: {},
  normalizer: 'NONE',
  direction: KPI_CATALOG.EXPENSE_TOTAL.defaultDirection,
  period: 'MONTHLY',
  tolerancePct: 10,
  defaultTarget: '',
});

/** Texto corto de los filtros de un KPI (para la lista). */
export function useFiltersText() {
  const { t } = useTranslation();
  return (f: KpiFilters) => {
    const parts: string[] = [];
    for (const key of Object.keys(FILTER_VALUES) as ListFilter[]) {
      const values = f[key] as string[] | undefined;
      if (values?.length) parts.push(values.map((v) => t(FILTER_VALUES[key].label(v) as 'common.save')).join(', '));
    }
    if (f.workDays) parts.push(f.workDays.map((d) => t(`kpis.builder.weekday.${d}` as 'common.save')).join(' '));
    if (f.includeLicenses) parts.push(t('kpis.builder.includeLicenses'));
    if (f.criticalOnly) parts.push(t('kpis.builder.criticalOnly'));
    return parts.length ? t('kpis.builder.filtersSummary', { list: parts.join(' · ') }) : null;
  };
}

/** Crear o editar un KPI: qué medir, filtros, divisor, dirección, período y tolerancia. */
export function KpiDefinitionDialog({ open, editing, onClose, onSaved }: { open: boolean; editing: KpiDefinition | null; onClose(): void; onSaved(d: KpiDefinition): void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setForm(
      editing
        ? { ...editing, description: editing.description ?? '', defaultTarget: editing.defaultTarget === null ? '' : String(editing.defaultTarget) }
        : emptyForm(),
    );
  }, [open, editing]);

  const info = KPI_CATALOG[form.metric];
  const setMetric = (metric: KpiMetric) =>
    setForm((f) => ({
      ...f,
      metric,
      direction: KPI_CATALOG[metric].defaultDirection,
      normalizer: KPI_CATALOG[metric].normalizers.includes(f.normalizer) ? f.normalizer : 'NONE',
      filters: Object.fromEntries(Object.entries(f.filters).filter(([k]) => (KPI_CATALOG[metric].filters as readonly string[]).includes(k))),
    }));
  const setFilter = (key: keyof KpiFilters, value: unknown) =>
    setForm((f) => {
      const filters = { ...f.filters } as Record<string, unknown>;
      if (value === undefined || (Array.isArray(value) && value.length === 0) || value === false) delete filters[key];
      else filters[key] = value;
      return { ...f, filters: filters as KpiFilters };
    });
  const toggle = (key: ListFilter, v: string) => {
    const current = (form.filters[key] as string[] | undefined) ?? [];
    setFilter(key, current.includes(v) ? current.filter((x) => x !== v) : [...current, v]);
  };

  const applyPreset = (key: string) => {
    const p = KPI_PRESETS.find((x) => x.key === key)!;
    setForm((f) => ({
      ...f,
      name: f.name || t(`kpis.builder.preset.${key}` as 'common.save'),
      metric: p.metric,
      normalizer: p.normalizer,
      period: p.period,
      filters: structuredClone(p.filters),
      direction: KPI_CATALOG[p.metric].defaultDirection,
      defaultTarget: String(p.target),
    }));
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const input: KpiDefinitionInput = {
      ...form,
      name: form.name.trim(),
      description: form.description.trim() || null,
      defaultTarget: form.defaultTarget === '' ? null : Number(form.defaultTarget),
    };
    try {
      const saved = editing ? await api.updateKpiDefinition(editing.id, input) : await api.createKpiDefinition(input);
      toast(t(editing ? 'kpis.builder.updated' : 'kpis.builder.created'));
      onSaved(saved);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t(editing ? 'kpis.builder.edit' : 'kpis.builder.new')}
      size="xl"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" form="kpi-form" disabled={busy}>{busy ? t('common.saving') : t('common.save')}</Button>
        </>
      }
    >
      <form id="kpi-form" onSubmit={save} className="grid gap-4 sm:grid-cols-2">
        {error ? <Callout tone="danger" role="alert" className="sm:col-span-2">{error}</Callout> : null}
        {!editing ? (
          <fieldset className="sm:col-span-2">
            <legend className="mb-2 text-sm font-semibold">{t('kpis.builder.presets')}</legend>
            <div className="flex flex-wrap gap-2">
              {KPI_PRESETS.map((p) => (
                <Button key={p.key} type="button" size="sm" variant="outline" onClick={() => applyPreset(p.key)}>
                  {t(`kpis.builder.preset.${p.key}` as 'common.save')}
                </Button>
              ))}
            </div>
          </fieldset>
        ) : null}
        <Field label={t('kpis.builder.name')} required>
          {(p) => <Input {...p} required minLength={2} maxLength={80} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />}
        </Field>
        <Field label={t('kpis.builder.metric')} required hint={t(`kpis.metricHelp.${form.metric}`)}>
          {(p) => (
            <Select {...p} value={form.metric} onChange={(e) => setMetric(e.target.value as KpiMetric)}>
              {KPI_METRICS.map((m) => (
                <option key={m} value={m}>{t(`kpis.metric.${m}`)}</option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('kpis.builder.description')} className="sm:col-span-2">
          {(p) => <Input {...p} maxLength={500} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />}
        </Field>

        <fieldset className="grid gap-3 rounded-md border border-line p-3 sm:col-span-2">
          <legend className="px-1 text-sm font-semibold">{t('kpis.builder.filters')}</legend>
          {info.filters.length === 0 ? <p className="text-sm text-ink-muted">{t('kpis.builder.noFilters')}</p> : null}
          {info.filters.map((key) => {
            if (key === 'workDays') {
              const days = form.filters.workDays ?? [...DEFAULT_WORK_DAYS];
              return (
                <div key={key}>
                  <p className="mb-1 text-sm font-semibold">{t('kpis.builder.workDays')}</p>
                  <div className="flex flex-wrap gap-3">
                    {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                      <label key={d} className="flex items-center gap-1.5 text-sm">
                        <Checkbox checked={days.includes(d)} onChange={() => setFilter('workDays', days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort())} />
                        {t(`kpis.builder.weekday.${d}` as 'common.save')}
                      </label>
                    ))}
                  </div>
                </div>
              );
            }
            if (key === 'includeLicenses' || key === 'criticalOnly') {
              return (
                <label key={key} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={!!form.filters[key]} onChange={(e) => setFilter(key, e.target.checked)} />
                  {t(`kpis.builder.${key}`)}
                </label>
              );
            }
            const def = FILTER_VALUES[key as ListFilter];
            const selected = (form.filters[key as ListFilter] as string[] | undefined) ?? [];
            return (
              <div key={key}>
                <p className="mb-1 text-sm font-semibold">
                  {t(`kpis.builder.filter.${key as ListFilter}`)} <span className="font-normal text-ink-muted">({selected.length ? selected.length : t('kpis.builder.allValues')})</span>
                </p>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {def.values.map((v) => (
                    <label key={v} className="flex items-center gap-1.5 text-sm">
                      <Checkbox checked={selected.includes(v)} onChange={() => toggle(key as ListFilter, v)} />
                      {t(def.label(v) as 'common.save')}
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
        </fieldset>

        <Field label={t('kpis.builder.normalizer')}>
          {(p) => (
            <Select {...p} value={form.normalizer} onChange={(e) => setForm((f) => ({ ...f, normalizer: e.target.value as typeof f.normalizer }))}>
              {info.normalizers.map((n) => (
                <option key={n} value={n}>{t(`kpis.normalizer.${n}`)}</option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('kpis.builder.periodLabel')}>
          {(p) => (
            <Select {...p} value={form.period} onChange={(e) => setForm((f) => ({ ...f, period: e.target.value as typeof f.period }))}>
              {KPI_PERIODS.map((x) => (
                <option key={x} value={x}>{t(`kpis.period.${x}`)}</option>
              ))}
            </Select>
          )}
        </Field>
        <fieldset className="sm:col-span-2">
          <legend className="mb-1 text-sm font-semibold">{t('kpis.builder.directionLabel')}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {KPI_DIRECTIONS.map((d) => (
              <label key={d} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-md border-2 px-3 py-2 ${form.direction === d ? 'border-ink bg-sunken' : 'border-line'}`}>
                <input type="radio" name="direction" className="size-5 accent-[var(--color-ink)]" checked={form.direction === d} onChange={() => setForm((f) => ({ ...f, direction: d }))} />
                <span className="font-semibold">{t(`kpis.direction.${d}`)}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <Field label={t('kpis.builder.tolerance')} hint={t('kpis.builder.toleranceHint')}>
          {(p) => <Input {...p} type="number" min={0} max={100} step={1} required value={form.tolerancePct} onChange={(e) => setForm((f) => ({ ...f, tolerancePct: Number(e.target.value) }))} />}
        </Field>
        <Field label={t('kpis.builder.defaultTarget')} hint={t('kpis.builder.defaultTargetHint')}>
          {(p) => <Input {...p} type="number" min={0} step="any" value={form.defaultTarget} onChange={(e) => setForm((f) => ({ ...f, defaultTarget: e.target.value }))} />}
        </Field>
      </form>
    </Dialog>
  );
}

/** Asignar el KPI a un supervisor (con su meta y, si se quiere, solo uno de sus grupos) y editar o quitar las metas. */
export function KpiAssignDialog({
  definition,
  supervisors,
  groups,
  onClose,
  onChanged,
}: {
  definition: KpiDefinition | null;
  supervisors: User[];
  groups: VehicleGroup[];
  onClose(): void;
  onChanged(d: KpiDefinition): void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [form, setForm] = useState({ supervisorId: '', groupId: '', target: '' });
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!definition) return;
    setError(null);
    setForm({ supervisorId: '', groupId: '', target: definition.defaultTarget === null ? '' : String(definition.defaultTarget) });
    setTargets(Object.fromEntries(definition.assignments.map((a) => [a.id, String(a.target)])));
  }, [definition]);

  const run = async (fn: () => Promise<KpiDefinition>, message: string) => {
    setBusy(true);
    setError(null);
    try {
      onChanged(await fn());
      toast(message);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!definition) return;
    void run(async () => {
      const d = await api.assignKpi(definition.id, { supervisorId: form.supervisorId, groupId: form.groupId || null, target: Number(form.target) });
      setForm((x) => ({ ...x, supervisorId: '', groupId: '' }));
      setTargets(Object.fromEntries(d.assignments.map((a) => [a.id, String(a.target)])));
      return d;
    }, t('kpis.builder.assigned'));
  };

  return (
    <Dialog open={definition !== null} onOpenChange={(o) => !o && onClose()} title={definition ? t('kpis.builder.assignTitle', { name: definition.name }) : ''} description={t('kpis.builder.assignHelp')} size="lg">
      {definition ? (
        <div className="grid gap-4">
          {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
          {definition.assignments.length ? (
            <ul className="grid gap-2">
              {definition.assignments.map((a) => (
                <li key={a.id} className="grid items-end gap-2 rounded-md border border-line p-3 sm:grid-cols-[minmax(0,1fr)_10rem_auto_auto]">
                  <span>
                    <span className="block font-semibold">{a.supervisorName}</span>
                    <span className="text-xs text-ink-muted">{a.groupName ?? t('kpis.wholeScope')}</span>
                  </span>
                  <Field label={t('kpis.target')}>
                    {(p) => <Input {...p} type="number" min={0} step="any" value={targets[a.id] ?? ''} onChange={(e) => setTargets((x) => ({ ...x, [a.id]: e.target.value }))} />}
                  </Field>
                  <Button size="sm" variant="outline" disabled={busy || targets[a.id] === String(a.target) || targets[a.id] === ''} onClick={() => void run(() => api.updateKpiAssignment(a.id, { target: Number(targets[a.id]) }), t('kpis.builder.assigned'))}>
                    {t('common.save')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    aria-label={`${t('kpis.builder.unassign')}: ${a.supervisorName}`}
                    onClick={() =>
                      void run(async () => {
                        await api.unassignKpi(a.id);
                        return { ...definition, assignments: definition.assignments.filter((x) => x.id !== a.id) };
                      }, t('kpis.builder.unassigned'))
                    }
                  >
                    <X aria-hidden="true" />
                    {t('kpis.builder.unassign')}
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink-muted">{t('kpis.builder.noAssignments')}</p>
          )}
          <form onSubmit={add} className="grid items-end gap-3 rounded-md bg-sunken p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_9rem_auto]">
            <Field label={t('kpis.supervisor')} required>
              {(p) => (
                <Select {...p} required value={form.supervisorId} onChange={(e) => setForm((x) => ({ ...x, supervisorId: e.target.value }))}>
                  <option value="">{t('kpis.builder.pick')}</option>
                  {supervisors.map((u) => (
                    <option key={u.id} value={u.id}>{fullName(u)}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('kpis.group')}>
              {(p) => (
                <Select {...p} value={form.groupId} onChange={(e) => setForm((x) => ({ ...x, groupId: e.target.value }))}>
                  <option value="">{t('kpis.wholeScope')}</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={`${t('kpis.target')} (${t(`kpis.unit.${definition.unit}`)}${definition.normalizer === 'NONE' ? '' : t(`kpis.normalizerSuffix.${definition.normalizer}`)})`} required>
              {(p) => <Input {...p} type="number" min={0} step="any" required value={form.target} onChange={(e) => setForm((x) => ({ ...x, target: e.target.value }))} />}
            </Field>
            <Button type="submit" disabled={busy}>
              <UserPlus aria-hidden="true" />
              {t('kpis.builder.assign')}
            </Button>
          </form>
        </div>
      ) : null}
    </Dialog>
  );
}

/** Lista de KPI del gerente con sus metas por supervisor. */
export function KpiBuilder({
  definitions,
  loading,
  supervisors,
  groups,
  currency,
  reload,
}: {
  definitions: KpiDefinition[] | null;
  loading: boolean;
  supervisors: User[];
  groups: VehicleGroup[];
  currency: string;
  reload(): void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const fmt = useKpiFormat(currency);
  const filtersText = useFiltersText();
  const [editing, setEditing] = useState<KpiDefinition | null>(null);
  const [creating, setCreating] = useState(false);
  const [assigning, setAssigning] = useState<KpiDefinition | null>(null);
  const [archiving, setArchiving] = useState<KpiDefinition | null>(null);
  const [busy, setBusy] = useState(false);

  const archive = async () => {
    if (!archiving) return;
    setBusy(true);
    try {
      await api.archiveKpiDefinition(archiving.id);
      toast(t('kpis.builder.archived'));
      setArchiving(null);
      reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        {supervisors.length === 0 ? <Callout tone="warn">{t('kpis.noSupervisors')}</Callout> : <span />}
        <Button onClick={() => setCreating(true)}>
          <Plus aria-hidden="true" />
          {t('kpis.builder.new')}
        </Button>
      </div>
      {loading && !definitions ? <Spinner /> : null}
      {definitions && !definitions.length ? <EmptyState>{t('kpis.emptyAdmin')}</EmptyState> : null}
      <ul className="grid gap-4 lg:grid-cols-2">
        {(definitions ?? []).map((d) => {
          const filters = filtersText(d.filters);
          return (
            <li key={d.id}>
              <Card className="h-full">
                <CardBody className="grid gap-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="flex items-center gap-2 text-lg font-semibold">
                        <Target aria-hidden="true" className="size-5" />
                        {d.name}
                      </h3>
                      {d.description ? <p className="text-sm text-ink-muted">{d.description}</p> : null}
                    </div>
                    <span className="flex flex-wrap gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(d)}>
                        <Pencil aria-hidden="true" />
                        {t('common.edit')}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setArchiving(d)}>
                        <Trash2 aria-hidden="true" />
                        {t('kpis.builder.archive')}
                      </Button>
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Badge tone="info">{t(`kpis.metric.${d.metric}`)}</Badge>
                    {d.normalizer !== 'NONE' ? <Badge>{t(`kpis.normalizer.${d.normalizer}`)}</Badge> : null}
                    <Badge>{t(`kpis.period.${d.period}`)}</Badge>
                    <Badge>{t(`kpis.direction.${d.direction}`)}</Badge>
                    <Badge>{t('kpis.tolerance', { pct: d.tolerancePct })}</Badge>
                  </div>
                  {filters ? <p className="text-sm text-ink-muted">{filters}</p> : null}
                  <div>
                    <p className="mb-1 text-sm font-semibold">{t('kpis.supervisors')}</p>
                    {d.assignments.length ? (
                      <ul className="grid gap-1 text-sm">
                        {d.assignments.map((a) => (
                          <li key={a.id} className="flex flex-wrap justify-between gap-2 border-b border-line pb-1 last:border-0">
                            <span>
                              {a.supervisorName}
                              <span className="text-ink-muted"> · {a.groupName ?? t('kpis.wholeScope')}</span>
                            </span>
                            <span className="tabular-nums">{t('kpis.target')}: {fmt.value(a.target, d.unit, d.normalizer)}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-sm text-ink-muted">{t('kpis.builder.noAssignments')}</p>
                    )}
                  </div>
                  <div>
                    <Button size="sm" variant="outline" disabled={!supervisors.length} onClick={() => setAssigning(d)}>
                      <UserPlus aria-hidden="true" />
                      {t('kpis.builder.assign')}
                    </Button>
                  </div>
                </CardBody>
              </Card>
            </li>
          );
        })}
      </ul>

      <KpiDefinitionDialog
        open={creating || editing !== null}
        editing={editing}
        onClose={() => {
          setCreating(false);
          setEditing(null);
        }}
        onSaved={(d) => {
          const wasNew = creating;
          setCreating(false);
          setEditing(null);
          reload();
          if (wasNew && supervisors.length) setAssigning(d);
        }}
      />
      <KpiAssignDialog
        definition={assigning}
        supervisors={supervisors}
        groups={groups}
        onClose={() => setAssigning(null)}
        onChanged={(d) => {
          setAssigning(d);
          reload();
        }}
      />
      <ConfirmDialog
        open={archiving !== null}
        onOpenChange={(o) => !o && setArchiving(null)}
        title={t('kpis.builder.archiveTitle')}
        description={t('kpis.builder.archiveBody')}
        confirmLabel={t('kpis.builder.archive')}
        cancelLabel={t('common.back')}
        destructive
        busy={busy}
        onConfirm={() => void archive()}
      />
    </>
  );
}
