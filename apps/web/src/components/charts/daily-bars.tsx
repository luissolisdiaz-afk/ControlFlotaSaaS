import { useTranslation } from 'react-i18next';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { formatDate } from '@/lib/format';

/**
 * Barras diarias de una sola serie (sin leyenda: el título la nombra). Barras finas con
 * extremo redondeado de 4px anclado a la base, separación de 2px, grilla recesiva, tooltip
 * por barra (hover y foco de teclado) y la tabla equivalente debajo (<details>).
 */
export function DailyBars({ data, title, summary }: { data: { date: string; count: number }[]; title: string; summary: string }) {
  const { t, i18n } = useTranslation();
  const max = Math.max(1, ...data.map((d) => d.count));
  const ticks = [0, Math.ceil(max / 2), max];
  return (
    <figure>
      <figcaption className="sr-only">
        {title}. {summary}
      </figcaption>
      <div className="flex gap-2" aria-hidden="true">
        <div className="flex h-48 flex-col justify-between pb-6 text-right text-xs text-ink-muted tabular">
          {[...ticks].reverse().map((v) => (
            <span key={v}>{v}</span>
          ))}
        </div>
        <div className="relative flex-1">
          <div className="absolute inset-x-0 top-0 bottom-6 flex flex-col justify-between">
            {ticks.map((v) => (
              <div key={v} className="border-t border-line" />
            ))}
          </div>
          <div className="relative flex h-48 items-end gap-[2px] pb-6">
            {data.map((d) => {
              const label = `${formatDate(d.date, i18n.language)}: ${d.count}`;
              return (
                <div key={d.date} className="group relative flex h-full flex-1 flex-col justify-end">
                  <div
                    className="mx-auto w-full max-w-7 rounded-t-[4px] bg-ink transition-colors group-hover:bg-asphalt-3"
                    style={{ height: `${(d.count / max) * 100}%`, minHeight: d.count ? 2 : 0 }}
                  />
                  <span className="pointer-events-none absolute -top-8 left-1/2 z-10 hidden -translate-x-1/2 whitespace-nowrap rounded bg-asphalt px-2 py-1 text-xs text-on-asphalt group-hover:block">
                    {label}
                  </span>
                  <span className="absolute -bottom-5 left-1/2 -translate-x-1/2 text-[0.65rem] text-ink-muted tabular">{d.date.slice(8, 10)}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <details className="mt-3">
        <summary className="cursor-pointer text-sm font-semibold text-link">{t('common.viewAsTable')}</summary>
        <Table label={title} className="mt-2">
          <thead>
            <tr>
              <Th>{t('audit.date')}</Th>
              <Th className="text-right">#</Th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <Tr key={d.date}>
                <Td>{formatDate(d.date, i18n.language)}</Td>
                <Td className="text-right tabular">{d.count}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </details>
    </figure>
  );
}
