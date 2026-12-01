import { addDays, MAX_FUTURE_DAYS } from '@contract/operating-dates';
import { ChevronLeft, ChevronRight, Copy, Eraser } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;

/**
 * Calendario de un mes para marcar fechas sueltas (semanas distintas con días distintos).
 * Las fechas pasadas se ven pero no se cambian. `readOnly` solo las muestra (fechas de la planilla).
 */
export function DateCalendar({ today, selected, onChange, readOnly }: { today: string; selected: string[]; onChange?: (dates: string[]) => void; readOnly?: boolean }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const [ty, tm] = today.split('-').map(Number) as [number, number];
  const [month, setMonth] = useState({ y: ty, m: tm - 1 });
  const set = new Set(selected);
  const limit = addDays(today, MAX_FUTURE_DAYS);

  const first = new Date(Date.UTC(month.y, month.m, 1));
  const lead = (first.getUTCDay() + 6) % 7; // lunes primero
  const daysIn = new Date(Date.UTC(month.y, month.m + 1, 0)).getUTCDate();
  const cells: (string | null)[] = [...Array<null>(lead).fill(null), ...Array.from({ length: daysIn }, (_, i) => ymd(month.y, month.m, i + 1))];
  const monthKey = ymd(month.y, month.m, 1).slice(0, 7);
  const minMonth = today.slice(0, 7);
  const maxMonth = limit.slice(0, 7);
  const move = (delta: number) => setMonth(({ y, m }) => ({ y: y + Math.floor((m + delta) / 12), m: (((m + delta) % 12) + 12) % 12 }));
  const editable = (d: string) => !readOnly && d >= today && d <= limit;
  const toggle = (d: string) => onChange?.(set.has(d) ? selected.filter((x) => x !== d) : [...selected, d].sort());
  const inMonth = (d: string) => d.startsWith(monthKey);

  /** Repite la última semana marcada del mes en las 4 semanas siguientes. */
  const repeatWeek = () => {
    // Toma la última semana del mes que tenga fechas marcadas y la repite 4 semanas más.
    const marked = selected.filter((d) => inMonth(d) && d >= today);
    if (!marked.length) return;
    const lastWeekStart = (() => {
      const last = marked.at(-1)!;
      const dow = (new Date(`${last}T12:00:00Z`).getUTCDay() + 6) % 7;
      return addDays(last, -dow);
    })();
    const week = marked.filter((d) => d >= lastWeekStart);
    const extra = [1, 2, 3, 4].flatMap((w) => week.map((d) => addDays(d, 7 * w))).filter((d) => d <= limit);
    onChange?.([...new Set([...selected, ...extra])].sort());
  };

  const rawTitle = new Intl.DateTimeFormat(lng, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(first);
  const title = rawTitle.charAt(0).toUpperCase() + rawTitle.slice(1);
  const weekdays = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(lng, { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, i + 1))));
  const longDate = (d: string) => new Intl.DateTimeFormat(lng, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`));

  return (
    <div className="w-full max-w-md rounded-md border border-line p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <Button size="icon" variant="ghost" aria-label={t('fleet.calendar.prev')} disabled={monthKey <= minMonth && !readOnly} onClick={() => move(-1)}>
          <ChevronLeft aria-hidden="true" />
        </Button>
        <p className="font-semibold" aria-live="polite">{title}</p>
        <Button size="icon" variant="ghost" aria-label={t('fleet.calendar.next')} disabled={monthKey >= maxMonth} onClick={() => move(1)}>
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center text-xs font-semibold uppercase text-ink-muted" aria-hidden="true">
        {weekdays.map((w) => (
          <span key={w}>{w.replace('.', '')}</span>
        ))}
      </div>
      <div className="mt-1 grid grid-cols-7 gap-1" role="group" aria-label={title}>
        {cells.map((d, i) =>
          d ? (
            <button
              key={d}
              type="button"
              aria-pressed={set.has(d)}
              aria-label={longDate(d)}
              disabled={!editable(d)}
              onClick={() => toggle(d)}
              className={cn(
                'tabular flex min-h-10 items-center justify-center rounded-md border text-sm',
                set.has(d) ? 'border-ink bg-ink font-bold text-surface' : 'border-line',
                d === today && 'ring-2 ring-signal ring-offset-1',
                d < today && 'opacity-50',
                editable(d) ? 'cursor-pointer hover:border-ink' : 'cursor-default',
              )}
            >
              {Number(d.slice(8))}
            </button>
          ) : (
            <span key={`x${i}`} />
          ),
        )}
      </div>
      {!readOnly ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" onClick={repeatWeek} disabled={!selected.some((d) => inMonth(d) && d >= today)}>
            <Copy aria-hidden="true" />
            {t('fleet.calendar.repeatWeek')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onChange?.(selected.filter((d) => !(inMonth(d) && d >= today)))} disabled={!selected.some((d) => inMonth(d) && d >= today)}>
            <Eraser aria-hidden="true" />
            {t('fleet.calendar.clearMonth')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
