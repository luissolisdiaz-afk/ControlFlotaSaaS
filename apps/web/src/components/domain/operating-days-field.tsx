import { checklistRulesOf, ISO_WEEKDAYS } from '@contract/daily-requirement';
import { CalendarDays, FileSpreadsheet } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { DateCalendar } from '@/components/domain/date-calendar';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/input';
import { api, type VehicleScheduleMode } from '@/lib/api';

/** Nombre del día ISO (1 = lunes) en el idioma de la interfaz. 2024-01-01 fue lunes. */
export const weekdayName = (lng: string, iso: number, width: 'long' | 'short' = 'long') =>
  new Intl.DateTimeFormat(lng, { weekday: width, timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, iso)));

export interface ScheduleValue {
  mode: VehicleScheduleMode;
  /** Modo semanal: días ISO (1 = lunes). */
  days: number[];
  /** Modo calendario: fechas marcadas (null = aún no cargadas desde la API). */
  calendar: string[] | null;
}

export const scheduleOf = (v?: { scheduleMode?: VehicleScheduleMode; operatingDays?: number[] } | null): ScheduleValue => ({
  mode: v?.scheduleMode ?? (v?.operatingDays?.length ? 'WEEKLY' : 'COMPANY'),
  days: [...(v?.operatingDays ?? [])],
  calendar: null,
});

const MODES: VehicleScheduleMode[] = ['COMPANY', 'WEEKLY', 'CALENDAR', 'IMPORT'];

const localToday = () => new Intl.DateTimeFormat('en-CA').format(new Date());

/**
 * Días de operación de un móvil. Un solo modo a la vez: los de la empresa, días fijos por semana,
 * calendario personalizado (fechas a mano) o planilla Excel (fecha + patente).
 */
export function OperatingDaysField({ vehicleId, value, onChange, onOpenImport }: { vehicleId: string | null; value: ScheduleValue; onChange: (v: ScheduleValue) => void; onOpenImport?: () => void }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const session = useSession();
  const company = checklistRulesOf(session.tenant?.settings);
  const companyText =
    company.requireWhen === 'ACTIVITY_ONLY'
      ? t('fleet.operatingDays.companyActivity')
      : new Intl.ListFormat(lng, { type: 'conjunction', style: 'short' }).format(company.operatingDays.map((d) => weekdayName(lng, d, 'short')));
  const [loaded, setLoaded] = useState<{ today: string; calendar: string[]; import: string[] } | null>(null);

  // Fechas guardadas del calendario y de la planilla (solo al editar un móvil existente).
  useEffect(() => {
    let alive = true;
    if (!vehicleId) {
      setLoaded({ today: localToday(), calendar: [], import: [] });
      return;
    }
    setLoaded(null);
    api
      .getVehicleOperatingDates(vehicleId)
      .then((r) => alive && setLoaded({ today: r.today, calendar: r.calendar, import: r.import }))
      .catch(() => alive && setLoaded({ today: localToday(), calendar: [], import: [] }));
    return () => {
      alive = false;
    };
  }, [vehicleId]);

  const today = loaded?.today ?? localToday();
  const calendar = value.calendar ?? loaded?.calendar ?? [];
  const futureCalendar = calendar.filter((d) => d >= today);
  const futureImport = (loaded?.import ?? []).filter((d) => d >= today);

  const pick = (mode: VehicleScheduleMode) =>
    onChange({ ...value, mode, days: mode === 'WEEKLY' && !value.days.length ? [...company.operatingDays] : value.days, calendar: mode === 'CALENDAR' ? calendar : value.calendar });

  const help: Record<VehicleScheduleMode, string> = {
    COMPANY: companyText,
    WEEKLY: t('fleet.operatingDays.weeklyHelp'),
    CALENDAR: t('fleet.operatingDays.calendarHelp'),
    IMPORT: t('fleet.operatingDays.importHelp'),
  };

  return (
    <fieldset className="grid gap-3 sm:col-span-2 lg:col-span-3">
      <legend className="font-display text-lg font-semibold uppercase tracking-wider">{t('fleet.operatingDays.title')}</legend>
      <p className="text-sm text-ink-muted">{t('fleet.operatingDays.help')}</p>
      <div role="radiogroup" aria-label={t('fleet.operatingDays.title')} className="grid gap-2 sm:grid-cols-2">
        {MODES.map((m) => (
          <label key={m} className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-md border-2 px-3 py-2 ${value.mode === m ? 'border-ink bg-sunken' : 'border-line'}`}>
            <input type="radio" name="operatingDaysMode" className="mt-0.5 size-5 shrink-0 accent-[var(--color-ink)]" checked={value.mode === m} onChange={() => pick(m)} />
            <span>
              <span className="block font-semibold">{t(`fleet.operatingDays.mode.${m}`)}</span>
              <span className="block text-sm text-ink-muted">{help[m]}</span>
            </span>
          </label>
        ))}
      </div>

      {value.mode === 'WEEKLY' ? (
        <>
          <div className="flex flex-wrap gap-2">
            {ISO_WEEKDAYS.map((d) => (
              <label key={d} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-line px-3 py-2 capitalize">
                <Checkbox
                  checked={value.days.includes(d)}
                  onChange={(e) => onChange({ ...value, days: (e.target.checked ? [...value.days, d] : value.days.filter((x) => x !== d)).sort((a, b) => a - b) })}
                />
                {weekdayName(lng, d)}
              </label>
            ))}
          </div>
          {!value.days.length ? <p className="text-sm text-warn">{t('fleet.operatingDays.noneHint')}</p> : null}
        </>
      ) : null}

      {value.mode === 'CALENDAR' ? (
        loaded ? (
          <div className="grid gap-2">
            <DateCalendar today={today} selected={calendar} onChange={(dates) => onChange({ ...value, calendar: dates })} />
            <p className="flex items-center gap-2 text-sm" aria-live="polite">
              <CalendarDays aria-hidden="true" className="size-4" />
              {futureCalendar.length ? t('fleet.operatingDays.calendarCount', { count: futureCalendar.length }) : <span className="text-warn">{t('fleet.operatingDays.calendarEmpty')}</span>}
            </p>
          </div>
        ) : (
          <p className="text-sm text-ink-muted">{t('common.loading')}</p>
        )
      ) : null}

      {value.mode === 'IMPORT' ? (
        <div className="grid gap-2">
          {loaded && futureImport.length ? (
            <>
              <DateCalendar today={today} selected={loaded.import} readOnly />
              <p className="text-sm">{t('fleet.operatingDays.importCount', { count: futureImport.length, last: futureImport.at(-1) })}</p>
            </>
          ) : (
            <p className="text-sm text-warn">{vehicleId ? t('fleet.operatingDays.importEmpty') : t('fleet.operatingDays.importNew')}</p>
          )}
          {onOpenImport ? (
            <div>
              <Button size="sm" variant="outline" onClick={onOpenImport}>
                <FileSpreadsheet aria-hidden="true" />
                {t('fleet.importDays.open')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </fieldset>
  );
}
