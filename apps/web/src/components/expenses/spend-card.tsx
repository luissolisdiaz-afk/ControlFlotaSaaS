import { ArrowRight, Receipt } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { buttonVariants } from '@/components/ui/button';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { useResource } from '@/hooks/use-resource';
import { api } from '@/lib/api';
import { formatMonth } from '@/lib/format';
import { useMoney } from './expense-ui';

/** Tarjeta del panel: gasto del mes (total, neto, IVA) del supervisor o de toda la empresa. */
export function SpendCard({ isAdmin }: { isAdmin: boolean }) {
  const { t, i18n } = useTranslation();
  const summary = useResource(() => api.getExpenseSummary({ months: 12 }), []);
  const s = summary.data;
  const money = useMoney(s?.currency ?? 'CLP');
  if (!s) return null;
  const m = s.monthTotals;
  const max = Math.max(1, ...s.months.map((x) => x.total));
  const prev = s.months.at(-2);
  const delta = prev && prev.total > 0 ? Math.round(((m.total - prev.total) / prev.total) * 100) : null;
  return (
    <Card className="mt-6">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2">
          <Receipt aria-hidden="true" className="size-5" />
          {isAdmin ? t('expenses.cardTitleAdmin') : t('expenses.cardTitleSupervisor')}
        </CardTitle>
        <Link to="/company/expenses" className={buttonVariants({ size: 'sm', variant: 'outline' })}>
          {t('expenses.viewAll')}
          <ArrowRight aria-hidden="true" />
        </Link>
      </CardHeader>
      <CardBody className="grid gap-6 md:grid-cols-[1fr_1.2fr] md:items-end">
        <div>
          {m.count === 0 ? <p className="mb-2 text-ink-muted">{t('expenses.cardEmpty')}</p> : null}
          <p className="font-display text-5xl font-bold leading-none tabular">{money(m.total)}</p>
          <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:max-w-sm">
            <dt className="text-ink-muted">{t('expenses.net')}</dt>
            <dd className="text-right font-semibold tabular">{money(m.net)}</dd>
            <dt className="text-ink-muted">{t('expenses.taxWithRate', { rate: Math.round(s.taxRate * 100) })}</dt>
            <dd className="text-right font-semibold tabular">{money(m.tax)}</dd>
            {m.exempt || m.otherTaxes ? (
              <>
                <dt className="text-ink-muted">{t('expenses.exempt')} + {t('expenses.otherTaxes').toLowerCase()}</dt>
                <dd className="text-right font-semibold tabular">{money(m.exempt + m.otherTaxes)}</dd>
              </>
            ) : null}
            <dt className="text-ink-muted">{t('expenses.invoices', { count: m.count }).replace(/^\d+\s/, '')}</dt>
            <dd className="text-right font-semibold tabular">{m.count}</dd>
          </dl>
          {delta !== null && prev ? (
            <p className="mt-2 text-sm text-ink-muted">{t('expenses.vsPrevious', { sign: delta > 0 ? '+' : '', pct: delta, month: formatMonth(prev.month, i18n.language) })}</p>
          ) : null}
          {s.pendingReview.count ? (
            <p className="mt-2 text-sm font-semibold text-warn">{t('expenses.pendingTitle', { count: s.pendingReview.count })}</p>
          ) : null}
        </div>
        <ul aria-label={t('expenses.chartTitle')} className="flex h-28 items-end gap-1 sm:gap-1.5">
          {s.months.map((x) => (
            <li key={x.month} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
              <span className="sr-only">
                {formatMonth(x.month, i18n.language)}: {money(x.total)}
              </span>
              <span aria-hidden="true" className={`w-full max-w-10 rounded-t-[3px] ${x.month === s.month ? 'bg-signal' : 'bg-ink'}`} style={{ height: `${(Math.max(0, x.total) / max) * 100}%`, minHeight: x.total ? 3 : 0 }} />
              <span aria-hidden="true" className="text-[11px] text-ink-muted">
                {formatMonth(x.month, i18n.language).replace(/\s?\d{4}$/, '')}
              </span>
            </li>
          ))}
        </ul>
      </CardBody>
    </Card>
  );
}
