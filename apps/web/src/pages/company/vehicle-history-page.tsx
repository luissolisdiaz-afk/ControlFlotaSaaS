import { ArrowLeft, ClipboardX, FileCheck2, History, Siren, UserRound, Wrench } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { useAuth } from '@/auth/auth-context';
import { Kpi } from '@/components/domain/kpi';
import { Plate } from '@/components/domain/plate';
import { VehicleStatusBadge } from '@/components/domain/status';
import { MaintenanceCard } from '@/components/maintenance/maintenance-card';
import { useMaintenanceActions } from '@/components/maintenance/use-maintenance-actions';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, type VehicleHistoryEvent } from '@/lib/api';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { HISTORY_EVENT_TYPES, type HistoryEventType } from '@maintenance/maintenance-rules';
import { cn } from '@/lib/utils';

const ICON: Record<HistoryEventType, typeof Wrench> = { MAINTENANCE: Wrench, CHECKLIST_FAILED: ClipboardX, INCIDENT: Siren, DOCUMENT_RENEWED: FileCheck2, ASSIGNMENT: UserRound };

/**
 * Historial del vehículo: todo lo que le ha pasado mientras está en la flota (mantenciones,
 * checklists con fallas, incidentes, documentos renovados y conductores). Desde aquí se envía
 * a taller, se registra la vuelta o una mantención pasada, y se piden o hacen cambios.
 */
