import { Plus, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth, useSession } from '@/auth/auth-context';
import { Plate } from '@/components/domain/plate';
import { VehicleStatusBadge } from '@/components/domain/status';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api } from '@/lib/api';
import { formatDate, fullName } from '@/lib/format';

export function AssignmentsPage() {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const { can } = useAuth();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const canWrite = can('assignments.write');
  const data = useResource(() => Promise.all([api.listVehicles(), api.listUsers(), api.listAssignments()]), []);
  const [open, setOpen] = useState<string | null>(null);
  const [driverId, setDriverId] = useState('');
  const [shift, setShift] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (data.loading && !data.data) return <Spinner />;
  if (data.error) return <Callout tone="danger" role="alert">{errorMessage(data.error)}</Callout>;
  const [vehicles, users, assignments] = data.data!;
  const drivers = users.filter((u) => u.role === 'WORKER' && u.isActive);

  const assign = async (e: FormEvent) => {
    e.preventDefault();
    if (!open || !driverId) return;
    setBusy(true);
    setError(null);
    try {
      await api.assignVehicle({ vehicleId: open, driverId, shiftLabel: shift });
      toast(t('common.saved'));
      setOpen(null);
      void data.reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const unassign = async (id: string) => {
    try {
      await api.unassignVehicle(id);
      toast(t('common.saved'));
      void data.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    }
  };

  return (
    <>
      <PageHeader title={t('assignments.title')} subtitle={t('assignments.subtitle')} />
      {drivers.length === 0 ? <Callout tone="warn" className="mb-4">{t('assignments.noDrivers')}</Callout> : null}
      <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {vehicles.map((v) => {
          const mine = assignments.filter((a) => a.vehicleId === v.id);
          return (
            <li key={v.id} className="flex flex-col rounded-lg border border-line bg-surface animate-rise">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
                <h2 className="flex items-center gap-2 font-sans text-base normal-case tracking-normal">
                  <Plate>{v.identifier}</Plate>
                  <span className="font-semibold">{v.brand} {v.model}</span>
                </h2>
                <VehicleStatusBadge status={v.status} />
              </div>
              <ul className="flex-1 divide-y divide-line px-4" aria-label={`${t('assignments.driver')} · ${v.identifier}`}>
                {mine.length === 0 ? <li className="py-3 text-sm text-ink-muted">{t('assignments.empty')}</li> : null}
                {mine.map((a) => {
                  const driver = users.find((u) => u.id === a.driverId);
                  const name = driver ? fullName(driver) : '—';
                  return (
                    <li key={a.id} className="flex items-center justify-between gap-2 py-2.5">
                      <div>
                        <p className="font-semibold">{name}</p>
                        <p className="text-xs text-ink-muted">
                          {a.shiftLabel ? `${a.shiftLabel} · ` : ''}
                          {t('assignments.since')} {formatDate(a.assignedAt, i18n.language, session.tenant?.timezone)}
                        </p>
                      </div>
                      {canWrite ? (
                        <Button size="icon" variant="ghost" aria-label={t('assignments.unassignLabel', { vehicle: v.identifier, driver: name })} onClick={() => void unassign(a.id)}>
                          <X aria-hidden="true" />
                        </Button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {canWrite && drivers.length ? (
                <div className="border-t border-line px-4 py-3">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setOpen(v.id);
                      setDriverId(drivers.find((d) => !mine.some((a) => a.driverId === d.id))?.id ?? '');
                      setShift('');
                      setError(null);
                    }}
                    aria-label={`${t('assignments.assign')}: ${v.identifier}`}
                  >
                    <Plus aria-hidden="true" />
                    {t('assignments.assign')}
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      <Dialog
        open={open !== null}
        onOpenChange={(o) => !o && setOpen(null)}
        title={t('assignments.assign')}
        description={vehicles.find((v) => v.id === open)?.identifier}
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(null)}>{t('common.cancel')}</Button>
            <Button type="submit" form="assign-form" disabled={busy || !driverId}>{t('assignments.assign')}</Button>
          </>
        }
      >
        <form id="assign-form" onSubmit={assign} className="flex flex-col gap-4">
          {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
          <Field label={t('assignments.driver')} required>
            {(p) => (
              <Select {...p} value={driverId} onChange={(e) => setDriverId(e.target.value)} required>
                <option value="" disabled>—</option>
                {drivers.map((d) => (
                  <option key={d.id} value={d.id}>{fullName(d)}</option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={`${t('assignments.shift')} (${t('common.optional')})`}>
            {(p) => <Input {...p} placeholder={t('assignments.shiftPlaceholder')} value={shift} onChange={(e) => setShift(e.target.value)} />}
          </Field>
        </form>
      </Dialog>
    </>
  );
}
