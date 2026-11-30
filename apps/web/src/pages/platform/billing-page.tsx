import { CheckCircle2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PendingProofs } from '@/components/payments/pending-proofs';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, type Invoice } from '@/lib/api';
import { formatDate, formatMoney, formatMonth } from '@/lib/format';

type View = 'receivable' | 'overdue' | 'paid' | 'all';

function InvoiceBadge({ invoice }: { invoice: Invoice }) {
  const { t } = useTranslation();
  if (invoice.status === 'ISSUED' && invoice.overdue) return <Badge tone="danger">{t('billing.status.OVERDUE')}</Badge>;
  const tone = invoice.status === 'PAID' ? 'ok' : invoice.status === 'ISSUED' ? 'warn' : 'neutral';
  return <Badge tone={tone}>{t(`billing.status.${invoice.status}`)}</Badge>;
}

/** Facturas de todas las empresas cliente: qué se cobró, qué falta y qué está vencido. */
export function BillingPage() {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [view, setView] = useState<View>('receivable');
  const invoices = useResource(
    () =>
      api.listInvoices(
        view === 'receivable' ? { status: ['ISSUED'] } : view === 'overdue' ? { status: ['ISSUED'], overdue: true } : view === 'paid' ? { status: ['PAID'] } : {},
      ),
    [view],
  );
  const [target, setTarget] = useState<Invoice | null>(null);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);

  const markPaid = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await api.markInvoicePaid(target.id, { method: 'BANK_TRANSFER', reference: reference.trim() || undefined });
      toast(t('billing.markedPaid', { number: target.number }));
      setTarget(null);
      setReference('');
      void invoices.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const items = invoices.data?.items ?? [];
  const totalBalance = items.reduce((a, i) => a + i.balance, 0);

  return (
    <>
      <PageHeader title={t('billing.title')} subtitle={t('billing.subtitle')} />
      <PendingProofs onChanged={() => void invoices.reload()} />
      <div className="mb-4 flex flex-wrap items-end gap-4">
        <Field label={t('billing.show')} className="w-full max-w-xs">
          {(p) => (
            <Select {...p} value={view} onChange={(e) => setView(e.target.value as View)}>
              <option value="receivable">{t('billing.viewReceivable')}</option>
              <option value="overdue">{t('billing.viewOverdue')}</option>
              <option value="paid">{t('billing.viewPaid')}</option>
              <option value="all">{t('billing.viewAll')}</option>
            </Select>
          )}
        </Field>
        {invoices.data && (view === 'receivable' || view === 'overdue') && items.length ? (
          <p className="pb-3 text-sm" role="status">
            {t('billing.totalShown', { count: items.length })}{' '}
            <strong className="tabular">{formatMoney(totalBalance, items[0]!.currency, lng)}</strong>
          </p>
        ) : null}
      </div>
      {invoices.loading && !invoices.data ? <Spinner /> : null}
      {invoices.error ? <Callout tone="danger" role="alert">{errorMessage(invoices.error)}</Callout> : null}
      {invoices.data && !items.length ? <EmptyState>{t('billing.empty')}</EmptyState> : null}
      {items.length ? (
        <Table label={t('billing.title')} className="rounded-lg border border-line bg-surface">
          <thead>
            <tr>
              <Th>{t('billing.number')}</Th>
              <Th>{t('superadmin.tenantName')}</Th>
              <Th>{t('billing.period')}</Th>
              <Th className="text-right">{t('billing.total')}</Th>
              <Th className="text-right">{t('billing.balance')}</Th>
              <Th>{t('billing.dueAt')}</Th>
              <Th>{t('common.status')}</Th>
              <Th>{t('common.actions')}</Th>
            </tr>
          </thead>
          <tbody>
            {items.map((inv) => (
              <Tr key={inv.id}>
                <Td className="whitespace-nowrap font-mono text-sm">{inv.number}</Td>
                <Td className="font-semibold">{inv.tenantName}</Td>
                <Td className="whitespace-nowrap capitalize">{formatMonth(inv.period, lng)}</Td>
                <Td className="whitespace-nowrap text-right tabular">
                  {formatMoney(inv.total, inv.currency, lng)}
                  <span className="block text-xs text-ink-muted">{t('billing.taxIncluded', { tax: formatMoney(inv.taxAmount, inv.currency, lng) })}</span>
                </Td>
                <Td className="whitespace-nowrap text-right font-semibold tabular">{formatMoney(inv.balance, inv.currency, lng)}</Td>
                <Td className={inv.overdue ? 'whitespace-nowrap font-semibold text-danger' : 'whitespace-nowrap'}>
                  {inv.dueAt ? formatDate(inv.dueAt, lng) : '—'}
                  {inv.paidAt ? <span className="block text-xs text-ink-muted">{t('billing.paidOn', { date: formatDate(inv.paidAt, lng) })}</span> : null}
                </Td>
                <Td>
                  <InvoiceBadge invoice={inv} />
                </Td>
                <Td>
                  {inv.status === 'ISSUED' ? (
                    <Button size="sm" variant="outline" onClick={() => setTarget(inv)} aria-label={`${t('billing.markPaid')} ${inv.number}`}>
                      <CheckCircle2 aria-hidden="true" />
                      {t('billing.markPaid')}
                    </Button>
                  ) : null}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : null}

      <ConfirmDialog
        open={target !== null}
        onOpenChange={(o) => !o && setTarget(null)}
        title={t('billing.markPaidTitle', { number: target?.number ?? '' })}
        description={target ? t('billing.markPaidBody', { tenant: target.tenantName, amount: formatMoney(target.balance, target.currency, lng) }) : ''}
        confirmLabel={t('billing.markPaid')}
        busy={busy}
        onConfirm={() => void markPaid()}
      >
        <Field label={t('billing.reference')} hint={t('billing.referenceHelp')}>
          {(p) => <Input {...p} value={reference} onChange={(e) => setReference(e.target.value)} />}
        </Field>
      </ConfirmDialog>
    </>
  );
}
