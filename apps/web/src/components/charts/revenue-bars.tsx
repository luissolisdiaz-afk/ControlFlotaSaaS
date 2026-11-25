import { useTranslation } from 'react-i18next';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { formatMoney, formatMonth } from '@/lib/format';

/**
 * Ingresos por mes: barra apilada cobrado (tinta) + pendiente (ámbar, con borde) anclada a la
 * base. Leyenda siempre visible (dos series), tooltip por barra con hover y foco, y tabla
 * equivalente en <details> para lectores de pantalla y para copiar los números.
 */
export function RevenueBars({ data, currency, title }: { data: { month: string; amount: number; pending: number }[]; currency: string; title: string }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const max = Math.max(1, ...data.map((d) => d.amount + d.pending));
  const money = (v: number) => formatMoney(v, currency, lng);
  return (
    <figure>
      <figcaption className="sr-only">{title}</figcaption>
      <ul className="mb-3 flex flex-wrap gap-4 text-sm" aria-label={t('billing.legend')}>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className="size-3 rounded-sm bg-ink" />
          {t('billing.collected')}
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className="size-3 rounded-sm border border-warn bg-signal" />
          {t('billing.pending')}
        </li>
      </ul>
      <div className="relative" aria-hidden="true">
        <div className="absolute inset-x-0 top-0 bottom-6 flex flex-col justify-between">
          {[0, 1, 2].map((i) => (
            <div key={i} className="border-t border-line" />
          ))}
        </div>
        <div className="relative flex h-56 items-end gap-3 pb-6 sm:gap-6">
          {data.map((d) => (
            <div key={d.month} tabIndex={-1} className="group relative flex h-full flex-1 flex-col justify-end">
              <div className="mx-auto flex w-full max-w-14 flex-col justify-end gap-[2px]" style={{ height: `${((d.amount + d.pending) / max) * 100}%` }}>
                {d.pending ? <div className="rounded-t-[4px] border border-warn bg-signal" style={{ flexGrow: d.pending }} /> : null}
                {d.amount ? <div className={d.pending ? 'bg-ink' : 'rounded-t-[4px] bg-ink'} style={{ flexGrow: d.amount }} /> : null}
              </div>
              <span className="pointer-events-none absolute -top-14 left-1/2 z-10 hidden -translate-x-1/2 whitespace-nowrap rounded bg-asphalt px-2 py-1 text-xs text-on-asphalt group-hover:block">
                {formatMonth(d.month, lng)}
                <br />
                {t('billing.collected')}: {money(d.amount)} · {t('billing.pending')}: {money(d.pending)}
              </span>
              <span className="absolute -bottom-5 left-1/2 -translate-x-1/2 whitespace-nowrap text-xs text-ink-muted">{formatMonth(d.month, lng)}</span>
            </div>
          ))}
        </div>
      </div>
      <details className="mt-3">
        <summary className="cursor-pointer text-sm font-semibold text-link">{t('common.viewAsTable')}</summary>
        <Table label={title} className="mt-2">
          <thead>
            <tr>
              <Th>{t('billing.month')}</Th>
              <Th className="text-right">{t('billing.collected')}</Th>
              <Th className="text-right">{t('billing.pending')}</Th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <Tr key={d.month}>
                <Td>{formatMonth(d.month, lng)}</Td>
                <Td className="text-right tabular">{money(d.amount)}</Td>
                <Td className="text-right tabular">{money(d.pending)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </details>
    </figure>
  );
}
