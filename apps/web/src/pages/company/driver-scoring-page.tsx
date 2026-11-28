import { ArrowDown, ArrowUp, Award, Eye, EyeOff, Gavel, Info, MapPin, Pencil, Plus, Settings2 } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { Kpi } from '@/components/domain/kpi';
import { Plate } from '@/components/domain/plate';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select, Textarea } from '@/components/ui/input';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import {
  api,
  ApiError,
  DEFAULT_DRIVER_SCORING_RULES,
  DEFAULT_FINE_SEVERITY,
  FINE_CATEGORIES,
  FINE_SEVERITIES,
  FINE_STATUSES,
  SCORING_LIMITS,
  SCORING_VEHICLE_TYPES,
  type DriverScoreRow,
  type DriverScoringRules,
  type DrivingEvent,
  type FactorResult,
  type FineCategory,
  type FineDriverSuggestion,
  type FineSeverity,
  type FineStatus,
  type ScoreBand,
  type TrafficFine,
  type Vehicle,
} from '@/lib/api';
import { formatDate, formatDateTime, formatMoney, formatMonth } from '@/lib/format';
import { cn } from '@/lib/utils';

const PERIODS = [7, 30, 90, 180] as const;
const BAND_TONE: Record<ScoreBand, BadgeTone> = { EXCELLENT: 'ok', GOOD: 'info', FAIR: 'warn', RISK: 'danger' };
const BAR_COLOR: Record<ScoreBand, string> = { EXCELLENT: 'bg-ok', GOOD: 'bg-info', FAIR: 'bg-signal', RISK: 'bg-danger' };
const bandOf = (score: number): ScoreBand => (score >= 90 ? 'EXCELLENT' : score >= 75 ? 'GOOD' : score >= 60 ? 'FAIR' : 'RISK');

/** Fecha local YYYY-MM-DD en la zona de la empresa. */
const ymd = (d: Date, tz?: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);

function useScoringError() {
  const { t, i18n } = useTranslation();
  const base = useErrorMessage();
  return (err: unknown) => {
    if (err instanceof ApiError && i18n.exists(`scoring.errors.${err.code}`)) return t(`scoring.errors.${err.code}` as 'scoring.errors.weights_all_zero');
    return base(err);
  };
}

/** Puntaje con color por banda; "Sin datos" si no hay puntaje. */
export function ScoreBadge({ score, band, large }: { score: number | null; band: ScoreBand | null; large?: boolean }) {
  const { t } = useTranslation();
  if (score === null || !band) return <Badge tone="neutral">{t('scoring.band.none')}</Badge>;
  return (
    <span className="inline-flex items-center gap-2">
      <span
        className={cn(
          'inline-flex items-center justify-center rounded-md font-display font-bold tabular-nums text-surface',
          BAR_COLOR[band],
          band === 'FAIR' && 'text-on-signal',
          large ? 'min-w-16 px-3 py-1 text-4xl' : 'min-w-11 px-2 py-0.5 text-xl',
        )}
        aria-label={t('scoring.detail.scoreOf', { score })}
      >
        {score}
      </span>
      <Badge tone={BAND_TONE[band]}>{t(`scoring.band.${band}`)}</Badge>
    </span>
  );
}

function Delta({ delta }: { delta: number | null }) {
  const { t } = useTranslation();
  if (delta === null || delta === 0) return null;
  const up = delta > 0;
  const label = t('scoring.table.delta', { delta: `${up ? '+' : ''}${delta}` });
  return (
    <span className={cn('inline-flex items-center text-xs font-semibold', up ? 'text-ok' : 'text-danger')} title={label}>
      {up ? <ArrowUp aria-hidden="true" className="size-3.5" /> : <ArrowDown aria-hidden="true" className="size-3.5" />}
      <span className="sr-only">{label}</span>
      <span aria-hidden="true">{Math.abs(delta)}</span>
    </span>
  );
}

/** Barra 0-100 de un factor, con su explicación. */
function FactorBar({ label, factor, detail, compact }: { label: string; factor: FactorResult; detail: string; compact?: boolean }) {
  const { t } = useTranslation();
  const score = factor.score;
  return (
    <div className={cn('min-w-0', compact ? 'w-32' : '')}>
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className={cn('font-semibold', compact && 'sr-only')}>{label}</span>
        <span className="tabular-nums text-ink-muted">{score === null ? '—' : Math.round(score)}</span>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-sunken" role="presentation">
        {score !== null ? <div className={cn('h-full rounded-full', BAR_COLOR[bandOf(score)])} style={{ width: `${Math.max(2, score)}%` }} /> : null}
      </div>
      {compact ? null : (
        <p className="mt-1 text-xs text-ink-muted">
          {detail}
          {factor.share > 0 ? ` · ${t('scoring.table.weight', { pct: Math.round(factor.share * 100) })}` : ''}
        </p>
      )}
    </div>
  );
}

