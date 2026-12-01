import { rowsFromTable, sampleImportRows, type ImportRow } from '@contract/operating-dates';
import { Download, Upload } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { saveBlob } from '@/components/expenses/expense-ui';
import { Plate } from '@/components/domain/plate';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Checkbox, Input } from '@/components/ui/input';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { api, type OperatingDatesImportResult, type Vehicle } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { buildXlsx, readSpreadsheet, SPREADSHEET_ACCEPT, SpreadsheetError } from '@/lib/spreadsheet';

const localToday = () => new Intl.DateTimeFormat('en-CA').format(new Date());

/**
 * Carga de días de operación por planilla: dos columnas, fecha y patente. El sistema lee cada
 * fila, muestra una vista previa con las filas que no sirven (patente desconocida, fecha
 * inválida o pasada) y, al confirmar, deja esos móviles en modo "por planilla" con esas fechas.
 */
export function OperatingDatesImportDialog({ open, onOpenChange, vehicles, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; vehicles: Vehicle[]; onDone: (result: OperatingDatesImportResult) => void }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [date1904, setDate1904] = useState(false);
  const [preview, setPreview] = useState<OperatingDatesImportResult | null>(null);
  const [replace, setReplace] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setRows(null);
    setPreview(null);
    setError(null);
  };

  const downloadSample = () => {
    const active = vehicles.filter((v) => !v.archivedAt).map((v) => v.identifier);
    const sample = sampleImportRows(active, localToday());
    const blob = buildXlsx([
      { name: t('fleet.importDays.sampleSheet'), header: true, widths: [14, 14], rows: [[t('fleet.importDays.colDate'), t('fleet.importDays.colPlate')], ...sample.map((r) => [{ date: r.date }, r.plate])] },
      { name: t('fleet.importDays.instructionsSheet'), widths: [100], rows: (['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7'] as const).map((k) => [t(`fleet.importDays.instructions.${k}`)]) },
    ]);
    saveBlob(blob, t('fleet.importDays.sampleFile'));
  };

  const pickFile = async (file: File | undefined) => {
    reset();
    if (!file) return;
    setBusy(true);
    try {
      const table = await readSpreadsheet(file);
      const parsed = rowsFromTable(table.rows);
      if (!parsed.length) throw new SpreadsheetError('empty');
      setRows(parsed);
      setDate1904(table.date1904);
      setPreview(await api.importOperatingDates({ rows: parsed, dryRun: true, date1904: table.date1904 }));
    } catch (err) {
      setError(err instanceof SpreadsheetError ? t(`fleet.importDays.fileError.${err.code}`) : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!rows) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.importOperatingDates({ rows, dryRun: false, replace, date1904 });
      toast(t('fleet.importDays.done', { count: r.counts.OK, vehicles: t('fleet.importDays.vehiclesCount', { count: r.vehicles.length }) }));
      reset();
      onOpenChange(false);
      onDone(r);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const okDates = preview?.counts.OK ?? 0;
  const changing = preview?.vehicles.filter((v) => v.previousMode !== 'IMPORT') ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
      title={t('fleet.importDays.title')}
      description={t('fleet.importDays.description')}
      size="xl"
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
          <Button onClick={() => void confirm()} disabled={busy || !okDates}>
            <Upload aria-hidden="true" />
            {okDates ? t('fleet.importDays.confirm', { count: okDates }) : t('fleet.importDays.confirmNone')}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <ol className="grid list-decimal gap-1 pl-5 text-sm">
          {(['s1', 's2', 's3'] as const).map((k) => (
            <li key={k}>{t(`fleet.importDays.steps.${k}`)}</li>
          ))}
        </ol>
        <div className="flex flex-wrap items-end gap-3">
          <Button variant="outline" onClick={downloadSample}>
            <Download aria-hidden="true" />
            {t('fleet.importDays.sample')}
          </Button>
          <div className="min-w-64 flex-1">
            <Field label={t('fleet.importDays.file')} hint={t('fleet.importDays.fileHint')}>
              {(p) => <Input {...p} type="file" accept={SPREADSHEET_ACCEPT} className="py-2" disabled={busy} onChange={(e) => void pickFile(e.target.files?.[0])} />}
            </Field>
          </div>
        </div>

        {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
        {busy && !preview ? <p className="text-sm text-ink-muted" role="status">{t('fleet.importDays.reading')}</p> : null}

        {preview ? (
          <>
            <Callout tone={okDates ? (preview.problems.length ? 'warn' : 'ok') : 'danger'} role="status" title={t('fleet.importDays.summary', { count: okDates, vehicles: t('fleet.importDays.vehiclesCount', { count: preview.vehicles.length }) })}>
              {preview.from && preview.to ? <p>{t('fleet.importDays.range', { from: formatDate(preview.from, lng), to: formatDate(preview.to, lng) })}</p> : null}
              {preview.problems.length ? <p>{t('fleet.importDays.problemsCount', { count: preview.problems.length })}</p> : null}
            </Callout>

            {preview.vehicles.length ? (
              <Table label={t('fleet.importDays.byVehicle')} className="rounded-lg border border-line">
                <thead>
                  <tr>
                    <Th>{t('fleet.importDays.colPlate')}</Th>
                    <Th>{t('fleet.importDays.dates')}</Th>
                    <Th>{t('fleet.importDays.modeChange')}</Th>
                  </tr>
                </thead>
                <tbody>
                  {preview.vehicles.map((v) => (
                    <Tr key={v.vehicleId}>
                      <Td><Plate>{v.identifier}</Plate></Td>
                      <Td className="text-sm">
                        <span className="font-semibold">{t('fleet.importDays.datesCount', { count: v.dates.length })}</span>
                        <span className="block text-ink-muted">{v.dates.slice(0, 6).map((d) => formatDate(d, lng)).join(', ')}{v.dates.length > 6 ? '…' : ''}</span>
                      </Td>
                      <Td className="text-sm">
                        {v.previousMode === 'IMPORT' ? t('fleet.importDays.stays') : <span className="font-semibold text-warn">{t('fleet.importDays.changes', { from: t(`fleet.operatingDays.mode.${v.previousMode}`) })}</span>}
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            ) : null}

            {preview.problems.length ? (
              <Table label={t('fleet.importDays.problems')} caption={t('fleet.importDays.problems')} className="rounded-lg border border-line">
                <thead>
                  <tr>
                    <Th>{t('fleet.importDays.row')}</Th>
                    <Th>{t('fleet.importDays.colDate')}</Th>
                    <Th>{t('fleet.importDays.colPlate')}</Th>
                    <Th>{t('fleet.importDays.reason')}</Th>
                  </tr>
                </thead>
                <tbody>
                  {preview.problems.slice(0, 200).map((r) => (
                    <Tr key={r.row}>
                      <Td className="tabular">{r.row}</Td>
                      <Td className="tabular">{r.status === 'INVALID_DATE' ? (r.rawDate ?? '—') : r.date ? formatDate(r.date, lng) : '—'}</Td>
                      <Td className="font-mono">{r.plate ?? '—'}</Td>
                      <Td className={r.status === 'DUPLICATE' ? 'text-ink-muted' : 'text-danger'}>{t(`fleet.importDays.status.${r.status}`)}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            ) : null}

            {okDates ? (
              <div className="grid gap-2">
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox checked={replace} onChange={(e) => setReplace(e.target.checked)} />
                  <span>{t('fleet.importDays.replace', { from: preview.from ? formatDate(preview.from, lng) : '', to: preview.to ? formatDate(preview.to, lng) : '' })}</span>
                </label>
                {changing.length ? <p className="text-sm text-ink-muted">{t('fleet.importDays.oneMode')}</p> : null}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
