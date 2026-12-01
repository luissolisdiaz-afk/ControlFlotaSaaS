import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useErrorMessage } from '@/hooks/use-error-message';
import { api, ApiError, type ExpenseCategory, type ExpenseReviewStatus, type ExpenseTotals } from '@/lib/api';
import { formatMoney, formatMonth } from '@/lib/format';

/** Mensaje de error con los códigos propios de gastos primero. */
export function useExpenseError() {
  const { t, i18n } = useTranslation();
  const generic = useErrorMessage();
  return (e: unknown) => {
    if (e instanceof ApiError && i18n.exists(`expenses.errors.${e.code}`)) return t(`expenses.errors.${e.code}` as 'expenses.errors.pdf_required');
    return generic(e);
  };
}

export function useMoney(currency: string) {
  const { i18n } = useTranslation();
  return (v: number | null | undefined) => (v == null ? '—' : formatMoney(v, currency, i18n.language));
}

const STATUS_TONE = { PENDING_REVIEW: 'warn', SUBMITTED: 'info', CONFIRMED: 'ok', REJECTED: 'danger' } as const;

export function ReviewBadge({ status }: { status: ExpenseReviewStatus }) {
  const { t } = useTranslation();
  return <Badge tone={STATUS_TONE[status]}>{t(`expenses.statusLabel.${status}`)}</Badge>;
}

/** Categoría para mostrar: "Otro: <qué es>" cuando se escribió el detalle. */
export function useCategoryLabel() {
  const { t } = useTranslation();
  return (e: { category: ExpenseCategory; categoryDetail?: string | null }) =>
    e.category === 'OTHER' && e.categoryDetail ? `${t('expenses.category_.OTHER')}: ${e.categoryDetail}` : t(`expenses.category_.${e.category}`);
}

/** Abre el PDF o la foto en otra pestaña (en modo demo los data: URL se pasan a blob). */
export async function openStoredFile(key: string) {
  const url = await api.fileUrl(key);
  if (!url) return;
  const href = url.startsWith('data:') ? URL.createObjectURL(await (await fetch(url)).blob()) : url;
  window.open(href, '_blank', 'noopener');
}

/** Tipos de archivo que acepta la rendición (PDF se lee solo; la foto se completa a mano). */
export const EXPENSE_ACCEPT = 'application/pdf,.pdf,image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp';
export const isExpenseFile = (f: File) => /\.(pdf|jpe?g|png|webp)$/i.test(f.name) || ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(f.type);

/** Descarga un Blob con nombre. */
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Gasto por mes: barra apilada neto (tinta) + IVA (ámbar) + otros impuestos/exento (gris).
 * Tooltip por barra, mes elegido resaltado y tabla equivalente en <details>.
 */