export function VehicleHistoryPage() {
  const { t, i18n } = useTranslation();
  const { id = '' } = useParams();
  const { can } = useAuth();
  const errorMessage = useErrorMessage();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [types, setTypes] = useState<Set<HistoryEventType>>(new Set(HISTORY_EVENT_TYPES));
  const history = useResource(() => api.getVehicleHistory(id, { from: from || undefined, to: to || undefined }), [id, from, to]);
  const { actions, dialogs, sendToWorkshop, completeVisit, registerPast } = useMaintenanceActions(() => void history.reload());
  const canWrite = can('vehicles.write');

  const h = history.data;
  const events = useMemo(() => (h?.events ?? []).filter((e) => types.has(e.type)), [h, types]);
  const open = h?.events.find((e): e is Extract<VehicleHistoryEvent, { type: 'MAINTENANCE' }> => e.type === 'MAINTENANCE' && e.maintenance.status === 'IN_WORKSHOP')?.maintenance ?? null;
  const vehicleRef = h ? { id: h.vehicle.id, identifier: h.vehicle.identifier, currentOdometerKm: h.vehicle.currentOdometerKm } : null;
  const toggle = (type: HistoryEventType) =>
    setTypes((s) => {
      const next = new Set(s);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next.size ? next : new Set(HISTORY_EVENT_TYPES);
    });

  const when = (at: string) => (at.length === 10 ? formatDate(at, i18n.language, 'UTC') : formatDateTime(at, i18n.language));

  const body = (e: VehicleHistoryEvent): ReactNode => {
    switch (e.type) {
      case 'MAINTENANCE':
        return <MaintenanceCard m={e.maintenance} actions={actions} />;
      case 'CHECKLIST_FAILED':
        return (
          <div>
            <p className={cn('font-semibold', e.checklist.status === 'REJECTED_CRITICAL' && 'text-danger')}>
              {e.checklist.status === 'REJECTED_CRITICAL' ? t('maintenance.timeline.checklistCritical') : t('maintenance.timeline.checklistObs')}
            </p>
            <p className="text-sm text-ink-muted">
              {t('maintenance.timeline.checklistDetail', { driver: e.checklist.driverName ?? '—', fails: e.checklist.nonCompliantCount, critical: e.checklist.criticalFailCount })}
            </p>
          </div>
        );
      case 'INCIDENT':
        return (
          <div>
            <p className="font-semibold">{t('maintenance.timeline.incident', { title: e.incident.title })}</p>
            <p className="text-sm text-ink-muted">
              {t(`enums.alertStatus.${e.incident.status}`, { defaultValue: e.incident.status })}
              {e.incident.resolvedAt ? ` · ${t('maintenance.timeline.resolved', { date: formatDate(e.incident.resolvedAt, i18n.language) })}` : ''}
              {e.incident.resolutionNotes ? ` · ${e.incident.resolutionNotes}` : ''}
            </p>
          </div>
        );
      case 'DOCUMENT_RENEWED':
        return (
          <div>
            <p className="font-semibold">{t('maintenance.timeline.documentRenewed', { doc: t(`enums.docType.${e.document.type}`) })}</p>
            {e.document.expiresAt ? <p className="text-sm text-ink-muted">{t('maintenance.timeline.documentDetail', { date: formatDate(e.document.expiresAt, i18n.language, 'UTC') })}</p> : null}
          </div>
        );
      case 'ASSIGNMENT':
        return (
          <div>
            <p className="font-semibold">{t('maintenance.timeline.assigned', { driver: e.assignment.driverName ?? '—' })}</p>
            <p className="text-sm text-ink-muted">
              {e.assignment.shiftLabel ? `${e.assignment.shiftLabel} · ` : ''}
              {e.assignment.unassignedAt ? t('maintenance.timeline.assignedUntil', { date: formatDate(e.assignment.unassignedAt, i18n.language) }) : t('maintenance.timeline.assignedNow')}
            </p>
          </div>
        );
    }
  };

  return (
    <>
      <Link to="/company/fleet" className="mb-2 inline-flex items-center gap-1 text-sm font-semibold">
        <ArrowLeft aria-hidden="true" className="size-4" />
        {t('maintenance.timeline.backToFleet')}
      </Link>
      <PageHeader
        title={
          h ? (
            <span className="flex flex-wrap items-center gap-3">
              <History aria-hidden="true" className="size-7" />
              {t('maintenance.history')}
              <Plate size="lg">{h.vehicle.identifier}</Plate>
            </span>
          ) : (
            t('maintenance.history')
          )
        }
        subtitle={
          h ? (
            <span className="flex flex-wrap items-center gap-2">
              {h.vehicle.brand} {h.vehicle.model} {h.vehicle.year}
              {h.vehicle.unitLabel ? ` · ${h.vehicle.unitLabel}` : ''}
              <VehicleStatusBadge status={h.vehicle.status} />
            </span>
          ) : undefined
        }
        actions={
          h && canWrite && vehicleRef && !h.vehicle.archivedAt ? (
            <div className="flex flex-wrap gap-2">
              {open ? (
                <Button onClick={() => completeVisit(open, vehicleRef)}>{t('maintenance.complete.title')}</Button>
              ) : h.vehicle.status !== 'IN_ROUTE' ? (
                <Button onClick={() => sendToWorkshop(vehicleRef)}>{t('maintenance.send.title')}</Button>
              ) : null}
              <Button variant="outline" onClick={() => registerPast(vehicleRef)}>{t('maintenance.register')}</Button>
            </div>
          ) : undefined
        }
      />
      {history.error ? <Callout tone="danger">{errorMessage(history.error)}</Callout> : null}
      {!h && !history.error ? <Spinner /> : null}

      {h ? (
        <>
          <dl className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3">
            <Kpi label={t('maintenance.timeline.summaryMaintenances')} value={h.summary.maintenances} />
            <Kpi label={t('maintenance.timeline.summaryDays')} value={h.summary.workshopDays} />
            <Kpi label={t('maintenance.timeline.summaryCost')} value={<span className="text-3xl sm:text-4xl">{formatMoney(h.summary.totalCost, h.summary.currency, i18n.language)}</span>} />
            <Kpi label={t('maintenance.timeline.summaryLast')} value={<span className="text-3xl sm:text-4xl">{h.summary.lastMaintenanceOn ? formatDate(h.summary.lastMaintenanceOn, i18n.language, 'UTC') : t('maintenance.timeline.never')}</span>} />
            <Kpi label={t('maintenance.timeline.summaryFailed')} value={h.summary.failedChecklists} tone={h.summary.failedChecklists ? 'warn' : 'neutral'} />
            <Kpi label={t('maintenance.timeline.summaryIncidents')} value={h.summary.incidents} tone={h.summary.incidents ? 'warn' : 'neutral'} />
          </dl>

          <section aria-labelledby="timeline-title">
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <h2 id="timeline-title" className="font-display text-xl font-semibold uppercase tracking-wider">{t('maintenance.timeline.title')}</h2>
              <div className="flex flex-wrap items-end gap-3">
                <Field label={t('maintenance.timeline.range')}>
                  {(p) => <Input {...p} type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />}
                </Field>
                <Field label={t('maintenance.timeline.to')}>
                  {(p) => <Input {...p} type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />}
                </Field>
              </div>
            </div>
            <fieldset className="mb-4">
              <legend className="mb-2 text-sm font-semibold">{t('maintenance.timeline.filter')}</legend>
              <div className="flex flex-wrap gap-2">
                {HISTORY_EVENT_TYPES.map((type) => {
                  const Icon = ICON[type];
                  const on = types.has(type);
                  return (
                    <Button key={type} size="sm" variant={on ? 'dark' : 'outline'} aria-pressed={on} onClick={() => toggle(type)}>
                      <Icon aria-hidden="true" />
                      {t(`maintenance.timeline.type.${type}`)}
                    </Button>
                  );
                })}
              </div>
            </fieldset>

            {events.length ? (
              <ol className="relative flex flex-col gap-4 border-l-2 border-line pl-6">
                {events.map((e) => {
                  const Icon = ICON[e.type];
                  return (
                    <li key={`${e.type}-${e.id}`} className="relative">
                      <span aria-hidden="true" className={cn('absolute -left-[2.45rem] top-0 flex size-7 items-center justify-center rounded-full border-2 border-surface', e.type === 'MAINTENANCE' ? 'bg-signal text-on-signal' : 'bg-sunken text-ink')}>
                        <Icon className="size-3.5" />
                      </span>
                      <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-ink-muted">
                        <time dateTime={e.at}>{when(e.at)}</time> · {t(`maintenance.timeline.type.${e.type}`)}
                      </p>
                      {body(e)}
                    </li>
                  );
                })}
              </ol>
            ) : (
              <EmptyState>{h.summary.maintenances || h.events.length ? t('maintenance.timeline.empty') : t('maintenance.emptyVehicle')}</EmptyState>
            )}
          </section>
        </>
      ) : null}
      {dialogs}
    </>
  );
}
