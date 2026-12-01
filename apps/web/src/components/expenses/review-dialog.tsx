import { parseAmount, roundTo } from '@expenses/invoice-extract';
import { Calculator, CheckCircle2, ExternalLink, TriangleAlert, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select, Textarea } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { useSession } from '@/auth/auth-context';
import { api, EXPENSE_CATEGORIES, EXPENSE_DOC_TYPES, type AmountField, type ExpenseCategory, type ExpenseDocumentType, type ExpenseInvoice, type Vehicle } from '@/lib/api';
import { openStoredFile, useExpenseError, useMoney } from './expense-ui';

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
  categoryDetail: string;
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
  categoryDetail: e.categoryDetail ?? '',
  vehicleId: e.vehicleId ?? '',
  notes: e.notes ?? '',
  ...(Object.fromEntries(AMOUNTS.map((f) => [f, e[f] == null ? '' : String(e[f])])) as Record<AmountField, string>),
});

/**
 * Revisión de un gasto: quien lo subió completa los datos y lo envía a aprobación; quien
 * aprueba (supervisor o gerente) puede corregir y aprobar o rechazar con motivo. Muestra de
 * dónde salió cada monto, avisa si no cuadra y permite calcular IVA / total.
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
  const [busy, setBusy] = useState<'save' | 'confirm' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const session = useSession();

  useEffect(() => {
    setForm(expense ? toForm(expense) : null);
    setEdited(new Set());
    setError(null);
    setRejecting(false);
    setReason('');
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

  const can = expense.can ?? { edit: true, submit: expense.reviewStatus !== 'CONFIRMED', approve: false, delete: true };
  /** submit = quien la subió la completa y envía; approve = supervisor/gerente; edit = Admin corrige una aprobada. */
  const mode = can.submit ? 'submit' : can.approve ? 'approve' : can.edit ? 'edit' : 'view';
  const readOnly = mode === 'view';
  const ownAdmin = session.user.role === 'ADMIN';
  const fields = () => ({
    supplierName: form.supplierName.trim() || null,
    supplierTaxId: form.supplierTaxId.trim() || null,
    documentType: form.documentType,
    documentNumber: form.documentNumber.trim() || null,
    issueDate: form.issueDate || null,
    category: form.category,
    categoryDetail: form.category === 'OTHER' ? form.categoryDetail.trim() || null : null,
    vehicleId: form.vehicleId || null,
    notes: form.notes.trim() || null,
    ...Object.fromEntries(AMOUNTS.map((f) => [f, val(f)])),
  });

  const run = async (kind: 'save' | 'confirm' | 'reject', action: () => Promise<ExpenseInvoice>, done: string) => {
    setBusy(kind);
    setError(null);
    try {
      const saved = await action();
      toast(done);
      onSaved(saved);
    } catch (e) {
      setError(errorOf(e));
    } finally {
      setBusy(null);
    }
  };
  const save = (confirm: boolean) =>
    run(confirm ? 'confirm' : 'save', () => api.updateExpense(expense.id, { ...fields(), ...(confirm ? { confirm: true } : {}) }), confirm ? (ownAdmin ? t('rendicion.confirmedOwn') : t('expenses.confirmed')) : t('expenses.saved'));
  const approve = () => run('confirm', () => api.approveExpense(expense.id, fields()), t('rendicion.approved'));
  const reject = () => {
    if (!rejecting) {
      setRejecting(true);
      return;
    }
    if (reason.trim().length < 3) {
      setError(t('rendicion.rejectReasonHint'));
      return;
    }
    void run('reject', () => api.rejectExpense(expense.id, reason.trim()), t('rendicion.rejected'));
  };

  const statusTone = expense.extractionStatus === 'EXTRACTED' ? 'ok' : expense.extractionStatus === 'PARTIAL' ? 'warn' : expense.extractionStatus === 'MANUAL' ? 'info' : 'danger';
  const title = mode === 'approve' ? t('rendicion.approveTitle') : mode === 'view' ? t('rendicion.viewTitle') : mode === 'edit' ? t('expenses.edit') : t('expenses.reviewTitle');
  const primaryLabel = ownAdmin ? t('rendicion.confirmOwn') : expense.reviewStatus === 'REJECTED' ? t('rendicion.resend') : t('expenses.confirm');

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={position ? `${title} · ${t('expenses.nextOf', position)}` : title}
      description={mode === 'approve' ? t('rendicion.approveDescription') : mode === 'submit' ? t('expenses.reviewDescription') : undefined}
      footer={
        readOnly ? (
          <Button variant="outline" onClick={onClose}>
            {t('rendicion.close')}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose} disabled={!!busy}>
              {position ? t('expenses.skip') : t('common.cancel')}
            </Button>
            {mode === 'submit' ? (
              <>
                <Button variant="outline" onClick={() => void save(false)} disabled={!!busy}>
                  {busy === 'save' ? t('common.saving') : t('expenses.saveDraft')}
                </Button>
                <Button onClick={() => void save(true)} disabled={!!busy}>
                  <CheckCircle2 aria-hidden="true" />
                  {busy === 'confirm' ? t('common.saving') : primaryLabel}
                </Button>
              </>
            ) : mode === 'approve' ? (
              <>
                <Button variant="outline" onClick={reject} disabled={!!busy} className="text-danger">
                  <XCircle aria-hidden="true" />
                  {busy === 'reject' ? t('common.saving') : rejecting ? t('rendicion.confirmReject') : t('rendicion.reject')}
                </Button>
                <Button onClick={() => void approve()} disabled={!!busy}>
                  <CheckCircle2 aria-hidden="true" />
                  {busy === 'confirm' ? t('common.saving') : t('rendicion.approve')}
                </Button>
              </>
            ) : (
              <Button onClick={() => void save(false)} disabled={!!busy}>
                <CheckCircle2 aria-hidden="true" />
                {busy === 'save' ? t('common.saving') : t('common.save')}
              </Button>
            )}
          </>
        )
      }
    >
      <div className="grid min-w-0 gap-4">
        {expense.reviewStatus === 'REJECTED' && expense.rejectionReason ? (
          <Callout tone="danger" title={t('rendicion.rejectedTitle', { name: expense.reviewedByName ?? '—' })}>
            {t('rendicion.rejectedBody', { reason: expense.rejectionReason })}
          </Callout>
        ) : null}
        {expense.uploadedById !== session.user.id || (expense.reviewStatus === 'CONFIRMED' && expense.reviewedByName) ? (
          <p className="text-sm text-ink-muted">
            {expense.uploadedById !== session.user.id ? t('rendicion.submittedBy', { name: expense.uploadedByName }) : null}
            {expense.uploadedById !== session.user.id && expense.reviewStatus === 'CONFIRMED' && expense.reviewedByName ? ' · ' : null}
            {expense.reviewStatus === 'CONFIRMED' && expense.reviewedByName ? t('rendicion.approvedBy', { name: expense.reviewedByName }) : null}
          </p>
        ) : null}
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
          <Button variant="outline" size="sm" onClick={() => void openStoredFile(expense.fileKey)}>
            <ExternalLink aria-hidden="true" />
            {t('expenses.viewPdf')}
          </Button>
        </div>

        <fieldset disabled={readOnly} className="grid min-w-0 gap-4">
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
          {form.category === 'OTHER' ? (
            <Field label={t('expenses.categoryDetail')} hint={t('expenses.categoryDetailHint')} required>
              {(p) => <Input {...p} value={form.categoryDetail} maxLength={120} required onChange={(e) => set('categoryDetail', e.target.value)} />}
            </Field>
          ) : null}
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

        </fieldset>
        {rejecting ? (
          <Field label={t('rendicion.rejectReason')} hint={t('rendicion.rejectReasonHint')} required>
            {(p) => <Textarea {...p} autoFocus value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        ) : null}

        {error ? (
          <Callout tone="danger" role="alert">
            {error}
          </Callout>
        ) : null}
      </div>
    </Dialog>
  );
}
