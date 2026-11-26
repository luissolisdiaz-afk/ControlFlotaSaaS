/**
 * Reglas de vencimiento de la revisión técnica y de la revisión de gases en Chile.
 * Módulo puro (sin dependencias): lo usan la API y el frontend (alias `@documents`).
 *
 * Base normativa (ver docs/compliance/revision-tecnica-chile.md):
 * - DS 156/1990 MTT, art. 7:
 *   · Cada 6 meses: transporte de personas de más de 9 asientos, carga de más de 1.750 kg
 *     (y sus remolques), taxis, vehículos escuela, transporte escolar, vehículos a GLP/GNC,
 *     y en la Región Metropolitana camionetas, jeeps y furgones de personas jurídicas.
 *   · Cada 4 meses: transporte escolar de 15 años o más y buses urbanos de 20 años o más.
 *   · El resto, una vez al año en el mes que fija el último dígito de la patente
 *     (9 enero, 0 febrero, 1 abril, 2 mayo, 3 junio, 4 julio, 5 agosto, 6 septiembre,
 *     7 octubre, 8 noviembre). Se puede adelantar al mes anterior sin perder vigencia.
 *   · En la RM, las camionetas, jeeps y furgones de personas jurídicas hacen además una
 *     revisión SOLO de emisiones seis meses después del mes que les corresponde: por eso la
 *     revisión técnica y la de gases se controlan como documentos separados.
 * - DS 104/2026 (modifica DS 160/1997): vehículos nuevos con CHIe hacen la primera revisión
 *   técnica y de gases entre 36 y 48 meses desde el CHIe, según el dígito de la patente.
 *
 * La fecha calculada es una SUGERENCIA: manda la fecha impresa en el certificado, que el
 * supervisor verifica al aprobar.
 */

export const VEHICLE_TYPES = ['LIGHT_VEHICLE', 'PICKUP', 'VAN', 'BUS', 'CARGO_TRUCK', 'TRACTOR_TRAILER', 'HEAVY_MACHINERY', 'MOTORCYCLE', 'OTHER'] as const;
export type VehicleTypeCode = (typeof VEHICLE_TYPES)[number];

export const INSPECTION_REGIMES = ['ANNUAL_BY_PLATE', 'SEMIANNUAL', 'EVERY_4_MONTHS', 'NOT_REQUIRED'] as const;
export type InspectionRegime = (typeof INSPECTION_REGIMES)[number];

/** Documentos que el conductor puede renovar desde la app (OTHER no: no tiene reglas). */
export const RENEWABLE_DOCUMENT_TYPES = ['TECHNICAL_INSPECTION', 'EMISSIONS', 'INSURANCE', 'REGISTRATION', 'OPERATING_PERMIT'] as const;
export type RenewableDocumentType = (typeof RENEWABLE_DOCUMENT_TYPES)[number];

/** Mes (1-12) de la revisión según el último dígito de la patente (DS 156, art. 7). */
export const PLATE_DIGIT_MONTH: Readonly<Record<number, number>> = { 9: 1, 0: 2, 1: 4, 2: 5, 3: 6, 4: 7, 5: 8, 6: 9, 7: 10, 8: 11 };

const PERIOD_MONTHS: Record<Exclude<InspectionRegime, 'NOT_REQUIRED'>, number> = { ANNUAL_BY_PLATE: 12, SEMIANNUAL: 6, EVERY_4_MONTHS: 4 };

export type EmissionsRegime = InspectionRegime | 'SAME_AS_TECHNICAL';

/** Configuración por empresa (tenant.settings.documentRules). */
export interface DocumentRules {
  /** Desde cuántos días antes del vencimiento el conductor puede subir la renovación. */
  renewalWindowDays: number;
  /** Revisión técnica por tipo de vehículo. */
  technicalByType: Record<VehicleTypeCode, InspectionRegime>;
  /** Revisión de gases por tipo de vehículo ("SAME_AS_TECHNICAL" = misma periodicidad). */
  emissionsByType: Record<VehicleTypeCode, EmissionsRegime>;
}