export function ExpenseBars({
  data,
  currency,
  selected,
  onSelect,
}: {
  data: (ExpenseTotals & { month: string })[];
  currency: string;
  selected: string;
  onSelect?: (month: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const money = useMoney(currency);
  const max = Math.max(1, ...data.map((d) => d.total));
  const title = t('expenses.chartTitle');
  return (
    <figure>
      <figcaption className="sr-only">{title}</figcaption>
      <ul className="mb-3 flex flex-wrap gap-4 text-sm" aria-label={t('expenses.legend')}>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className="size-3 rounded-sm bg-ink" />
          {t('expenses.net')}
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className="size-3 rounded-sm border border-warn bg-signal" />
          {t('expenses.tax')}
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className="size-3 rounded-sm bg-line-strong" />
          {t('expenses.exempt')} / {t('expenses.otherTaxes').toLowerCase()}
        </li>
      </ul>
      <div className="relative" aria-hidden="true">
        <div className="absolute inset-x-0 top-0 bottom-6 flex flex-col justify-between">
          {[0, 1, 2].map((i) => (
            <div key={i} className="border-t border-line" />
          ))}
        </div>
        <div className="relative flex h-56 items-end gap-1.5 pb-6 sm:gap-3">
          {data.map((d) => {
            const other = Math.max(0, d.exempt + d.otherTaxes);
            const isSel = d.month === selected;
            return (
              <button
                type="button"
                tabIndex={-1}
                key={d.month}
                onClick={() => onSelect?.(d.month)}
                className="group relative flex h-full min-w-0 flex-1 cursor-pointer flex-col justify-end"
              >
                <div
                  className={`mx-auto flex w-full max-w-12 flex-col justify-end gap-[2px] ${isSel ? 'outline-2 outline-offset-2 outline-signal' : ''}`}
                  style={{ height: `${(Math.max(0, d.total) / max) * 100}%` }}
                >
                  {other ? <div className="rounded-t-[4px] bg-line-strong" style={{ flexGrow: other }} /> : null}
                  {d.tax ? <div className={`${other ? '' : 'rounded-t-[4px]'} border border-warn bg-signal`} style={{ flexGrow: d.tax }} /> : null}
                  {d.net ? <div className="bg-ink" style={{ flexGrow: d.net }} /> : null}
                </div>
                <span className="pointer-events-none absolute -top-16 left-1/2 z-10 hidden -translate-x-1/2 whitespace-nowrap rounded bg-asphalt px-2 py-1 text-left text-xs text-on-asphalt group-hover:block">
                  {formatMonth(d.month, lng)} · {money(d.total)}
                  <br />
                  {t('expenses.net')}: {money(d.net)} · {t('expenses.tax')}: {money(d.tax)}
                </span>
                <span className={`absolute -bottom-5 left-1/2 -translate-x-1/2 whitespace-nowrap text-[11px] ${isSel ? 'font-bold text-ink' : 'text-ink-muted'}`}>
                  {formatMonth(d.month, lng).replace(/\s?\d{4}$/, '')}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <details className="mt-3">
        <summary className="cursor-pointer text-sm font-semibold text-link">{t('common.viewAsTable')}</summary>
        <Table label={title} className="mt-2">
          <thead>
            <tr>
              <Th>{t('expenses.month')}</Th>
              <Th className="text-right">{t('expenses.net')}</Th>
              <Th className="text-right">{t('expenses.tax')}</Th>
              <Th className="text-right">{t('expenses.total')}</Th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <Tr key={d.month}>
                <Td>{formatMonth(d.month, lng)}</Td>
                <Td className="text-right tabular">{money(d.net)}</Td>
                <Td className="text-right tabular">{money(d.tax)}</Td>
                <Td className="text-right tabular">{money(d.total)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </details>
    </figure>
  );
}

/** Lista con barra horizontal proporcional (por tipo, vehículo o persona). */
export function BreakdownList({
  items,
  currency,
  onSelect,
}: {
  items: { key: string; label: React.ReactNode; total: number; count: number; detail?: React.ReactNode }[];
  currency: string;
  /** Si viene, cada fila es un botón (por ejemplo, para bajar al detalle de un móvil). */
  onSelect?: (key: string) => void;
}) {
  const { t } = useTranslation();
  const money = useMoney(currency);
  const max = Math.max(1, ...items.map((i) => i.total));
  const row = (i: (typeof items)[number]) => (
    <>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="min-w-0 truncate font-semibold">{i.label}</span>
        <span className="shrink-0 tabular">
          {money(i.total)} <span className="text-ink-muted">· {t('expenses.invoices', { count: i.count })}</span>
        </span>
      </div>
      {i.detail ? <div className="mt-0.5 text-right text-xs">{i.detail}</div> : null}
      <div className="mt-1 h-2 rounded-full bg-sunken" aria-hidden="true">
        <div className="h-2 rounded-full bg-ink" style={{ width: `${(Math.max(0, i.total) / max) * 100}%` }} />
      </div>
    </>
  );
  return (
    <ul className="space-y-3">
      {items.map((i) => (
        <li key={i.key}>
          {onSelect ? (
            <button type="button" className="-mx-2 block w-[calc(100%+1rem)] rounded px-2 py-1 text-left hover:bg-sunken focus-visible:bg-sunken" onClick={() => onSelect(i.key)}>
              {row(i)}
            </button>
          ) : (
            row(i)
          )}
        </li>
      ))}
    </ul>
  );
}
