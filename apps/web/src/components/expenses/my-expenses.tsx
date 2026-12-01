import { ExternalLink, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { EmptyState, Spinner } from '@/components/ui/misc';
import { useSession } from '@/auth/auth-context';
import { useResource } from '@/hooks/use-resource';
import { api, ApiError, type ExpenseInvoice, type ExpenseReviewStatus } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';
import { ExpenseActionButton } from '@/pages/company/expenses-page';
import { openStoredFile, useCategoryLabel, useExpenseError, useMoney } from './expense-ui';

type Filter = 'ALL' | ExpenseReviewStatus;
const FILTERS: Filter[] = ['ALL', 'SUBMITTED', 'REJECTED', 'CONFIRMED', 'PENDING_REVIEW'];
const PAGE = 10;
const TONE = { PENDING_REVIEW: 'warn', SUBMITTED: 'info', CONFIRMED: 'ok', REJECTED: 'danger' } as const;

/**
 * Historial de los gastos que subió quien consulta (conductor o supervisor), de todos los meses y
 * con su estado: pendiente de aprobación, aprobado o rechazado (con el motivo).
 */
export function MyExpensesHistory({
  refreshKey = 0,
  onOpen,
  onDelete,
  emptyText,
  onDisabled,
}: {
  /** Cambia para volver a cargar (tras subir, enviar o borrar). */
  refreshKey?: number;
  onOpen: (e: ExpenseInvoice) => void;
  onDelete: (e: ExpenseInvoice) => void;
  emptyText?: string;
  /** La rendición no está habilitada para esta persona (conductor sin permiso del supervisor). */
  onDisabled?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const tz = useSession().tenant?.timezone;
  const errorOf = useExpenseError();
  const categoryLabel = useCategoryLabel();
  const [filter, setFilter] = useState<Filter>('ALL');
  const [limit, setLimit] = useState(PAGE);
  const list = useResource(() => api.listExpenses({ mine: true }), [refreshKey]);
  const all = list.data ?? [];
  const money = useMoney(all[0]?.currency ?? 'CLP');
  const count = (f: Filter) => (f === 'ALL' ? all.length : all.filter((e) => e.reviewStatus === f).length);
  const shown = filter === 'ALL' ? all : all.filter((e) => e.reviewStatus === filter);

  const disabled = list.error instanceof ApiError && list.error.code === 'expenses_disabled';
  useEffect(() => {
    if (disabled) onDisabled?.();
  }, [disabled, onDisabled]);
  if (list.error) {
    return (
      <Callout tone="danger" role="alert">
        {errorOf(list.error)}
      </Callout>
    );
  }
  if (!list.data) return <Spinner />;
  if (!all.length) return <EmptyState>{emptyText ?? t('rendicion.historyEmpty')}</EmptyState>;

  const trail = (e: ExpenseInvoice) => {
    const when = (iso: string) => formatDateTime(iso, lng, tz);
    if (e.reviewStatus === 'CONFIRMED' && e.reviewedAt) return t('rendicion.historyApproved', { name: e.reviewedByName ?? '—', date: when(e.reviewedAt) });
    if (e.reviewStatus === 'REJECTED' && e.reviewedAt) return t('rendicion.historyRejected', { name: e.reviewedByName ?? '—', date: when(e.reviewedAt) });
    if (e.reviewStatus === 'SUBMITTED' && e.submittedAt) return t('rendicion.historySubmitted', { date: when(e.submittedAt) });
    return t('rendicion.historyUploaded', { date: when(e.createdAt) });
  };

  return (
    <div>
      <div role="group" aria-label={t('rendicion.statusFilter')} className="mb-4 flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <Button key={f} size="sm" variant={filter === f ? 'primary' : 'outline'} aria-pressed={filter === f} onClick={() => {
            setFilter(f);
            setLimit(PAGE);
          }}>
            {t(`rendicion.historyFilter.${f}`)} ({count(f)})
          </Button>
        ))}
      </div>
      {!shown.length ? (
        <p className="text-sm text-ink-muted">{t('rendicion.historyNoneInFilter')}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {shown.slice(0, limit).map((e) => (
            <li key={e.id} className="rounded-lg border border-line bg-surface p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{e.supplierName ?? categoryLabel(e)}</p>
                  <p className="text-sm text-ink-muted">
                    {e.issueDate ? formatDate(e.issueDate, lng) : t('expenses.noDate')} · {categoryLabel(e)}
                    {e.vehicleIdentifier ? ` · ${e.vehicleIdentifier}` : ''}
                  </p>
                  <p className="text-xs text-ink-muted">{trail(e)}</p>
                </div>
                <div className="text-right">
                  <p className="font-semibold tabular">{money(e.totalAmount)}</p>
                  <Badge tone={TONE[e.reviewStatus]}>{t(`rendicion.myStatus.${e.reviewStatus}`)}</Badge>
                </div>
              </div>
              {e.reviewStatus === 'REJECTED' ? (
                <Callout tone="danger" className="mt-2">
                  {t('rendicion.rejectedBody', { reason: e.rejectionReason ?? '—' })}
                </Callout>
              ) : null}
              <div className="mt-2 flex flex-wrap justify-end gap-1">
                <Button size="icon" variant="ghost" aria-label={t('expenses.viewPdf')} onClick={() => void openStoredFile(e.fileKey)}>
                  <ExternalLink aria-hidden="true" />
                </Button>
                <ExpenseActionButton expense={e} onOpen={() => onOpen(e)} />
                {e.can?.delete ? (
                  <Button size="icon" variant="ghost" aria-label={t('expenses.delete')} onClick={() => onDelete(e)}>
                    <Trash2 aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {shown.length > limit ? (
        <div className="mt-3 flex justify-center">
          <Button size="sm" variant="outline" onClick={() => setLimit((n) => n + PAGE * 2)}>
            {t('rendicion.historyMore', { count: shown.length - limit })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
