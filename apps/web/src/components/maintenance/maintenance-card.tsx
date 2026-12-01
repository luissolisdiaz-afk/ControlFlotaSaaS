import { Wrench } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useSession } from '@/auth/auth-context';
import { Plate } from '@/components/domain/plate';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { Maintenance } from '@/lib/api';
import { formatMoney } from '@/lib/format';
import { MaintenancePeriod, MaintenanceStatusBadge } from './maintenance-ui';

export interface MaintenanceActions {
  onOpen: (m: Maintenance) => void;
  onComplete?: (m: Maintenance) => void;
  onCancel?: (m: Maintenance) => void;
  onEdit?: (m: Maintenance) => void;
}

/** Resumen de una mantención: periodo, qué se hizo, taller, costo y acciones. */
export function MaintenanceCard({ m, showVehicle, actions }: { m: Maintenance; showVehicle?: boolean; actions: MaintenanceActions }) {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const isAdmin = session.user.role === 'ADMIN';
  return (
    <article className="flex flex-col gap-2 rounded-md border border-line bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        {showVehicle ? (
          <Link to={`/company/fleet/${m.vehicleId}/history`} className="no-underline" aria-label={t('maintenance.historyOf', { vehicle: m.vehicleIdentifier })}>
            <Plate size="sm">{m.vehicleIdentifier}</Plate>
          </Link>
        ) : null}
        <MaintenanceStatusBadge status={m.status} />
        <Badge>{t(`maintenance.kind.${m.kind}`)}</Badge>
        {m.edited ? <Badge tone="info">{t('maintenance.edited')}</Badge> : null}
        {m.pendingChange ? <Badge tone="warn">{t('maintenance.pendingBadge')}</Badge> : null}
      </div>
      <p className="text-sm font-semibold">
        <MaintenancePeriod m={m} />
      </p>
      {m.description ? <p className="line-clamp-3 whitespace-pre-line">{m.description}</p> : m.reason ? <p className="text-ink-muted">{m.reason}</p> : null}
      <p className="flex flex-wrap gap-x-3 text-sm text-ink-muted">
        {m.workshop ? (
          <span className="flex items-center gap-1">
            <Wrench aria-hidden="true" className="size-3.5" />
            {m.workshop}
          </span>
        ) : null}
        {m.cost != null ? <span className="tabular-nums">{formatMoney(m.cost, m.currency, i18n.language)}</span> : null}
        {m.files.length ? <span>{t('maintenance.files', { count: m.files.length })}</span> : null}
      </p>
      <div className="flex flex-wrap gap-2 pt-1">
        <Button size="sm" variant="outline" onClick={() => actions.onOpen(m)}>{t('maintenance.detail.open')}</Button>
        {m.status === 'IN_WORKSHOP' && m.canWrite && actions.onComplete ? <Button size="sm" onClick={() => actions.onComplete!(m)}>{t('maintenance.complete.title')}</Button> : null}
        {m.status === 'IN_WORKSHOP' && m.canWrite && actions.onCancel ? (
          <Button size="sm" variant="ghost" onClick={() => actions.onCancel!(m)}>{t('maintenance.complete.cancelVisit')}</Button>
        ) : null}
        {m.status === 'COMPLETED' && m.canWrite && !m.pendingChange && actions.onEdit ? (
          <Button size="sm" variant="ghost" onClick={() => actions.onEdit!(m)}>{isAdmin ? t('maintenance.change.action') : t('maintenance.change.actionRequest')}</Button>
        ) : null}
      </div>
    </article>
  );
}
