import { complianceScore } from '@kpis/kpi-rules';
import { Award } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Callout } from '@/components/ui/callout';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useResource } from '@/hooks/use-resource';
import { api, type BreakdownDimension, type BreakdownSlice, type KpiResult, type KpiResults, type KpiStatus, type KpiWidget } from '@/lib/api';
import { cn } from '@/lib/utils';
import { KpiStatusBadge, STATUS_BAR, useKpiFormat } from './kpi-format';
import { colorFor, PieChart } from './pie-chart';

interface WidgetProps {
  widget: KpiWidget;
  data: KpiResults;
  /** Vista del gerente (varios supervisores) o del propio supervisor. */
  manager: boolean;
  onOpen(result: KpiResult): void;
}

/** Resultados que muestra un bloque según sus filtros de KPI y supervisores. */
function pick(data: KpiResults, w: KpiWidget, onlyFirstKpi = false) {
  const kpis = onlyFirstKpi ? w.definitionIds.slice(0, 1) : w.definitionIds;
  return data.results.filter((r) => (!kpis.length || kpis.includes(r.definitionId)) && (!w.supervisorIds.length || w.supervisorIds.includes(r.supervisorId)));
}

const label = (r: KpiResult) => (r.groupName ? `${r.supervisorName} · ${r.groupName}` : r.supervisorName);

function ProgressBar({ result }: { result: KpiResult }) {
  // Barra del valor contra la meta (la meta queda en el 80 % del ancho para dejar ver el exceso).
  const max = Math.max(result.target, result.projected ?? 0, result.value ?? 0) * 1.25 || 1;
  const pct = (n: number | null) => `${Math.min(100, Math.max(0, ((n ?? 0) / max) * 100))}%`;
  return (
    <div className="relative h-2.5 rounded-full bg-sunken" aria-hidden="true">
      {result.projected !== null ? <div className="absolute inset-y-0 left-0 rounded-full bg-line" style={{ width: pct(result.projected) }} /> : null}
      <div className={cn('absolute inset-y-0 left-0 rounded-full', STATUS_BAR[result.status])} style={{ width: pct(result.value) }} />
      <div className="absolute -inset-y-1 w-0.5 bg-ink" style={{ left: pct(result.target) }} />
    </div>
  );
}

