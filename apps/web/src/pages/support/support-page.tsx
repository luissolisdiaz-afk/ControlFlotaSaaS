import { LifeBuoy, Plus, Search } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useAuth } from '@/auth/auth-context';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select, Textarea } from '@/components/ui/input';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, TICKET_CATEGORIES, TICKET_PRIORITIES, type TicketInput, type TicketStatus } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { TicketPriorityBadge, TicketStatusBadge } from './ticket-badges';

/** Vistas de la bandeja: abiertos (por atender), esperando al cliente, cerrados, todos. */
const VIEWS: { key: string; status?: TicketStatus[] }[] = [
  { key: 'open', status: ['OPEN', 'IN_PROGRESS'] },
  { key: 'waiting', status: ['WAITING_CUSTOMER'] },
  { key: 'done', status: ['RESOLVED', 'CLOSED'] },
  { key: 'all' },
];
const EMPTY: TicketInput = { subject: '', category: 'QUESTION', priority: 'NORMAL', body: '' };

/**
 * Soporte. Clientes (gerente, supervisor, conductor): sus tickets y uno nuevo. Dueño y staff
 * con `tickets.answer`: la bandeja de todos los clientes, con filtro "asignados a mí".
 */
export function SupportPage() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const navigate = useNavigate();
  const errorMessage = useErrorMessage();
  const { canPlatform } = useAuth();
  const agent = canPlatform('tickets.answer');
  const [view, setView] = useState(VIEWS[0]!.key);
  const [mine, setMine] = useState(false);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const status = VIEWS.find((v) => v.key === view)?.status;
  const list = useResource(() => api.listTickets({ status, mine, q: query || undefined, limit: 100 }), [view, mine, query]);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<TicketInput>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const count = (s?: TicketStatus[]) => (list.data && s ? s.reduce((a, k) => a + (list.data!.counts[k] ?? 0), 0) : null);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const ticket = await api.createTicket({ ...form, subject: form.subject.trim(), body: form.body.trim() });
      toast(t('ops.tickets.created'));
      setCreating(false);
      setForm(EMPTY);
      navigate(`/support/${ticket.id}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title={t('ops.tickets.title')}
        subtitle={agent ? t('ops.tickets.subtitleAgent') : t('ops.tickets.subtitleCustomer')}
        actions={
          <Button onClick={() => { setError(null); setCreating(true); }}>
            <Plus aria-hidden="true" />
            {t('ops.tickets.new')}
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div role="group" aria-label={t('common.status')} className="flex flex-wrap gap-1 rounded-md border border-line bg-surface p-1">
          {VIEWS.map((v) => {
            const n = count(v.status);
            return (
              <button
                key={v.key}
                type="button"
                aria-pressed={view === v.key}
                onClick={() => setView(v.key)}
                className={cn('min-h-9 rounded px-3 text-sm font-semibold', view === v.key ? 'bg-ink text-surface' : 'text-ink-muted hover:bg-sunken')}
              >
                {v.key === 'all' ? t('ops.tickets.all') : t(`ops.ticketStatus.${v.status![0]}`)}
                {n !== null ? <span className="ml-1.5 tabular">({n})</span> : null}
              </button>
            );
          })}
        </div>
        {agent ? (
          <label className="flex min-h-11 items-center gap-2 text-sm font-semibold">
            <input type="checkbox" className="size-4" checked={mine} onChange={(e) => setMine(e.target.checked)} />
            {t('ops.tickets.mine')}
          </label>
        ) : null}
        <form
          role="search"
          className="ml-auto flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery(q.trim());
          }}
        >
          <Input aria-label={t('ops.tickets.search')} placeholder={t('ops.tickets.search')} value={q} onChange={(e) => setQ(e.target.value)} className="w-56" />
          <Button type="submit" variant="outline" size="icon" aria-label={t('ops.tickets.search')}>
            <Search aria-hidden="true" />
          </Button>
        </form>
      </div>

      {list.loading && !list.data ? <Spinner /> : null}
      {list.error ? <Callout tone="danger" role="alert">{errorMessage(list.error)}</Callout> : null}
      {list.data && list.data.items.length === 0 ? (
        <EmptyState>
          <LifeBuoy aria-hidden="true" className="mx-auto mb-2 size-8 text-ink-muted" />
          {t('ops.tickets.empty')}
        </EmptyState>
      ) : null}
      {list.data?.items.length ? (
        <Table label={t('ops.tickets.title')} className="rounded-lg border border-line bg-surface">
          <thead>
            <tr>
              <Th>{t('ops.tickets.number')}</Th>
              <Th>{t('ops.tickets.subject')}</Th>
              {agent ? <Th>{t('ops.tickets.from')}</Th> : null}
              <Th>{t('common.status')}</Th>
              {agent ? <Th>{t('ops.tickets.assignee')}</Th> : null}
              <Th>{t('ops.tickets.lastActivity')}</Th>
            </tr>
          </thead>
          <tbody>
            {list.data.items.map((tk) => (
              <Tr key={tk.id}>
                <Td className="tabular text-ink-muted">#{tk.number}</Td>
                <Td>
                  <Link to={`/support/${tk.id}`} className="font-semibold">{tk.subject}</Link>
                  <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                    {t(`ops.ticketCategory.${tk.category}`)} · {t('ops.tickets.messages', { count: tk.messageCount })}
                    <TicketPriorityBadge priority={tk.priority} />
                  </span>
                </Td>
                {agent ? (
                  <Td className="text-sm">
                    {tk.tenant?.name ?? t('ops.tickets.platformInternal')}
                    <span className="block text-xs text-ink-muted">{tk.createdBy.name} · {t(`enums.role.${tk.createdBy.role}` as 'enums.role.ADMIN')}</span>
                  </Td>
                ) : null}
                <Td><TicketStatusBadge status={tk.status} /></Td>
                {agent ? <Td className="text-sm">{tk.assignedTo?.name ?? <span className="text-ink-muted">{t('ops.tickets.unassigned')}</span>}</Td> : null}
                <Td className="whitespace-nowrap text-sm text-ink-muted">{formatDateTime(tk.lastMessageAt, i18n.language)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : null}

      <Dialog
        open={creating}
        onOpenChange={setCreating}
        title={t('ops.tickets.new')}
        size="lg"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreating(false)}>{t('common.cancel')}</Button>
            <Button type="submit" form="ticket-form" disabled={busy}>{busy ? t('common.saving') : t('ops.tickets.create')}</Button>
          </>
        }
      >
        <form id="ticket-form" onSubmit={create} className="grid gap-4 sm:grid-cols-2">
          {error ? <Callout tone="danger" role="alert" className="sm:col-span-2">{error}</Callout> : null}
          <Field label={t('ops.tickets.subject')} required className="sm:col-span-2">
            {(p) => <Input {...p} required minLength={3} maxLength={160} value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} />}
          </Field>
          <Field label={t('ops.tickets.category')}>
            {(p) => (
              <Select {...p} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value as TicketInput['category'] })}>
                {TICKET_CATEGORIES.map((c) => <option key={c} value={c}>{t(`ops.ticketCategory.${c}`)}</option>)}
              </Select>
            )}
          </Field>
          <Field label={t('ops.tickets.priority')}>
            {(p) => (
              <Select {...p} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value as TicketInput['priority'] })}>
                {TICKET_PRIORITIES.map((c) => <option key={c} value={c}>{t(`ops.ticketPriority.${c}`)}</option>)}
              </Select>
            )}
          </Field>
          <Field label={t('ops.tickets.message')} hint={t('ops.tickets.messageHelp')} required className="sm:col-span-2">
            {(p) => <Textarea {...p} required rows={6} maxLength={10_000} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />}
          </Field>
        </form>
      </Dialog>
    </>
  );
}
