import { AlertTriangle, CalendarHeart, ClipboardCheck, Flag, Lock, Route } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useSession } from '@/auth/auth-context';
import { PhotoCapture } from '@/components/checklist/photo-capture';
import { RenewalUploadDialog } from '@/components/documents/renewal-upload-dialog';
import { VehicleDocuments } from '@/components/documents/vehicle-documents';
import { Plate } from '@/components/domain/plate';
import { VehicleStatusBadge } from '@/components/domain/status';
import { Button, buttonVariants } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, type AlertSeverity, type RenewableDocumentType, type WorkerHome } from '@/lib/api';
import { captureFix } from '@/lib/device/geolocation';
import { DEFAULT_REGIONAL, formatDate, formatDistance, formatTime, kmToUnit, unitToKm } from '@/lib/format';
import { submitOrQueue } from '@/lib/offline/outbox';
import { cn } from '@/lib/utils';

export function DriverHomePage() {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const errorMessage = useErrorMessage();
  const home = useResource(() => api.getWorkerHome(), []);
  const [endOpen, setEndOpen] = useState(false);
  const [incidentFor, setIncidentFor] = useState<string | null>(null);
  const [renewal, setRenewal] = useState<{ vehicleId: string; type: RenewableDocumentType } | null>(null);
  const renewalVehicle = home.data?.vehicles.find((v) => v.id === renewal?.vehicleId) ?? null;
  const regional = session.tenant ?? DEFAULT_REGIONAL;
  const blocked = (s: string) => s === 'MAINTENANCE_REQUIRED' || s === 'IN_MAINTENANCE' || s === 'OUT_OF_SERVICE';
  const trip = home.data?.activeTrip ?? null;

  return (
    <>
      <PageHeader title={t('worker.greeting', { name: session.user.firstName })} subtitle={t('worker.subtitle')} />
      {home.error ? <Callout tone="danger" role="alert">{errorMessage(home.error)}</Callout> : null}
      {home.loading && !home.data ? <Spinner /> : null}

      {home.data?.currentLeave ? (
        <Link to="/driver/leaves" className="mb-6 flex items-start gap-3 rounded-lg border-2 border-ok bg-ok-soft px-4 py-3 font-semibold text-ok no-underline hover:underline">
          <CalendarHeart aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
          <span>
            {home.data.currentLeave.phase === 'ONGOING'
              ? t('leaves.home.ongoing', { kind: t(`vacations.kindLower.${home.data.currentLeave.kind}`), date: formatDate(home.data.currentLeave.endsOn, i18n.language) })
              : t('leaves.home.upcoming', {
                  kind: t(`vacations.kindLower.${home.data.currentLeave.kind}`),
                  from: formatDate(home.data.currentLeave.startsOn, i18n.language),
                  to: formatDate(home.data.currentLeave.endsOn, i18n.language),
                })}
          </span>
        </Link>
      ) : null}

      {trip ? (
        <section aria-labelledby="active-trip" className="mb-8 overflow-hidden rounded-lg border-2 border-info bg-surface animate-rise">
          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
            <div>
              <h2 id="active-trip" className="flex items-center gap-2 font-display text-2xl font-semibold uppercase tracking-wide">
                <Route aria-hidden="true" className="size-6 text-info" />
                {t('worker.activeTrip')}
              </h2>
              <p className="mt-1">{t('worker.activeTripSince', { vehicle: trip.vehicleIdentifier, time: formatTime(trip.startedAt, i18n.language, regional.timezone) })}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setIncidentFor(trip.vehicleId)}>
                <AlertTriangle aria-hidden="true" />
                {t('worker.reportIncident')}
              </Button>
              <Button variant="dark" onClick={() => setEndOpen(true)}>
                <Flag aria-hidden="true" />
                {t('worker.endTrip')}
              </Button>
            </div>
          </div>
        </section>
      ) : null}

      <h2 className="mb-3 font-display text-2xl font-semibold uppercase tracking-wider">{t('worker.assigned')}</h2>
      {home.data?.vehicles.length === 0 ? <EmptyState>{t('worker.noVehicles')}</EmptyState> : null}
      <ul className="grid gap-4 md:grid-cols-2">
        {home.data?.vehicles.map((v) => {
          const isBlocked = blocked(v.status);
          return (
            <li key={v.id} className={cn('flex flex-col overflow-hidden rounded-lg border-2 bg-surface animate-rise', isBlocked ? 'border-danger' : 'border-line')}>
              {isBlocked ? <div aria-hidden="true" className="hazard-stripes h-2" /> : null}
              <div className="flex-1 px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Plate size="lg">{v.identifier}</Plate>
                  <VehicleStatusBadge status={v.status} />
                </div>
                <p className="mt-3 text-lg font-semibold">{v.brand} {v.model}</p>
                <p className="text-sm text-ink-muted">{t('worker.lastOdometer', { value: formatDistance(v.lastOdometerKm, regional, i18n.language) })}</p>
                {v.shiftLabel ? <p className="text-sm text-ink-muted">{t('worker.shift', { shift: v.shiftLabel })}</p> : null}
                {isBlocked ? (
                  <p className="mt-3 flex items-start gap-2 font-semibold text-danger">
                    <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                    {t('worker.blocked')}
                  </p>
                ) : !v.template ? (
                  <p className="mt-3 text-warn">{t('worker.noTemplate')}</p>
                ) : null}
                <VehicleDocuments vehicle={v} onRenew={(type) => setRenewal({ vehicleId: v.id, type })} onChanged={() => void home.reload()} />
              </div>
              <div className="flex flex-wrap gap-2 border-t border-line px-5 py-3">
                {!isBlocked && v.template && !trip ? (
                  <Link to={`/driver/checklist/${v.id}`} className={cn(buttonVariants({ size: 'lg' }), 'flex-1')} aria-label={t('worker.startChecklistFor', { vehicle: v.identifier })}>
                    <ClipboardCheck aria-hidden="true" />
                    {t('worker.startChecklist')}
                  </Link>
                ) : null}
                <Button variant="outline" onClick={() => setIncidentFor(v.id)} aria-label={`${t('worker.reportIncident')}: ${v.identifier}`}>
                  <AlertTriangle aria-hidden="true" />
                  {t('worker.reportIncident')}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>

      {trip ? <EndTripDialog open={endOpen} onOpenChange={setEndOpen} trip={trip} onDone={() => void home.reload()} /> : null}
      <RenewalUploadDialog
        vehicle={renewalVehicle}
        type={renewal?.type ?? null}
        onClose={() => setRenewal(null)}
        onDone={() => {
          setRenewal(null);
          void home.reload();
        }}
      />
      <IncidentDialog vehicleId={incidentFor} home={home.data} onClose={() => setIncidentFor(null)} onDone={() => void home.reload()} />
    </>
  );
}

function EndTripDialog({ open, onOpenChange, trip, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; trip: NonNullable<WorkerHome['activeTrip']>; onDone: () => void }) {
  const { t } = useTranslation();
  const session = useSession();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const regional = session.tenant ?? DEFAULT_REGIONAL;
  const [odometer, setOdometer] = useState(String(Math.round(kmToUnit(trip.startOdometerKm, regional.distanceUnit))));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { cached: _c, ...end } = await captureFix().catch(() => ({ latitude: trip.startLatitude, longitude: trip.startLongitude, accuracyM: 9999, timestampUtc: new Date().toISOString(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, address: null, cached: true }));
      await api.endTrip({ tripId: trip.id, odometerKm: Math.round(unitToKm(Number(odometer), regional.distanceUnit)), end });
      toast(t('worker.tripEnded'));
      onOpenChange(false);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('worker.endTripTitle', { vehicle: trip.vehicleIdentifier })}
      description={t('worker.endTripHelp')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
          <Button type="submit" form="end-trip" disabled={busy}>{t('worker.endTrip')}</Button>
        </>
      }
    >
      <form id="end-trip" onSubmit={submit} className="flex flex-col gap-4">
        {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
        <Field label={t('worker.endOdometer', { unit: t(`units.${regional.distanceUnit}`) })} required>
          {(p) => <Input {...p} type="number" inputMode="numeric" min={0} required className="text-lg tabular" value={odometer} onChange={(e) => setOdometer(e.target.value)} />}
        </Field>
      </form>
    </Dialog>
  );
}

const SEVERITIES: AlertSeverity[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

function IncidentDialog({ vehicleId, home, onClose, onDone }: { vehicleId: string | null; home: WorkerHome | null; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [severity, setSeverity] = useState<AlertSeverity>('MEDIUM');
  const [blocks, setBlocks] = useState(false);
  const [photos, setPhotos] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const vehicle = home?.vehicles.find((v) => v.id === vehicleId);

  const reset = () => {
    setTitle('');
    setDescription('');
    setSeverity('MEDIUM');
    setBlocks(false);
    setPhotos([]);
    setError(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!vehicleId) return;
    setBusy(true);
    setError(null);
    try {
      const fix = await captureFix().catch(() => null);
      const location = fix ? (({ cached: _c, ...rest }) => rest)(fix) : null;
      const id = crypto.randomUUID();
      const outcome = await submitOrQueue(api, {
        id,
        kind: 'incident',
        payload: {
          clientIncidentId: id,
          vehicleId,
          tripId: home?.activeTrip?.vehicleId === vehicleId ? home.activeTrip.id : null,
          title: title.trim(),
          description: description.trim(),
          severity,
          blocksVehicle: blocks,
          photoKeys: photos,
          location,
        },
        summary: { vehicleIdentifier: vehicle?.identifier ?? '', title: title.trim() },
      });
      toast(outcome.status === 'sent' ? t('incident.sent') : t('incident.queued'), outcome.status === 'sent' ? 'ok' : 'info');
      reset();
      onClose();
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={vehicleId !== null}
      onOpenChange={(o) => !o && onClose()}
      title={t('incident.title')}
      description={vehicle ? `${t('incident.vehicle')}: ${vehicle.identifier}` : undefined}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" form="incident-form" disabled={busy}>{t('incident.submit')}</Button>
        </>
      }
    >
      <form id="incident-form" onSubmit={submit} className="flex flex-col gap-4">
        {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
        <Field label={t('incident.what')} required>
          {(p) => <Input {...p} required minLength={3} placeholder={t('incident.whatPlaceholder')} value={title} onChange={(e) => setTitle(e.target.value)} />}
        </Field>
        <Field label={t('incident.description')} required>
          {(p) => <Textarea {...p} required minLength={3} value={description} onChange={(e) => setDescription(e.target.value)} />}
        </Field>
        <Field label={t('incident.severity')}>
          {(p) => (
            <Select {...p} value={severity} onChange={(e) => setSeverity(e.target.value as AlertSeverity)}>
              {SEVERITIES.map((s) => <option key={s} value={s}>{t(`enums.alertSeverity.${s}`)}</option>)}
            </Select>
          )}
        </Field>
        <div className="flex items-start gap-3">
          <Checkbox id="incident-blocks" checked={blocks} onChange={(e) => setBlocks(e.target.checked)} aria-describedby="incident-blocks-help" className="mt-0.5" />
          <div>
            <label htmlFor="incident-blocks" className="font-semibold cursor-pointer">{t('incident.blocks')}</label>
            <p id="incident-blocks-help" className="text-sm text-ink-muted">{t('incident.blocksHelp')}</p>
          </div>
        </div>
        <div>
          <p className="mb-1 text-sm font-semibold">{t('incident.photos')}</p>
          <PhotoCapture keys={photos} max={3} label={title || t('incident.title')} onChange={setPhotos} />
        </div>
        <p className="text-sm text-ink-muted">{t('incident.location')}</p>
      </form>
    </Dialog>
  );
}