export const DOCUMENT_RULE_PRESETS = {
  /** Regiones distintas de la RM: camiones (>1.750 kg) y buses cada 6 meses, el resto anual por patente. */
  CHILE_REGIONS: {
    technicalByType: {
      LIGHT_VEHICLE: 'ANNUAL_BY_PLATE', PICKUP: 'ANNUAL_BY_PLATE', VAN: 'ANNUAL_BY_PLATE', BUS: 'SEMIANNUAL', CARGO_TRUCK: 'SEMIANNUAL',
      TRACTOR_TRAILER: 'SEMIANNUAL', HEAVY_MACHINERY: 'NOT_REQUIRED', MOTORCYCLE: 'ANNUAL_BY_PLATE', OTHER: 'ANNUAL_BY_PLATE',
    },
    emissionsByType: {
      LIGHT_VEHICLE: 'SAME_AS_TECHNICAL', PICKUP: 'SAME_AS_TECHNICAL', VAN: 'SAME_AS_TECHNICAL', BUS: 'SAME_AS_TECHNICAL', CARGO_TRUCK: 'SAME_AS_TECHNICAL',
      TRACTOR_TRAILER: 'SAME_AS_TECHNICAL', HEAVY_MACHINERY: 'NOT_REQUIRED', MOTORCYCLE: 'SAME_AS_TECHNICAL', OTHER: 'SAME_AS_TECHNICAL',
    },
  },
  /** Región Metropolitana, empresa (persona jurídica): camionetas y furgones con gases cada 6 meses. */
  CHILE_RM_COMPANY: {
    technicalByType: {
      LIGHT_VEHICLE: 'ANNUAL_BY_PLATE', PICKUP: 'ANNUAL_BY_PLATE', VAN: 'ANNUAL_BY_PLATE', BUS: 'SEMIANNUAL', CARGO_TRUCK: 'SEMIANNUAL',
      TRACTOR_TRAILER: 'SEMIANNUAL', HEAVY_MACHINERY: 'NOT_REQUIRED', MOTORCYCLE: 'ANNUAL_BY_PLATE', OTHER: 'ANNUAL_BY_PLATE',
    },
    emissionsByType: {
      LIGHT_VEHICLE: 'SAME_AS_TECHNICAL', PICKUP: 'SEMIANNUAL', VAN: 'SEMIANNUAL', BUS: 'SAME_AS_TECHNICAL', CARGO_TRUCK: 'SAME_AS_TECHNICAL',
      TRACTOR_TRAILER: 'SAME_AS_TECHNICAL', HEAVY_MACHINERY: 'NOT_REQUIRED', MOTORCYCLE: 'SAME_AS_TECHNICAL', OTHER: 'SAME_AS_TECHNICAL',
    },
  },
} as const satisfies Record<string, Pick<DocumentRules, 'technicalByType' | 'emissionsByType'>>;
export type DocumentRulePreset = keyof typeof DOCUMENT_RULE_PRESETS;

export const DEFAULT_DOCUMENT_RULES: DocumentRules = {
  renewalWindowDays: 45,
  technicalByType: { ...DOCUMENT_RULE_PRESETS.CHILE_REGIONS.technicalByType },
  emissionsByType: { ...DOCUMENT_RULE_PRESETS.CHILE_REGIONS.emissionsByType },
};

/** Reglas efectivas de la empresa: lo guardado encima de los valores por defecto. */
export function documentRulesOf(settings: unknown): DocumentRules {
  const s = ((settings ?? {}) as { documentRules?: Partial<DocumentRules> }).documentRules ?? {};
  return {
    renewalWindowDays: typeof s.renewalWindowDays === 'number' ? s.renewalWindowDays : DEFAULT_DOCUMENT_RULES.renewalWindowDays,
    technicalByType: { ...DEFAULT_DOCUMENT_RULES.technicalByType, ...(s.technicalByType ?? {}) },
    emissionsByType: { ...DEFAULT_DOCUMENT_RULES.emissionsByType, ...(s.emissionsByType ?? {}) },
  };
}

/** Último dígito de la patente (BBCL-12 → 2). null si la patente no termina en número. */
export function plateDigit(identifier: string): number | null {
  const clean = identifier.replace(/[^0-9A-Za-z]/g, '');
  const last = clean.at(-1);
  return last && /\d/.test(last) ? Number(last) : null;
}

export interface VehicleForRules {
  identifier: string;
  type: VehicleTypeCode;
  /** Excepción del vehículo; null = según su tipo (configuración de la empresa). */
  inspectionRegime: InspectionRegime | null;
  emissionsRegime: InspectionRegime | null;
}

