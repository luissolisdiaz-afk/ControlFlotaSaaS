import { ArrowLeft, Lock, Send } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { useAuth, useSession } from '@/auth/auth-context';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card, CardBody } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Select, Textarea } from '@/components/ui/input';
import { Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, TICKET_PRIORITIES, TICKET_STATUSES, type TicketDetail, type TicketPatch } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { TicketPriorityBadge, TicketStatusBadge } from './ticket-badges';

/** Conversación de un ticket. Soporte además cambia estado, prioridad, responsable y deja notas internas. */
export function TicketPage() {
  const { id = '' } = useParams();
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const session = useSession();
  const { canPlatform } = useAuth();
  const agent = canPlatform('tickets.answer');
  const res = useResource(() => api.getTicket(id), [id]);
  const agents = useResource(() => (agent ? api.listSupportAgents() : Promise.resolve([])), [agent]);
  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [body, setBody] = useState('');
  const [internal, setInternal] = useState(false);
  const [busy, setBusy] = useState(false);
  const tk = ticket ?? res.data;

  const act = async (fn: () => Promise<TicketDetail>) => {
    setBusy(true);
    try {
      setTicket(await fn());
      return true;
    } catch (err) {
      toast(errorMessage(err), 'danger');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!body.trim()) return;
    if (await act(() => api.replyTicket(id, body.trim(), internal))) {
      setBody('');
      setInternal(false);
    }
  };
  const patch = (p: TicketPatch) => void act(() => api.updateTicket(id, p));

  if (res.loading && !tk) return <Spinner />;
  if (res.error || !tk) return <Callout tone="danger" role="alert">{errorMessage(res.error)}</Callout>;
  const closed = tk.status === 'RESOLVED' || tk.status === 'CLOSED';
  const own = tk.createdBy.id === session.user.id;

  return (
    <>
      <Link to="/support" className="mb-4 inline-flex items-center gap-1 text-sm font-semibold">
        <ArrowLeft aria-hidden="true" className="size-4" />
        {t('ops.tickets.back')}
      </Link>
      <header className="mb-6">
        <p className="text-sm tabular text-ink-muted">#{tk.number} · {t(`ops.ticketCategory.${tk.category}`)}{tk.tenant ? ` · ${tk.tenant.name}` : ''}</p>
        <h1 className="mt-1 font-display text-3xl font-bold uppercase tracking-wide">{tk.subject}</h1>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <TicketStatusBadge status={tk.status} />
          <TicketPriorityBadge priority={tk.priority} />
          <span className="text-sm text-ink-muted">{t('ops.tickets.openedBy', { name: tk.createdBy.name, date: formatDateTime(tk.createdAt, i18n.language) })}</span>
        </div>
      </header>

      <div className={cn('grid gap-6', agent && 'lg:grid-cols-[1fr_17rem]')}>
        <div className="flex flex-col gap-4">
          <ol className="flex flex-col gap-3" aria-label={t('ops.tickets.title')}>
            {tk.messages.map((m) => {
              const fromSupport = m.author?.isSupport ?? false;
              return (
                <li
                  key={m.id}
                  className={cn(
                    'rounded-lg border p-4',
                    m.internal ? 'border-dashed border-warn bg-warn-soft' : fromSupport ? 'border-info/40 bg-info-soft' : 'border-line bg-surface',
                    fromSupport ? 'sm:ml-10' : 'sm:mr-10',
                  )}
                >
                  <p className="mb-1 flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-semibold">{m.author?.name ?? '—'}</span>
                    {fromSupport ? <Badge tone="info">{t('ops.tickets.support')}</Badge> : null}
                    {m.internal ? (
                      <Badge tone="warn">
                        <Lock aria-hidden="true" />
                        {t('ops.tickets.internalBadge')}
                      </Badge>
                    ) : null}
                    <span className="text-ink-muted">{formatDateTime(m.createdAt, i18n.language)}</span>
                  </p>
                  <p className="whitespace-pre-wrap break-words">{m.body}</p>
                </li>
              );
            })}
          </ol>

          <Card>
            <CardBody>
              <form onSubmit={send} className="grid gap-3">
                <Field label={t('ops.tickets.reply')} hint={closed ? t('ops.tickets.reopenHint') : undefined}>
                  {(p) => <Textarea {...p} rows={4} maxLength={10_000} placeholder={t('ops.tickets.replyPlaceholder')} value={body} onChange={(e) => setBody(e.target.value)} />}
                </Field>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  {agent ? (
                    <label className="flex items-center gap-2 text-sm font-semibold">
                      <input type="checkbox" className="size-4" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
                      {t('ops.tickets.internal')}
                    </label>
                  ) : (
                    <span />
                  )}
                  <div className="flex flex-wrap gap-2">
                    {!agent && own && !closed ? (
                      <Button variant="outline" onClick={() => patch({ status: 'RESOLVED' })} disabled={busy}>{t('ops.tickets.markResolved')}</Button>
                    ) : null}
                    <Button type="submit" disabled={busy || !body.trim()}>
                      <Send aria-hidden="true" />
                      {t('ops.tickets.send')}
                    </Button>
                  </div>
                </div>
              </form>
            </CardBody>
          </Card>
        </div>

        {agent ? (
          <aside className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4 lg:sticky lg:top-6 lg:self-start">
            <Field label={t('common.status')}>
              {(p) => (
                <Select {...p} value={tk.status} disabled={busy} onChange={(e) => patch({ status: e.target.value as TicketPatch['status'] })}>
                  {TICKET_STATUSES.map((s) => <option key={s} value={s}>{t(`ops.ticketStatus.${s}`)}</option>)}
                </Select>
              )}
            </Field>
            <Field label={t('ops.tickets.priority')}>
              {(p) => (
                <Select {...p} value={tk.priority} disabled={busy} onChange={(e) => patch({ priority: e.target.value as TicketPatch['priority'] })}>
                  {TICKET_PRIORITIES.map((s) => <option key={s} value={s}>{t(`ops.ticketPriority.${s}`)}</option>)}
                </Select>
              )}
            </Field>
            <Field label={t('ops.tickets.assignee')}>
              {(p) => (
                <Select {...p} value={tk.assignedTo?.id ?? ''} disabled={busy} onChange={(e) => patch({ assignedToId: e.target.value || null })}>
                  <option value="">{t('ops.tickets.unassigned')}</option>
                  {agents.data?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </Select>
              )}
            </Field>
            <div className="border-t border-line pt-3 text-sm">
              <p className="font-semibold">{tk.createdBy.name}</p>
              <p className="text-ink-muted">{t(`enums.role.${tk.createdBy.role}` as 'enums.role.ADMIN')}</p>
              <a href={`mailto:${tk.createdBy.email}`} className="break-all">{tk.createdBy.email}</a>
            </div>
          </aside>
        ) : null}
      </div>
    </>
  );
}
