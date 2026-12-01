import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select, Textarea } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import {
  api,
  MAINTENANCE_KINDS,
  MAX_MAINTENANCE_FILES,
  MIN_CHANGE_REASON,
  type Maintenance,
  type MaintenanceChange,
  type MaintenanceField,
  type MaintenanceKind,
  type MaintenancePatch,
  type Vehicle,
} from '@/lib/api';
import { DEFAULT_REGIONAL, formatDateTime, kmToUnit, unitToKm } from '@/lib/format';
import { FilePicker, MaintenanceFiles, MaintenancePeriod, MaintenanceStatusBadge, uploadMaintenanceFiles, useFieldText, useMaintenanceError, useTenantToday } from './maintenance-ui';

type VehicleRef = Pick<Vehicle, 'id' | 'identifier' | 'currentOdometerKm'>;

function useUnits() {
  const { t } = useTranslation();
  const session = useSession();
  const regional = session.tenant ?? DEFAULT_REGIONAL;
  return {
    distUnit: t(`units.${regional.distanceUnit}`),
    toKm: (v: string) => (v.trim() === '' ? null : Math.round(unitToKm(Number(v), regional.distanceUnit))),
    fromKm: (km: number | null | undefined) => (km == null ? '' : String(Math.round(kmToUnit(km, regional.distanceUnit)))),
  };
}
const num = (v: string) => (v.trim() === '' ? null : Number(v));

function KindSelect({ value, onChange }: { value: MaintenanceKind; onChange: (k: MaintenanceKind) => void }) {
  const { t } = useTranslation();
  return (
    <Field label={t('maintenance.field.kind')}>
      {(p) => (
        <Select {...p} value={value} onChange={(e) => onChange(e.target.value as MaintenanceKind)}>
          {MAINTENANCE_KINDS.map((k) => (
            <option key={k} value={k}>{t(`maintenance.kind.${k}`)}</option>
          ))}
        </Select>
      )}
    </Field>
  );
}

/** "Enviar a taller": fecha de ida, motivo y (opcional) taller. */
export function SendToWorkshopDialog({ vehicle, onClose, onDone }: { vehicle: VehicleRef | null; onClose: () => void; onDone: (m: Maintenance) => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useMaintenanceError();
  const today = useTenantToday();
  const [kind, setKind] = useState<MaintenanceKind>('PREVENTIVE');
  const [sentOn, setSentOn] = useState(today);
  const [reason, setReason] = useState('');
  const [workshop, setWorkshop] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!vehicle) return;
    setKind('PREVENTIVE');
    setSentOn(today);
    setReason('');
    setWorkshop('');
    setError(null);
  }, [vehicle, today]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!vehicle) return;
    setBusy(true);
    setError(null);
    try {
      const m = await api.openMaintenance({ vehicleId: vehicle.id, kind, sentOn, reason: reason.trim() || null, workshop: workshop.trim() || null, odometerKm: vehicle.currentOdometerKm });
      toast(t('maintenance.send.done'));
      onDone(m);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={vehicle !== null}
      onOpenChange={(o) => !o && onClose()}
      title={t('maintenance.send.title')}
      description={vehicle ? t('maintenance.send.description', { vehicle: vehicle.identifier }) : undefined}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" form="send-workshop-form" disabled={busy}>{busy ? t('common.saving') : t('maintenance.send.submit')}</Button>
        </>
      }
    >
      <form id="send-workshop-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error ? <Callout tone="danger" role="alert" className="sm:col-span-2">{error}</Callout> : null}
        <Field label={t('maintenance.field.sentOn')} required>
          {(p) => <Input {...p} type="date" required max={today} value={sentOn} onChange={(e) => setSentOn(e.target.value)} />}
        </Field>
        <KindSelect value={kind} onChange={setKind} />
        <Field label={t('maintenance.field.reason')} className="sm:col-span-2">
          {(p) => <Textarea {...p} rows={2} maxLength={500} placeholder={t('maintenance.send.reasonPlaceholder')} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
        <Field label={t('maintenance.field.workshop')} className="sm:col-span-2">
          {(p) => <Input {...p} maxLength={160} value={workshop} onChange={(e) => setWorkshop(e.target.value)} />}
        </Field>
      </form>
    </Dialog>
  );
}