function useFactorText() {
  const { t } = useTranslation();
  return (key: 'speeding' | 'harsh' | 'fines', r: Pick<DriverScoreRow, 'factors' | 'speedingByLevel' | 'reason'>) => {
    const f = r.factors[key];
    if (f.weight === 0) return t('scoring.factorDetail.notCounted');
    if (key === 'fines') return t('scoring.factorDetail.fines', { count: f.count, points: f.points });
    if (r.reason === 'insufficient_km') return t('scoring.factorDetail.insufficient');
    const per100 = f.per100Km ?? 0;
    if (key === 'harsh') return t('scoring.factorDetail.harsh', { count: f.count, per100 });
    return t('scoring.factorDetail.speeding', { count: f.count, light: r.speedingByLevel.LIGHT, medium: r.speedingByLevel.MEDIUM, severe: r.speedingByLevel.SEVERE, per100 });
  };
}

/**
 * Evaluación de conductores (módulo adicional del plan): ranking con puntaje 1-100, detalle por
 * conductor, multas de tránsito y eventos sin conductor. El Admin configura pesos y umbrales.
 */
export function DriverScoringPage() {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const tz = session.tenant?.timezone;
  const isAdmin = session.user.role === 'ADMIN';
  const errorOf = useScoringError();
  const factorText = useFactorText();
  const [days, setDays] = useState<number>(30);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [fineOpen, setFineOpen] = useState(false);
  const range = useMemo(() => ({ from: ymd(new Date(Date.now() - (days - 1) * 86_400_000), tz), to: ymd(new Date(), tz) }), [days, tz]);
  const overview = useResource(() => api.getDriverScoring(range), [range.from, range.to]);
  const vehicles = useResource(() => api.listVehicles(), []);
  const [finesVersion, setFinesVersion] = useState(0);
  const reload = () => {
    void overview.reload();
    setFinesVersion((v) => v + 1);
  };

  const data = overview.data;
  if (overview.loading && !data) return <Spinner />;
  if (!data) return <Callout tone="danger" role="alert">{errorOf(overview.error)}</Callout>;

  if (!data.enabled) {
    return (
      <>
        <PageHeader title={t('scoring.title')} subtitle={t('scoring.subtitle')} />
        <Callout tone="info" title={t('scoring.locked.title')}>
          <p>{t('scoring.locked.body', { plan: data.planName })}</p>
          <p className="mt-2 text-ink-muted">{t('scoring.locked.what')}</p>
        </Callout>
      </>
    );
  }

  const drivers = data.drivers;
  const fleet = (vehicles.data ?? []).filter((v) => !v.archivedAt);
  const driverOptions = drivers.map((d) => ({ id: d.driverId, name: d.name }));
  const s = data.summary;
  const fmtDay = (d: string) => formatDate(d, i18n.language, 'UTC');

  return (
    <>
      <PageHeader
        title={t('scoring.title')}
        subtitle={t('scoring.subtitle')}
        actions={
          <div className="flex flex-wrap items-end gap-2">
            <Field label={t('scoring.period.label')}>
              {(p) => (
                <Select {...p} value={days} onChange={(e) => setDays(Number(e.target.value))}>
                  {PERIODS.map((n) => (
                    <option key={n} value={n}>{t('scoring.period.days', { count: n })}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Button variant="outline" onClick={() => setFineOpen(true)}>
              <Plus aria-hidden="true" />
              {t('scoring.fine.add')}
            </Button>
            {isAdmin ? (
              <Button variant="outline" onClick={() => setSettingsOpen(true)}>
                <Settings2 aria-hidden="true" />
                {t('scoring.settings.open')}
              </Button>
            ) : null}
          </div>
        }
      />
      <p className="mb-4 text-sm text-ink-muted">{t('scoring.period.range', { from: fmtDay(data.period.from), to: fmtDay(data.period.to), finesFrom: fmtDay(data.period.finesFrom) })}</p>

      <dl className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label={t('scoring.summary.average')} value={s.average ?? '—'} tone={s.average === null ? 'neutral' : s.average >= 75 ? 'ok' : s.average >= 60 ? 'warn' : 'danger'} icon={<Award aria-hidden="true" className="size-4" />} />
        <Kpi label={t('scoring.summary.excellent')} value={s.excellent} tone="ok" />
        <Kpi label={t('scoring.summary.good')} value={s.good} />
        <Kpi label={t('scoring.summary.fair')} value={s.fair} tone={s.fair ? 'warn' : 'neutral'} />
        <Kpi label={t('scoring.summary.risk')} value={s.risk} tone={s.risk ? 'danger' : 'neutral'} />
        <Kpi label={t('scoring.summary.noData')} value={s.noData} />
      </dl>

      <Tabs defaultValue="ranking">
        <TabsList className="mb-4">
          <TabsTrigger value="ranking">{t('scoring.tabs.ranking')}</TabsTrigger>
          <TabsTrigger value="fines">{t('scoring.tabs.fines')}</TabsTrigger>
          <TabsTrigger value="unattributed">
            {t('scoring.tabs.unattributed')}
            {s.unattributedEvents ? <Badge tone="signal" className="ml-2">{s.unattributedEvents}</Badge> : null}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="ranking">
          {drivers.length === 0 ? (
            <EmptyState>{t('scoring.table.noDrivers')}</EmptyState>
          ) : (
            <Table label={t('scoring.tabs.ranking')} className="rounded-lg border border-line bg-surface">
              <thead>
                <tr>
                  <Th>{t('scoring.table.position')}</Th>
                  <Th>{t('scoring.table.driver')}</Th>
                  <Th>{t('scoring.table.score')}</Th>
                  <Th>{t('scoring.factor.speeding')}</Th>
                  <Th>{t('scoring.factor.harsh')}</Th>
                  <Th>{t('scoring.factor.fines')}</Th>
                  <Th className="text-right">{t('scoring.table.km')}</Th>
                  <Th className="text-right">{t('scoring.table.maxSpeed')}</Th>
                  <Th>
                    <span className="sr-only">{t('common.actions')}</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {drivers.map((d, i) => (
                  <Tr key={d.driverId}>
                    <Td className="tabular-nums text-ink-muted">{d.score === null ? '—' : i + 1}</Td>
                    <Td>
                      <p className="font-semibold">{d.name}</p>
                      {d.nationalId ? <p className="text-xs text-ink-muted">{d.nationalId}</p> : null}
                      {!d.isActive ? <Badge tone="neutral">{t('scoring.table.inactive')}</Badge> : null}
                    </Td>
                    <Td>
                      <div className="flex items-center gap-2 whitespace-nowrap">
                        <ScoreBadge score={d.score} band={d.band} />
                        <Delta delta={d.delta} />
                      </div>
                      {d.reason === 'insufficient_km' ? <p className="mt-1 text-xs text-ink-muted">{t('scoring.table.insufficient', { km: data.rules.minKm })}</p> : null}
                    </Td>
                    {(['speeding', 'harsh', 'fines'] as const).map((k) => (
                      <Td key={k} title={factorText(k, d)}>
                        <FactorBar compact label={t(`scoring.factor.${k}`)} factor={d.factors[k]} detail={factorText(k, d)} />
                      </Td>
                    ))}
                    <Td className="text-right tabular-nums">{Math.round(d.gpsKm).toLocaleString(i18n.language)}</Td>
                    <Td className="text-right tabular-nums">{d.maxSpeedKph === null ? '—' : `${Math.round(d.maxSpeedKph)} km/h`}</Td>
                    <Td>
                      <Button size="sm" variant="outline" onClick={() => setDetailId(d.driverId)} aria-label={t('scoring.table.detailOf', { name: d.name })}>
                        <Eye aria-hidden="true" />
                        <span className="hidden md:inline">{t('scoring.table.detail')}</span>
                      </Button>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
          <details className="mt-4 rounded-lg border border-line bg-surface px-4 py-3 text-sm">
            <summary className="flex cursor-pointer items-center gap-2 font-semibold">
              <Info aria-hidden="true" className="size-4" />
              {t('scoring.howTo.title')}
            </summary>
            <p className="mt-2 text-ink-muted">{t('scoring.howTo.body')}</p>
          </details>
        </TabsContent>

        <TabsContent value="fines">
          <FinesPanel key={finesVersion} vehicles={fleet} drivers={driverOptions} onChanged={reload} />
        </TabsContent>

        <TabsContent value="unattributed">
          <UnattributedPanel range={range} drivers={driverOptions} onChanged={reload} />
        </TabsContent>
      </Tabs>

      <DriverDetailDialog driverId={detailId} range={range} onClose={() => setDetailId(null)} onChanged={reload} />
      <FineDialog open={fineOpen} fine={null} vehicles={fleet} drivers={driverOptions} onClose={() => setFineOpen(false)} onSaved={reload} />
      {isAdmin ? <SettingsDialog open={settingsOpen} rules={data.rules} onClose={() => setSettingsOpen(false)} onSaved={reload} /> : null}
    </>
  );
}

// --- Detalle de un conductor -------------------------------------------------------------------

function DriverDetailDialog({ driverId, range, onClose, onChanged }: { driverId: string | null; range: { from: string; to: string }; onClose: () => void; onChanged: () => void }) {
  const { t, i18n } = useTranslation();
  const errorOf = useScoringError();
  const factorText = useFactorText();
  const detail = useResource(() => (driverId ? api.getDriverScore(driverId, range) : Promise.resolve(null)), [driverId, range.from, range.to]);
  const d = detail.data;
  const changed = () => {
    void detail.reload();
    onChanged();
  };
  const maxTrendKm = Math.max(1, ...(d?.trend.map((m) => m.gpsKm) ?? [1]));

  return (
    <Dialog open={driverId !== null} onOpenChange={(o) => !o && onClose()} size="xl" title={d ? t('scoring.detail.title', { name: d.driver.name }) : t('scoring.title')} description={d?.driver.licenseClass ? t('scoring.detail.license', { cls: d.driver.licenseClass }) : undefined}>
      {detail.loading && !d ? <Spinner /> : null}
      {detail.error ? <Callout tone="danger" role="alert">{errorOf(detail.error)}</Callout> : null}
      {d ? (
        <div className="flex flex-col gap-6">
          <div className="grid gap-6 md:grid-cols-[auto_1fr]">
            <div className="flex flex-col gap-2">
              <ScoreBadge score={d.score.score} band={d.score.band} large />
              {d.score.score === null ? <p className="max-w-56 text-sm text-ink-muted">{t('scoring.detail.noScore', { km: d.rules.minKm, done: Math.round(d.score.gpsKm) })}</p> : null}
              <p className="text-sm text-ink-muted">{t('scoring.detail.totalKm', { gps: Math.round(d.score.gpsKm).toLocaleString(i18n.language), total: Math.round(d.score.totalKm).toLocaleString(i18n.language) })}</p>
              {d.score.maxSpeedKph !== null ? <p className="text-sm text-ink-muted">{t('scoring.detail.maxSpeed', { speed: Math.round(d.score.maxSpeedKph) })}</p> : null}
            </div>
            <section aria-labelledby="score-factors" className="flex flex-col gap-3">
              <h3 id="score-factors" className="font-display text-lg font-semibold uppercase tracking-wide">{t('scoring.detail.factors')}</h3>
              {(['speeding', 'harsh', 'fines'] as const).map((k) => (
                <FactorBar key={k} label={t(`scoring.factor.${k}`)} factor={d.score.factors[k]} detail={factorText(k, d.score)} />
              ))}
            </section>
          </div>

          <section aria-labelledby="score-trend">
            <h3 id="score-trend" className="mb-2 font-display text-lg font-semibold uppercase tracking-wide">{t('scoring.detail.trend')}</h3>
            <ol className="grid grid-cols-6 items-end gap-2">
              {d.trend.map((m) => (
                <li key={m.month} className="flex flex-col items-center gap-1 text-center text-xs">
                  <span className="font-semibold tabular-nums">{m.score ?? '—'}</span>
                  <div className="flex h-24 w-full items-end rounded bg-sunken" aria-hidden="true">
                    {m.score !== null ? <div className={cn('w-full rounded', BAR_COLOR[bandOf(m.score)])} style={{ height: `${Math.max(4, m.score)}%` }} /> : null}
                  </div>
                  <span className="capitalize">{formatMonth(m.month, i18n.language)}</span>
                  <span className="text-ink-muted" title={t('scoring.detail.trendKm', { km: m.gpsKm })}>
                    <span className="inline-block h-1 rounded bg-ink-muted align-middle" style={{ width: `${Math.round((m.gpsKm / maxTrendKm) * 40)}px` }} aria-hidden="true" /> {t('scoring.detail.trendKm', { km: m.gpsKm.toLocaleString(i18n.language) })}
                  </span>
                </li>
              ))}
            </ol>
          </section>

          <section aria-labelledby="score-events">
            <h3 id="score-events" className="mb-2 font-display text-lg font-semibold uppercase tracking-wide">{t('scoring.detail.events')}</h3>
            {d.events.length === 0 ? <EmptyState>{t('scoring.detail.noEvents')}</EmptyState> : <EventsTable events={d.events} onChanged={changed} />}
          </section>

          <section aria-labelledby="score-fines">
            <h3 id="score-fines" className="mb-2 font-display text-lg font-semibold uppercase tracking-wide">{t('scoring.detail.fines')}</h3>
            {d.fines.length === 0 ? <EmptyState>{t('scoring.detail.noFines')}</EmptyState> : <FinesTable fines={d.fines} rules={d.rules} />}
          </section>
        </div>
      ) : null}
    </Dialog>
  );
}

function EventLabel({ e }: { e: DrivingEvent }) {
  const { t } = useTranslation();
  return (
    <div>
      <p className="font-semibold">{t(`scoring.event.type.${e.type}`)}</p>
      <p className="text-xs text-ink-muted">
        {e.maxSpeedKph !== null ? (e.limitKph !== null ? t('scoring.event.speed', { speed: Math.round(e.maxSpeedKph), limit: e.limitKph }) : t('scoring.event.speedOnly', { speed: Math.round(e.maxSpeedKph) })) : null}
        {e.durationSeconds >= 60 ? ` · ${t('scoring.event.duration', { minutes: Math.round(e.durationSeconds / 60) })}` : ''}
      </p>
    </div>
  );
}

const LEVEL_TONE = { LIGHT: 'neutral', MEDIUM: 'warn', SEVERE: 'danger' } as const;

/** Lista de eventos con descarte justificado y restauración. */
function EventsTable({ events, onChanged, assign }: { events: DrivingEvent[]; onChanged: () => void; assign?: { drivers: { id: string; name: string }[] } }) {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const toast = useToast();
  const errorOf = useScoringError();
  const [dismissing, setDismissing] = useState<DrivingEvent | null>(null);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const patch = async (e: DrivingEvent, body: Parameters<typeof api.updateDrivingEvent>[1], message: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.updateDrivingEvent(e.id, body);
      toast(message);
      onChanged();
      return true;
    } catch (err) {
      setError(errorOf(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {error && !dismissing ? <Callout tone="danger" role="alert" className="mb-2">{error}</Callout> : null}
      <Table label={t('scoring.detail.events')} className="rounded-lg border border-line bg-surface">
        <thead>
          <tr>
            <Th>{t('scoring.event.when')}</Th>
            <Th>{t('scoring.event.what')}</Th>
            <Th>{t('scoring.event.vehicle')}</Th>
            {assign ? <Th>{t('scoring.event.assignTo')}</Th> : null}
            <Th>
              <span className="sr-only">{t('common.actions')}</span>
            </Th>
          </tr>
        </thead>
        <tbody>
          {events.map((e) => (
            <Tr key={e.id} className={cn(e.dismissedAt && 'opacity-60')}>
              <Td className="whitespace-nowrap">{formatDateTime(e.startedAt, i18n.language, session.tenant?.timezone)}</Td>
              <Td>
                <div className="flex flex-wrap items-start gap-2">
                  <EventLabel e={e} />
                  {e.level ? <Badge tone={LEVEL_TONE[e.level]}>{t(`scoring.event.level.${e.level}`)}</Badge> : null}
                  {e.dismissedAt ? <Badge tone="neutral">{t('scoring.event.dismissed')}</Badge> : null}
                </div>
                {e.dismissedAt ? <p className="mt-1 text-xs text-ink-muted">{t('scoring.event.dismissedBy', { name: e.dismissedByName ?? '—', reason: e.dismissReason ?? '' })}</p> : <p className="mt-1 text-xs text-ink-muted">{t(`scoring.event.source.${e.source}`)}</p>}
              </Td>
              <Td><Plate size="sm">{e.vehicleIdentifier}</Plate></Td>
              {assign ? (
                <Td>
                  <Select
                    aria-label={t('scoring.event.assign')}
                    value=""
                    disabled={busy}
                    onChange={(ev) => {
                      const id = ev.target.value;
                      const name = assign.drivers.find((x) => x.id === id)?.name ?? '';
                      if (id) void patch(e, { driverId: id }, t('scoring.event.assignedToast', { name }));
                    }}
                  >
                    <option value="">{t('scoring.event.assign')}…</option>
                    {assign.drivers.map((x) => (
                      <option key={x.id} value={x.id}>{x.name}</option>
                    ))}
                  </Select>
                </Td>
              ) : null}
              <Td>
                <div className="flex gap-1">
                  <Button asChild size="sm" variant="ghost">
                    <a href={`https://www.openstreetmap.org/?mlat=${e.latitude}&mlon=${e.longitude}#map=16/${e.latitude}/${e.longitude}`} target="_blank" rel="noreferrer noopener" aria-label={t('scoring.event.map')}>
                      <MapPin aria-hidden="true" />
                    </a>
                  </Button>
                  {e.dismissedAt ? (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void patch(e, { dismissed: false }, t('scoring.event.restoredToast'))}>
                      <Eye aria-hidden="true" />
                      {t('scoring.event.restore')}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        setReason('');
                        setReasonError(false);
                        setError(null);
                        setDismissing(e);
                      }}
                    >
                      <EyeOff aria-hidden="true" />
                      {t('scoring.event.dismiss')}
                    </Button>
                  )}
                </div>
              </Td>
            </Tr>
          ))}
        </tbody>
      </Table>
      <Dialog
        open={dismissing !== null}
        onOpenChange={(o) => !o && setDismissing(null)}
        title={t('scoring.event.dismissTitle')}
        description={t('scoring.event.dismissHelp')}
        footer={
          <>
            <Button variant="outline" onClick={() => setDismissing(null)}>{t('common.cancel')}</Button>
            <Button
              disabled={busy}
              onClick={async () => {
                if (reason.trim().length < 3) {
                  setReasonError(true);
                  document.getElementById('dismiss-reason')?.focus();
                  return;
                }
                if (dismissing && (await patch(dismissing, { dismissed: true, reason: reason.trim() }, t('scoring.event.dismissedToast')))) setDismissing(null);
              }}
            >
              {t('scoring.event.dismiss')}
            </Button>
          </>
        }
      >
        {error ? <Callout tone="danger" role="alert" className="mb-3">{error}</Callout> : null}
        <Field id="dismiss-reason" label={t('scoring.event.reason')} required error={reasonError ? t('common.minChars', { n: 3 }) : null}>
          {(p) => <Textarea {...p} rows={3} maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setReasonError(false); }} />}
        </Field>
      </Dialog>
    </>
  );
}

// --- Eventos sin conductor ---------------------------------------------------------------------

function UnattributedPanel({ range, drivers, onChanged }: { range: { from: string; to: string }; drivers: { id: string; name: string }[]; onChanged: () => void }) {
  const { t } = useTranslation();
  const errorOf = useScoringError();
  const list = useResource(() => api.listDrivingEvents({ ...range, unattributed: true }), [range.from, range.to]);
  return (
    <>
      <p className="mb-3 text-sm text-ink-muted">{t('scoring.event.unattributedHelp')}</p>
      {list.error ? <Callout tone="danger" role="alert">{errorOf(list.error)}</Callout> : null}
      {list.loading && !list.data ? <Spinner /> : null}
      {list.data?.length === 0 ? <EmptyState>{t('scoring.event.noUnattributed')}</EmptyState> : null}
      {list.data?.length ? (
        <EventsTable
          events={list.data}
          assign={{ drivers }}
          onChanged={() => {
            void list.reload();
            onChanged();
          }}
        />
      ) : null}
    </>
  );
}

// --- Multas ------------------------------------------------------------------------------------

const SEVERITY_TONE: Record<FineSeverity, BadgeTone> = { GRAVISIMA: 'danger', GRAVE: 'warn', MENOS_GRAVE: 'info', LEVE: 'neutral' };

function FinesTable({ fines, rules, onEdit }: { fines: TrafficFine[]; rules?: DriverScoringRules; onEdit?: (f: TrafficFine) => void }) {
  const { t, i18n } = useTranslation();
  const session = useSession();
  return (
    <Table label={t('scoring.fine.title')} className="rounded-lg border border-line bg-surface">
      <thead>
        <tr>
          <Th>{t('scoring.event.when')}</Th>
          <Th>{t('scoring.fine.driver')}</Th>
          <Th>{t('scoring.fine.vehicle')}</Th>
          <Th>{t('scoring.fine.category')}</Th>
          <Th>{t('scoring.fine.severity')}</Th>
          <Th className="text-right">{t('scoring.fine.amount')}</Th>
          <Th>{t('scoring.fine.status')}</Th>
          {onEdit ? (
            <Th>
              <span className="sr-only">{t('common.actions')}</span>
            </Th>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {fines.map((f) => (
          <Tr key={f.id} className={cn(f.status === 'ANNULLED' && 'opacity-60')}>
            <Td className="whitespace-nowrap">{formatDateTime(f.occurredAt, i18n.language, session.tenant?.timezone)}</Td>
            <Td>
              <p>{f.driverName ?? '—'}</p>
              {f.driverAutoAssigned ? <p className="text-xs text-ink-muted">{t('scoring.fine.auto')}</p> : null}
            </Td>
            <Td><Plate size="sm">{f.vehicleIdentifier}</Plate></Td>
            <Td>
              <p>{t(`scoring.fine.categories.${f.category}`)}</p>
              {f.ticketNumber ? <p className="text-xs text-ink-muted">{f.ticketNumber}{f.authority ? ` · ${f.authority}` : ''}</p> : null}
            </Td>
            <Td>
              <Badge tone={SEVERITY_TONE[f.severity]}>{t(`scoring.fine.severities.${f.severity}`)}</Badge>
              {rules && f.status !== 'ANNULLED' ? <p className="mt-1 text-xs text-ink-muted">{t('scoring.fine.points', { points: rules.finePoints[f.severity] })}</p> : null}
            </Td>
            <Td className="text-right tabular-nums">{f.amount === null ? '—' : formatMoney(f.amount, f.currency, i18n.language)}</Td>
            <Td>{t(`scoring.fine.statuses.${f.status}`)}</Td>
            {onEdit ? (
              <Td>
                <Button size="sm" variant="ghost" onClick={() => onEdit(f)} aria-label={t('scoring.fine.edit')}>
                  <Pencil aria-hidden="true" />
                </Button>
              </Td>
            ) : null}
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}

function FinesPanel({ vehicles, drivers, onChanged }: { vehicles: Vehicle[]; drivers: { id: string; name: string }[]; onChanged: () => void }) {
  const { t } = useTranslation();
  const errorOf = useScoringError();
  const list = useResource(() => api.listFines({ limit: 300 }), []);
  const [editing, setEditing] = useState<TrafficFine | null>(null);
  return (
    <>
      <p className="mb-3 flex items-center gap-2 text-sm text-ink-muted">
        <Gavel aria-hidden="true" className="size-4" />
        {t('scoring.fine.help')}
      </p>
      {list.error ? <Callout tone="danger" role="alert">{errorOf(list.error)}</Callout> : null}
      {list.loading && !list.data ? <Spinner /> : null}
      {list.data?.length === 0 ? <EmptyState>{t('scoring.fine.none')}</EmptyState> : null}
      {list.data?.length ? <FinesTable fines={list.data} onEdit={setEditing} /> : null}
      <FineDialog
        open={editing !== null}
        fine={editing}
        vehicles={vehicles}
        drivers={drivers}
        onClose={() => setEditing(null)}
        onSaved={() => {
          void list.reload();
          onChanged();
        }}
      />
    </>
  );
}

/** Fecha y hora local para <input type="datetime-local"> → ISO. */
const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function FineDialog({ open, fine, vehicles, drivers, onClose, onSaved }: { open: boolean; fine: TrafficFine | null; vehicles: Vehicle[]; drivers: { id: string; name: string }[]; onClose: () => void; onSaved: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorOf = useScoringError();
  const session = useSession();
  const idLabel = session.tenant?.vehicleIdentifierLabel ?? 'ID';
  const [vehicleId, setVehicleId] = useState('');
  const [occurredAt, setOccurredAt] = useState('');
  const [driverId, setDriverId] = useState('');
  const [category, setCategory] = useState<FineCategory>('SPEEDING');
  const [severity, setSeverity] = useState<FineSeverity>('GRAVE');
  const [status, setStatus] = useState<FineStatus>('PENDING');
  const [ticket, setTicket] = useState('');
  const [authority, setAuthority] = useState('');
  const [location, setLocation] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [suggestion, setSuggestion] = useState<FineDriverSuggestion | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSuggestion(null);
    setVehicleId(fine?.vehicleId ?? '');
    setOccurredAt(fine ? toLocalInput(fine.occurredAt) : '');
    setDriverId(fine && !fine.driverAutoAssigned ? (fine.driverId ?? '') : '');
    setCategory(fine?.category ?? 'SPEEDING');
    setSeverity(fine?.severity ?? DEFAULT_FINE_SEVERITY.SPEEDING);
    setStatus(fine?.status ?? 'PENDING');
    setTicket(fine?.ticketNumber ?? '');
    setAuthority(fine?.authority ?? '');
    setLocation(fine?.location ?? '');
    setAmount(fine?.amount != null ? String(fine.amount) : '');
    setDescription(fine?.description ?? '');
  }, [open, fine]);

  // Quién manejaba ese vehículo en ese momento (solo al registrar una multa nueva).
  useEffect(() => {
    if (!open || fine || !vehicleId || !occurredAt) return;
    let cancelled = false;
    api
      .suggestFineDriver(vehicleId, new Date(occurredAt).toISOString())
      .then((s) => !cancelled && setSuggestion(s))
      .catch(() => !cancelled && setSuggestion(null));
    return () => {
      cancelled = true;
    };
  }, [open, fine, vehicleId, occurredAt]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const common = {
      occurredAt: new Date(occurredAt).toISOString(),
      category,
      severity,
      status,
      ticketNumber: ticket.trim() || null,
      authority: authority.trim() || null,
      location: location.trim() || null,
      amount: amount.trim() ? Number(amount) : null,
      description: description.trim() || null,
    };
    try {
      if (fine) await api.updateFine(fine.id, { ...common, ...(driverId ? { driverId } : {}) });
      else await api.createFine({ vehicleId, driverId: driverId || null, ...common });
      toast(t('scoring.fine.savedToast'));
      onSaved();
      onClose();
    } catch (err) {
      setError(errorOf(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={fine ? t('scoring.fine.edit') : t('scoring.fine.add')}
      description={t('scoring.fine.help')}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" form="fine-form" disabled={busy}>
            {busy ? t('common.saving') : t('common.save')}
          </Button>
        </>
      }
    >
      <form id="fine-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error ? <Callout tone="danger" role="alert" className="sm:col-span-2">{error}</Callout> : null}
        <Field label={`${t('scoring.fine.vehicle')} (${idLabel})`} required>
          {(p) => (
            <Select {...p} value={vehicleId} disabled={!!fine} onChange={(e) => setVehicleId(e.target.value)} required>
              <option value="">—</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>{v.identifier} · {v.brand} {v.model}</option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('scoring.fine.when')} required>
          {(p) => <Input {...p} type="datetime-local" value={occurredAt} max={toLocalInput(new Date().toISOString())} onChange={(e) => setOccurredAt(e.target.value)} required />}
        </Field>
        <Field
          label={t('scoring.fine.driver')}
          className="sm:col-span-2"
          hint={
            !fine && suggestion
              ? suggestion.driverId
                ? t('scoring.fine.suggested', { name: suggestion.driverName, source: t(`scoring.fine.suggestedSource.${suggestion.source ?? 'trip'}`) })
                : t('scoring.fine.noSuggestion')
              : undefined
          }
        >
          {(p) => (
            <Select {...p} value={driverId} onChange={(e) => setDriverId(e.target.value)}>
              <option value="">{fine ? (fine.driverName ?? '—') : t('scoring.fine.driverAuto')}</option>
              {drivers.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('scoring.fine.category')} required>
          {(p) => (
            <Select
              {...p}
              value={category}
              onChange={(e) => {
                const c = e.target.value as FineCategory;
                setCategory(c);
                if (!fine) setSeverity(DEFAULT_FINE_SEVERITY[c]);
              }}
            >
              {FINE_CATEGORIES.map((c) => (
                <option key={c} value={c}>{t(`scoring.fine.categories.${c}`)}</option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('scoring.fine.severity')} hint={t('scoring.fine.severityHint')} required>
          {(p) => (
            <Select {...p} value={severity} onChange={(e) => setSeverity(e.target.value as FineSeverity)}>
              {FINE_SEVERITIES.map((s) => (
                <option key={s} value={s}>{t(`scoring.fine.severities.${s}`)}</option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('scoring.fine.status')}>
          {(p) => (
            <Select {...p} value={status} onChange={(e) => setStatus(e.target.value as FineStatus)}>
              {FINE_STATUSES.map((s) => (
                <option key={s} value={s}>{t(`scoring.fine.statuses.${s}`)}</option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('scoring.fine.amount')}>
          {(p) => <Input {...p} type="number" min={0} step={1} inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} />}
        </Field>
        <Field label={t('scoring.fine.ticket')}>
          {(p) => <Input {...p} maxLength={60} value={ticket} onChange={(e) => setTicket(e.target.value)} />}
        </Field>
        <Field label={t('scoring.fine.authority')}>
          {(p) => <Input {...p} maxLength={120} value={authority} onChange={(e) => setAuthority(e.target.value)} />}
        </Field>
        <Field label={t('scoring.fine.location')} className="sm:col-span-2">
          {(p) => <Input {...p} maxLength={200} value={location} onChange={(e) => setLocation(e.target.value)} />}
        </Field>
        <Field label={t('scoring.fine.description')} className="sm:col-span-2">
          {(p) => <Textarea {...p} rows={2} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />}
        </Field>
      </form>
    </Dialog>
  );
}

// --- Configuración (solo Admin) ---------------------------------------------------------------

function NumberField({ label, value, onChange, range, hint }: { label: string; value: number; onChange: (n: number) => void; range: { min: number; max: number }; hint?: string }) {
  return (
    <Field label={label} hint={hint}>
      {(p) => <Input {...p} type="number" inputMode="numeric" min={range.min} max={range.max} step={1} value={Number.isFinite(value) ? value : ''} onChange={(e) => onChange(e.target.value === '' ? Number.NaN : Number(e.target.value))} required />}
    </Field>
  );
}

function SettingsDialog({ open, rules, onClose, onSaved }: { open: boolean; rules: DriverScoringRules; onClose: () => void; onSaved: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorOf = useScoringError();
  const [r, setR] = useState<DriverScoringRules>(rules);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setR(structuredClone(rules));
      setError(null);
    }
  }, [open, rules]);
  const L = SCORING_LIMITS;
  const total = r.weights.speeding + r.weights.harsh + r.weights.fines;
  const share = (w: number) => (total > 0 && Number.isFinite(w) ? Math.round((w / total) * 100) : 0);
  const set = <K extends keyof DriverScoringRules>(k: K, v: DriverScoringRules[K]) => setR((cur) => ({ ...cur, [k]: v }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.updateDriverScoringSettings(r);
      toast(t('scoring.settings.savedToast'));
      onSaved();
      onClose();
    } catch (err) {
      setError(errorOf(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      size="xl"
      title={t('scoring.settings.title')}
      description={t('scoring.settings.help')}
      footer={
        <>
          <Button variant="ghost" className="mr-auto" onClick={() => setR(structuredClone(DEFAULT_DRIVER_SCORING_RULES))}>{t('scoring.settings.reset')}</Button>
          <Button variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" form="scoring-settings" disabled={busy}>{busy ? t('common.saving') : t('common.save')}</Button>
        </>
      }
    >
      <form id="scoring-settings" onSubmit={submit} className="flex flex-col gap-5">
        {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
        <Card>
          <CardHeader>
            <CardTitle>{t('scoring.settings.weights')}</CardTitle>
          </CardHeader>
          <CardBody>
            <p className="mb-3 text-sm text-ink-muted">{t('scoring.settings.weightsHelp')}</p>
            <div className="grid gap-4 sm:grid-cols-3">
              {(['speeding', 'harsh', 'fines'] as const).map((k) => (
                <NumberField key={k} label={t(`scoring.factor.${k}`)} range={L.weight} value={r.weights[k]} hint={t('scoring.settings.share', { pct: share(r.weights[k]) })} onChange={(n) => set('weights', { ...r.weights, [k]: n })} />
              ))}
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('scoring.settings.period')}</CardTitle>
          </CardHeader>
          <CardBody className="grid gap-4 sm:grid-cols-3">
            <NumberField label={t('scoring.settings.periodDays')} range={L.periodDays} value={r.periodDays} onChange={(n) => set('periodDays', n)} />
            <NumberField label={t('scoring.settings.finesLookbackDays')} range={L.finesLookbackDays} value={r.finesLookbackDays} onChange={(n) => set('finesLookbackDays', n)} />
            <NumberField label={t('scoring.settings.minKm')} range={L.minKm} value={r.minKm} onChange={(n) => set('minKm', n)} />
          </CardBody>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('scoring.settings.speed')}</CardTitle>
          </CardHeader>
          <CardBody className="flex flex-col gap-4">
            <div>
              <p className="font-semibold">{t('scoring.settings.limits')}</p>
              <p className="mb-3 text-sm text-ink-muted">{t('scoring.settings.limitsHelp')}</p>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                {SCORING_VEHICLE_TYPES.map((type) => (
                  <NumberField key={type} label={t(`enums.vehicleType.${type}`)} range={L.speedLimitKph} value={r.speedLimitKph[type]} onChange={(n) => set('speedLimitKph', { ...r.speedLimitKph, [type]: n })} />
                ))}
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <NumberField label={t('scoring.settings.tolerance')} range={L.speedToleranceKph} value={r.speedToleranceKph} onChange={(n) => set('speedToleranceKph', n)} />
              <NumberField label={t('scoring.settings.mediumOver')} range={L.overKph} value={r.mediumOverKph} onChange={(n) => set('mediumOverKph', n)} />
              <NumberField label={t('scoring.settings.severeOver')} range={L.overKph} value={r.severeOverKph} onChange={(n) => set('severeOverKph', n)} />
            </div>
            <fieldset>
              <legend className="mb-2 font-semibold">{t('scoring.settings.speedingPoints')}</legend>
              <div className="grid grid-cols-3 gap-4">
                {(['LIGHT', 'MEDIUM', 'SEVERE'] as const).map((lvl) => (
                  <NumberField key={lvl} label={t(`scoring.event.level.${lvl}`)} range={L.points} value={r.speedingPoints[lvl]} onChange={(n) => set('speedingPoints', { ...r.speedingPoints, [lvl]: n })} />
                ))}
              </div>
            </fieldset>
            <div className="grid gap-4 sm:grid-cols-2">
              <NumberField label={t('scoring.settings.harshPoints')} range={L.points} value={r.harshPoints} onChange={(n) => set('harshPoints', n)} />
              <NumberField label={t('scoring.settings.penalty')} range={L.penaltyPer100Km} value={r.penaltyPer100Km} onChange={(n) => set('penaltyPer100Km', n)} />
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('scoring.settings.finePoints')}</CardTitle>
          </CardHeader>
          <CardBody className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {FINE_SEVERITIES.map((sev) => (
              <NumberField key={sev} label={t(`scoring.fine.severities.${sev}`)} range={L.points} value={r.finePoints[sev]} onChange={(n) => set('finePoints', { ...r.finePoints, [sev]: n })} />
            ))}
          </CardBody>
        </Card>
      </form>
    </Dialog>
  );
}