export function KpiSummaryWidget({ widget, data, manager }: WidgetProps) {
  const { t } = useTranslation();
  const results = pick(data, widget);
  const count = (s: KpiStatus) => results.filter((r) => r.status === s).length;
  const sups = data.supervisors.filter((s) => !widget.supervisorIds.length || widget.supervisorIds.includes(s.supervisorId));
  const ranked = [...sups].sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  return (
    <div className="grid gap-4">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(['MET', 'AT_RISK', 'MISSED', 'NO_DATA'] as const).map((s) => (
          <div key={s} className="rounded-md border border-line bg-surface p-3">
            <dt className="mb-1"><KpiStatusBadge status={s} /></dt>
            <dd className="font-display text-3xl font-semibold tabular-nums">{count(s)}</dd>
          </div>
        ))}
      </dl>
      {manager && ranked.length ? (
        <div>
          <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-ink-muted">
            <Award aria-hidden="true" className="size-4" />
            {t('kpis.widget.ranking')}
          </h3>
          <ol className="grid gap-2">
            {ranked.map((s, i) => (
              <li key={s.supervisorId} className="grid grid-cols-[2rem_minmax(0,1fr)_4rem] items-center gap-3">
                <span className="text-right font-semibold tabular-nums text-ink-muted">{i + 1}</span>
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{s.name}</span>
                  <span className="block text-xs text-ink-muted">
                    {s.groups.length ? `${s.groups.join(', ')} · ` : ''}
                    {t('kpis.counts', { met: s.met, atRisk: s.atRisk, missed: s.missed })}
                  </span>
                  <span className="mt-1 block h-2 rounded-full bg-sunken" aria-hidden="true">
                    <span className="block h-2 rounded-full bg-ink" style={{ width: `${s.score ?? 0}%` }} />
                  </span>
                </span>
                <span className="text-right font-display text-xl font-semibold tabular-nums" title={t('kpis.scoreHelp')}>
                  {s.score === null ? '—' : `${s.score} %`}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </div>
  );
}

export function KpiScorecardsWidget({ widget, data, manager, onOpen }: WidgetProps) {
  const { t } = useTranslation();
  const f = useKpiFormat(data.currency);
  const results = pick(data, widget);
  const byKpi = useMemo(() => {
    const map = new Map<string, KpiResult[]>();
    for (const r of results) map.set(r.definitionId, [...(map.get(r.definitionId) ?? []), r]);
    return [...map.values()];
  }, [results]);
  if (!byKpi.length) return <p className="text-ink-muted">{t('kpis.widget.noResults')}</p>;
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {byKpi.map((rows) => {
        const first = rows[0]!;
        const met = rows.filter((r) => r.status === 'MET').length;
        return (
          <li key={first.definitionId} className="rounded-md border border-line bg-surface p-4">
            <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="font-semibold">{first.definitionName}</h3>
                <p className="text-xs text-ink-muted">
                  {t(`kpis.period.${first.period.kind}`)} · {f.period(first.period)}
                </p>
              </div>
              {manager ? <span className="text-sm font-semibold tabular-nums">{met}/{rows.length} {t('kpis.status.MET').toLowerCase()}</span> : null}
            </div>
            <ul className="grid gap-3">
              {rows.map((r) => (
                <li key={r.assignmentId}>
                  <button type="button" onClick={() => onOpen(r)} className="grid w-full cursor-pointer gap-1.5 rounded-md p-1 text-left hover:bg-sunken focus-visible:bg-sunken">
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-semibold">{manager ? label(r) : (r.groupName ?? t('kpis.wholeScope'))}</span>
                      <KpiStatusBadge status={r.status} />
                    </span>
                    <ProgressBar result={r} />
                    <span className="flex flex-wrap justify-between gap-2 text-xs text-ink-muted tabular-nums">
                      <span>
                        <strong className="text-sm text-ink">{f.value(r.value, r.unit, r.normalizer)}</strong>
                        {r.projected !== null ? ` · ${t('kpis.projectedShort', { value: f.value(r.projected, r.unit, r.normalizer) })}` : ''}
                      </span>
                      <span>{t('kpis.target')}: {f.value(r.target, r.unit, r.normalizer)}</span>
                    </span>
                    {r.noDataReason ? <span className="text-xs text-ink-muted">{t(`kpis.noData.${r.noDataReason}`)}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          </li>
        );
      })}
    </ul>
  );
}

export function KpiSupervisorTableWidget({ widget, data, onOpen }: WidgetProps) {
  const { t } = useTranslation();
  const f = useKpiFormat(data.currency);
  const results = pick(data, widget);
  const kpis = [...new Map(results.map((r) => [r.definitionId, r.definitionName])).entries()];
  const sups = data.supervisors.filter((s) => (!widget.supervisorIds.length || widget.supervisorIds.includes(s.supervisorId)) && results.some((r) => r.supervisorId === s.supervisorId));
  if (!kpis.length) return <p className="text-ink-muted">{t('kpis.widget.noResults')}</p>;
  return (
    <Table label={widget.title ?? t('kpis.widget.SUPERVISOR_TABLE')}>
      <thead>
        <tr>
          <Th>{t('kpis.supervisor')}</Th>
          <Th className="text-right">{t('kpis.score')}</Th>
          {kpis.map(([id, name]) => (
            <Th key={id}>{name}</Th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sups.map((s) => (
          <Tr key={s.supervisorId}>
            <Td className="font-semibold">
              {s.name}
              {s.groups.length ? <span className="block text-xs font-normal text-ink-muted">{s.groups.join(', ')}</span> : null}
            </Td>
            <Td className="text-right font-semibold tabular-nums">{s.score === null ? '—' : `${s.score} %`}</Td>
            {kpis.map(([id]) => {
              const cells = results.filter((r) => r.supervisorId === s.supervisorId && r.definitionId === id);
              return (
                <Td key={id}>
                  {cells.length ? (
                    <span className="grid gap-1.5">
                      {cells.map((r) => (
                        <button key={r.assignmentId} type="button" onClick={() => onOpen(r)} className="grid cursor-pointer justify-items-start gap-0.5 rounded p-1 text-left hover:bg-sunken focus-visible:bg-sunken">
                          <KpiStatusBadge status={r.status} />
                          <span className="text-sm tabular-nums">
                            {f.value(r.value, r.unit, r.normalizer)} <span className="text-ink-muted">/ {f.value(r.target, r.unit, r.normalizer)}</span>
                          </span>
                          {r.groupName ? <span className="text-xs text-ink-muted">{r.groupName}</span> : null}
                        </button>
                      ))}
                    </span>
                  ) : (
                    <span className="text-ink-muted">—</span>
                  )}
                </Td>
              );
            })}
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}

export function KpiBarWidget({ widget, data, onOpen }: WidgetProps) {
  const { t } = useTranslation();
  const f = useKpiFormat(data.currency);
  if (!widget.definitionIds.length) return <p className="text-ink-muted">{t('kpis.widget.noKpi')}</p>;
  const rows = pick(data, widget, true);
  if (!rows.length) return <p className="text-ink-muted">{t('kpis.widget.noResults')}</p>;
  const first = rows[0]!;
  return (
    <figure>
      <figcaption className="mb-3 text-xs text-ink-muted">
        {first.definitionName} · {t(`kpis.direction.${first.direction}`)} · {f.period(first.period)}
      </figcaption>
      <ul className="grid gap-3">
        {rows.map((r) => (
          <li key={r.assignmentId}>
            <button type="button" onClick={() => onOpen(r)} className="grid w-full cursor-pointer gap-1 rounded p-1 text-left hover:bg-sunken focus-visible:bg-sunken">
              <span className="flex flex-wrap justify-between gap-2 text-sm">
                <span className="font-semibold">{label(r)}</span>
                <span className="tabular-nums">
                  {f.value(r.value, r.unit, r.normalizer)} <span className="text-ink-muted">/ {f.value(r.target, r.unit, r.normalizer)}</span>
                </span>
              </span>
              <ProgressBar result={r} />
              <span className="sr-only">{t(`kpis.status.${r.status}`)}</span>
            </button>
          </li>
        ))}
      </ul>
    </figure>
  );
}

/** Mini barras por período, coloreadas por estado, con la meta marcada. */
function TrendRow({ assignmentId, periods, currency, title }: { assignmentId: string; periods: number; currency: string; title: string }) {
  const { t } = useTranslation();
  const f = useKpiFormat(currency);
  const hist = useResource(() => api.getKpiHistory(assignmentId, { periods }), [assignmentId, periods]);
  if (!hist.data) return hist.loading ? <Spinner /> : null;
  const h = hist.data;
  const max = Math.max(1, ...h.points.map((p) => Math.max(p.value ?? 0, p.target))) * 1.15;
  return (
    <li className="grid gap-1">
      <span className="text-sm font-semibold">{title}</span>
      <div className="relative flex h-24 items-end gap-1 border-b border-line" role="img" aria-label={h.points.map((p) => `${p.period.key}: ${f.value(p.value, h.unit)} (${t(`kpis.status.${p.status}`)})`).join('; ')}>
        {h.points.map((p) => (
          <div key={p.period.key} className="group relative flex h-full flex-1 flex-col justify-end">
            <div className={cn('mx-auto w-full max-w-10 rounded-t-[4px]', STATUS_BAR[p.status])} style={{ height: `${((p.value ?? 0) / max) * 100}%`, minHeight: p.value ? 2 : 0 }} />
            <div className="absolute inset-x-0 border-t-2 border-dashed border-ink" style={{ bottom: `${(p.target / max) * 100}%` }} />
            <span className="pointer-events-none absolute -top-7 left-1/2 z-10 hidden -translate-x-1/2 whitespace-nowrap rounded bg-asphalt px-2 py-1 text-xs text-on-asphalt group-hover:block">
              {p.period.key}: {f.value(p.value, h.unit)}
            </span>
          </div>
        ))}
      </div>
      <div className="flex gap-1 text-[0.65rem] text-ink-muted tabular-nums" aria-hidden="true">
        {h.points.map((p) => (
          <span key={p.period.key} className="flex-1 text-center">{p.period.key.slice(-3)}</span>
        ))}
      </div>
    </li>
  );
}

export function KpiTrendWidget({ widget, data, manager }: WidgetProps) {
  const { t } = useTranslation();
  if (!widget.definitionIds.length) return <p className="text-ink-muted">{t('kpis.widget.noKpi')}</p>;
  const rows = pick(data, widget, true);
  if (!rows.length) return <p className="text-ink-muted">{t('kpis.widget.noResults')}</p>;
  return (
    <div>
      <p className="mb-3 text-xs text-ink-muted">
        {rows[0]!.definitionName} · {t('kpis.target')}: <span className="inline-block w-5 border-t-2 border-dashed border-ink align-middle" aria-hidden="true" />
      </p>
      <ul className="grid gap-4 sm:grid-cols-2">
        {rows.map((r) => (
          <TrendRow key={r.assignmentId} assignmentId={r.assignmentId} periods={widget.periods} currency={data.currency} title={manager ? label(r) : (r.groupName ?? t('kpis.wholeScope'))} />
        ))}
      </ul>
    </div>
  );
}

/** Torta / dona con cuántos KPI cumplen, están en riesgo o no cumplen; al centro, el % de cumplimiento. */
export function KpiStatusDonutWidget({ widget, data }: WidgetProps) {
  const { t } = useTranslation();
  const results = pick(data, widget);
  if (!results.length) return <p className="text-ink-muted">{t('kpis.widget.noResults')}</p>;
  const statuses = ['MET', 'AT_RISK', 'MISSED', 'NO_DATA'] as const;
  const rows = statuses
    .map((s) => ({ key: s, label: t(`kpis.status.${s}`), value: results.filter((r) => r.status === s).length, color: colorFor(s, 0, true) }))
    .filter((d) => d.value > 0);
  const score = complianceScore(results.map((r) => r.status));
  return (
    <PieChart
      data={rows}
      kind={widget.chart ?? 'DONUT'}
      format={(n) => String(n)}
      centerValue={score === null ? '—' : `${score} %`}
      centerLabel={t('kpis.score')}
      label={widget.title ?? t('kpis.widget.STATUS_DONUT')}
    />
  );
}

/** Texto de una porción: código traducido, nombre de grupo/móvil, "Otros" o "Sin grupo". */
function sliceText(t: (k: string) => string, dimension: BreakdownDimension, s: BreakdownSlice): string {
  if (s.key === 'OTHER') return t('kpis.breakdown.other');
  if (s.key === 'NONE') return t(dimension === 'EXPENSE_BY_GROUP' ? 'kpis.breakdown.noGroup' : 'kpis.breakdown.general');
  if (s.label) return s.label;
  const prefix: Partial<Record<BreakdownDimension, string>> = {
    EXPENSE_BY_CATEGORY: 'expenses.category_',
    ALERTS_BY_SEVERITY: 'enums.alertSeverity',
    ALERTS_BY_SOURCE: 'enums.alertSource',
    CHECKLISTS_BY_RESULT: 'enums.submissionStatus',
    VEHICLES_BY_STATUS: 'enums.vehicleStatus',
    FINES_BY_SEVERITY: 'scoring.fine.severities',
    DRIVING_EVENTS_BY_TYPE: 'scoring.event.type',
  };
  return prefix[dimension] ? t(`${prefix[dimension]}.${s.key}`) : s.key;
}

/** Dimensiones cuyos colores tienen significado (gravedad, estado): se pintan igual que en el resto de la app. */
const SEMANTIC_DIMENSIONS: readonly BreakdownDimension[] = ['ALERTS_BY_SEVERITY', 'CHECKLISTS_BY_RESULT', 'VEHICLES_BY_STATUS', 'FINES_BY_SEVERITY'];

/** Reparto de un dato de la flota (gasto por categoría o cliente, alertas por gravedad…) en torta, dona o barras. */
export function KpiBreakdownWidget({ widget, data, manager }: WidgetProps) {
  const { t } = useTranslation();
  const dimension = widget.dimension ?? null;
  const supervisorId = manager ? widget.supervisorIds[0] : undefined;
  const res = useResource(
    () => (dimension ? api.getKpiBreakdown({ dimension, period: widget.period ?? 'MONTHLY', supervisorId }) : Promise.resolve(null)),
    [dimension, widget.period, supervisorId],
  );
  const f = useKpiFormat(res.data?.currency ?? 'CLP');
  if (!dimension) return <p className="text-ink-muted">{t('kpis.widget.noDimension')}</p>;
  if (!res.data) return res.loading ? <Spinner /> : res.error ? <Callout tone="danger">{t('kpis.breakdown.error')}</Callout> : null;
  const b = res.data;
  const semantic = SEMANTIC_DIMENSIONS.includes(dimension);
  const rows = b.slices.map((s, i) => ({ key: s.key, label: sliceText(t, dimension, s), value: s.value, color: colorFor(s.key, i, semantic) }));
  const fmt = (n: number) => (b.unit === 'CURRENCY' ? f.value(n, 'CURRENCY') : f.number(n, 0));
  return (
    <div className="grid gap-3">
      <p className="text-xs text-ink-muted">
        {b.snapshot ? t('kpis.breakdown.today') : f.period(b.period)}
        {supervisorId ? ` · ${t('kpis.breakdown.zoneOf', { name: data.supervisors.find((x) => x.supervisorId === supervisorId)?.name ?? '' })}` : ''}
      </p>
      {rows.length ? (
        <PieChart data={rows} kind={widget.chart ?? 'DONUT'} format={fmt} centerLabel={t('kpis.breakdown.total')} label={widget.title ?? t(`kpis.dimension.${dimension}`)} />
      ) : (
        <p className="text-ink-muted">{t('kpis.breakdown.empty')}</p>
      )}
    </div>
  );
}

const RENDERERS = {
  SUMMARY: KpiSummaryWidget,
  STATUS_DONUT: KpiStatusDonutWidget,
  SCORECARDS: KpiScorecardsWidget,
  SUPERVISOR_TABLE: KpiSupervisorTableWidget,
  BAR: KpiBarWidget,
  TREND: KpiTrendWidget,
  BREAKDOWN: KpiBreakdownWidget,
} as const;

export function KpiWidgetCard(props: WidgetProps) {
  const { t } = useTranslation();
  const Render = RENDERERS[props.widget.type];
  return (
    <Card className={cn(props.widget.width === 'FULL' && 'lg:col-span-2')}>
      <CardHeader>
        <CardTitle>{props.widget.title ?? (props.widget.type === 'BREAKDOWN' && props.widget.dimension ? t(`kpis.dimension.${props.widget.dimension}`) : t(`kpis.widget.${props.widget.type}`))}</CardTitle>
      </CardHeader>
      <CardBody className="overflow-x-auto">
        <Render {...props} />
      </CardBody>
    </Card>
  );
}

/** Detalle de un KPI asignado: cómo se evalúa y sus últimos períodos. */
export function KpiDetailDialog({ result, currency, onClose }: { result: KpiResult | null; currency: string; onClose(): void }) {
  const { t } = useTranslation();
  const f = useKpiFormat(currency);
  const hist = useResource(() => (result ? api.getKpiHistory(result.assignmentId, { periods: 6 }) : Promise.resolve(null)), [result?.assignmentId]);
  return (
    <Dialog open={result !== null} onOpenChange={(o) => !o && onClose()} title={result?.definitionName ?? ''} description={result ? `${label(result)} · ${f.period(result.period)}` : undefined} size="lg">
      {result ? (
        <div className="grid gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <KpiStatusBadge status={result.status} />
            <span className="text-sm text-ink-muted">
              {t(`kpis.metric.${result.metric}`)} · {t(`kpis.normalizer.${result.normalizer}`)} · {t(`kpis.direction.${result.direction}`)}
            </span>
          </div>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div className="rounded-md bg-sunken p-3">
              <dt className="text-xs uppercase tracking-wider text-ink-muted">{t('kpis.value')}</dt>
              <dd className="font-display text-2xl font-semibold tabular-nums">{f.value(result.value, result.unit, result.normalizer)}</dd>
            </div>
            <div className="rounded-md bg-sunken p-3">
              <dt className="text-xs uppercase tracking-wider text-ink-muted">{t('kpis.target')}</dt>
              <dd className="font-display text-2xl font-semibold tabular-nums">{f.value(result.target, result.unit, result.normalizer)}</dd>
            </div>
            {result.projected !== null ? (
              <div className="rounded-md bg-sunken p-3">
                <dt className="text-xs uppercase tracking-wider text-ink-muted">{t('kpis.projected')}</dt>
                <dd className="font-display text-2xl font-semibold tabular-nums">{f.value(result.projected, result.unit, result.normalizer)}</dd>
              </div>
            ) : null}
          </dl>
          <Callout tone="info">
            {t(result.direction === 'LOWER_IS_BETTER' ? 'kpis.explain.lower' : 'kpis.explain.higher', { pct: result.tolerancePct })}
            {result.inProgress && result.projected !== null ? ` ${t('kpis.explain.projection')}` : ''}
            {result.noDataReason ? ` ${t(`kpis.noData.${result.noDataReason}`)}` : ''}
          </Callout>
          <h3 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">{t('kpis.history')}</h3>
          {hist.loading && !hist.data ? <Spinner /> : null}
          {hist.data ? (
            <Table label={t('kpis.history')}>
              <thead>
                <tr>
                  <Th>{t('kpis.builder.periodLabel')}</Th>
                  <Th className="text-right">{t('kpis.value')}</Th>
                  <Th className="text-right">{t('kpis.target')}</Th>
                  <Th>{t('common.status')}</Th>
                </tr>
              </thead>
              <tbody>
                {hist.data.points.map((p) => (
                  <Tr key={p.period.key}>
                    <Td className="whitespace-nowrap">{p.period.key}</Td>
                    <Td className="text-right tabular-nums">{f.value(p.value, hist.data!.unit, result.normalizer)}</Td>
                    <Td className="text-right tabular-nums">{f.value(p.target, hist.data!.unit, result.normalizer)}</Td>
                    <Td><KpiStatusBadge status={p.status} /></Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}
