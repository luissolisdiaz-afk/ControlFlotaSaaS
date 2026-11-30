/**
 * Vacaciones y licencias médicas de conductores y supervisores. Módulo puro (sin
 * dependencias): lo usan la API y el frontend (alias `@leaves`).
 *
 * Flujo (pedido de Luis, 2026-11-30):
 * - El conductor solicita vacaciones o sube su licencia médica desde su app. La aprueba el
 *   supervisor que lo tiene a cargo (alcance de conductores, incluido el modo reemplazo) o
 *   el gerente (Admin).
 * - El supervisor también solicita sus vacaciones y sube sus licencias; esas las aprueba
 *   solo el gerente, que al aprobar puede designar a otro supervisor que lo reemplace.
 * - Si quien registra es el supervisor o el gerente en nombre de otro (p. ej. le entregaron
 *   la licencia en papel), queda aprobada de inmediato: él mismo es quien aprueba.
 * - Una ausencia aprobada saca al conductor del aviso "aún no hace el checklist de hoy".
 */

export const LEAVE_KINDS = ['VACATION', 'MEDICAL_LEAVE'] as const;
export type LeaveKind = (typeof LEAVE_KINDS)[number];

export const LEAVE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
export type LeaveStatus = (typeof LEAVE_STATUSES)[number];

/** Momento de una ausencia aprobada respecto de hoy. */
export type LeavePhase = 'UPCOMING' | 'ONGOING' | 'FINISHED';

/** Días corridos máximos de una sola solicitud. Una licencia más larga se sube como prórroga (otra licencia). */
export const MAX_LEAVE_DAYS: Record<LeaveKind, number> = { VACATION: 90, MEDICAL_LEAVE: 184 };
/** Hasta cuántos días hacia atrás puede empezar una licencia que sube el propio trabajador. */
export const MEDICAL_LEAVE_MAX_PAST_DAYS = 60;
/** Quien registra en nombre de otro puede cargar ausencias de hasta un año atrás (regularizar). */
export const ON_BEHALF_MAX_PAST_DAYS = 366;

const DAY_MS = 86_400_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const isDateOnly = (s: string) => DATE_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Días corridos entre dos fechas, ambas inclusive (una licencia de 7 días: del 1 al 7). */
export function calendarDays(startsOn: string, endsOn: string): number {
  return Math.round((Date.parse(`${endsOn}T00:00:00Z`) - Date.parse(`${startsOn}T00:00:00Z`)) / DAY_MS) + 1;
}

/** Último día de una licencia de `days` días corridos que empieza en `startsOn`. */
export function endFromDays(startsOn: string, days: number): string {
  return addDays(startsOn, Math.max(1, Math.round(days)) - 1);
}

/**
 * Días hábiles (lunes a viernes, sin feriados) entre dos fechas inclusive. En Chile el
 * feriado legal se cuenta en días hábiles (15 al año), por eso se muestra junto a los corridos.
 */
export function businessDays(startsOn: string, endsOn: string, holidays: readonly string[] = []): number {
  const off = new Set(holidays);
  let n = 0;
  for (let d = startsOn; d <= endsOn; d = addDays(d, 1)) {
    const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6 && !off.has(d)) n++;
    if (n > 400) break; // nunca debería pasar (MAX_LEAVE_DAYS), pero evita un ciclo largo
  }
  return n;
}

export function leavePhase(l: { startsOn: string; endsOn: string }, today: string): LeavePhase {
  if (l.startsOn > today) return 'UPCOMING';
  if (l.endsOn < today) return 'FINISHED';
  return 'ONGOING';
}

/** Códigos de error estables (la web los traduce: `leaves.errors.<code>`). */
export type LeaveDateError = 'leave_invalid_dates' | 'leave_too_long' | 'leave_in_past' | 'leave_too_old';

/**
 * Valida las fechas de una solicitud. `onBehalf` = la registra un supervisor o el gerente
 * para otra persona (puede regularizar ausencias pasadas).
 */
export function validateLeaveDates(input: { kind: LeaveKind; startsOn: string; endsOn: string; today: string; onBehalf: boolean }): LeaveDateError | null {
  const { kind, startsOn, endsOn, today, onBehalf } = input;
  if (!isDateOnly(startsOn) || !isDateOnly(endsOn) || endsOn < startsOn) return 'leave_invalid_dates';
  if (calendarDays(startsOn, endsOn) > MAX_LEAVE_DAYS[kind]) return 'leave_too_long';
  if (onBehalf) return startsOn < addDays(today, -ON_BEHALF_MAX_PAST_DAYS) ? 'leave_too_old' : null;
  // Las vacaciones se piden con anticipación; la licencia médica llega después de empezar el reposo.
  if (kind === 'VACATION') return startsOn < today ? 'leave_in_past' : null;
  return startsOn < addDays(today, -MEDICAL_LEAVE_MAX_PAST_DAYS) ? 'leave_too_old' : null;
}

/** Dos periodos (inclusive) se cruzan. */
export function overlaps(a: { startsOn: string; endsOn: string }, b: { startsOn: string; endsOn: string }): boolean {
  return a.startsOn <= b.endsOn && b.startsOn <= a.endsOn;
}

/** Personas con una ausencia aprobada que cubre `date`. */
export function absentOn(leaves: readonly { userId: string; status: LeaveStatus; startsOn: string; endsOn: string }[], date: string): Set<string> {
  return new Set(leaves.filter((l) => l.status === 'APPROVED' && l.startsOn <= date && l.endsOn >= date).map((l) => l.userId));
}
