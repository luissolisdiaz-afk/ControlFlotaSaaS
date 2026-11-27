import { CalendarClock, HeartPulse, History, Palmtree, ShieldCheck } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, type AuditLogEntry, type Substitution, type SubstitutionKind, type SubstitutionStatus, type User } from '@/lib/api';
import { formatDate, formatDateTime, fullName } from '@/lib/format';

const KIND_ICON = { VACATION: Palmtree, MEDICAL_LEAVE: HeartPulse } as const;

function KindBadge({ kind }: { kind: SubstitutionKind }) {
  const { t } = useTranslation();
  const Icon = KIND_ICON[kind];
  return (
    <Badge tone={kind === 'MEDICAL_LEAVE' ? 'danger' : 'ok'}>
      <Icon aria-hidden="true" />
      {t(`vacations.kind.${kind}`)}
    </Badge>
  );
}

const STATUS_TONE: Record<SubstitutionStatus, BadgeTone> = { ACTIVE: 'signal', SCHEDULED: 'info', FINISHED: 'neutral', CANCELLED: 'neutral' };

/** Fecha local de hoy (YYYY-MM-DD) en la zona horaria de la empresa. */
const todayIn = (tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Modo vacaciones (solo Admin): un supervisor reemplaza a otro entre dos fechas. Durante el
 * periodo el reemplazante suma el alcance y los permisos del titular; al terminar vuelve solo
 * a lo suyo. Abajo, el registro de auditoría de reemplazos y cambios de alcance.
 */
export function VacationsPage() {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const session = useSession();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const tz = session.tenant?.timezone ?? 'UTC';
  const today = todayIn(tz);

  const users = useResource(() => api.listUsers(), []);
  const subs = useResource(() => api.listSubstitutions(), []);
  const audit = useResource(() => api.listAuditLogs({ limit: 50 }), []);

  const empty = { kind: 'VACATION' as SubstitutionKind, absentId: '', substituteId: '', startsOn: today, endsOn: addDays(today, 14), reason: '' };
  const [form, setForm] = useState(empty);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<Substitution | null>(null);
  const [endTarget, setEndTarget] = useState<Substitution | null>(null);
  const [newEnd, setNewEnd] = useState('');
  const [endError, setEndError] = useState<string | null>(null);

  const supervisors = useMemo(() => (users.data ?? []).filter((u) => u.role === 'SUBADMIN' && u.isActive), [users.data]);
  const byId = (id: string) => supervisors.find((u) => u.id === id);
  const absent = byId(form.absentId);
  const substitute = byId(form.substituteId);
  const current = (subs.data ?? []).filter((s) => s.status === 'ACTIVE' || s.status === 'SCHEDULED');
  const past = (subs.data ?? []).filter((s) => s.status === 'FINISHED' || s.status === 'CANCELLED');

  const scopeText = (u: User) => ({
    vehicles: u.vehicleScope ? t('scope.someVehicles', { count: u.vehicleScope.length }) : t('vacations.previewAllVehicles'),
    drivers: u.driverScope ? t('scope.someDrivers', { count: u.driverScope.length }) : t('vacations.previewAllDrivers'),
  });

  const reloadAll = () => {
    void subs.reload();
    void audit.reload();
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.createSubstitution({ ...form, reason: form.reason.trim() || null });
      toast(t('vacations.created'));
      setForm(empty);
      reloadAll();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!cancelTarget) return;
    setBusy(true);
    try {
      await api.cancelSubstitution(cancelTarget.id);
      toast(t('vacations.cancelled'));
      setCancelTarget(null);
      reloadAll();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const changeEnd = async (e: FormEvent) => {
    e.preventDefault();
    if (!endTarget) return;
    setBusy(true);
    setEndError(null);
    try {
      await api.updateSubstitution(endTarget.id, { endsOn: newEnd });
      toast(t('vacations.endChanged'));
      setEndTarget(null);
      reloadAll();
    } catch (err) {
      setEndError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const auditText = (l: AuditLogEntry) => {
    const key = `vacations.auditAction.${l.action}`;
    const data = Object.fromEntries(
      Object.entries(l.data).map(([k, v]) => [k, typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? formatDate(v, lng) : v]),
    );
    const kind = l.data.kind as SubstitutionKind | undefined;
    data.kindLabel = t(`vacations.kindLower.${kind ?? 'VACATION'}`);
    return i18n.exists(key) ? t(key as 'vacations.auditAction.user.created', data) : l.action;
  };

  return (
    <>
      <PageHeader title={t('vacations.title')} subtitle={t('vacations.subtitle')} />

      <div className="mb-8 grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card>
          <CardHeader>
            <CardTitle>{t('vacations.newCover')}</CardTitle>
          </CardHeader>
          <CardBody>
            {users.loading && !users.data ? <Spinner /> : null}
            {users.data && supervisors.length < 2 ? <Callout tone="warn">{t('vacations.needTwo')}</Callout> : null}
            {supervisors.length >= 2 ? (
              <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
                {error ? <Callout tone="danger" role="alert" className="sm:col-span-2">{error}</Callout> : null}
                <fieldset className="grid gap-2 sm:col-span-2">
                  <legend className="mb-1 text-sm font-semibold">{t('vacations.kindLabel')}</legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {(['VACATION', 'MEDICAL_LEAVE'] as const).map((k) => {
                      const Icon = KIND_ICON[k];
                      return (
                        <label
                          key={k}
                          className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-md border-2 px-3 py-2 ${form.kind === k ? 'border-ink bg-sunken' : 'border-line'}`}
                        >
                          <input type="radio" name="kind" className="size-5 accent-[var(--color-ink)]" checked={form.kind === k} onChange={() => setForm((f) => ({ ...f, kind: k }))} />
                          <Icon aria-hidden="true" className="size-5" />
                          <span className="font-semibold">{t(`vacations.kind.${k}`)}</span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
                <Field label={t('vacations.absent')} required>
                  {(p) => (
                    <Select {...p} required value={form.absentId} onChange={(e) => setForm((f) => ({ ...f, absentId: e.target.value }))}>
                      <option value="">{t('vacations.pick')}</option>
                      {supervisors.map((u) => (
                        <option key={u.id} value={u.id}>{fullName(u)}</option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label={t('vacations.substitute')} required>
                  {(p) => (
                    <Select {...p} required value={form.substituteId} onChange={(e) => setForm((f) => ({ ...f, substituteId: e.target.value }))}>
                      <option value="">{t('vacations.pick')}</option>
                      {supervisors.filter((u) => u.id !== form.absentId).map((u) => (
                        <option key={u.id} value={u.id}>{fullName(u)}</option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label={t('vacations.startsOn')} required>
                  {(p) => <Input {...p} type="date" required value={form.startsOn} onChange={(e) => setForm((f) => ({ ...f, startsOn: e.target.value }))} />}
                </Field>
                <Field label={t('vacations.endsOn')} required>
                  {(p) => <Input {...p} type="date" required min={form.startsOn} value={form.endsOn} onChange={(e) => setForm((f) => ({ ...f, endsOn: e.target.value }))} />}
                </Field>
                <Field label={t('vacations.reason')} className="sm:col-span-2" hint={form.kind === 'MEDICAL_LEAVE' ? t('vacations.medicalHint') : undefined}>
                  {(p) => <Input {...p} maxLength={200} placeholder={form.kind === 'MEDICAL_LEAVE' ? t('vacations.medicalPlaceholder') : t('vacations.reasonPlaceholder')} value={form.reason} onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))} />}
                </Field>
                {absent && substitute && form.startsOn && form.endsOn ? (
                  <p className="rounded-md bg-sunken px-3 py-2 text-sm sm:col-span-2">
                    {t('vacations.preview', {
                      from: formatDate(form.startsOn, lng),
                      to: formatDate(form.endsOn, lng),
                      substitute: fullName(substitute),
                      absent: fullName(absent),
                      ...scopeText(absent),
                    })}
                  </p>
                ) : null}
                <div className="sm:col-span-2">
                  <Button type="submit" disabled={busy}>
                    <CalendarClock aria-hidden="true" />
                    {busy ? t('common.saving') : t('vacations.create')}
                  </Button>
                </div>
              </form>
            ) : null}
          </CardBody>
        </Card>
        <Callout tone="info" title={t('vacations.howTitle')}>
          <ul className="mt-1 grid list-disc gap-2 pl-5 text-sm">
            <li>{t('vacations.how1')}</li>
            <li>{t('vacations.how2')}</li>
            <li>{t('vacations.how3')}</li>
          </ul>
        </Callout>
      </div>

      <h2 className="mb-3 font-display text-xl font-semibold uppercase tracking-wider">{t('vacations.current')}</h2>
      {subs.loading && !subs.data ? <Spinner /> : null}
      {subs.error ? <Callout tone="danger" role="alert">{errorMessage(subs.error)}</Callout> : null}
      {subs.data && !current.length ? <p className="mb-8 text-ink-muted">{t('vacations.empty')}</p> : null}
      {current.length ? (
        <ul className="mb-8 grid gap-3 md:grid-cols-2">
          {current.map((s) => (
            <li key={s.id}>
              <Card className={s.status === 'ACTIVE' ? 'border-2 border-signal' : undefined}>
                <CardBody className="grid gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex flex-wrap gap-1.5">
                      <Badge tone={STATUS_TONE[s.status]}>{t(`vacations.status.${s.status}`)}</Badge>
                      <KindBadge kind={s.kind} />
                    </span>
                    <span className="text-sm font-semibold tabular-nums">
                      {t('vacations.period', { from: formatDate(s.startsOn, lng), to: formatDate(s.endsOn, lng) })}
                    </span>
                  </div>
                  <p className="text-lg font-semibold">{t('vacations.covers', { substitute: s.substituteName, absent: s.absentName })}</p>
                  {s.reason ? <p className="text-sm text-ink-muted">{s.reason}</p> : null}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-ink-muted">{s.createdByName ? t('vacations.createdBy', { name: s.createdByName }) : null}</span>
                    <span className="flex flex-wrap gap-1.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setEndError(null);
                          setNewEnd(s.endsOn);
                          setEndTarget(s);
                        }}
                      >
                        {t('vacations.changeEnd')}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setCancelTarget(s)}>
                        {s.status === 'ACTIVE' ? t('vacations.endNow') : t('vacations.cancel')}
                      </Button>
                    </span>
                  </div>
                </CardBody>
              </Card>
            </li>
          ))}
        </ul>
      ) : null}

      <h2 className="mb-3 flex items-center gap-2 font-display text-xl font-semibold uppercase tracking-wider">
        <History aria-hidden="true" className="size-5" />
        {t('vacations.history')}
      </h2>
      {subs.data && !past.length ? <p className="mb-8 text-ink-muted">{t('vacations.emptyHistory')}</p> : null}
      {past.length ? (
        <Table label={t('vacations.history')} className="mb-8 rounded-lg border border-line bg-surface">
          <thead>
            <tr>
              <Th>{t('vacations.absent')}</Th>
              <Th>{t('vacations.kindLabel')}</Th>
              <Th>{t('vacations.substitute')}</Th>
              <Th>{t('vacations.startsOn')}</Th>
              <Th>{t('vacations.endsOn')}</Th>
              <Th>{t('vacations.reason')}</Th>
              <Th>{t('common.status')}</Th>
            </tr>
          </thead>
          <tbody>
            {past.map((s) => (
              <Tr key={s.id}>
                <Td className="font-semibold">{s.absentName}</Td>
                <Td><KindBadge kind={s.kind} /></Td>
                <Td>{s.substituteName}</Td>
                <Td className="whitespace-nowrap">{formatDate(s.startsOn, lng)}</Td>
                <Td className="whitespace-nowrap">{formatDate(s.endsOn, lng)}</Td>
                <Td>{s.reason ?? '—'}</Td>
                <Td>
                  <Badge tone={STATUS_TONE[s.status]}>{t(`vacations.status.${s.status}`)}</Badge>
                  {s.cancelledByName ? <span className="block text-xs text-ink-muted">{t('vacations.cancelledBy', { name: s.cancelledByName })}</span> : null}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : null}

      <h2 className="mb-3 flex items-center gap-2 font-display text-xl font-semibold uppercase tracking-wider">
        <ShieldCheck aria-hidden="true" className="size-5" />
        {t('vacations.auditTitle')}
      </h2>
      {audit.data && !audit.data.length ? <p className="text-ink-muted">{t('vacations.auditEmpty')}</p> : null}
      {audit.data?.length ? (
        <ol className="grid gap-2 rounded-lg border border-line bg-surface p-4">
          {audit.data.map((l) => (
            <li key={l.id} className="grid gap-0.5 border-b border-line pb-2 last:border-0 last:pb-0 sm:grid-cols-[12rem_1fr] sm:gap-4">
              <span className="text-xs text-ink-muted tabular-nums">{formatDateTime(l.createdAt, lng, tz)}</span>
              <span className="text-sm">
                <strong>{l.actorName ?? '—'}</strong> · {auditText(l)}
              </span>
            </li>
          ))}
        </ol>
      ) : null}

      <Dialog
        open={endTarget !== null}
        onOpenChange={(o) => !o && setEndTarget(null)}
        title={t('vacations.changeEndTitle')}
        description={endTarget ? t('vacations.changeEndHelp', { absent: endTarget.absentName }) : undefined}
        footer={
          <>
            <Button variant="outline" onClick={() => setEndTarget(null)}>{t('common.back')}</Button>
            <Button type="submit" form="end-form" disabled={busy}>{busy ? t('common.saving') : t('common.save')}</Button>
          </>
        }
      >
        <form id="end-form" onSubmit={changeEnd} className="grid gap-3">
          {endError ? <Callout tone="danger" role="alert">{endError}</Callout> : null}
          <Field label={t('vacations.endsOn')} required>
            {(p) => <Input {...p} type="date" required min={endTarget ? (endTarget.startsOn > today ? endTarget.startsOn : today) : undefined} value={newEnd} onChange={(e) => setNewEnd(e.target.value)} />}
          </Field>
        </form>
      </Dialog>

      <ConfirmDialog
        open={cancelTarget !== null}
        onOpenChange={(o) => !o && setCancelTarget(null)}
        title={cancelTarget?.status === 'ACTIVE' ? t('vacations.confirmEndTitle') : t('vacations.confirmCancelTitle')}
        description={cancelTarget ? t('vacations.confirmBody', { substitute: cancelTarget.substituteName }) : ''}
        confirmLabel={cancelTarget?.status === 'ACTIVE' ? t('vacations.endNow') : t('vacations.cancel')}
        cancelLabel={t('common.back')}
        destructive
        busy={busy}
        onConfirm={() => void cancel()}
      />
    </>
  );
}
