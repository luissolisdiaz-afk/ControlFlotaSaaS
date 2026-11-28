import { CheckCheck, Eye, Lock, Wrench } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/auth/auth-context';
import { Plate } from '@/components/domain/plate';
import { AlertStatusBadge, SeverityBadge } from '@/components/domain/status';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Textarea } from '@/components/ui/input';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, type AlertStatus, type MaintenanceAlert } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';

const OPEN: AlertStatus[] = ['OPEN', 'ACKNOWLEDGED', 'IN_PROGRESS'];

export function AlertsPage() {
  const { t, i18n } = useTranslation();
  const { session, can } = useAuth();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const alerts = useResource(() => api.listAlerts(), []);
  const vehicles = useResource(() => api.listVehicles(), []);
  const [resolving, setResolving] = useState<{ alert: MaintenanceAlert; status: 'RESOLVED' | 'DISMISSED' } | null>(null);
  const [notes, setNotes] = useState('');
  const [notesError, setNotesError] = useState(false);
  useEffect(() => setNotesError(false), [resolving]);
  const [busy, setBusy] = useState(false);
  const canClose = can('maintenance.close');
  const tz = session?.tenant?.timezone;

  const change = async (alert: MaintenanceAlert, status: AlertStatus, resolutionNotes?: string) => {
    setBusy(true);
    try {
      await api.updateAlert(alert.id, { status, resolutionNotes });
      toast(t('common.saved'));
      setResolving(null);
      setNotes('');
      void alerts.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const plateOf = (id: string) => vehicles.data?.find((v) => v.id === id)?.identifier ?? '—';

  const list = (items: MaintenanceAlert[]) =>
    items.length === 0 ? (
      <EmptyState>{t('alerts.empty')}</EmptyState>
    ) : (
      <ul className="flex flex-col gap-4">
        {items.map((a) => (
          <li key={a.id}>
            <article aria-labelledby={`alert-${a.id}`} className={cn('overflow-hidden rounded-lg border bg-surface animate-rise', a.blocksVehicle && OPEN.includes(a.status) ? 'border-danger' : 'border-line')}>
              {a.blocksVehicle && OPEN.includes(a.status) ? <div aria-hidden="true" className="hazard-stripes h-2" /> : null}
              <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Plate>{plateOf(a.vehicleId)}</Plate>
                    <SeverityBadge severity={a.severity} />
                    <AlertStatusBadge status={a.status} />
                    <Badge>{t(`enums.alertSource.${a.source}`)}</Badge>
                    {a.blocksVehicle ? (
                      <Badge tone="danger">
                        <Lock aria-hidden="true" />
                        {t('alerts.blocksVehicle')}
                      </Badge>
                    ) : null}
                  </div>
                  <h2 id={`alert-${a.id}`} className="mt-2 font-sans text-lg font-bold normal-case tracking-normal">{a.title}</h2>
                  <p className="text-sm text-ink-muted">{formatDateTime(a.createdAt, i18n.language, tz)}</p>
                  {a.failedItems?.length ? (
                    <div className="mt-3">
                      <h3 className="text-sm font-bold font-sans normal-case tracking-normal">{t('alerts.failedItems')}</h3>
                      <ul className="mt-1 list-disc pl-5 text-sm">
                        {a.failedItems.map((f) => (
                          <li key={f.questionId}>
                            <span className="font-semibold">{f.label}</span>
                            {f.comment ? <>: {f.comment}</> : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : a.description ? (
                    <p className="mt-2 whitespace-pre-line text-sm">{a.description}</p>
                  ) : null}
                  {a.resolutionNotes ? <p className="mt-2 text-sm"><span className="font-semibold">{t('alerts.resolutionNotes')}:</span> {a.resolutionNotes}</p> : null}
                </div>
                {OPEN.includes(a.status) ? (
                  <div className="flex flex-wrap gap-2">
                    {a.status === 'OPEN' ? (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => void change(a, 'ACKNOWLEDGED')}>
                        <Eye aria-hidden="true" />
                        {t('alerts.acknowledge')}
                      </Button>
                    ) : null}
                    {a.status !== 'IN_PROGRESS' ? (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => void change(a, 'IN_PROGRESS')}>
                        <Wrench aria-hidden="true" />
                        {t('alerts.startWork')}
                      </Button>
                    ) : null}
                    {canClose ? (
                      <>
                        <Button size="sm" onClick={() => setResolving({ alert: a, status: 'RESOLVED' })}>
                          <CheckCheck aria-hidden="true" />
                          {t('alerts.resolve')}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setResolving({ alert: a, status: 'DISMISSED' })}>
                          {t('alerts.dismiss')}
                        </Button>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </article>
          </li>
        ))}
      </ul>
    );

  const all = alerts.data ?? [];
  return (
    <>
      <PageHeader title={t('alerts.title')} subtitle={t('alerts.subtitle')} />
      {alerts.error ? <Callout tone="danger" role="alert">{errorMessage(alerts.error)}</Callout> : null}
      {alerts.loading && !alerts.data ? <Spinner /> : null}
      <Tabs defaultValue="open">
        <TabsList aria-label={t('alerts.title')}>
          <TabsTrigger value="open">
            {t('alerts.filterOpen')} ({all.filter((a) => OPEN.includes(a.status)).length})
          </TabsTrigger>
          <TabsTrigger value="closed">{t('alerts.filterClosed')}</TabsTrigger>
        </TabsList>
        <TabsContent value="open">{list(all.filter((a) => OPEN.includes(a.status)))}</TabsContent>
        <TabsContent value="closed">{list(all.filter((a) => !OPEN.includes(a.status)))}</TabsContent>
      </Tabs>

      <Dialog
        open={resolving !== null}
        onOpenChange={(o) => !o && setResolving(null)}
        title={resolving?.status === 'DISMISSED' ? t('alerts.dismiss') : t('alerts.resolveTitle')}
        description={resolving?.alert.title}
        footer={
          <>
            <Button variant="outline" onClick={() => setResolving(null)}>{t('common.cancel')}</Button>
            <Button
              disabled={busy}
              onClick={() => {
                if (notes.trim().length < 3) {
                  setNotesError(true);
                  document.getElementById('resolve-notes')?.focus();
                  return;
                }
                if (resolving) void change(resolving.alert, resolving.status, notes.trim());
              }}
            >
              {resolving?.status === 'DISMISSED' ? t('alerts.dismiss') : t('alerts.resolve')}
            </Button>
          </>
        }
      >
        {resolving?.alert.blocksVehicle ? <Callout tone="info" className="mb-4">{t('alerts.unblockNotice')}</Callout> : null}
        <Field id="resolve-notes" label={t('alerts.resolutionNotes')} hint={t('alerts.resolutionHelp')} required error={notesError ? t('common.minChars', { n: 3 }) : null}>
          {(p) => <Textarea {...p} value={notes} onChange={(e) => { setNotes(e.target.value); setNotesError(false); }} />}
        </Field>
      </Dialog>
    </>
  );
}
