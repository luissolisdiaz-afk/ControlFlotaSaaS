import { BREAKDOWN_DIMENSIONS, KPI_CHART_KINDS, KPI_DASHBOARD_LIMITS, KPI_PERIODS, KPI_WIDGET_TYPES } from '@kpis/kpi-rules';
import { ArrowDown, ArrowUp, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useUnsavedChangesWarning } from '@/hooks/use-unsaved-changes';
import type { BreakdownDimension, KpiChartKind, KpiPeriod, KpiWidget, KpiWidgetType } from '@/lib/api';

interface Option {
  id: string;
  name: string;
}

const newId = () => `w${Math.random().toString(36).slice(2, 9)}`;

/** Lista de casillas "Todos / algunos" para elegir KPI o supervisores de un bloque. */
function MultiPick({ legend, options, value, onChange, allLabel }: { legend: string; options: Option[]; value: string[]; onChange(v: string[]): void; allLabel: string }) {
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-semibold">{legend}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        <label className="flex items-center gap-1.5 text-sm">
          <Checkbox checked={value.length === 0} onChange={() => onChange([])} />
          {allLabel}
        </label>
        {options.map((o) => (
          <label key={o.id} className="flex items-center gap-1.5 text-sm">
            <Checkbox checked={value.includes(o.id)} onChange={() => onChange(value.includes(o.id) ? value.filter((x) => x !== o.id) : [...value, o.id])} />
            {o.name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Editor del dashboard: la persona elige los bloques, su orden, ancho, título y qué KPI y
 * supervisores muestra cada uno. Se guarda por usuario.
 */
export function KpiDashboardEditor({
  initial,
  kpis,
  supervisors,
  manager,
  title,
  help,
  onSave,
  onReset,
  onCancel,
}: {
  initial: KpiWidget[];
  kpis: Option[];
  supervisors: Option[];
  /** true = dashboard con varios supervisores (tabla y filtro por supervisor). */
  manager: boolean;
  title?: string;
  help?: string;
  onSave(widgets: KpiWidget[]): Promise<void>;
  onReset(): Promise<void>;
  onCancel?(): void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [widgets, setWidgets] = useState<KpiWidget[]>(() => structuredClone(initial));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const savedSnapshot = useRef(JSON.stringify(initial));
  useUnsavedChangesWarning(JSON.stringify(widgets) !== savedSnapshot.current);
  const types = KPI_WIDGET_TYPES.filter((x) => manager || x !== 'SUPERVISOR_TABLE');

  const update = (i: number, patch: Partial<KpiWidget>) => setWidgets((ws) => ws.map((w, k) => (k === i ? { ...w, ...patch } : w)));
  const move = (i: number, d: -1 | 1) =>
    setWidgets((ws) => {
      const next = [...ws];
      [next[i], next[i + d]] = [next[i + d]!, next[i]!];
      return next;
    });
  const add = (type: KpiWidgetType) =>
    setWidgets((ws) => [
      ...ws,
      {
        id: newId(),
        type,
        title: null,
        width: ['BAR', 'TREND', 'STATUS_DONUT', 'BREAKDOWN'].includes(type) ? 'HALF' : 'FULL',
        definitionIds: type === 'BAR' || type === 'TREND' ? kpis.slice(0, 1).map((k) => k.id) : [],
        supervisorIds: [],
        periods: 6,
        chart: 'DONUT',
        dimension: type === 'BREAKDOWN' ? 'EXPENSE_BY_CATEGORY' : null,
        period: 'MONTHLY',
      },
    ]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSave(widgets.map((w) => ({ ...w, title: w.title?.trim() || null })));
      savedSnapshot.current = JSON.stringify(widgets);
      toast(t('kpis.editor.saved'));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const reset = async () => {
    setBusy(true);
    try {
      await onReset();
      toast(t('kpis.editor.resetDone'));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="mb-6 border-2 border-ink">
      <CardHeader>
        <CardTitle>{title ?? t('kpis.editor.title')}</CardTitle>
        <p className="text-sm text-ink-muted">{help ?? t('kpis.editor.help')}</p>
      </CardHeader>
      <CardBody className="grid gap-4">
        {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
        {!widgets.length ? <Callout tone="warn">{t('kpis.editor.empty')}</Callout> : null}
        <ol className="grid gap-3">
          {widgets.map((w, i) => {
            const single = w.type === 'BAR' || w.type === 'TREND';
            return (
              <li key={w.id} className="grid gap-3 rounded-md border border-line bg-surface p-3">
                <div className="flex flex-wrap items-end gap-3">
                  <span className="pb-3 font-display text-lg font-semibold tabular-nums text-ink-muted">{i + 1}</span>
                  <Field label={t('kpis.editor.type')} className="min-w-52 flex-1">
                    {(p) => (
                      <Select
                        {...p}
                        value={w.type}
                        onChange={(e) => {
                          const type = e.target.value as KpiWidgetType;
                          const needsOne = type === 'BAR' || type === 'TREND';
                          update(i, { type, dimension: type === 'BREAKDOWN' ? (w.dimension ?? 'EXPENSE_BY_CATEGORY') : w.dimension, definitionIds: needsOne ? (w.definitionIds.length ? w.definitionIds.slice(0, 1) : kpis.slice(0, 1).map((k) => k.id)) : w.definitionIds });
                        }}
                      >
                        {types.map((x) => (
                          <option key={x} value={x}>{t(`kpis.widget.${x}`)}</option>
                        ))}
                      </Select>
                    )}
                  </Field>
                  <Field label={t('kpis.editor.blockTitle')} className="min-w-52 flex-1">
                    {(p) => <Input {...p} maxLength={80} value={w.title ?? ''} placeholder={w.type === 'BREAKDOWN' && w.dimension ? t(`kpis.dimension.${w.dimension}`) : t(`kpis.widget.${w.type}`)} onChange={(e) => update(i, { title: e.target.value })} />}
                  </Field>
                  <Field label={t('kpis.editor.width')} className="w-36">
                    {(p) => (
                      <Select {...p} value={w.width} onChange={(e) => update(i, { width: e.target.value as KpiWidget['width'] })}>
                        <option value="FULL">{t('kpis.editor.widthFULL')}</option>
                        <option value="HALF">{t('kpis.editor.widthHALF')}</option>
                      </Select>
                    )}
                  </Field>
                  <span className="flex gap-1 pb-0.5">
                    <Button size="icon" variant="ghost" aria-label={t('kpis.editor.up')} disabled={i === 0} onClick={() => move(i, -1)}>
                      <ArrowUp aria-hidden="true" />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={t('kpis.editor.down')} disabled={i === widgets.length - 1} onClick={() => move(i, 1)}>
                      <ArrowDown aria-hidden="true" />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={t('kpis.editor.remove')} onClick={() => setWidgets((ws) => ws.filter((_, k) => k !== i))}>
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </span>
                </div>
                <p className="text-xs text-ink-muted">{t(`kpis.widget.help.${w.type}`)}</p>
                {w.type === 'STATUS_DONUT' || w.type === 'BREAKDOWN' ? (
                  <div className="flex flex-wrap gap-3">
                    {w.type === 'BREAKDOWN' ? (
                      <Field label={t('kpis.editor.dimension')} className="min-w-60 flex-1">
                        {(p) => (
                          <Select {...p} required value={w.dimension ?? ''} onChange={(e) => update(i, { dimension: e.target.value as BreakdownDimension })}>
                            {BREAKDOWN_DIMENSIONS.map((d) => (
                              <option key={d} value={d}>{t(`kpis.dimension.${d}`)}</option>
                            ))}
                          </Select>
                        )}
                      </Field>
                    ) : null}
                    <Field label={t('kpis.editor.chart')} className="w-40">
                      {(p) => (
                        <Select {...p} value={w.chart ?? 'DONUT'} onChange={(e) => update(i, { chart: e.target.value as KpiChartKind })}>
                          {KPI_CHART_KINDS.map((c) => (
                            <option key={c} value={c}>{t(`kpis.chart.${c}`)}</option>
                          ))}
                        </Select>
                      )}
                    </Field>
                    {w.type === 'BREAKDOWN' && w.dimension !== 'VEHICLES_BY_STATUS' ? (
                      <Field label={t('kpis.builder.periodLabel')} className="w-40">
                        {(p) => (
                          <Select {...p} value={w.period ?? 'MONTHLY'} onChange={(e) => update(i, { period: e.target.value as KpiPeriod })}>
                            {KPI_PERIODS.map((x) => (
                              <option key={x} value={x}>{t(`kpis.period.${x}`)}</option>
                            ))}
                          </Select>
                        )}
                      </Field>
                    ) : null}
                    {w.type === 'BREAKDOWN' && manager ? (
                      <Field label={t('kpis.editor.scope')} className="min-w-52 flex-1">
                        {(p) => (
                          <Select {...p} value={w.supervisorIds[0] ?? ''} onChange={(e) => update(i, { supervisorIds: e.target.value ? [e.target.value] : [] })}>
                            <option value="">{t('kpis.editor.wholeCompany')}</option>
                            {supervisors.map((o) => (
                              <option key={o.id} value={o.id}>{t('kpis.breakdown.zoneOf', { name: o.name })}</option>
                            ))}
                          </Select>
                        )}
                      </Field>
                    ) : null}
                  </div>
                ) : null}
                {single ? (
                  <div className="flex flex-wrap gap-3">
                    <Field label={t('kpis.editor.kpiOne')} className="min-w-60 flex-1">
                      {(p) => (
                        <Select {...p} required value={w.definitionIds[0] ?? ''} onChange={(e) => update(i, { definitionIds: e.target.value ? [e.target.value] : [] })}>
                          <option value="">{t('kpis.builder.pick')}</option>
                          {kpis.map((k) => (
                            <option key={k.id} value={k.id}>{k.name}</option>
                          ))}
                        </Select>
                      )}
                    </Field>
                    {w.type === 'TREND' ? (
                      <Field label={t('kpis.editor.periods')} className="w-40">
                        {(p) => (
                          <Input
                            {...p}
                            type="number"
                            min={KPI_DASHBOARD_LIMITS.periods.min}
                            max={KPI_DASHBOARD_LIMITS.periods.max}
                            value={w.periods}
                            onChange={(e) => update(i, { periods: Math.min(KPI_DASHBOARD_LIMITS.periods.max, Math.max(KPI_DASHBOARD_LIMITS.periods.min, Number(e.target.value) || 6)) })}
                          />
                        )}
                      </Field>
                    ) : null}
                  </div>
                ) : w.type !== 'SUMMARY' && w.type !== 'BREAKDOWN' ? (
                  <MultiPick legend={t('kpis.editor.kpis')} options={kpis} value={w.definitionIds} onChange={(definitionIds) => update(i, { definitionIds })} allLabel={t('kpis.editor.kpisAll')} />
                ) : null}
                {manager && w.type !== 'BREAKDOWN' ? (
                  <MultiPick legend={t('kpis.supervisors')} options={supervisors} value={w.supervisorIds} onChange={(supervisorIds) => update(i, { supervisorIds })} allLabel={t('kpis.editor.supervisorsAll')} />
                ) : null}
              </li>
            );
          })}
        </ol>
        <div className="flex flex-wrap gap-2">
          {types.map((x) => (
            <Button key={x} size="sm" variant="outline" disabled={widgets.length >= KPI_DASHBOARD_LIMITS.widgets} onClick={() => add(x)}>
              <Plus aria-hidden="true" />
              {t(`kpis.widget.${x}`)}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap justify-between gap-2 border-t border-line pt-4">
          <Button variant="ghost" disabled={busy} onClick={() => void reset()}>
            <RotateCcw aria-hidden="true" />
            {t('kpis.editor.reset')}
          </Button>
          <span className="flex gap-2">
            {onCancel ? <Button variant="outline" onClick={onCancel}>{t('kpis.editor.cancel')}</Button> : null}
            <Button disabled={busy || !widgets.length} onClick={() => void save()}>{busy ? t('common.saving') : t('kpis.editor.save')}</Button>
          </span>
        </div>
      </CardBody>
    </Card>
  );
}
