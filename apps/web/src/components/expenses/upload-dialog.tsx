import { FileUp } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { api, EXPENSE_CATEGORIES, type ExpenseCategory, type ExpenseInvoice, type Vehicle, type VehicleGroup } from '@/lib/api';
import { EXPENSE_ACCEPT, isExpenseFile, useExpenseError } from './expense-ui';

const MAX_BYTES = 10 * 1024 * 1024;

/** Elige uno o varios PDF o fotos, los sube uno por uno y devuelve los borradores para revisarlos. */
export function UploadExpensesDialog({
  open,
  onOpenChange,
  vehicles,
  groups = [],
  onUploaded,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  vehicles: Vehicle[];
  /** Grupos / clientes finales: para imputar un gasto general (sin vehículo) a un cliente. */
  groups?: VehicleGroup[];
  onUploaded: (items: ExpenseInvoice[]) => void;
}) {
  const { t } = useTranslation();
  const errorOf = useExpenseError();
  const [files, setFiles] = useState<File[]>([]);
  const [vehicleId, setVehicleId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [category, setCategory] = useState<ExpenseCategory>('MAINTENANCE');
  /** Qué es el gasto cuando la categoría es "Otro" (obligatorio). */
  const [categoryDetail, setCategoryDetail] = useState('');
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);

  const reset = () => {
    setFiles([]);
    setErrors([]);
    setFileError(null);
    setProgress(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!files.length) {
      setFileError(t('expenses.onlyPdf'));
      return;
    }
    if (category === 'OTHER' && !categoryDetail.trim()) return;
    const done: ExpenseInvoice[] = [];
    const failed: string[] = [];
    for (const [i, f] of files.entries()) {
      setProgress({ current: i + 1, total: files.length });
      try {
        done.push(await api.uploadExpense(f, { category, categoryDetail: category === 'OTHER' ? categoryDetail.trim() : null, vehicleId: vehicleId || null, groupId: vehicleId ? null : groupId || null }));
      } catch (err) {
        failed.push(t('expenses.uploadFailed', { file: f.name, error: errorOf(err) }));
      }
    }
    setProgress(null);
    setErrors(failed);
    if (done.length) onUploaded(done);
    if (!failed.length) {
      reset();
      onOpenChange(false);
    } else setFiles([]);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
      title={t('expenses.uploadTitle')}
      description={t('expenses.uploadDescription')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={!!progress}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="expense-upload" disabled={!!progress}>
            <FileUp aria-hidden="true" />
            {progress ? t('expenses.uploading', progress) : t('expenses.uploadAndRead')}
          </Button>
        </>
      }
    >
      <form id="expense-upload" onSubmit={submit} className="grid gap-4">
        <Field label={t('expenses.files')} hint={files.length ? t('expenses.selected', { count: files.length }) : t('expenses.filesHint')} error={fileError} required>
          {(p) => (
            <Input
              {...p}
              type="file"
              accept={EXPENSE_ACCEPT}
              multiple
              className="py-2"
              onChange={(e) => {
                const list = [...(e.target.files ?? [])];
                const bad = list.some((f) => !isExpenseFile(f));
                const big = list.find((f) => f.size > MAX_BYTES);
                setFileError(bad ? t('expenses.onlyPdf') : big ? t('expenses.filesHint') : null);
                setFiles(bad || big ? [] : list);
              }}
            />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('expenses.category')} required>
            {(p) => (
              <Select {...p} value={category} onChange={(e) => setCategory(e.target.value as ExpenseCategory)}>
                {EXPENSE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {t(`expenses.category_.${c}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {category === 'OTHER' ? (
            <Field label={t('expenses.categoryDetail')} hint={t('expenses.categoryDetailHint')} required>
              {(p) => <Input {...p} value={categoryDetail} maxLength={120} required onChange={(e) => setCategoryDetail(e.target.value)} />}
            </Field>
          ) : null}
          <Field label={t('expenses.vehicle')} hint={t('expenses.vehicleHint')}>
            {(p) => (
              <Select {...p} value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}>
                <option value="">{t('expenses.general')}</option>
                {vehicles.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.identifier} · {v.brand} {v.model}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {groups.length && !vehicleId ? (
            <Field label={t('groups.group')} hint={t('groups.expenseGroupHint')}>
              {(p) => (
                <Select {...p} value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                  <option value="">{t('groups.noGroup')}</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </Select>
              )}
            </Field>
          ) : null}
        </div>
        {errors.length ? (
          <Callout tone="danger" role="alert">
            <ul className="list-disc pl-5">
              {errors.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </Callout>
        ) : null}
      </form>
    </Dialog>
  );
}
