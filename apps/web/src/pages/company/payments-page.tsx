import { Copy, CreditCard, FileText, Landmark, Upload } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { openProofFile, ProofBadge, usePaymentError } from '@/components/payments/payment-ui';
import { ReportPaymentDialog } from '@/components/payments/report-payment-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useResource } from '@/hooks/use-resource';
import { api, type BankTransferSettings, type PortalInvoice } from '@/lib/api';
import { formatDate, formatMoney, formatMonth } from '@/lib/format';

function InvoiceState({ invoice }: { invoice: PortalInvoice }) {
  const { t } = useTranslation();
  if (invoice.status === 'PAID') return <Badge tone="ok">{t('payments.invoiceStatus.PAID')}</Badge>;
  if (invoice.pendingProof) return <Badge tone="info">{t('payments.invoiceStatus.AWAITING')}</Badge>;
  if (invoice.overdue) return <Badge tone="danger">{t('payments.invoiceStatus.OVERDUE')}</Badge>;
  return <Badge tone="warn">{t('payments.invoiceStatus.ISSUED')}</Badge>;
}

function BankDetails({ bank }: { bank: BankTransferSettings }) {
  const { t } = useTranslation();
  const toast = useToast();
  const rows: [string, string | null][] = [
    [t('payments.bank'), bank.bankName],
    [t('payments.accountType'), bank.accountType],
    [t('payments.accountNumber'), bank.accountNumber],
    [t('payments.holder'), bank.holderName],
    [t('payments.holderTaxId'), bank.holderTaxId],
    [t('payments.email'), bank.email],
  ];
  const copy = async (v: string) => {
    try {
      await navigator.clipboard.writeText(v);
      toast(t('payments.copied'));
    } catch {
      /* sin portapapeles: el dato igual está a la vista */
    }
  };
  return (
    <>
      <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[auto_1fr]">
        {rows
          .filter((r): r is [string, string] => !!r[1])
          .map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-sm text-ink-muted sm:pt-2">{label}</dt>
              <dd className="flex min-w-0 items-center gap-1 font-semibold">
                <span className="min-w-0 break-words tabular">{value}</span>
                <Button variant="ghost" size="icon" className="size-9 shrink-0" aria-label={t('payments.copy', { field: label })} onClick={() => void copy(value)}>
                  <Copy aria-hidden="true" className="size-4" />
                </Button>
              </dd>
            </div>
          ))}
      </dl>
      {bank.instructions ? <p className="mt-3 text-sm">{bank.instructions}</p> : null}
    </>
  );
}

