/**
 * Historial de mantenciones del vehículo. Módulo puro (sin dependencias): lo usan la API y
 * el frontend (alias `@maintenance`).
 *
 * Flujo (pedido de Luis, 2026-12-01):
 * - "Enviar a taller" abre una pasada por taller (IN_WORKSHOP) con la fecha de ida y el motivo;
 *   el vehículo queda "En taller" y no pide checklist.
 * - Al volver se registra qué se le hizo: descripción, fecha de vuelta, taller, costo, km y
 *   adjuntos opcionales (fotos o PDF, comprimidos al subir). El vehículo vuelve a operar.
 * - También se puede registrar una mantención pasada (ya volvió) para completar el historial.
 * - Una mantención completada NO se edita libremente: el cambio lo autoriza solo el gerente
 *   (Admin) y siempre lleva un motivo. Si lo pide un supervisor queda pendiente hasta que el
 *   gerente lo apruebe. Cada cambio guarda el valor anterior, el nuevo, quién y por qué, y la
 *   versión original se puede ver siempre.
 * - Quién ve el historial: el gerente, toda la flota; el supervisor, los vehículos de su alcance.
 */

export const MAINTENANCE_STATUSES = ['IN_WORKSHOP', 'COMPLETED', 'CANCELLED'] as const;
export type MaintenanceStatus = (typeof MAINTENANCE_STATUSES)[number];

export const MAINTENANCE_KINDS = ['PREVENTIVE', 'CORRECTIVE', 'OTHER'] as const;
export type MaintenanceKind = (typeof MAINTENANCE_KINDS)[number];

export const MAINTENANCE_CHANGE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type MaintenanceChangeStatus = (typeof MAINTENANCE_CHANGE_STATUSES)[number];

/** Campos que se registran al completar y que solo se cambian con autorización del gerente. */
export const MAINTENANCE_FIELDS = ['kind', 'reason', 'description', 'workshop', 'sentOn', 'returnedOn', 'odometerKm', 'cost'] as const;
export type MaintenanceField = (typeof MAINTENANCE_FIELDS)[number];

export interface MaintenanceValues {
  kind: MaintenanceKind;
  reason: string | null;
  description: string | null;
  workshop: string | null;
  /** YYYY-MM-DD */
  sentOn: string;
  /** YYYY-MM-DD */
  returnedOn: string | null;
  odometerKm: number | null;
  cost: number | null;
}

export type MaintenancePatch = Partial<MaintenanceValues>;

/** Motivo mínimo de una modificación (también lo exige la base de datos). */
export const MIN_CHANGE_REASON = 5;
/** Adjuntos por mantención (fotos del trabajo, factura, informe del taller). */
export const MAX_MAINTENANCE_FILES = 10;
/** Cuántos días hacia atrás se puede registrar una mantención pasada. */
export const MAX_PAST_DAYS = 3660;

export function pickValues(v: MaintenanceValues): MaintenanceValues {
  return {
    kind: v.kind,
    reason: v.reason ?? null,
    description: v.description ?? null,
    workshop: v.workshop ?? null,
    sentOn: v.sentOn,
    returnedOn: v.returnedOn ?? null,
    odometerKm: v.odometerKm ?? null,
    cost: v.cost ?? null,
  };
}

/**
 * Campos que realmente cambian: `{ previous, next }` solo con esos campos (vacío si nada cambia).
 * Lo usa la API para guardar la modificación y la web para mostrar "antes → después".
 */
export function diffValues(current: MaintenanceValues, patch: MaintenancePatch): { previous: MaintenancePatch; next: MaintenancePatch } {
  const previous: Record<string, unknown> = {};
  const next: Record<string, unknown> = {};
  for (const f of MAINTENANCE_FIELDS) {
    if (!(f in patch) || patch[f] === undefined) continue;
    const before = current[f] ?? null;
    const after = patch[f] ?? null;
    if (before === after) continue;
    previous[f] = before;
    next[f] = after;
  }
  return { previous: previous as MaintenancePatch, next: next as MaintenancePatch };
}

export type MaintenanceRuleError = 'returned_before_sent' | 'date_in_future' | 'date_too_old' | 'description_required';

/** Reglas de fechas y contenido de una mantención completada (o por completar). */
export function validateMaintenance(v: Pick<MaintenanceValues, 'sentOn' | 'returnedOn' | 'description'>, today: string, opts: { completed: boolean }): MaintenanceRuleError | null {
  if (v.sentOn > today || (v.returnedOn && v.returnedOn > today)) return 'date_in_future';
  if (daysBetween(v.sentOn, today) > MAX_PAST_DAYS) return 'date_too_old';
  if (v.returnedOn && v.returnedOn < v.sentOn) return 'returned_before_sent';
  if (opts.completed && !v.description?.trim()) return 'description_required';
  return null;
}

/** Días en taller (corridos, contando el día de ida y el de vuelta). */
export function workshopDays(sentOn: string, returnedOn: string | null, today: string): number {
  return daysBetween(sentOn, returnedOn ?? today) + 1;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Tipos de evento del historial del vehículo (línea de tiempo). */
export const HISTORY_EVENT_TYPES = ['MAINTENANCE', 'CHECKLIST_FAILED', 'INCIDENT', 'DOCUMENT_RENEWED', 'ASSIGNMENT'] as const;
export type HistoryEventType = (typeof HISTORY_EVENT_TYPES)[number];
