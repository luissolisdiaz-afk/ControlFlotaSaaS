import { CheckCircle2, FileText, XCircle } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Textarea } from '@/components/ui/input';
import { Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useResource } from '@/hooks/use-resource';
import { api, type PaymentProof } from '@/lib/api';
import { formatDate, formatDateTime, formatMoney, formatMonth } from '@/lib/format';
import { openProofFile, ProofBadge, usePaymentError } from './payment-ui';

/**
 * Bandeja del dueño: comprobantes de transferencia por confirmar. Confirmar registra el pago
 * en la factura (por el monto declarado o el que realmente llegó); rechazar exige motivo.
 */
export function PendingProofs({ onChanged }: { onChanged?: () => void }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const toast = useToast();
  const errorOf = usePaymentError();
  const pending = useResource(() => api.listPaymentProofs({ status: 'PENDING', limit: 100 }), []);
  const history = useResource(() => api.listPaymentProofs({ limit: 8 }), []);
  const [confirming, setConfirming] = useState<PaymentProof | null>(null);
  const [rejecting, setRejecting] = useState<PaymentProof | null>(null);
  const [amount, setAmount] = useState('');
  const [paidOn, setPaidOn] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = () => {
    void pending.reload();
    void history.reload();
    onChanged?.();
  };
  const openConfirm = (p: PaymentProof) => {
    setConfirming(p);
    setAmount(String(Math.min(p.amount, p.invoiceBalance)));
    setPaidOn(p.paidOn);
    setNote('');
    setFieldError(null);
  };
  const openReject = (p: PaymentProof) => {
    setRejecting(p);
    setReason('');
    setFieldError(null);
  };

  const confirm = async () => {
    if (!confirming) return;
    const value = Number(amount.replace(',', '.'));
    if (!(value > 0) || value > confirming.invoiceBalance) return setFieldError(t('payments.amountInvalid'));
    setBusy(true);
    try {
      const res = await api.confirmPaymentProof(confirming.id, { amount: value, paidOn, note: note.trim() || null });
      toast(t('payments.owner.confirmed', { number: res.proof.invoiceNumber }));
      if (res.proof.tenantStatus === 'SUSPENDED') toast(t('payments.owner.reactivateHint', { tenant: res.proof.tenantName }), 'info');
      setConfirming(null);
      reload();
    } catch (err) {
      setFieldError(errorOf(err));
    } finally {
      setBusy(false);
    }
  };
  const reject = async () => {
    if (!rejecting) return;
    if (reason.trim().length < 3) return setFieldError(t('payments.owner.reasonRequired'));
    setBusy(true);
    try {
      await api.rejectPaymentProof(rejecting.id, reason.trim());
      toast(t('payments.owner.rejected'));
      setRejecting(null);
      reload();
    } catch (err) {
      setFieldError(errorOf(err));
    } finally {
      setBusy(false);
    }
  };
  const view = (id: string) => openProofFile(id, 'platform').catch((err) => toast(errorOf(err), 'danger'));

  const items = pending.data?.items ?? [];
  const reviewed = (history.data?.items ?? []).filter((p) => p.status !== 'PENDING').slice(0, 5);
  return (
    <section aria-labelledby="pending-proofs" className="mb-8">
      <h2 id="pending-proofs" className="flex items-center gap-2 font-display text-xl font-semibold uppercase tracking-wider">
        {t('payments.owner.title')}
        {items.length ? <Badge tone="signal">{items.length}</Badge> : null}
      </h2>
      <p className="mb-3 text-sm text-ink-muted">{t('payments.owner.subtitle')}</p>
      {pending.loading && !pending.data ? <Spinner /> : null}
      {pending.error ? (
        <Callout tone="danger" role="alert">
          {errorOf(pending.error)}
        </Callout>
      ) : null}
      {pending.data && !items.length ? <p className="rounded-lg border border-dashed border-line px-4 py-3 text-ink-muted">{t('payments.owner.empty')}</p> : null}
      <ul className="grid gap-3 lg:grid-cols-2">
        {items.map((p) => (
          <li key={p.id}>
            <Card className="flex h-full flex-col gap-2 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="font-semibold">{p.tenantName}</p>
                {p.tenantStatus === 'SUSPENDED' ? <Badge tone="danger">{t('payments.owner.suspendedTenant')}</Badge> : null}
              </div>
              <p className="text-sm text-ink-muted">{t('payments.owner.invoice', { number: p.invoiceNumber, period: formatMonth(p.invoicePeriod, lng) })}</p>
              <p className="font-display text-2xl font-semibold tabular">{formatMoney(p.amount, p.currency, lng)}</p>
              <p className="text-sm">
                {t('payments.owner.declared', { amount: formatMoney(p.amount, p.currency, lng), date: formatDate(p.paidOn, lng) })}
                {p.reference ? <span className="block">{t('payments.owner.reference', { reference: p.reference })}</span> : null}
                <span className="block text-ink-muted">{t('payments.owner.balance', { balance: formatMoney(p.invoiceBalance, p.currency, lng) })}</span>
                {p.notes ? <span className="block italic">“{p.notes}”</span> : null}
              </p>
              <p className="text-xs text-ink-muted">{t('payments.owner.by', { name: p.submittedByName ?? '—', date: formatDateTime(p.createdAt, lng) })}</p>
              <div className="mt-auto flex flex-wrap gap-2 pt-2">
                <Button size="sm" variant="outline" onClick={() => void view(p.id)}>
                  <FileText aria-hidden="true" />
                  {t('payments.viewFile')}
                </Button>
                <Button size="sm" onClick={() => openConfirm(p)} aria-label={`${t('payments.owner.confirm')} · ${p.tenantName} · ${p.invoiceNumber}`}>
                  <CheckCircle2 aria-hidden="true" />
                  {t('payments.owner.confirm')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => openReject(p)} aria-label={`${t('payments.owner.reject')} · ${p.tenantName} · ${p.invoiceNumber}`}>
                  <XCircle aria-hidden="true" />
                  {t('payments.owner.reject')}
                </Button>
              </div>
            </Card>
          </li>
        ))}
      </ul>
      {reviewed.length ? (
        <details className="mt-4">
          <summary className="cursor-pointer font-semibold">{t('payments.owner.historyTitle')}</summary>
          <ul className="mt-2 divide-y divide-line rounded-lg border border-line bg-surface">
            {reviewed.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
                <span>
                  <strong>{p.tenantName}</strong> · <span className="font-mono">{p.invoiceNumber}</span> · {formatMoney(p.amount, p.currency, lng)}
                  {p.reviewNote ? <span className="block text-ink-muted">{p.reviewNote}</span> : null}
                </span>
                <ProofBadge status={p.status} />
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(o) => !o && setConfirming(null)}
        title={t('payments.owner.confirmTitle', { tenant: confirming?.tenantName ?? '' })}
        description={t('payments.owner.confirmBody', { number: confirming?.invoiceNumber ?? '' })}
        confirmLabel={t('payments.owner.confirm')}
        busy={busy}
        onConfirm={() => void confirm()}
      >
        {confirming ? (
          <div className="grid gap-3">
            {fieldError ? (
              <Callout tone="danger" role="alert">
                {fieldError}
              </Callout>
            ) : null}
            <Field label={t('payments.owner.receivedAmount', { currency: confirming.currency })} hint={t('payments.owner.balance', { balance: formatMoney(confirming.invoiceBalance, confirming.currency, lng) })}>
              {(p) => <Input {...p} inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />}
            </Field>
            <Field label={t('payments.owner.receivedOn')}>{(p) => <Input {...p} type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />}</Field>
            <Field label={t('payments.owner.note')}>{(p) => <Input {...p} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
          </div>
        ) : null}
      </ConfirmDialog>
      <ConfirmDialog
        open={rejecting !== null}
        onOpenChange={(o) => !o && setRejecting(null)}
        title={t('payments.owner.rejectTitle', { tenant: rejecting?.tenantName ?? '' })}
        description={t('payments.owner.rejectBody')}
        confirmLabel={t('payments.owner.reject')}
        destructive
        busy={busy}
        onConfirm={() => void reject()}
      >
        <Field label={t('payments.owner.reason')} error={fieldError} required>
          {(p) => <Textarea {...p} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      </ConfirmDialog>
    </section>
  );
}
