import { checklistRulesOf, CHECKLIST_REQUIRE_MODES, ISO_WEEKDAYS, MAX_HOLIDAYS, type ChecklistRules } from '@contract/daily-requirement';
import { CalendarX2, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Field } from '@/components/ui/field';
import { Checkbox, Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { api, type Tenant } from '@/lib/api';
import { formatDate } from '@/lib/format';

/** Nombre del día ISO (1 = lunes) en el idioma de la interfaz. 2024-01-01 fue lunes. */
const weekdayName = (lng: string, iso: number) =>
  new Intl.DateTimeFormat(lng, { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, iso)));

/**
 * Cuándo se pide el checklist diario: solo los días de operación de la empresa (sin feriados) o
 * solo cuando el vehículo se mueve. Si un vehículo se mueve sin checklist se avisa siempre.
 */
export function ChecklistDaySettings({ tenant, onSaved }: { tenant: Tenant; onSaved: (t: Tenant) => void }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [rules, setRules] = useState<ChecklistRules>(() => checklistRulesOf(tenant.settings));
  const [newHoliday, setNewHoliday] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => setRules(checklistRulesOf(tenant.settings)), [tenant]);

  const toggleDay = (d: number, on: boolean) =>
    setRules((r) => ({ ...r, operatingDays: (on ? [...r.operatingDays, d] : r.operatingDays.filter((x) => x !== d)).sort() }));
  const addHoliday = () => {
    if (!newHoliday || rules.holidays.includes(newHoliday) || rules.holidays.length >= MAX_HOLIDAYS) return;
    setRules((r) => ({ ...r, holidays: [...r.holidays, newHoliday].sort() }));
    setNewHoliday('');
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      onSaved(await api.updateTenantSettings({ checklistRules: rules }));
      toast(t('common.saved'));
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="grid max-w-4xl gap-6">
      <p className="text-ink-muted">{t('checklistRules.intro')}</p>
      <Callout tone="info">{t('checklistRules.always')}</Callout>

      <fieldset className="grid gap-2">
        <legend className="mb-2 font-display text-lg font-semibold uppercase tracking-wider">{t('checklistRules.modeTitle')}</legend>
        {CHECKLIST_REQUIRE_MODES.map((m) => (
          <label key={m} className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-md border-2 px-3 py-2 ${rules.requireWhen === m ? 'border-ink bg-sunken' : 'border-line'}`}>
            <input type="radio" name="requireWhen" className="mt-1 size-5 accent-[var(--color-ink)]" checked={rules.requireWhen === m} onChange={() => setRules((r) => ({ ...r, requireWhen: m }))} />
            <span>
              <span className="block font-semibold">{t(`checklistRules.mode.${m}`)}</span>
              <span className="block text-sm text-ink-muted">{t(`checklistRules.modeHelp.${m}`)}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <fieldset className="grid gap-2" disabled={rules.requireWhen === 'ACTIVITY_ONLY'}>
        <legend className="mb-1 font-display text-lg font-semibold uppercase tracking-wider">{t('checklistRules.daysTitle')}</legend>
        <p className="text-sm text-ink-muted">{t('checklistRules.daysHelp')}</p>
        <div className="flex flex-wrap gap-2">
          {ISO_WEEKDAYS.map((d) => (
            <label key={d} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-line px-3 py-2 capitalize">
              <Checkbox checked={rules.operatingDays.includes(d)} onChange={(e) => toggleDay(d, e.target.checked)} />
              {weekdayName(lng, d)}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="grid gap-3" disabled={rules.requireWhen === 'ACTIVITY_ONLY'}>
        <legend className="mb-1 font-display text-lg font-semibold uppercase tracking-wider">{t('checklistRules.holidaysTitle')}</legend>
        <p className="text-sm text-ink-muted">{t('checklistRules.holidaysHelp')}</p>
        <div className="flex flex-wrap items-end gap-2">
          <Field label={t('checklistRules.holidayDate')}>
            {(p) => (
              <Input
                {...p}
                type="date"
                value={newHoliday}
                onChange={(e) => setNewHoliday(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addHoliday();
                  }
                }}
              />
            )}
          </Field>
          <Button type="button" variant="outline" onClick={addHoliday} disabled={!newHoliday || rules.holidays.length >= MAX_HOLIDAYS}>
            <CalendarX2 aria-hidden="true" />
            {t('checklistRules.addHoliday')}
          </Button>
        </div>
        {rules.holidays.length ? (
          <ul className="flex flex-wrap gap-2">
            {rules.holidays.map((h) => (
              <li key={h} className="flex items-center gap-1 rounded-full border border-line bg-sunken py-1 pl-3 pr-1 text-sm tabular-nums">
                {formatDate(h, lng)}
                <button
                  type="button"
                  className="grid size-8 place-items-center rounded-full hover:bg-surface"
                  aria-label={t('checklistRules.removeHoliday', { date: formatDate(h, lng) })}
                  onClick={() => setRules((r) => ({ ...r, holidays: r.holidays.filter((x) => x !== h) }))}
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink-muted">{t('checklistRules.noHolidays')}</p>
        )}
      </fieldset>

      <div>
        <Button type="submit" disabled={busy}>{busy ? t('common.saving') : t('common.save')}</Button>
      </div>
    </form>
  );
}
