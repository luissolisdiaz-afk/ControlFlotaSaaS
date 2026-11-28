import { parseAmount, roundTo } from '@expenses/invoice-extract';
import { Calculator, CheckCircle2, ExternalLink, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select, Textarea } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { api, EXPENSE_CATEGORIES, EXPENSE_DOC_TYPES, type AmountField, type ExpenseCategory, type ExpenseDocumentType, type ExpenseInvoice, type Vehicle } from '@/lib/api';
import { useExpenseError, useMoney } from './expense-ui';

const AMOUNTS: AmountField[] = ['netAmount', 'exemptAmount', 'taxAmount', 'otherTaxesAmount', 'totalAmount'];
const LABEL: Record<AmountField, string> = {
  netAmount: 'expenses.net',
  exemptAmount: 'expenses.exempt',
  taxAmount: 'expenses.tax',
  otherTaxesAmount: 'expenses.otherTaxes',
  totalAmount: 'expenses.total',
};

type Form = {
  supplierName: string;
  supplierTaxId: string;
  documentType: ExpenseDocumentType;
  documentNumber: string;
  issueDate: string;
  category: ExpenseCategory;
  vehicleId: string;
  notes: string;
} & Record<AmountField, string>;

const toForm = (e: ExpenseInvoice): Form => ({
  supplierName: e.supplierName ?? '',
  supplierTaxId: e.supplierTaxId ?? '',
  documentType: e.documentType,
  documentNumber: e.documentNumber ?? '',
  issueDate: e.issueDate ?? '',
  category: e.category,
  vehicleId: e.vehicleId ?? '',
  notes: e.notes ?? '',
  ...(Object.fromEntries(AMOUNTS.map((f) => [f, e[f] == null ? '' : String(e[f])])) as Record<AmountField, string>),
});

/**
 * Revisión de una factura recién leída (o edición de una existente): muestra de dónde salió
 * cada monto, avisa si no cuadra y permite calcular IVA / total antes de confirmar.
 */
