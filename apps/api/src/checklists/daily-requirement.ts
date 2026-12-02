/**
 * ¿Qué vehículos deben hacer hoy el checklist de salida y todavía no lo hacen?
 * Módulo puro (sin dependencias): lo usan la API y el frontend (alias `@contract`).
 *
 * Reglas (cada empresa las ajusta en `settings.checklistRules`):
 * - Se pide UN checklist por vehículo y día, no uno por conductor: si el vehículo tiene dos
 *   conductores asignados, basta con que lo haga cualquiera de ellos.
 * - Vehículo bloqueado (falla crítica, en taller, fuera de servicio) o sin conductor asignado:
 *   no se pide.
 * - Vehículo que hoy tuvo actividad (se inició una ruta o el GPS detectó movimiento) y no tiene
 *   checklist: se avisa siempre, cualquier día y en cualquier modo. Es el incumplimiento real.
 * - Modo OPERATING_DAYS (por defecto): en los días de operación de la empresa (días de la semana
 *   marcados y que no estén en la lista de feriados) también se avisa a los vehículos operativos
 *   con conductor asignado aunque todavía no se hayan movido.
 * - Modo ACTIVITY_ONLY: solo se avisa cuando hubo actividad (flotas sin calendario fijo).
 * - Un vehículo puede tener días de operación propios (p. ej. 3 días a la semana): esos días se le
 *   pide el checklist aunque la empresa esté en ACTIVITY_ONLY, y los demás no (salvo actividad).
 *   Los feriados de la empresa valen también para él. Sin días propios usa los de la empresa.
 * - O bien fechas concretas (calendario personalizado o planilla Excel, ver `operating-dates.ts`):
 *   se le pide solo esas fechas, aunque sean feriado de la empresa. Un modo activo por móvil.
 * - Vehículo en taller (IN_MAINTENANCE): no se pide checklist ni se avisa, aunque se mueva.
 * - Conductores con vacaciones o licencia médica aprobadas para hoy: no se les pide. Si todos
 *   los conductores del vehículo están ausentes, el vehículo no aparece por calendario; si
 *   igual se movió, se avisa (alguien lo usó sin checklist) y se marca quién está ausente.
 */

export const CHECKLIST_REQUIRE_MODES = ['OPERATING_DAYS', 'ACTIVITY_ONLY'] as const;
export type ChecklistRequireMode = (typeof CHECKLIST_REQUIRE_MODES)[number];

/** Días ISO: 1 = lunes … 7 = domingo. */
export const ISO_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

export type ChecklistRules = {
  requireWhen: ChecklistRequireMode;
  /** Días de la semana en que la flota opera (ISO, 1 = lunes). */
  operatingDays: number[];
  /** Fechas sin operación (feriados, paradas de faena), `YYYY-MM-DD` en la zona de la empresa. */
  holidays: string[];
};

export const MAX_HOLIDAYS = 120;

export const DEFAULT_CHECKLIST_RULES: ChecklistRules = {
  requireWhen: 'OPERATING_DAYS',
  operatingDays: [1, 2, 3, 4, 5, 6],
  holidays: [],
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Reglas efectivas de la empresa (con los valores por defecto donde no hay nada guardado). */
export function checklistRulesOf(settings: unknown): ChecklistRules {
  const s = ((settings ?? {}) as { checklistRules?: Partial<ChecklistRules> }).checklistRules ?? {};
  return {
    requireWhen: CHECKLIST_REQUIRE_MODES.includes(s.requireWhen as ChecklistRequireMode) ? (s.requireWhen as ChecklistRequireMode) : DEFAULT_CHECKLIST_RULES.requireWhen,
    operatingDays: Array.isArray(s.operatingDays)
      ? [...new Set(s.operatingDays.filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))].sort()
      : [...DEFAULT_CHECKLIST_RULES.operatingDays],
    holidays: Array.isArray(s.holidays) ? [...new Set(s.holidays.filter((d) => typeof d === 'string' && DATE_RE.test(d)))].sort() : [],
  };
}

