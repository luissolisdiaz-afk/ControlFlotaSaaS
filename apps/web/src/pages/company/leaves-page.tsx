import { HeartPulse, Palmtree, UserPlus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { useLeaveActions } from '@/components/leaves/leave-actions';
import { LeaveRequestDialog } from '@/components/leaves/leave-request-dialog';
import { LeaveCard, useLeaveError } from '@/components/leaves/leave-ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/input';
import { PageHeader, Spinner } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useResource } from '@/hooks/use-resource';
import { api, LEAVE_STATUSES, type LeaveKind, type LeaveRequest, type LeaveStatus } from '@/lib/api';

type Tab = 'review' | 'team' | 'mine';

/**
 * Supervisor y gerente: bandeja de vacaciones y licencias por aprobar, historial del equipo
 * y (solo supervisor) sus propias solicitudes. Ambos pueden registrar la ausencia de alguien
 * de su equipo en su nombre (queda aprobada).
 */
export function LeavesPage() {
  const { t } = useTranslation();
  const session = useSession();
  const errorMessage = useLeaveError();
  const isAdmin = session.user.role === 'ADMIN';
  const [tab, setTab] = useState<Tab>('review');
  const [status, setStatus] = useState<LeaveStatus | ''>('');
  const [kind, setKind] = useState<LeaveKind | null>(null);
  const [onBehalf, setOnBehalf] = useState(false);

  const inbox = useResource(() => api.listLeaves({ toReview: true }), []);
  const team = useResource(() => api.listLeaves({ status: status || undefined, limit: 300 }), [status]);
  const mine = useResource(() => (isAdmin ? Promise.resolve([] as LeaveRequest[]) : api.listLeaves({ mine: true })), [isAdmin]);
  // Para registrar en nombre de alguien y elegir reemplazante (la API ya acota al supervisor a su alcance).
  const users = useResource(() => api.listUsers(), []);
  const people = useMemo(
    () => (users.data ?? []).filter((u) => u.isActive && u.id !== session.user.id && (u.role === 'WORKER' || (isAdmin && u.role === 'SUBADMIN'))),
    [users.data, session.user.id, isAdmin],
  );

  const reloadAll = () => {
    void inbox.reload();
    void team.reload();
    void mine.reload();
  };
  const { onAction, dialogs } = useLeaveActions(reloadAll, users.data ?? []);

  const teamRows = (team.data ?? []).filter((l) => l.userId !== session.user.id);
  const list = (rows: LeaveRequest[] | null, empty: string, showPerson = true) =>
    rows && !rows.length ? (
      <p className="text-ink-muted">{empty}</p>
    ) : rows ? (
      <ul className="grid gap-3 md:grid-cols-2">
        {rows.map((l) => (
          <li key={l.id}>
            <LeaveCard leave={l} showPerson={showPerson} onAction={onAction} />
          </li>
        ))}
      </ul>
    ) : (
      <Spinner />
    );

  return (
    <>
      <PageHeader
        title={t('leaves.title')}
        subtitle={isAdmin ? t('leaves.subtitleAdmin') : t('leaves.subtitleSupervisor')}
        actions={
          <div className="flex flex-wrap gap-2">
            {!isAdmin ? (
              <>
                <Button onClick={() => { setOnBehalf(false); setKind('VACATION'); }}>
                  <Palmtree aria-hidden="true" />
                  {t('leaves.requestVacation')}
                </Button>
                <Button variant="outline" onClick={() => { setOnBehalf(false); setKind('MEDICAL_LEAVE'); }}>
                  <HeartPulse aria-hidden="true" />
                  {t('leaves.uploadMedical')}
                </Button>
              </>
            ) : null}
            {people.length ? (
              <Button variant={isAdmin ? 'primary' : 'ghost'} onClick={() => { setOnBehalf(true); setKind('VACATION'); }}>
                <UserPlus aria-hidden="true" />
                {t('leaves.registerFor')}
              </Button>
            ) : null}
          </div>
        }
      />
      {inbox.error ? <Callout tone="danger" role="alert" className="mb-4">{errorMessage(inbox.error)}</Callout> : null}
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList>
          <TabsTrigger value="review">
            {t('leaves.tabs.review')}
            {inbox.data?.length ? <Badge tone="signal" className="ml-2">{inbox.data.length}</Badge> : null}
          </TabsTrigger>
          <TabsTrigger value="team">{t('leaves.tabs.team')}</TabsTrigger>
          {!isAdmin ? <TabsTrigger value="mine">{t('leaves.tabs.mine')}</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="review">{list(inbox.data, t('leaves.empty.review'))}</TabsContent>
        <TabsContent value="team">
          <Field label={t('leaves.statusFilter')} className="mb-4 max-w-xs">
            {(p) => (
              <Select {...p} value={status} onChange={(e) => setStatus(e.target.value as LeaveStatus | '')}>
                <option value="">{t('leaves.allStatuses')}</option>
                {LEAVE_STATUSES.map((s) => (
                  <option key={s} value={s}>{t(`leaves.status.${s}`)}</option>
                ))}
              </Select>
            )}
          </Field>
          {list(team.data ? teamRows : null, t('leaves.empty.team'))}
        </TabsContent>
        {!isAdmin ? <TabsContent value="mine">{list(mine.data, t('leaves.empty.mine'), false)}</TabsContent> : null}
      </Tabs>
      <LeaveRequestDialog
        kind={kind}
        people={onBehalf ? people : undefined}
        onClose={() => setKind(null)}
        onDone={() => {
          setKind(null);
          reloadAll();
          if (!onBehalf) setTab('mine');
        }}
      />
      {dialogs}
    </>
  );
}