/**
 * Vuelta del taller (completa la pasada abierta) o registro de una mantención pasada.
 * Qué se le hizo es obligatorio; costo, km y adjuntos son opcionales.
 */
export function CompleteMaintenanceDialog({
  open,
  vehicle,
  maintenance,
  onClose,
  onDone,
}: {
  open: boolean;
  /** Vehículo (para registrar una pasada o mostrar la patente) */
  vehicle: VehicleRef | null;
  /** Pasada abierta a completar; null = registrar una mantención pasada */
  maintenance: Maintenance | null;
  onClose: () => void;
  onDone: (m: Maintenance) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useMaintenanceError();
  const today = useTenantToday();
  const { distUnit, toKm, fromKm } = useUnits();
  const registering = !maintenance;
  const [kind, setKind] = useState<MaintenanceKind>('PREVENTIVE');
  const [sentOn, setSentOn] = useState(today);
  const [returnedOn, setReturnedOn] = useState(today);
  const [reason, setReason] = useState('');
  const [description, setDescription] = useState('');
  const [workshop, setWorkshop] = useState('');
  const [odometer, setOdometer] = useState('');
  const [cost, setCost] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState<'upload' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setKind(maintenance?.kind ?? 'PREVENTIVE');
    setSentOn(maintenance?.sentOn ?? today);
    setReturnedOn(today);
    setReason(maintenance?.reason ?? '');
    setDescription('');
    setWorkshop(maintenance?.workshop ?? '');
    setOdometer(registering ? '' : fromKm(vehicle?.currentOdometerKm ?? maintenance?.odometerKm));
    setCost('');
    setFiles([]);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, maintenance?.id]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!vehicle && !maintenance) return;
    setError(null);
    try {
      setBusy('upload');
      const fileKeys = await uploadMaintenanceFiles(files);
      setBusy('save');
      const common = { kind, description: description.trim(), workshop: workshop.trim() || null, returnedOn, odometerKm: toKm(odometer), cost: num(cost), fileKeys };
      const m = maintenance
        ? await api.completeMaintenance(maintenance.id, common)
        : await api.registerMaintenance({ ...common, vehicleId: vehicle!.id, sentOn, reason: reason.trim() || null });
      toast(t('maintenance.complete.done'));
      onDone(m);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const identifier = maintenance?.vehicleIdentifier ?? vehicle?.identifier ?? '';
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={registering ? t('maintenance.complete.registerTitle') : t('maintenance.complete.title')}
      description={registering ? t('maintenance.complete.registerDescription') : t('maintenance.complete.description', { vehicle: identifier })}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" form="complete-maintenance-form" disabled={busy !== null}>
            {busy === 'upload' ? t('maintenance.complete.uploading') : busy === 'save' ? t('common.saving') : registering ? t('maintenance.complete.submitRegister') : t('maintenance.complete.submit')}
          </Button>
        </>
      }
    >
      <form id="complete-maintenance-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error ? <Callout tone="danger" role="alert" className="sm:col-span-2">{error}</Callout> : null}
        {maintenance?.reason ? (
          <p className="text-sm text-ink-muted sm:col-span-2">
            <span className="font-semibold text-ink">{t('maintenance.field.reason')}:</span> {maintenance.reason}
          </p>
        ) : null}
        <Field label={t('maintenance.field.sentOn')} required>
          {(p) => <Input {...p} type="date" required max={today} disabled={!registering} value={sentOn} onChange={(e) => setSentOn(e.target.value)} />}
        </Field>
        <Field label={t('maintenance.field.returnedOn')} required>
          {(p) => <Input {...p} type="date" required min={sentOn} max={today} value={returnedOn} onChange={(e) => setReturnedOn(e.target.value)} />}
        </Field>
        <KindSelect value={kind} onChange={setKind} />
        <Field label={t('maintenance.field.workshop')}>
          {(p) => <Input {...p} maxLength={160} value={workshop} onChange={(e) => setWorkshop(e.target.value)} />}
        </Field>
        {registering ? (
          <Field label={t('maintenance.field.reason')} className="sm:col-span-2">
            {(p) => <Input {...p} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        ) : null}
        <Field label={t('maintenance.field.description')} required className="sm:col-span-2">
          {(p) => <Textarea {...p} rows={4} required minLength={3} maxLength={4000} placeholder={t('maintenance.complete.descriptionPlaceholder')} value={description} onChange={(e) => setDescription(e.target.value)} />}
        </Field>
        <Field label={`${t('maintenance.field.odometerKm')} (${distUnit})`} hint={t('maintenance.complete.odometerHint')}>
          {(p) => <Input {...p} type="number" min={0} inputMode="numeric" value={odometer} onChange={(e) => setOdometer(e.target.value)} />}
        </Field>
        <Field label={t('maintenance.field.cost')}>
          {(p) => <Input {...p} type="number" min={0} step="any" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} />}
        </Field>
        <fieldset className="sm:col-span-2">
          <legend className="mb-1 text-sm font-semibold">{t('maintenance.complete.files')}</legend>
          <p className="mb-2 text-sm text-ink-muted">{t('maintenance.complete.filesHint', { max: MAX_MAINTENANCE_FILES })}</p>
          <FilePicker files={files} onChange={setFiles} />
        </fieldset>
      </form>
    </Dialog>
  );
}

