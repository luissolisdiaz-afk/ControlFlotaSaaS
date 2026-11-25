import type { DistanceUnit, Tenant, VolumeUnit } from '@/lib/api/types';
import type { I18nText } from '@/lib/checklist/types';

/**
 * Conversión y formato regional. La base guarda km y litros; la UI muestra según el tenant.
 */
const KM_PER_MI = 1.609344;
const L_PER_GAL = 3.785411784;

export const kmToUnit = (km: number, unit: DistanceUnit) => (unit === 'MI' ? km / KM_PER_MI : km);
export const unitToKm = (value: number, unit: DistanceUnit) => (unit === 'MI' ? value * KM_PER_MI : value);
export const litersToUnit = (l: number, unit: VolumeUnit) => (unit === 'GALLONS' ? l / L_PER_GAL : l);
export const unitToLiters = (value: number, unit: VolumeUnit) => (unit === 'GALLONS' ? value * L_PER_GAL : value);

type Regional = Pick<Tenant, 'distanceUnit' | 'volumeUnit' | 'timezone'>;
export const DEFAULT_REGIONAL: Regional = { distanceUnit: 'KM', volumeUnit: 'LITERS', timezone: 'UTC' };

export function formatDistance(km: number, regional: Regional, locale: string): string {
  const value = kmToUnit(km, regional.distanceUnit);
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value)} ${regional.distanceUnit === 'MI' ? 'mi' : 'km'}`;
}

export function formatDateTime(iso: string, locale: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(iso));
}

export function formatDate(iso: string, locale: string, timeZone?: string): string {
  // Fechas sin hora (YYYY-MM-DD) se muestran tal cual, sin desplazar por zona horaria
  const date = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00Z`) : new Date(iso);
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: /^\d{4}-\d{2}-\d{2}$/.test(iso) ? 'UTC' : timeZone }).format(date);
}

export function formatTime(iso: string, locale: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone }).format(new Date(iso));
}

export function formatRelative(iso: string, locale: string): string {
  const diffS = (Date.parse(iso) - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const abs = Math.abs(diffS);
  if (abs < 60) return rtf.format(Math.round(diffS), 'second');
  if (abs < 3600) return rtf.format(Math.round(diffS / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.round(diffS / 3600), 'hour');
  return rtf.format(Math.round(diffS / 86_400), 'day');
}

export const daysUntil = (iso: string) => Math.ceil((Date.parse(iso.length === 10 ? `${iso}T23:59:59Z` : iso) - Date.now()) / 86_400_000);

/** Texto multi-idioma de una plantilla: idioma del usuario → idioma del tenant → cualquiera. */
export function localized(text: I18nText | undefined, locale: string, fallback?: string): string {
  if (!text) return '';
  const key = locale.slice(0, 2) as keyof I18nText;
  return text[key] ?? (fallback ? text[fallback as keyof I18nText] : undefined) ?? text.es ?? text.en ?? text.pt ?? '';
}

export const fullName = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`;

/** Montos de facturación (moneda ISO-4217). Sin decimales si el monto es entero. */
export function formatMoney(amount: number, currency: string, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay: 'code',
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

/** "2026-11" → "nov 2026" */
export function formatMonth(month: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T12:00:00Z`));
}