/** Periodicidad que aplica a un documento del vehículo (solo revisión técnica y de gases). */
export function regimeFor(vehicle: VehicleForRules, docType: 'TECHNICAL_INSPECTION' | 'EMISSIONS', rules: DocumentRules): InspectionRegime {
  const technical = vehicle.inspectionRegime ?? rules.technicalByType[vehicle.type] ?? 'ANNUAL_BY_PLATE';
  if (docType === 'TECHNICAL_INSPECTION') return technical;
  if (vehicle.emissionsRegime) return vehicle.emissionsRegime;
  const e = rules.emissionsByType[vehicle.type] ?? 'SAME_AS_TECHNICAL';
  return e === 'SAME_AS_TECHNICAL' ? technical : e;
}

export type DueBasis = 'PLATE_CALENDAR' | 'FROM_INSPECTION_DATE' | 'NOT_REQUIRED';

export interface DueSuggestion {
  /** Último día del mes en que vence (YYYY-MM-DD); null si no aplica. */
  dueOn: string | null;
  regime: InspectionRegime;
  basis: DueBasis;
  periodMonths: number | null;
  /** Mes (1-12) que fija la patente, cuando se usó el calendario. */
  plateMonth: number | null;
}

const pad = (n: number) => String(n).padStart(2, '0');
/** Último día del mes `index` (meses desde el año 0, base 0). */
function endOfMonth(index: number): string {
  const y = Math.floor(index / 12);
  const m = index % 12; // 0-11
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${y}-${pad(m + 1)}-${pad(last)}`;
}

/**
 * Próximo vencimiento sugerido a partir de la fecha en que se aprobó la revisión.
 * Con patente: vence en el mes del calendario (o en los meses que se repiten cada 6 / 4
 * meses desde él). Si la revisión se hizo en ese mes o en el anterior (adelantada), vence
 * en el ciclo siguiente; si se hizo atrasada, vence igual en el próximo mes del calendario.
 * Sin dígito: fecha de la revisión + periodo, a fin de mes.
 */
export function suggestDueDate(params: { regime: InspectionRegime; identifier: string; inspectedOn: string }): DueSuggestion {
  const { regime, identifier, inspectedOn } = params;
  if (regime === 'NOT_REQUIRED') return { dueOn: null, regime, basis: 'NOT_REQUIRED', periodMonths: null, plateMonth: null };
  const period = PERIOD_MONTHS[regime];
  const [y, m] = inspectedOn.split('-').map(Number);
  const done = y * 12 + (m - 1);
  const digit = plateDigit(identifier);
  if (digit === null) {
    return { dueOn: endOfMonth(done + period), regime, basis: 'FROM_INSPECTION_DATE', periodMonths: period, plateMonth: null };
  }
  const plateMonth = PLATE_DIGIT_MONTH[digit];
  // Meses hasta el próximo mes del calendario (alineado a la patente, cada `period` meses).
  let d = (((plateMonth - 1 - (m - 1)) % period) + period) % period;
  if (d <= 1) d += period;
  return { dueOn: endOfMonth(done + d), regime, basis: 'PLATE_CALENDAR', periodMonths: period, plateMonth };
}

/** Diferencia en días entre dos fechas YYYY-MM-DD (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** La fecha declarada no calza con la sugerida si se alejan más de un mes. */
export function dueDateMismatch(declared: string, suggested: string | null): boolean {
  return suggested !== null && Math.abs(daysBetween(suggested, declared)) > 31;
}

export type DocumentState = 'VALID' | 'EXPIRING' | 'EXPIRED';

export function documentState(expiresAt: string, today: string, warnDays: number): DocumentState {
  const left = daysBetween(today, expiresAt);
  if (left < 0) return 'EXPIRED';
  return left <= warnDays ? 'EXPIRING' : 'VALID';
}

/** El conductor puede subir la renovación desde `windowDays` antes del vencimiento (o si no hay documento). */
export function renewalWindowOpen(expiresAt: string | null, today: string, windowDays: number): boolean {
  return expiresAt === null || daysBetween(today, expiresAt) <= windowDays;
}

/** Lado mínimo de una foto de documento para poder leer el certificado (px). */
export const MIN_DOCUMENT_IMAGE = { longSide: 1600, shortSide: 1000 } as const;