/** Anular un envío a taller hecho por error. */
export function CancelWorkshopDialog({ maintenance, onClose, onDone }: { maintenance: Maintenance | null; onClose: () => void; onDone: (m: Maintenance) => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useMaintenanceError();
  const [busy, setBusy] = useState(false);
  return (
    <ConfirmDialog
      open={maintenance !== null}
      onOpenChange={(o) => !o && onClose()}
      title={t('maintenance.complete.cancelTitle')}
      description={t('maintenance.complete.cancelBody')}
      confirmLabel={t('maintenance.complete.cancelConfirm')}
      destructive
      busy={busy}
      onConfirm={async () => {
        if (!maintenance) return;
        setBusy(true);
        try {
          const m = await api.cancelMaintenance(maintenance.id);
          toast(t('maintenance.complete.cancelled'));
          onDone(m);
        } catch (e) {
          toast(errorMessage(e), 'danger');
        } finally {
          setBusy(false);
        }
      }}
    />
  );
}

/**
 * Modificar una mantención completada. Motivo obligatorio. El gerente la aplica de inmediato;
 * el supervisor la envía al gerente para que la autorice.
 */
export function ChangeMaintenanceDialog({ maintenance, onClose, onDone }: { maintenance: Maintenance | null; onClose: () => void; onDone: (m: Maintenance) => void }) {
  const { t } = useTranslation();
  const session = useSession();
  const toast = useToast();
  const errorMessage = useMaintenanceError();
  const today = useTenantToday();
  const { distUnit, toKm, fromKm } = useUnits();
  const isAdmin = session.user.role === 'ADMIN';
  const [form, setForm] = useState({ kind: 'PREVENTIVE' as MaintenanceKind, reason: '', description: '', workshop: '', sentOn: '', returnedOn: '', odometer: '', cost: '' });
  const [why, setWhy] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!maintenance) return;
    setForm({
      kind: maintenance.kind,
      reason: maintenance.reason ?? '',
      description: maintenance.description ?? '',
      workshop: maintenance.workshop ?? '',
      sentOn: maintenance.sentOn,
      returnedOn: maintenance.returnedOn ?? '',
      odometer: fromKm(maintenance.odometerKm),
      cost: maintenance.cost == null ? '' : String(maintenance.cost),
    });
    setWhy('');
    setFiles([]);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maintenance?.id, maintenance?.version]);

  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!maintenance) return;
    const m = maintenance;
    const changes: MaintenancePatch = {};
    const put = <K extends keyof MaintenancePatch>(k: K, v: MaintenancePatch[K]) => {
      if ((v ?? null) !== (m[k] ?? null)) changes[k] = v;
    };
    put('kind', form.kind);
    put('reason', form.reason.trim() || null);
    put('description', form.description.trim());
    put('workshop', form.workshop.trim() || null);
    put('sentOn', form.sentOn);
    put('returnedOn', form.returnedOn);
    // El km se compara en la unidad de la empresa para no "cambiarlo" por redondeo.
    if (form.odometer !== fromKm(m.odometerKm)) changes.odometerKm = toKm(form.odometer);
    put('cost', num(form.cost));
    if (!Object.keys(changes).length && !files.length) {
      setError(t('maintenance.change.nothing'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const addFileKeys = await uploadMaintenanceFiles(files);
      const updated = await api.requestMaintenanceChange(m.id, { reason: why.trim(), changes, addFileKeys });
      toast(isAdmin ? t('maintenance.change.doneAdmin') : t('maintenance.change.doneSupervisor'));
      onDone(updated);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={maintenance !== null}
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={t('maintenance.change.title')}
      description={isAdmin ? t('maintenance.change.descriptionAdmin') : t('maintenance.change.descriptionSupervisor')}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" form="change-maintenance-form" disabled={busy || !!maintenance?.pendingChange}>
            {busy ? t('common.saving') : isAdmin ? t('maintenance.change.submitAdmin') : t('maintenance.change.submitSupervisor')}
          </Button>
        </>
      }
    >
      <form id="change-maintenance-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {maintenance?.pendingChange ? <Callout tone="warn" className="sm:col-span-2">{t('maintenance.change.pendingExists')}</Callout> : null}
        {error ? <Callout tone="danger" role="alert" className="sm:col-span-2">{error}</Callout> : null}
        <Field label={t('maintenance.change.reason')} required hint={t('maintenance.change.reasonHint', { min: MIN_CHANGE_REASON })} className="sm:col-span-2">
          {(p) => <Textarea {...p} rows={2} required minLength={MIN_CHANGE_REASON} maxLength={500} placeholder={t('maintenance.change.reasonPlaceholder')} value={why} onChange={(e) => setWhy(e.target.value)} />}
        </Field>
        <Field label={t('maintenance.field.sentOn')} required>
          {(p) => <Input {...p} type="date" required max={today} value={form.sentOn} onChange={(e) => set('sentOn', e.target.value)} />}
        </Field>
        <Field label={t('maintenance.field.returnedOn')} required>
          {(p) => <Input {...p} type="date" required min={form.sentOn} max={today} value={form.returnedOn} onChange={(e) => set('returnedOn', e.target.value)} />}
        </Field>
        <KindSelect value={form.kind} onChange={(k) => set('kind', k)} />
        <Field label={t('maintenance.field.workshop')}>
          {(p) => <Input {...p} maxLength={160} value={form.workshop} onChange={(e) => set('workshop', e.target.value)} />}
        </Field>
        <Field label={t('maintenance.field.reason')} className="sm:col-span-2">
          {(p) => <Input {...p} maxLength={500} value={form.reason} onChange={(e) => set('reason', e.target.value)} />}
        </Field>
        <Field label={t('maintenance.field.description')} required className="sm:col-span-2">
          {(p) => <Textarea {...p} rows={4} required minLength={3} maxLength={4000} value={form.description} onChange={(e) => set('description', e.target.value)} />}
        </Field>
        <Field label={`${t('maintenance.field.odometerKm')} (${distUnit})`}>
          {(p) => <Input {...p} type="number" min={0} inputMode="numeric" value={form.odometer} onChange={(e) => set('odometer', e.target.value)} />}
        </Field>
        <Field label={t('maintenance.field.cost')}>
          {(p) => <Input {...p} type="number" min={0} step="any" inputMode="decimal" value={form.cost} onChange={(e) => set('cost', e.target.value)} />}
        </Field>
        <fieldset className="sm:col-span-2">
          <legend className="mb-2 text-sm font-semibold">{t('maintenance.change.addFiles')}</legend>
          <FilePicker files={files} onChange={setFiles} max={Math.max(0, MAX_MAINTENANCE_FILES - (maintenance?.files.length ?? 0))} />
        </fieldset>
      </form>
    </Dialog>
  );
}