export function ReviewExpenseDialog({
  expense,
  position,
  vehicles,
  onClose,
  onSaved,
}: {
  expense: ExpenseInvoice | null;
  /** "Factura 2 de 3" cuando se revisa una tanda recién subida */
  position?: { current: number; total: number };
  vehicles: Vehicle[];
  onClose: () => void;
  onSaved: (e: ExpenseInvoice) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorOf = useExpenseError();
  const money = useMoney(expense?.currency ?? 'CLP');
  const [form, setForm] = useState<Form | null>(null);
  const [edited, setEdited] = useState<Set<AmountField>>(new Set());
  const [busy, setBusy] = useState<'save' | 'confirm' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setForm(expense ? toForm(expense) : null);
    setEdited(new Set());
    setError(null);
  }, [expense]);

  if (!expense || !form) return null;
  const decimals = expense.currency === 'CLP' ? 0 : 2;
  const rate = Math.round(expense.taxRate * 100);
  const val = (f: AmountField) => (form[f].trim() === '' ? null : parseAmount(form[f], decimals));
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((x) => (x ? { ...x, [k]: v } : x));
  const setAmount = (f: AmountField, v: string) => {
    set(f, v);
    setEdited((s) => new Set(s).add(f));
  };
  const sum = roundTo((val('netAmount') ?? 0) + (val('exemptAmount') ?? 0) + (val('taxAmount') ?? 0) + (val('otherTaxesAmount') ?? 0), decimals);
  const total = val('totalAmount');
  const adds = total !== null && sum === total;

  const sourceOf = (f: AmountField) => {
    if (edited.has(f)) return 'MANUAL';
    return expense.extraction.sources[f] ?? (expense.manuallyEdited ? 'MANUAL' : null);
  };

  const save = async (confirm: boolean) => {
    setBusy(confirm ? 'confirm' : 'save');
    setError(null);
    try {
      const amounts = Object.fromEntries(AMOUNTS.map((f) => [f, val(f)]));
      const saved = await api.updateExpense(expense.id, {
        supplierName: form.supplierName.trim() || null,
        supplierTaxId: form.supplierTaxId.trim() || null,
        documentType: form.documentType,
        documentNumber: form.documentNumber.trim() || null,
        issueDate: form.issueDate || null,
        category: form.category,
        vehicleId: form.vehicleId || null,
        notes: form.notes.trim() || null,
        ...amounts,
        ...(confirm ? { confirm: true } : {}),
      });
      toast(confirm ? t('expenses.confirmed') : t('expenses.saved'));
      onSaved(saved);
    } catch (e) {
      setError(errorOf(e));
    } finally {
      setBusy(null);
    }
  };

  const openPdf = async () => {
    const url = await api.fileUrl(expense.fileKey);
    if (!url) return;
    // Los data: URL (modo demo) no se pueden abrir directo en otra pestaña.
    const href = url.startsWith('data:') ? URL.createObjectURL(await (await fetch(url)).blob()) : url;
    window.open(href, '_blank', 'noopener');
  };

  const statusTone = expense.extractionStatus === 'EXTRACTED' ? 'ok' : expense.extractionStatus === 'PARTIAL' ? 'warn' : 'danger';
  const confirmed = expense.reviewStatus === 'CONFIRMED';

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={position ? `${t('expenses.reviewTitle')} · ${t('expenses.nextOf', position)}` : confirmed ? t('expenses.edit') : t('expenses.reviewTitle')}
      description={t('expenses.reviewDescription')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={!!busy}>
            {position ? t('expenses.skip') : t('common.cancel')}
          </Button>
          {!confirmed ? (
            <Button variant="outline" onClick={() => void save(false)} disabled={!!busy}>
              {busy === 'save' ? t('common.saving') : t('expenses.saveDraft')}
            </Button>
          ) : null}
          <Button onClick={() => void save(true)} disabled={!!busy}>
            <CheckCircle2 aria-hidden="true" />
            {busy === 'confirm' ? t('common.saving') : confirmed ? t('common.save') : t('expenses.confirm')}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Callout tone={statusTone} className="flex-1" title={t(`expenses.extraction.${expense.extractionStatus}`)}>
            {expense.extraction.warnings.length ? (
              <ul className="mt-1 list-disc pl-5 text-sm">
                {expense.extraction.warnings.map((w) => (
                  <li key={w}>{t(`expenses.warnings.${w}`, { rate })}</li>
                ))}
              </ul>
            ) : null}
          </Callout>
          <Button variant="outline" size="sm" onClick={() => void openPdf()}>
            <ExternalLink aria-hidden="true" />
            {t('expenses.viewPdf')}
          </Button>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('expenses.supplierName')} className="sm:col-span-2">
            {(p) => <Input {...p} value={form.supplierName} maxLength={200} onChange={(e) => set('supplierName', e.target.value)} />}
          </Field>
          <Field label={t('expenses.supplierTaxId')}>
            {(p) => <Input {...p} spellCheck={false} value={form.supplierTaxId} maxLength={20} placeholder="76.543.210-3…" onChange={(e) => set('supplierTaxId', e.target.value)} />}
          </Field>
          <Field label={t('expenses.issueDate')} hint={t('expenses.issueDateHint')} required>
            {(p) => <Input {...p} type="date" value={form.issueDate} onChange={(e) => set('issueDate', e.target.value)} />}
          </Field>
          <Field label={t('expenses.documentType')}>
            {(p) => (
              <Select {...p} value={form.documentType} onChange={(e) => set('documentType', e.target.value as ExpenseDocumentType)}>
                {EXPENSE_DOC_TYPES.map((d) => (
                  <option key={d} value={d}>
                    {t(`expenses.docType.${d}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('expenses.documentNumber')}>
            {(p) => <Input {...p} value={form.documentNumber} inputMode="numeric" maxLength={20} onChange={(e) => set('documentNumber', e.target.value.replace(/\D/g, ''))} />}
          </Field>
          <Field label={t('expenses.category')}>
            {(p) => (
              <Select {...p} value={form.category} onChange={(e) => set('category', e.target.value as ExpenseCategory)}>
                {EXPENSE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {t(`expenses.category_.${c}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('expenses.vehicle')}>
            {(p) => (
              <Select {...p} value={form.vehicleId} onChange={(e) => set('vehicleId', e.target.value)}>
                <option value="">{t('expenses.general')}</option>
                {vehicles.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.identifier} · {v.brand} {v.model}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>

        <fieldset className="rounded-lg border border-line p-4">
          <legend className="px-1 font-display text-lg font-semibold uppercase tracking-wide">{t('expenses.amounts')}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {AMOUNTS.map((f) => {
              const src = sourceOf(f);
              return (
                <Field
                  key={f}
                  className={f === 'totalAmount' ? 'sm:col-span-2' : undefined}
                  label={
                    <span className="flex items-center gap-2">
                      {f === 'taxAmount' ? t('expenses.taxWithRate', { rate }) : t(LABEL[f] as 'expenses.net')}
                      {src ? <Badge tone={src === 'PDF' ? 'ok' : src === 'CALCULATED' ? 'warn' : 'info'}>{t(`expenses.source.${src}`)}</Badge> : null}
                    </span>
                  }
                  required={f === 'totalAmount'}
                >
                  {(p) => (
                    <Input
                      {...p}
                      inputMode="decimal"
                      className={f === 'totalAmount' ? 'font-bold tabular' : 'tabular'}
                      value={form[f]}
                      onChange={(e) => setAmount(f, e.target.value)}
                    />
                  )}
                </Field>
              );
            })}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setAmount('taxAmount', String(roundTo((val('netAmount') ?? 0) * expense.taxRate, decimals)))}
            >
              <Calculator aria-hidden="true" />
              {t('expenses.computeTax')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setAmount('totalAmount', String(sum))}>
              <Calculator aria-hidden="true" />
              {t('expenses.computeTotal')}
            </Button>
          </div>
          <p role="status" className={`mt-3 flex items-center gap-2 text-sm font-semibold ${adds ? 'text-ok' : 'text-warn'}`}>
            {adds ? <CheckCircle2 aria-hidden="true" className="size-4" /> : <TriangleAlert aria-hidden="true" className="size-4" />}
            {adds ? t('expenses.sumOk') : t('expenses.sumMismatch', { sum: money(sum), total: money(total) })}
          </p>
        </fieldset>

        <Field label={t('expenses.notes')}>
          {(p) => <Textarea {...p} value={form.notes} maxLength={1000} onChange={(e) => set('notes', e.target.value)} />}
        </Field>

        {error ? (
          <Callout tone="danger" role="alert">
            {error}
          </Callout>
        ) : null}
      </div>
    </Dialog>
  );
}