/** Portal de pago de la empresa (solo Admin): deuda, cómo pagar, facturas y comprobantes. */
export function PaymentsPage() {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const toast = useToast();
  const errorOf = usePaymentError();
  const portal = useResource(() => api.getPaymentPortal(), []);
  const [reporting, setReporting] = useState<PortalInvoice | null>(null);
  const [withdrawing, setWithdrawing] = useState<PortalInvoice | null>(null);
  const [busy, setBusy] = useState(false);

  const withdraw = async () => {
    if (!withdrawing?.pendingProof) return;
    setBusy(true);
    try {
      await api.cancelPaymentProof(withdrawing.pendingProof.id);
      toast(t('payments.withdrawn'));
      setWithdrawing(null);
      void portal.reload();
    } catch (err) {
      toast(errorOf(err), 'danger');
    } finally {
      setBusy(false);
    }
  };
  const view = (id: string) => openProofFile(id, 'tenant').catch((err) => toast(errorOf(err), 'danger'));

  const data = portal.data;
  return (
    <>
      <PageHeader title={t('payments.title')} subtitle={t('payments.subtitle')} />
      {portal.loading && !data ? <Spinner /> : null}
      {portal.error ? (
        <Callout tone="danger" role="alert">
          {errorOf(portal.error)}
        </Callout>
      ) : null}
      {data ? (
        <div className="grid gap-6">
          {data.tenant.status === 'SUSPENDED' ? (
            <Callout tone="danger" title={t('payments.suspendedTitle')} role="alert">
              {t('payments.suspended')}
            </Callout>
          ) : null}

          {/* Saldo */}
          <section aria-label={t('payments.balance')} className="grid gap-4 sm:grid-cols-3">
            {data.balances.length === 0 ? (
              <Callout tone="ok" className="sm:col-span-3">
                {t('payments.upToDate')} <span className="text-ink-muted">· {t('payments.plan', { plan: data.tenant.planName })}</span>
              </Callout>
            ) : (
              data.balances.map((b) => (
                <div key={b.currency} className="contents">
                  <Card className="p-5">
                    <p className="text-sm text-ink-muted">{t('payments.balance')}</p>
                    <p className="font-display text-3xl font-semibold tabular">{formatMoney(b.balance, b.currency, lng)}</p>
                    <p className="text-xs text-ink-muted">{t('payments.plan', { plan: data.tenant.planName })}</p>
                  </Card>
                  <Card className="p-5">
                    <p className="text-sm text-ink-muted">{t('payments.overdue')}</p>
                    <p className={`font-display text-3xl font-semibold tabular ${b.overdue > 0 ? 'text-danger' : ''}`}>{formatMoney(b.overdue, b.currency, lng)}</p>
                  </Card>
                  <Card className="p-5">
                    <p className="text-sm text-ink-muted">{t('payments.awaiting')}</p>
                    <p className="font-display text-3xl font-semibold tabular">{formatMoney(b.awaitingConfirmation, b.currency, lng)}</p>
                  </Card>
                </div>
              ))
            )}
          </section>

          {/* Cómo pagar */}
          <section aria-labelledby="how-to-pay" className="grid gap-4 lg:grid-cols-2">
            <h2 id="how-to-pay" className="sr-only">
              {t('payments.howToPay')}
            </h2>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Landmark aria-hidden="true" className="size-5" />
                  {t('payments.transferTitle')}
                </CardTitle>
              </CardHeader>
              <CardBody>
                {data.bankTransfer ? (
                  <>
                    <p className="mb-3 text-sm text-ink-muted">{t('payments.transferHelp')}</p>
                    <BankDetails bank={data.bankTransfer} />
                  </>
                ) : (
                  <p className="text-ink-muted">{t('payments.noBankData')}</p>
                )}
              </CardBody>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <CreditCard aria-hidden="true" className="size-5" />
                  {t('payments.onlineTitle')}
                </CardTitle>
                {!data.onlinePayment.available ? <Badge tone="signal">{t('payments.soon')}</Badge> : null}
              </CardHeader>
              <CardBody>
                <p className="text-ink-muted">{t('payments.onlineSoon')}</p>
              </CardBody>
            </Card>
          </section>

          {/* Facturas */}
          <section aria-labelledby="pay-invoices">
            <h2 id="pay-invoices" className="mb-3 font-display text-xl font-semibold uppercase tracking-wider">
              {t('payments.invoicesTitle')}
            </h2>
            {data.invoices.length === 0 ? (
              <EmptyState>{t('payments.noInvoices')}</EmptyState>
            ) : (
              <Table label={t('payments.invoicesTitle')} className="rounded-lg border border-line bg-surface">
                <thead>
                  <tr>
                    <Th>{t('payments.number')}</Th>
                    <Th>{t('payments.period')}</Th>
                    <Th className="text-right">{t('payments.total')}</Th>
                    <Th className="text-right">{t('payments.balanceCol')}</Th>
                    <Th>{t('payments.dueAt')}</Th>
                    <Th>{t('payments.status')}</Th>
                    <Th>{t('payments.actions')}</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.invoices.map((inv) => (
                    <Tr key={inv.id}>
                      <Td className="whitespace-nowrap font-mono text-sm">{inv.number}</Td>
                      <Td className="whitespace-nowrap capitalize">{formatMonth(inv.period, lng)}</Td>
                      <Td className="whitespace-nowrap text-right tabular">
                        {formatMoney(inv.total, inv.currency, lng)}
                        <span className="block text-xs text-ink-muted">{t('payments.taxIncluded', { tax: formatMoney(inv.taxAmount, inv.currency, lng) })}</span>
                      </Td>
                      <Td className="whitespace-nowrap text-right font-semibold tabular">{formatMoney(inv.balance, inv.currency, lng)}</Td>
                      <Td className={inv.overdue ? 'whitespace-nowrap font-semibold text-danger' : 'whitespace-nowrap'}>{inv.dueAt ? formatDate(inv.dueAt, lng) : '—'}</Td>
                      <Td>
                        <InvoiceState invoice={inv} />
                        {inv.pendingProof ? <span className="block text-xs text-ink-muted">{t('payments.awaitingSince', { date: formatDate(inv.pendingProof.createdAt, lng) })}</span> : null}
                      </Td>
                      <Td>
                        {inv.status === 'ISSUED' && !inv.pendingProof ? (
                          <Button size="sm" onClick={() => setReporting(inv)} aria-label={t('payments.reportPaymentFor', { number: inv.number })}>
                            <Upload aria-hidden="true" />
                            {t('payments.reportPayment')}
                          </Button>
                        ) : null}
                        {inv.pendingProof ? (
                          <div className="flex flex-wrap gap-2">
                            <Button size="sm" variant="outline" onClick={() => void view(inv.pendingProof!.id)}>
                              <FileText aria-hidden="true" />
                              {t('payments.viewFile')}
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setWithdrawing(inv)}>
                              {t('payments.withdraw')}
                            </Button>
                          </div>
                        ) : null}
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </section>

          {/* Comprobantes */}
          <section aria-labelledby="pay-proofs">
            <h2 id="pay-proofs" className="mb-3 font-display text-xl font-semibold uppercase tracking-wider">
              {t('payments.proofsTitle')}
            </h2>
            {data.proofs.length === 0 ? (
              <EmptyState>{t('payments.noProofs')}</EmptyState>
            ) : (
              <Table label={t('payments.proofsTitle')} className="rounded-lg border border-line bg-surface">
                <thead>
                  <tr>
                    <Th>{t('payments.sentOn')}</Th>
                    <Th>{t('payments.number')}</Th>
                    <Th className="text-right">{t('payments.amount')}</Th>
                    <Th>{t('payments.status')}</Th>
                    <Th>{t('payments.actions')}</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.proofs.map((p) => (
                    <Tr key={p.id}>
                      <Td className="whitespace-nowrap">
                        {formatDate(p.createdAt, lng)}
                        <span className="block text-xs text-ink-muted">{t('payments.paidOn')}: {formatDate(p.paidOn, lng)}</span>
                      </Td>
                      <Td className="whitespace-nowrap font-mono text-sm">{p.invoiceNumber}</Td>
                      <Td className="whitespace-nowrap text-right tabular">{formatMoney(p.amount, p.currency, lng)}</Td>
                      <Td>
                        <ProofBadge status={p.status} />
                        {p.status === 'REJECTED' && p.reviewNote ? <span className="mt-1 block text-sm">{t('payments.rejectedReason', { reason: p.reviewNote })}</span> : null}
                      </Td>
                      <Td>
                        <Button size="sm" variant="outline" onClick={() => void view(p.id)}>
                          <FileText aria-hidden="true" />
                          {t('payments.viewFile')}
                        </Button>
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </section>
        </div>
      ) : null}

      <ReportPaymentDialog
        invoice={reporting}
        onOpenChange={(o) => !o && setReporting(null)}
        onSent={() => {
          setReporting(null);
          toast(t('payments.sent'));
          void portal.reload();
        }}
      />
      <ConfirmDialog
        open={withdrawing !== null}
        onOpenChange={(o) => !o && setWithdrawing(null)}
        title={t('payments.withdrawTitle', { number: withdrawing?.number ?? '' })}
        description={t('payments.withdrawBody')}
        confirmLabel={t('payments.withdraw')}
        destructive
        busy={busy}
        onConfirm={() => void withdraw()}
      />
    </>
  );
}
