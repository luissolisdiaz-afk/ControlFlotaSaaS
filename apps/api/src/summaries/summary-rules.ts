/**
 * Resumen periódico por correo: cada empresa elige si lo recibe a diario, cada semana o cada
 * mes (tenant.settings.notifications.summaryFrequency) y a qué hora local. Funciones puras.
 *
 * - Diario: a partir de la hora elegida se envía el resumen de AYER.
 * - Semanal: desde el lunes a esa hora, el de la semana pasada (lunes a domingo).
 * - Mensual: desde el día 1 a esa hora, el del mes pasado.
 * Si el servidor estuvo apagado a esa hora, se envía en cuanto vuelve (una sola vez por período:
 * la tabla summary_deliveries lo garantiza).
 */
import { addDays, periodContaining, type KpiPeriod, type KpiPeriodRange } from '../kpis/kpi-rules';

export const SUMMARY_FREQUENCIES = ['OFF', 'DAILY', 'WEEKLY', 'MONTHLY'] as const;
export type SummaryFrequency = (typeof SUMMARY_FREQUENCIES)[number];

export const DEFAULT_SUMMARY_HOUR = 8;

export interface SummaryPrefs {
  frequency: SummaryFrequency;
  /** Hora local (0-23) desde la que se envía. */
  hour: number;
  /** Además de los Admin, cada supervisor recibe el resumen de su propio alcance. */
  toSupervisors: boolean;
}

/** Preferencias guardadas. Empresas antiguas con "resumen diario" activado quedan en DAILY. */
export function summaryPrefsOf(settings: unknown): SummaryPrefs {
  const n = ((settings as { notifications?: Record<string, unknown> } | null)?.notifications ?? {}) as Record<string, unknown>;
  const freq = SUMMARY_FREQUENCIES.includes(n.summaryFrequency as SummaryFrequency) ? (n.summaryFrequency as SummaryFrequency) : n.dailyDigest === true ? 'DAILY' : 'OFF';
  const hour = typeof n.summaryHour === 'number' && Number.isInteger(n.summaryHour) && n.summaryHour >= 0 && n.summaryHour <= 23 ? n.summaryHour : DEFAULT_SUMMARY_HOUR;
  return { frequency: freq, hour, toSupervisors: n.summaryToSupervisors === true };
}

/** Período que resume un envío y su clave única (D:2026-11-29, W:2026-W48, M:2026-11). */
export interface SummaryPeriod extends KpiPeriodRange {
  frequency: Exclude<SummaryFrequency, 'OFF'>;
  deliveryKey: string;
}

/** Período cerrado anterior al día `today` según la frecuencia. */
export function previousPeriod(frequency: Exclude<SummaryFrequency, 'OFF'>, today: string): SummaryPeriod {
  if (frequency === 'DAILY') {
    const day = addDays(today, -1);
    return { frequency, kind: 'WEEKLY' as KpiPeriod, key: day, from: day, to: day, deliveryKey: `D:${day}` };
  }
  const kind: KpiPeriod = frequency === 'WEEKLY' ? 'WEEKLY' : 'MONTHLY';
  const current = periodContaining(kind, today);
  const prev = periodContaining(kind, addDays(current.from, -1));
  return { ...prev, frequency, deliveryKey: `${frequency === 'WEEKLY' ? 'W' : 'M'}:${prev.key}` };
}

/**
 * ¿Toca enviar ahora? Devuelve el período a resumir o null. `today` y `hour` son la fecha y la
 * hora local de la empresa. El primer día del período nuevo espera a la hora elegida; los días
 * siguientes, si quedó pendiente, se envía de inmediato.
 */
export function dueSummary(prefs: SummaryPrefs, today: string, hour: number): SummaryPeriod | null {
  if (prefs.frequency === 'OFF') return null;
  const period = previousPeriod(prefs.frequency, today);
  const firstDay = addDays(period.to, 1) === today;
  if (firstDay && hour < prefs.hour) return null;
  return period;
}

/** Hora local (0-23) en la zona horaria de la empresa. */
export function localHour(at: Date, timeZone: string): number {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(at)) % 24;
}