/** Tabla "campo · antes · después" de un cambio. */
export function ChangeDiff({ change, currency }: { change: Pick<MaintenanceChange, 'previous' | 'next' | 'addedFiles'>; currency: string }) {
  const { t } = useTranslation();
  const text = useFieldText();
  const fields = Object.keys(change.next) as MaintenanceField[];
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wider text-ink-muted">
            <th scope="col" className="py-1 pr-3 font-semibold"><span className="sr-only">{t('maintenance.field.kind')}</span></th>
            <th scope="col" className="py-1 pr-3 font-semibold">{t('maintenance.review.before')}</th>
            <th scope="col" className="py-1 font-semibold">{t('maintenance.review.after')}</th>
          </tr>
        </thead>
        <tbody>
          {fields.map((f) => (
            <tr key={f} className="border-t border-line align-top">
              <th scope="row" className="py-1.5 pr-3 text-left font-semibold">{t(`maintenance.field.${f}`)}</th>
              <td className="py-1.5 pr-3 text-ink-muted line-through decoration-danger/60">{text(f, change.previous[f], currency)}</td>
              <td className="py-1.5 font-semibold">{text(f, change.next[f], currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {change.addedFiles ? <p className="mt-1 text-sm font-semibold">{t('maintenance.review.plusFiles', { count: change.addedFiles })}</p> : null}
    </div>
  );
}

/** El gerente autoriza o rechaza (con nota obligatoria) el cambio pendiente. */
export function ReviewChangeActions({ maintenance, onDone }: { maintenance: Maintenance; onDone: (m: Maintenance) => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useMaintenanceError();
  const [mode, setMode] = useState<'approve' | 'reject' | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const change = maintenance.pendingChange;
  if (!change || !maintenance.canReview) return null;
  const decide = async () => {
    setBusy(true);
    try {
      const m = mode === 'approve' ? await api.approveMaintenanceChange(maintenance.id, change.id, note.trim() || null) : await api.rejectMaintenanceChange(maintenance.id, change.id, note.trim());
      toast(mode === 'approve' ? t('maintenance.review.approved') : t('maintenance.review.rejected'));
      setMode(null);
      setNote('');
      onDone(m);
    } catch (e) {
      toast(errorMessage(e), 'danger');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => setMode('approve')}>{t('maintenance.review.approve')}</Button>
        <Button size="sm" variant="outline" onClick={() => setMode('reject')}>{t('maintenance.review.reject')}</Button>
      </div>
      <ConfirmDialog
        open={mode !== null}
        onOpenChange={(o) => !o && setMode(null)}
        title={mode === 'approve' ? t('maintenance.review.approveTitle') : t('maintenance.review.rejectTitle')}
        description={t('maintenance.review.reason', { reason: change.reason })}
        confirmLabel={mode === 'approve' ? t('maintenance.review.approve') : t('maintenance.review.reject')}
        destructive={mode === 'reject'}
        busy={busy || (mode === 'reject' && note.trim().length < 3)}
        onConfirm={() => void decide()}
      >
        <Field label={t('maintenance.review.noteLabel')} required={mode === 'reject'} hint={mode === 'reject' ? t('maintenance.review.rejectNoteHint') : undefined}>
          {(p) => <Textarea {...p} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
      </ConfirmDialog>
    </>
  );
}

/** Detalle: versión actual, versión original (si se modificó) y registro de cambios. */
export function MaintenanceDetailDialog({ maintenance, onClose, onChanged, onEdit }: { maintenance: Maintenance | null; onClose: () => void; onChanged: (m: Maintenance) => void; onEdit: (m: Maintenance) => void }) {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const text = useFieldText();
  const [showOriginal, setShowOriginal] = useState(false);
  useEffect(() => setShowOriginal(false), [maintenance?.id]);
  if (!maintenance) return null;
  const m = maintenance;
  const rows: MaintenanceField[] = ['kind', 'sentOn', 'returnedOn', 'workshop', 'reason', 'description', 'odometerKm', 'cost'];
  const values = (v: Partial<Record<MaintenanceField, unknown>>) => (
    <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[max-content_1fr]">
      {rows.map((f) => (
        <div key={f} className="contents">
          <dt className="text-sm font-semibold text-ink-muted">{t(`maintenance.field.${f}`)}</dt>
          <dd className="whitespace-pre-line">{text(f, v[f], m.currency)}</dd>
        </div>
      ))}
    </dl>
  );
  const isAdmin = session.user.role === 'ADMIN';
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={t('maintenance.detail.title', { vehicle: m.vehicleIdentifier })}
      description={<MaintenancePeriod m={m} />}
      footer={
        <>
          {m.status === 'COMPLETED' && m.canWrite && !m.pendingChange ? (
            <Button variant="outline" onClick={() => onEdit(m)}>{isAdmin ? t('maintenance.change.action') : t('maintenance.change.actionRequest')}</Button>
          ) : null}
          <Button onClick={onClose}>{t('common.close')}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center gap-2">
          <MaintenanceStatusBadge status={m.status} />
          {m.edited ? <span className="text-sm font-semibold text-warn">{t('maintenance.edited')}</span> : null}
          {m.createdByName ? <span className="text-sm text-ink-muted">{t('maintenance.registeredBy', { name: m.completedByName ?? m.createdByName })}</span> : null}
        </div>

        {m.pendingChange ? (
          <section className="rounded-md border border-warn bg-warn-soft/40 p-3" aria-label={t('maintenance.pendingBadge')}>
            <p className="font-semibold">{t('maintenance.pendingBadge')}</p>
            <p className="text-sm text-ink-muted">{t('maintenance.review.requestedBy', { name: m.pendingChange.requestedByName ?? '—', when: formatDateTime(m.pendingChange.requestedAt, i18n.language) })}</p>
            <p className="my-2 text-sm">{t('maintenance.review.reason', { reason: m.pendingChange.reason })}</p>
            <ChangeDiff change={m.pendingChange} currency={m.currency} />
            <div className="mt-3">
              <ReviewChangeActions maintenance={m} onDone={onChanged} />
            </div>
          </section>
        ) : null}

        <section>
          <h3 className="mb-2 font-display text-lg font-semibold uppercase tracking-wider">{t('maintenance.detail.current')}</h3>
          {values(m)}
          {m.files.length ? <div className="mt-3"><MaintenanceFiles files={m.files} /></div> : null}
        </section>

        {m.original && m.edited ? (
          <section>
            <Button variant="link" onClick={() => setShowOriginal((s) => !s)} aria-expanded={showOriginal}>
              {showOriginal ? t('maintenance.detail.hideOriginal') : t('maintenance.detail.showOriginal')}
            </Button>
            {showOriginal ? (
              <div className="mt-2 rounded-md border border-line bg-sunken p-3">
                <h3 className="font-display text-lg font-semibold uppercase tracking-wider">{t('maintenance.detail.original')}</h3>
                <p className="mb-2 text-sm text-ink-muted">{t('maintenance.detail.originalHint')}</p>
                {values(m.original)}
              </div>
            ) : null}
          </section>
        ) : null}

        {m.status === 'COMPLETED' ? (
          <section>
            <h3 className="mb-2 font-display text-lg font-semibold uppercase tracking-wider">{t('maintenance.detail.changesTitle')}</h3>
            {m.changes.some((c) => c.status !== 'PENDING') ? (
              <ol className="flex flex-col gap-3">
                {m.changes.filter((c) => c.status !== 'PENDING').reverse().map((c) => (
                  <li key={c.id} className="rounded-md border border-line p-3">
                    <p className="text-sm">
                      <span className="font-semibold">{t(`maintenance.changeStatus.${c.status}`)}</span>
                      {' · '}
                      {t('maintenance.detail.changeBy', { name: c.requestedByName ?? '—', when: formatDateTime(c.requestedAt, i18n.language) })}
                    </p>
                    <p className="my-1 text-sm">{t('maintenance.review.reason', { reason: c.reason })}</p>
                    <ChangeDiff change={c} currency={m.currency} />
                    {c.reviewedAt && c.reviewedByName ? (
                      <p className="mt-1 text-xs text-ink-muted">
                        {t('maintenance.detail.reviewedBy', { status: t(`maintenance.changeStatus.${c.status}`), name: c.reviewedByName, when: formatDateTime(c.reviewedAt, i18n.language) })}
                        {c.reviewNote ? ` · ${c.reviewNote}` : ''}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-ink-muted">{t('maintenance.detail.noChanges')}</p>
            )}
          </section>
        ) : null}
      </div>
    </Dialog>
  );
}
