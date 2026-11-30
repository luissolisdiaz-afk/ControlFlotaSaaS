import { HeartPulse, Palmtree } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLeaveActions } from '@/components/leaves/leave-actions';
import { LeaveRequestDialog } from '@/components/leaves/leave-request-dialog';
import { LeaveCard, useLeaveError } from '@/components/leaves/leave-ui';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { PageHeader, Spinner } from '@/components/ui/misc';
import { useResource } from '@/hooks/use-resource';
import { api, type LeaveKind } from '@/lib/api';

/** El conductor pide vacaciones, sube su licencia médica y sigue el estado de sus solicitudes. */
export function DriverLeavesPage() {
  const { t } = useTranslation();
  const errorMessage = useLeaveError();
  const leaves = useResource(() => api.listLeaves({ mine: true }), []);
  const [kind, setKind] = useState<LeaveKind | null>(null);
  const { onAction, dialogs } = useLeaveActions(() => void leaves.reload());

  return (
    <>
      <PageHeader
        title={t('leaves.driverTitle')}
        subtitle={t('leaves.driverSubtitle')}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setKind('VACATION')}>
              <Palmtree aria-hidden="true" />
              {t('leaves.requestVacation')}
            </Button>
            <Button variant="outline" onClick={() => setKind('MEDICAL_LEAVE')}>
              <HeartPulse aria-hidden="true" />
              {t('leaves.uploadMedical')}
            </Button>
          </div>
        }
      />
      {leaves.loading && !leaves.data ? <Spinner /> : null}
      {leaves.error ? <Callout tone="danger" role="alert">{errorMessage(leaves.error)}</Callout> : null}
      {leaves.data && !leaves.data.length ? <p className="text-ink-muted">{t('leaves.empty.mine')}</p> : null}
      {leaves.data?.length ? (
        <ul className="grid gap-3 md:grid-cols-2">
          {leaves.data.map((l) => (
            <li key={l.id}>
              <LeaveCard leave={l} showPerson={false} onAction={onAction} />
            </li>
          ))}
        </ul>
      ) : null}
      <LeaveRequestDialog
        kind={kind}
        onClose={() => setKind(null)}
        onDone={() => {
          setKind(null);
          void leaves.reload();
        }}
      />
      {dialogs}
    </>
  );
}
