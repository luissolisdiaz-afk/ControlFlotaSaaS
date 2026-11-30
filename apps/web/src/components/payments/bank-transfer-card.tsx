import { Landmark } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Checkbox, Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useResource } from '@/hooks/use-resource';
import { api, type BankTransferSettings } from '@/lib/api';
import { usePaymentError } from './payment-ui';

const EMPTY: BankTransferSettings = { enabled: true, bankName: '', accountType: 'Cuenta corriente', accountNumber: '', holderName: '', holderTaxId: '', email: '', instructions: '' };

/** Panel del dueño: cuenta a la que transfieren las empresas (la ven en su página de Pagos). */
export function BankTransferCard() {
  const { t } = useTranslation();
  const toast = useToast();
  const errorOf = usePaymentError();
  const current = useResource(() => api.getBankTransferSettings(), []);
  const [form, setForm] = useState<BankTransferSettings>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (current.data) setForm({ ...current.data, email: current.data.email ?? '', instructions: current.data.instructions ?? '' });
  }, [current.data]);

  const set = <K extends keyof BankTransferSettings>(k: K, v: BankTransferSettings[K]) => setForm((f) => ({ ...f, [k]: v }));
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const required = [form.bankName, form.accountType, form.accountNumber, form.holderName, form.holderTaxId];
    if (required.some((v) => v.trim().length < 2)) return setError(t('payments.owner.required'));
    setError(null);
    setBusy(true);
    try {
      await api.saveBankTransferSettings({ ...form, email: form.email?.trim() || null, instructions: form.instructions?.trim() || null });
      toast(t('payments.owner.saved'));
      void current.reload();
    } catch (err) {
      setError(errorOf(err));
    } finally {
      setBusy(false);
    }
  };

  const text = (k: 'bankName' | 'accountType' | 'accountNumber' | 'holderName' | 'holderTaxId', label: string, max: number) => (
    <Field label={label} required>
      {(p) => <Input {...p} maxLength={max} value={form[k]} onChange={(e) => set(k, e.target.value)} />}
    </Field>
  );
  return (
    <Card>
      <CardHeader className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-md bg-asphalt text-signal">
            <Landmark className="size-5" />
          </span>
          <div>
            <CardTitle>{t('payments.owner.bankTitle')}</CardTitle>
            <p className="mt-1 max-w-2xl text-sm text-ink-muted">{t('payments.owner.bankHelp')}</p>
          </div>
        </div>
        {current.data !== undefined ? current.data?.enabled ? <Badge tone="ok">{t('platformSettings.active')}</Badge> : <Badge>{t('platformSettings.notConfigured')}</Badge> : null}
      </CardHeader>
      <CardBody>
        {current.loading && current.data === undefined ? <Spinner /> : null}
        <form onSubmit={save} noValidate className="grid gap-4 md:grid-cols-2">
          <label className="flex min-h-11 items-center gap-3 md:col-span-2">
            <Checkbox checked={form.enabled} onChange={(e) => set('enabled', e.target.checked)} />
            {t('payments.owner.bankEnabled')}
          </label>
          {text('bankName', t('payments.bank'), 80)}
          {text('accountType', t('payments.accountType'), 40)}
          {text('accountNumber', t('payments.accountNumber'), 40)}
          {text('holderName', t('payments.holder'), 120)}
          {text('holderTaxId', t('payments.holderTaxId'), 20)}
          <Field label={t('payments.email')}>{(p) => <Input {...p} type="email" maxLength={254} value={form.email ?? ''} onChange={(e) => set('email', e.target.value)} />}</Field>
          <Field label={t('payments.owner.instructions')} hint={t('payments.owner.instructionsHint')} className="md:col-span-2">
            {(p) => <Input {...p} maxLength={500} value={form.instructions ?? ''} onChange={(e) => set('instructions', e.target.value)} />}
          </Field>
          {error ? (
            <Callout tone="danger" role="alert" className="md:col-span-2">
              {error}
            </Callout>
          ) : null}
          <div className="md:col-span-2">
            <Button type="submit" disabled={busy}>
              {busy ? t('common.saving') : t('payments.owner.save')}
            </Button>
          </div>
        </form>
      </CardBody>
    </Card>
  );
}
