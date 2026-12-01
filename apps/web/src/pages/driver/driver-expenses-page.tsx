import { Camera } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useExpenseError } from '@/components/expenses/expense-ui';
import { MyExpensesHistory } from '@/components/expenses/my-expenses';
import { ReviewExpenseDialog } from '@/components/expenses/review-dialog';
import { UploadExpensesDialog } from '@/components/expenses/upload-dialog';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ConfirmDialog } from '@/components/ui/dialog';
import { PageHeader } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useResource } from '@/hooks/use-resource';
import { api, type ExpenseInvoice } from '@/lib/api';

/**
 * "Mis gastos" del conductor: sube la boleta (foto o PDF), completa los datos y la envía; su
 * supervisor la aprueba. Abajo queda el historial con el estado de cada gasto (y el motivo si lo
 * rechazaron). Solo aparece si el supervisor lo habilitó.
 */
export function DriverExpensesPage() {
  const { t } = useTranslation();
  const toast = useToast();
  const errorOf = useExpenseError();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [queue, setQueue] = useState<ExpenseInvoice[]>([]);
  const [editing, setEditing] = useState<ExpenseInvoice | null>(null);
  const [deleting, setDeleting] = useState<ExpenseInvoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const reload = () => setRefreshKey((k) => k + 1);
  const [disabled, setDisabled] = useState(false);
  const home = useResource(() => api.getWorkerHome(), []);
  const vehicles = home.data?.vehicles ?? [];
  const reviewing = queue[0] ?? editing;

  const next = () => {
    if (queue.length) setQueue((q) => q.slice(1));
    else setEditing(null);
    reload();
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api.deleteExpense(deleting.id);
      toast(t('expenses.deleted'));
      setDeleting(null);
      reload();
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
      <MyExpensesHistory refreshKey={refreshKey} onDisabled={() => setDisabled(true)} onOpen={setEditing} onDelete={setDeleting} emptyText={t('rendicion.driverEmpty')} />

      <UploadExpensesDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        vehicles={vehicles}
        onUploaded={(items) => {
          setQueue(items);
          reload();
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
