import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { MaintenanceCard } from '@/components/maintenance/maintenance-card';
import { useMaintenanceActions } from '@/components/maintenance/use-maintenance-actions';
import { Callout } from '@/components/ui/callout';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/input';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, type Maintenance, type MaintenanceStatus } from '@/lib/api';

const STATUSES: MaintenanceStatus[] = ['COMPLETED', 'IN_WORKSHOP', 'CANCELLED'];

/**
 * Mantenciones de la flota (gerente) o de los vehículos a cargo (supervisor): cambios por
 * autorizar, vehículos en taller ahora e historial con filtros.
 */
export function MaintenancePage() {
  const { t } = useTranslation();
  const session = useSession();
  const errorMessage = useErrorMessage();
  const isAdmin = session.user.role === 'ADMIN';
  const [vehicleId, setVehicleId] = useState('');
  const [status, setStatus] = useState<MaintenanceStatus | ''>('');

  const all = useResource(() => api.listMaintenances({ limit: 500 }), []);
  const vehicles = useResource(() => api.listVehicles(), []);
  const { actions, dialogs } = useMaintenanceActions(() => void all.reload());

  const rows = all.data ?? [];
  const pending = rows.filter((m) => m.pendingChange);
  const open = rows.filter((m) => m.status === 'IN_WORKSHOP');
  const filtered = useMemo(() => rows.filter((m) => (!vehicleId || m.vehicleId === vehicleId) && (!status || m.status === status)), [rows, vehicleId, status]);

  const grid = (list: Maintenance[]) => (
    <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {list.map((m) => (
        <li key={m.id}>
          <MaintenanceCard m={m} showVehicle actions={actions} />
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <PageHeader title={t('maintenance.title')} subtitle={isAdmin ? t('maintenance.subtitleAdmin') : t('maintenance.subtitleSupervisor')} />
      {all.error ? <Callout tone="danger">{errorMessage(all.error)}</Callout> : null}
      {!all.data && !all.error ? <Spinner /> : null}

      {pending.length ? (
        <section aria-labelledby="mt-pending" className="mb-8">
          <h2 id="mt-pending" className="font-display text-xl font-semibold uppercase tracking-wider">{t('maintenance.pendingTitle')} ({pending.length})</h2>
          <p className="mb-3 text-ink-muted">{t('maintenance.pendingHint')}</p>
          {grid(pending)}
        </section>
      ) : null}

      {open.length ? (
        <section aria-labelledby="mt-open" className="mb-8">
          <h2 id="mt-open" className="mb-3 font-display text-xl font-semibold uppercase tracking-wider">{t('maintenance.inWorkshopTitle')} ({open.length})</h2>
          {grid(open)}
        </section>
      ) : null}

      {all.data ? (
        <section aria-labelledby="mt-all">
          <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
            <h2 id="mt-all" className="font-display text-xl font-semibold uppercase tracking-wider">{t('maintenance.allTitle')}</h2>
            <div className="flex flex-wrap gap-3">
              <Field label={t('maintenance.vehicleFilter')}>
                {(p) => (
                  <Select {...p} value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}>
                    <option value="">{t('maintenance.allVehicles')}</option>
                    {(vehicles.data ?? []).map((v) => (
                      <option key={v.id} value={v.id}>{v.identifier}{v.unitLabel ? ` · ${v.unitLabel}` : ''}</option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label={t('leaves.statusFilter')}>
                {(p) => (
                  <Select {...p} value={status} onChange={(e) => setStatus(e.target.value as MaintenanceStatus | '')}>
                    <option value="">{t('leaves.allStatuses')}</option>
                    {STATUSES.map((s) => (
                      <option key={s} value={s}>{t(`maintenance.status.${s}`)}</option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
          </div>
          {filtered.length ? grid(filtered) : <EmptyState>{t('maintenance.empty')}</EmptyState>}
        </section>
      ) : null}
      {dialogs}
    </>
  );
}