/** Fecha local `YYYY-MM-DD` en la zona horaria dada. */
export function localDateIn(timeZone: string, at: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** Día ISO (1 = lunes … 7 = domingo) de una fecha `YYYY-MM-DD`. */
export function isoWeekday(date: string): number {
  const d = new Date(`${date}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

export type ChecklistDayReason = 'OPERATING' | 'DAY_OFF' | 'HOLIDAY';

export interface ChecklistDay {
  date: string;
  /** Hoy se pide checklist a los vehículos asignados aunque no se muevan. */
  operating: boolean;
  reason: ChecklistDayReason;
  requireWhen: ChecklistRequireMode;
}

export function checklistDay(rules: ChecklistRules, date: string): ChecklistDay {
  const base = { date, requireWhen: rules.requireWhen };
  if (rules.holidays.includes(date)) return { ...base, operating: false, reason: 'HOLIDAY' };
  if (!rules.operatingDays.includes(isoWeekday(date))) return { ...base, operating: false, reason: 'DAY_OFF' };
  return { ...base, operating: rules.requireWhen === 'OPERATING_DAYS', reason: 'OPERATING' };
}

export type VehicleActivity = 'TRIP' | 'GPS';

const BLOCKED = new Set(['MAINTENANCE_REQUIRED', 'IN_MAINTENANCE', 'OUT_OF_SERVICE']);

export interface PendingDriver {
  driverId: string;
  driverName: string;
  shiftLabel: string | null;
  /** Hoy tiene vacaciones o licencia médica aprobadas (solo aparece si el vehículo se movió). */
  onLeave?: boolean;
}

export interface PendingChecklist {
  vehicleId: string;
  identifier: string;
  /** Conductores asignados al vehículo (cualquiera de ellos puede hacer el checklist). */
  drivers: PendingDriver[];
  /** Por qué se pide: hubo actividad sin checklist, o es día de operación. */
  reason: 'ACTIVITY' | 'SCHEDULED';
  activity: VehicleActivity | null;
}

/** Calendario de un vehículo (un solo modo activo, ver `operating-dates.ts`). */
export interface VehicleSchedule {
  scheduleMode?: string | null;
  operatingDays?: number[] | null;
  /** Solo modos CALENDAR / IMPORT: hoy está entre sus fechas (del origen de su modo). */
  scheduledToday?: boolean;
}

/** ¿Se le pide hoy el checklist por calendario a este vehículo? (sin contar la actividad) */
export function vehicleOperatesOn(day: ChecklistDay, vehicle?: VehicleSchedule | number[] | null): boolean {
  const v: VehicleSchedule = Array.isArray(vehicle) ? { operatingDays: vehicle } : (vehicle ?? {});
  const mode = v.scheduleMode ?? (v.operatingDays?.length ? 'WEEKLY' : 'COMPANY');
  // Fechas elegidas por el cliente: mandan aunque sea feriado de la empresa.
  if (mode === 'CALENDAR' || mode === 'IMPORT') return !!v.scheduledToday;
  if (mode === 'WEEKLY' && v.operatingDays?.length) return day.reason !== 'HOLIDAY' && v.operatingDays.includes(isoWeekday(day.date));
  return day.operating;
}

export interface PendingInput {
  vehicles: ({ id: string; identifier: string; status: string } & VehicleSchedule)[];
  assignments: { vehicleId: string; driverId: string; driverName: string; shiftLabel: string | null }[];
  /** Vehículos que ya tienen checklist de salida hoy. */
  checked: Set<string>;
  /** Actividad de hoy por vehículo (ruta iniciada pesa más que el GPS). */
  activity: Map<string, VehicleActivity>;
  /** Conductores con vacaciones o licencia médica aprobadas que cubren hoy. */
  absent?: Set<string>;
}

/** Un elemento por vehículo; primero los que se movieron sin checklist. */
export function pendingChecklists(day: ChecklistDay, input: PendingInput): PendingChecklist[] {
  const drivers = new Map<string, PendingDriver[]>();
  for (const a of input.assignments) {
    const list = drivers.get(a.vehicleId) ?? [];
    if (!list.some((d) => d.driverId === a.driverId)) list.push({ driverId: a.driverId, driverName: a.driverName, shiftLabel: a.shiftLabel });
    drivers.set(a.vehicleId, list);
  }
  const out: PendingChecklist[] = [];
  for (const v of input.vehicles) {
    const assigned = drivers.get(v.id);
    if (!assigned?.length || input.checked.has(v.id) || BLOCKED.has(v.status)) continue;
    const activity = input.activity.get(v.id) ?? null;
    const present = assigned.filter((d) => !input.absent?.has(d.driverId));
    if (activity) {
      const marked = assigned.map((d) => (input.absent?.has(d.driverId) ? { ...d, onLeave: true } : d));
      out.push({ vehicleId: v.id, identifier: v.identifier, drivers: marked, reason: 'ACTIVITY', activity });
    } else if (vehicleOperatesOn(day, v) && v.status === 'OPERATIONAL' && present.length) {
      out.push({ vehicleId: v.id, identifier: v.identifier, drivers: present, reason: 'SCHEDULED', activity: null });
    }
  }
  return out.sort((a, b) => (a.reason === b.reason ? a.identifier.localeCompare(b.identifier) : a.reason === 'ACTIVITY' ? -1 : 1));
}

/** Resumen de las lecturas GPS de hoy de un vehículo (se calcula en SQL). */
export interface GpsDaySummary {
  /** Kilometraje máximo − mínimo del día (null si el equipo no informa odómetro). */
  odometerDeltaKm: number | null;
  /** Lecturas sobre la velocidad de movimiento. */
  fastReadings: number;
  /** Diagonal del recuadro que encierra todas las posiciones del día, en metros. */
  spreadM: number;
}

/**
 * ¿Se movió hoy? Usa los mismos umbrales de `gpsRules` que las alertas de telemetría, sobre un
 * resumen del día (no exige que las lecturas rápidas sean seguidas: basta que sean N en el día).
 */
export function movedToday(s: GpsDaySummary, t: { movementDistanceM: number; movementOdometerKm: number; movementSpeedKph: number; movementConsecutiveReadings: number }): boolean {
  if (s.spreadM > t.movementDistanceM) return true;
  if (s.odometerDeltaKm !== null && s.odometerDeltaKm >= t.movementOdometerKm) return true;
  return s.fastReadings >= Math.max(1, t.movementConsecutiveReadings);
}

/** Diagonal aproximada (m) de un recuadro de latitudes/longitudes. Suficiente para distancias de faena. */
export function boxDiagonalM(minLat: number, maxLat: number, minLon: number, maxLon: number): number {
  const midLat = ((minLat + maxLat) / 2) * (Math.PI / 180);
  const dy = (maxLat - minLat) * 111_320;
  const dx = (maxLon - minLon) * 111_320 * Math.cos(midLat);
  return Math.hypot(dx, dy);
}
