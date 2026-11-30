import { FileUp } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Textarea } from '@/components/ui/input';
import { api, type PaymentProof, type PortalInvoice } from '@/lib/api';
import { formatMoney } from '@/lib/format';
import { ACCEPTED_RECEIPTS, MAX_RECEIPT_BYTES, todayLocal, usePaymentError } from './payment-ui';

/** La empresa informa una transferencia: monto, fecha, n.º de operación y el comprobante. */
export function ReportPaymentDialog({ invoice, onOpenChange, onSent }: { invoice: PortalInvoice | null; onOpenChange: (o: boolean) => void; onSent: (p: PaymentProof) => void }) {
  const { t, i18n } = useTranslation();
  const errorOf = usePaymentError();
  const [file, setFile] = useState<File | null>(null);
  const [amount, setAmount] = useState('');
  const [paidOn, setPaidOn] = useState(todayLocal());
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<{ file?: string; amount?: string; paidOn?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lastId, setLastId] = useState<string | null>(null);

  // Al abrir con otra factura: valores iniciales (saldo y hoy).
  if (invoice && invoice.id !== lastId) {
    setLastId(invoice.id);
    setFile(null);
    setAmount(String(invoice.balance));
    setPaidOn(todayLocal());
    setReference('');
    setNotes('');
    setErrors({});
    setFailure(null);
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invoice) return;
    const value = Number(amount.replace(',', '.'));
    const next: typeof errors = {};
    if (!file) next.file = t('payments.fileRequired');
    if (!(value > 0) || value > invoice.balance) next.amount = t('payments.amountInvalid');
    if (!paidOn || paidOn > todayLocal()) next.paidOn = t('payments.paidOnInvalid');
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    setFailure(null);
    try {
      const proof = await api.submitPaymentProof(invoice.id, file!, { amount: value, paidOn, reference: reference.trim() || undefined, notes: notes.trim() || undefined });
      setLastId(null);
      onSent(proof);
    } catch (err) {
      setFailure(errorOf(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={invoice !== null}
      onOpenChange={(o) => !busy && onOpenChange(o)}
      title={invoice ? t('payments.reportPaymentFor', { number: invoice.number }) : ''}
      description={t('payments.dialogDescription')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="report-payment" disabled={busy}>
            <FileUp aria-hidden="true" />
            {busy ? t('payments.sending') : t('payments.send')}
          </Button>
        </>
      }
    >
      {invoice ? (
        <form id="report-payment" onSubmit={submit} noValidate className="grid gap-4">
          {failure ? (
            <Callout tone="danger" role="alert">
              {failure}
            </Callout>
          ) : null}
          <Field label={t('payments.file')} hint={file ? file.name : t('payments.fileHint')} error={errors.file} required>
            {(p) => (
              <Input
                {...p}
                type="file"
                accept="application/pdf,.pdf,image/jpeg,image/png,image/webp"
                className="py-2"
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  const ok = !f || (ACCEPTED_RECEIPTS.includes(f.type) && f.size <= MAX_RECEIPT_BYTES);
                  setErrors((x) => ({ ...x, file: ok ? undefined : t('payments.fileInvalid') }));
                  setFile(ok ? f : null);
                }}
              />
            )}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t('payments.amountLabel', { currency: invoice.currency })}
              hint={t('payments.amountHint', { balance: formatMoney(invoice.balance, invoice.currency, i18n.language) })}
              error={errors.amount}
              required
            >
              {(p) => <Input {...p} inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />}
            </Field>
            <Field label={t('payments.paidOn')} error={errors.paidOn} required>
              {(p) => <Input {...p} type="date" max={todayLocal()} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />}
            </Field>
          </div>
          <Field label={t('payments.reference')}>
            {(p) => <Input {...p} maxLength={120} autoComplete="off" value={reference} onChange={(e) => setReference(e.target.value)} />}
          </Field>
          <Field label={t('payments.notes')}>
            {(p) => <Textarea {...p} rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />}
          </Field>
        </form>
      ) : null}
    </Dialog>
  );
}
