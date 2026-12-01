import { checklistRulesOf, ISO_WEEKDAYS } from '@contract/daily-requirement';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { Checkbox } from '@/components/ui/input';

/** Nombre del día ISO (1 = lunes) en el idioma de la interfaz. 2024-01-01 fue lunes. */
export const weekdayName = (lng: string, iso: number, width: 'long' | 'short' = 'long') =>
  new Intl.DateTimeFormat(lng, { weekday: width, timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, iso)));

/**
 * Días de operación de un móvil: los de la empresa (null) o días propios. Esos días se le pide
 * el checklist; los feriados de la empresa valen igual.
 */
export function OperatingDaysField({ value, onChange }: { value: number[] | null; onChange: (days: number[] | null) => void }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const session = useSession();
  const company = checklistRulesOf(session.tenant?.settings);
  const companyText =
    company.requireWhen === 'ACTIVITY_ONLY'
      ? t('fleet.operatingDays.companyActivity')
      : new Intl.ListFormat(lng, { type: 'conjunction', style: 'short' }).format(company.operatingDays.map((d) => weekdayName(lng, d, 'short')));
  const custom = value !== null;

  return (
    <fieldset className="grid gap-2 sm:col-span-2 lg:col-span-3">
      <legend className="font-display text-lg font-semibold uppercase tracking-wider">{t('fleet.operatingDays.title')}</legend>
      <p className="text-sm text-ink-muted">{t('fleet.operatingDays.help')}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-md border-2 px-3 py-2 ${!custom ? 'border-ink bg-sunken' : 'border-line'}`}>
          <input type="radio" name="operatingDaysMode" className="size-5 accent-[var(--color-ink)]" checked={!custom} onChange={() => onChange(null)} />
          <span>
            <span className="block font-semibold">{t('fleet.operatingDays.company')}</span>
            <span className="block text-sm text-ink-muted">{companyText}</span>
          </span>
        </label>
        <label className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-md border-2 px-3 py-2 ${custom ? 'border-ink bg-sunken' : 'border-line'}`}>
          <input type="radio" name="operatingDaysMode" className="size-5 accent-[var(--color-ink)]" checked={custom} onChange={() => onChange(value ?? [...company.operatingDays])} />
          <span className="font-semibold">{t('fleet.operatingDays.own')}</span>
        </label>
      </div>
      {custom ? (
        <>
          <div className="flex flex-wrap gap-2">
            {ISO_WEEKDAYS.map((d) => (
              <label key={d} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-line px-3 py-2 capitalize">
                <Checkbox
                  checked={value.includes(d)}
                  onChange={(e) => onChange((e.target.checked ? [...value, d] : value.filter((x) => x !== d)).sort((a, b) => a - b))}
                />
                {weekdayName(lng, d)}
              </label>
            ))}
          </div>
          {!value.length ? <p className="text-sm text-warn">{t('fleet.operatingDays.noneHint')}</p> : null}
        </>
      ) : null}
    </fieldset>
  );
}
