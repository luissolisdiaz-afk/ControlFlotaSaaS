import { Camera, ExternalLink, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExpenseActionButton } from '@/pages/company/expenses-page';
import { openStoredFile, ReviewBadge, useExpenseError, useMoney } from '@/components/expenses/expense-ui';
import { ReviewExpenseDialog } from '@/components/expenses/review-dialog';
import { UploadExpensesDialog } from '@/components/expenses/upload-dialog';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useSession } from '@/auth/auth-context';
import { useResource } from '@/hooks/use-resource';
import { api, ApiError, type ExpenseInvoice } from '@/lib/api';
import { formatDate } from '@/lib/format';

const thisMonth = (tz?: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date()).slice(0, 7);

/**
 * "Mis gastos" del conductor: sube la boleta (foto o PDF), completa los datos y la envía; su
 * supervisor la aprueba. Solo aparece si el supervisor lo habilitó.
 */
export function DriverExpensesPage() {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const session = useSession();
  const toast = useToast();
  const errorOf = useExpenseError();
  const [month, setMonth] = useState(() => thisMonth(session.tenant?.timezone));
  const [uploadOpen, setUploadOpen] = useState(false);
  const [queue, setQueue] = useState<ExpenseInvoice[]>([]);
  const [editing, setEditing] = useState<ExpenseInvoice | null>(null);
  const [deleting, setDeleting] = useState<ExpenseInvoice | null>(null);
  const [busy, setBusy] = useState(false);
  const list = useResource(() => api.listExpenses({ month }), [month]);
  const home = useResource(() => api.getWorkerHome(), []);
  const vehicles = home.data?.vehicles ?? [];
  const money = useMoney(list.data?.[0]?.currency ?? 'CLP');
  const disabled = list.error instanceof ApiError && list.error.code === 'expenses_disabled';
  const approved = (list.data ?? []).filter((e) => e.reviewStatus === 'CONFIRMED').reduce((n, e) => n + (e.documentType === 'NOTA_CREDITO' ? -1 : 1) * (e.totalAmount ?? 0), 0);
  const reviewing = queue[0] ?? editing;

  const next = () => {
    if (queue.length) setQueue((q) => q.slice(1));
    else setEditing(null);
    void list.reload();
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api.deleteExpense(deleting.id);
      toast(t('expenses.deleted'));
      setDeleting(null);
      void list.reload();
    } catch (e) {
      toast(errorOf(e), 'danger');
    } finally {
      setBusy(false);
    }
  };

  if (disabled) {
    return (
      <>
        <PageHeader title={t('rendicion.driverTitle')} />
        <Callout tone="info">{t('rendicion.driverDisabled')}</Callout>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={t('rendicion.driverTitle')}
        subtitle={t('rendicion.driverSubtitle')}
        actions={
          <Button onClick={() => setUploadOpen(true)}>
            <Camera aria-hidden="true" />
            {t('rendicion.takePhoto')}
          </Button>
        }
      />
      <p className="mb-4 text-sm text-ink-muted">{t('rendicion.driverPhotoHint')}</p>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
        <Field label={t('expenses.month')} className="w-48">
          {(p) => <Input {...p} type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />}
        </Field>
        <p className="text-sm">
          {t('rendicion.totalApproved')}: <strong className="tabular">{money(approved)}</strong>
        </p>
      </div>

      {list.error && !disabled ? (
        <Callout tone="danger" role="alert">
          {errorOf(list.error)}
        </Callout>
      ) : !list.data ? (
        <Spinner />
      ) : !list.data.length ? (
        <EmptyState>{t('rendicion.driverEmpty')}</EmptyState>
      ) : (
        <ul className="flex flex-col gap-3">
          {list.data.map((e) => (
            <li key={e.id} className="rounded-lg border border-line bg-surface p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{e.supplierName ?? t(`expenses.category_.${e.category}`)}</p>
                  <p className="text-sm text-ink-muted">
                    {e.issueDate ? formatDate(e.issueDate, lng) : t('expenses.noDate')} · {t(`expenses.category_.${e.category}`)}
                    {e.vehicleIdentifier ? ` · ${e.vehicleIdentifier}` : ''}
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-semibold tabular">{money(e.totalAmount)}</p>
                  <ReviewBadge status={e.reviewStatus} />
                </div>
              </div>
              {e.reviewStatus === 'REJECTED' && e.rejectionReason ? (
                <p className="mt-2 text-sm text-danger">{t('rendicion.rejectedBody', { reason: e.rejectionReason })}</p>
              ) : null}
              <div className="mt-2 flex flex-wrap justify-end gap-1">
                <Button size="icon" variant="ghost" aria-label={t('expenses.viewPdf')} onClick={() => void openStoredFile(e.fileKey)}>
                  <ExternalLink aria-hidden="true" />
                </Button>
                <ExpenseActionButton expense={e} onOpen={() => setEditing(e)} />
                {e.can?.delete ? (
                  <Button size="icon" variant="ghost" aria-label={t('expenses.delete')} onClick={() => setDeleting(e)}>
                    <Trash2 aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      <UploadExpensesDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        vehicles={vehicles}
        onUploaded={(items) => {
          setQueue(items);
          void list.reload();
        }}
      />
      <ReviewExpenseDialog expense={reviewing} vehicles={vehicles} onClose={next} onSaved={next} />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t('expenses.deleteTitle')}
        description={t('expenses.deleteBody')}
        confirmLabel={t('expenses.delete')}
        destructive
        busy={busy}
        onConfirm={() => void remove()}
      />
    </>
  );
}
