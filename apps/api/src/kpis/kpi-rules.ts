/**
 * KPI de supervisores: catálogo de lo que se puede medir, períodos, normalización y
 * evaluación contra la meta. Funciones puras, compartidas con la web (alias `@kpis`) para
 * que el modo demo y la API calculen igual.
 *
 * El gerente (Admin) arma sus propios KPI: elige una métrica base del catálogo, la filtra
 * (p. ej. solo combustible o solo alertas críticas), decide si conviene que suba o que baje,
 * el período y, si quiere, la divide por vehículo, por conductor o por cada 100 km. Después
 * se la asigna a cada supervisor con su meta.
 */

export const KPI_METRICS = [
  'EXPENSE_TOTAL',
  'COST_PER_KM',
  'KM_DRIVEN',
  'TRIPS_COMPLETED',
  'CHECKLIST_COMPLIANCE',
  'CHECKLIST_FAILURE_RATE',
  'ALERTS_CREATED',
  'ALERTS_OPEN',
  'ALERT_RESOLUTION_HOURS',
  'EXPIRED_DOCUMENTS',
  'FINES_COUNT',
  'FINES_AMOUNT',
  'DRIVING_EVENTS',
] as const;
export type KpiMetric = (typeof KPI_METRICS)[number];

export const KPI_DIRECTIONS = ['LOWER_IS_BETTER', 'HIGHER_IS_BETTER'] as const;
export type KpiDirection = (typeof KPI_DIRECTIONS)[number];

export const KPI_PERIODS = ['WEEKLY', 'MONTHLY', 'QUARTERLY'] as const;
export type KpiPeriod = (typeof KPI_PERIODS)[number];

export const KPI_NORMALIZERS = ['NONE', 'PER_VEHICLE', 'PER_DRIVER', 'PER_100_KM'] as const;
export type KpiNormalizer = (typeof KPI_NORMALIZERS)[number];

export const KPI_UNITS = ['CURRENCY', 'CURRENCY_PER_KM', 'KM', 'COUNT', 'PERCENT', 'HOURS'] as const;
export type KpiUnit = (typeof KPI_UNITS)[number];

export const KPI_STATUSES = ['MET', 'AT_RISK', 'MISSED', 'NO_DATA'] as const;
export type KpiStatus = (typeof KPI_STATUSES)[number];

// Valores de los filtros (iguales a los enums de Prisma).
export const KPI_EXPENSE_CATEGORIES = ['MAINTENANCE', 'REPAIR', 'TIRES', 'PARTS', 'FUEL', 'WASHING', 'TOLLS', 'OTHER'] as const;
export const KPI_ALERT_SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export const KPI_ALERT_SOURCES = ['CRITICAL_CHECKLIST_FAILURE', 'CHECKLIST_OBSERVATION', 'ROUTE_INCIDENT', 'DOCUMENT_EXPIRY', 'TELEMETRY', 'MANUAL'] as const;
export const KPI_DOCUMENT_TYPES = ['REGISTRATION', 'INSURANCE', 'TECHNICAL_INSPECTION', 'EMISSIONS', 'OPERATING_PERMIT', 'OTHER'] as const;
export const KPI_FINE_SEVERITIES = ['GRAVISIMA', 'GRAVE', 'MENOS_GRAVE', 'LEVE'] as const;
export const KPI_DRIVING_EVENT_TYPES = ['SPEEDING', 'HARSH_BRAKING', 'HARSH_ACCELERATION', 'HARSH_CORNERING'] as const;

/** Filtros opcionales de un KPI. Cada métrica acepta solo algunos (ver `filters` del catálogo). */
export interface KpiFilters {
  expenseCategories?: (typeof KPI_EXPENSE_CATEGORIES)[number][];
  alertSeverities?: (typeof KPI_ALERT_SEVERITIES)[number][];
  alertSources?: (typeof KPI_ALERT_SOURCES)[number][];
  documentTypes?: (typeof KPI_DOCUMENT_TYPES)[number][];
  /** Cuenta también las licencias de conducir vencidas de sus conductores. */
  includeLicenses?: boolean;
  fineSeverities?: (typeof KPI_FINE_SEVERITIES)[number][];
  drivingEventTypes?: (typeof KPI_DRIVING_EVENT_TYPES)[number][];
  /** Días que se exige checklist: 1 = lunes … 7 = domingo. Por defecto lunes a sábado. */
  workDays?: number[];
  /** Tasa de fallas: contar solo los checklists con fallas críticas. */
  criticalOnly?: boolean;
}
export type KpiFilterKey = keyof KpiFilters;

export interface KpiMetricInfo {
  unit: KpiUnit;
  defaultDirection: KpiDirection;
  /** Se acumula durante el período (gasto, km, multas): en el período en curso se proyecta al cierre. */
  cumulative: boolean;
  /** Foto del momento sin historial guardado: solo se calcula para el período en curso. */
  currentOnly: boolean;
  filters: readonly KpiFilterKey[];
  normalizers: readonly KpiNormalizer[];
}

export const DEFAULT_WORK_DAYS = [1, 2, 3, 4, 5, 6] as const;

export const KPI_CATALOG: Record<KpiMetric, KpiMetricInfo> = {
  EXPENSE_TOTAL: { unit: 'CURRENCY', defaultDirection: 'LOWER_IS_BETTER', cumulative: true, currentOnly: false, filters: ['expenseCategories'], normalizers: ['NONE', 'PER_VEHICLE', 'PER_DRIVER', 'PER_100_KM'] },
  COST_PER_KM: { unit: 'CURRENCY_PER_KM', defaultDirection: 'LOWER_IS_BETTER', cumulative: false, currentOnly: false, filters: ['expenseCategories'], normalizers: ['NONE'] },
  KM_DRIVEN: { unit: 'KM', defaultDirection: 'HIGHER_IS_BETTER', cumulative: true, currentOnly: false, filters: [], normalizers: ['NONE', 'PER_VEHICLE', 'PER_DRIVER'] },
  TRIPS_COMPLETED: { unit: 'COUNT', defaultDirection: 'HIGHER_IS_BETTER', cumulative: true, currentOnly: false, filters: [], normalizers: ['NONE', 'PER_VEHICLE', 'PER_DRIVER'] },
  CHECKLIST_COMPLIANCE: { unit: 'PERCENT', defaultDirection: 'HIGHER_IS_BETTER', cumulative: false, currentOnly: false, filters: ['workDays'], normalizers: ['NONE'] },
  CHECKLIST_FAILURE_RATE: { unit: 'PERCENT', defaultDirection: 'LOWER_IS_BETTER', cumulative: false, currentOnly: false, filters: ['criticalOnly'], normalizers: ['NONE'] },
  ALERTS_CREATED: { unit: 'COUNT', defaultDirection: 'LOWER_IS_BETTER', cumulative: true, currentOnly: false, filters: ['alertSeverities', 'alertSources'], normalizers: ['NONE', 'PER_VEHICLE', 'PER_100_KM'] },
  ALERTS_OPEN: { unit: 'COUNT', defaultDirection: 'LOWER_IS_BETTER', cumulative: false, currentOnly: false, filters: ['alertSeverities', 'alertSources'], normalizers: ['NONE', 'PER_VEHICLE'] },
  ALERT_RESOLUTION_HOURS: { unit: 'HOURS', defaultDirection: 'LOWER_IS_BETTER', cumulative: false, currentOnly: false, filters: ['alertSeverities', 'alertSources'], normalizers: ['NONE'] },
  EXPIRED_DOCUMENTS: { unit: 'COUNT', defaultDirection: 'LOWER_IS_BETTER', cumulative: false, currentOnly: true, filters: ['documentTypes', 'includeLicenses'], normalizers: ['NONE', 'PER_VEHICLE'] },
  FINES_COUNT: { unit: 'COUNT', defaultDirection: 'LOWER_IS_BETTER', cumulative: true, currentOnly: false, filters: ['fineSeverities'], normalizers: ['NONE', 'PER_VEHICLE', 'PER_DRIVER', 'PER_100_KM'] },
  FINES_AMOUNT: { unit: 'CURRENCY', defaultDirection: 'LOWER_IS_BETTER', cumulative: true, currentOnly: false, filters: ['fineSeverities'], normalizers: ['NONE', 'PER_VEHICLE', 'PER_DRIVER'] },
  DRIVING_EVENTS: { unit: 'COUNT', defaultDirection: 'LOWER_IS_BETTER', cumulative: true, currentOnly: false, filters: ['drivingEventTypes'], normalizers: ['NONE', 'PER_VEHICLE', 'PER_DRIVER', 'PER_100_KM'] },
};

/** Unidad final del KPI: dividir por vehículo o conductor mantiene la unidad; por 100 km, el gasto pasa a $/100 km. */
export function kpiUnit(metric: KpiMetric, _normalizer: KpiNormalizer): KpiUnit {
  return KPI_CATALOG[metric].unit;
}

/** Problemas de configuración de un KPI (filtros o divisor que su métrica no admite). */
export function kpiDefinitionProblems(d: { metric: KpiMetric; filters: KpiFilters; normalizer: KpiNormalizer; tolerancePct: number }): string[] {
  const info = KPI_CATALOG[d.metric];
  const problems: string[] = [];
  for (const [key, value] of Object.entries(d.filters) as [KpiFilterKey, unknown][]) {
    if (value === undefined) continue;
    if (!info.filters.includes(key)) problems.push(`filter_not_supported:${key}`);
    if (Array.isArray(value) && value.length === 0) problems.push(`empty_filter:${key}`);
  }
  if (!info.normalizers.includes(d.normalizer)) problems.push('normalizer_not_supported');
  if (d.tolerancePct < 0 || d.tolerancePct > 100) problems.push('invalid_tolerance');
  return problems;
}

// --- Períodos ----------------------------------------------------------------------------

export interface KpiPeriodRange {
  kind: KpiPeriod;
  /** 2026-W48, 2026-11 o 2026-Q4. */
  key: string;
  /** YYYY-MM-DD, ambos inclusive. */
  from: string;
  to: string;
}

const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');
const toKey = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const fromKey = (k: string) => new Date(`${k}T00:00:00Z`);

/** Día de la semana ISO (1 = lunes … 7 = domingo) de una fecha YYYY-MM-DD. */
export function isoWeekday(dateKey: string): number {
  const d = fromKey(dateKey).getUTCDay();
  return d === 0 ? 7 : d;
}

/** Suma días a una fecha YYYY-MM-DD. */
export function addDays(dateKey: string, days: number): string {
  return toKey(new Date(fromKey(dateKey).getTime() + days * DAY_MS));
}

function isoWeekKey(monday: string): string {
  // El año ISO de la semana es el de su jueves.
  const thursday = fromKey(addDays(monday, 3));
  const year = thursday.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const week1Monday = jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * DAY_MS;
  const week = Math.floor((fromKey(monday).getTime() - week1Monday) / (7 * DAY_MS)) + 1;
  return `${year}-W${pad(week)}`;
}

/** Período (semana ISO, mes o trimestre) que contiene la fecha. */
export function periodContaining(kind: KpiPeriod, dateKey: string): KpiPeriodRange {
  const d = fromKey(dateKey);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  if (kind === 'WEEKLY') {
    const from = addDays(dateKey, 1 - isoWeekday(dateKey));
    return { kind, key: isoWeekKey(from), from, to: addDays(from, 6) };
  }
  if (kind === 'MONTHLY') {
    return { kind, key: `${y}-${pad(m + 1)}`, from: toKey(new Date(Date.UTC(y, m, 1))), to: toKey(new Date(Date.UTC(y, m + 1, 0))) };
  }
  const q = Math.floor(m / 3);
  return { kind, key: `${y}-Q${q + 1}`, from: toKey(new Date(Date.UTC(y, q * 3, 1))), to: toKey(new Date(Date.UTC(y, q * 3 + 3, 0))) };
}

/** Los `count` períodos que terminan en el que contiene la fecha, del más antiguo al más nuevo. */
export function lastPeriods(kind: KpiPeriod, dateKey: string, count: number): KpiPeriodRange[] {
  const out: KpiPeriodRange[] = [];
  let p = periodContaining(kind, dateKey);
  for (let i = 0; i < count; i++) {
    out.unshift(p);
    p = periodContaining(kind, addDays(p.from, -1));
  }
  return out;
}

/** Días del período (inclusive). */
export function periodDays(p: Pick<KpiPeriodRange, 'from' | 'to'>): number {
  return Math.round((fromKey(p.to).getTime() - fromKey(p.from).getTime()) / DAY_MS) + 1;
}

/** Fracción transcurrida del período a la fecha de hoy (0 si no empezó, 1 si terminó). */
export function elapsedFraction(p: Pick<KpiPeriodRange, 'from' | 'to'>, today: string): number {
  if (today < p.from) return 0;
  if (today >= p.to) return 1;
  return periodDays({ from: p.from, to: today }) / periodDays(p);
}

// --- Cálculo y evaluación ----------------------------------------------------------------

export interface KpiDenominators {
  vehicles: number;
  drivers: number;
  km: number;
}

/** Divide el valor según el KPI. Sin divisor (0 vehículos, 0 km…) no hay dato. */
export function normalizeKpi(raw: number | null, normalizer: KpiNormalizer, den: KpiDenominators): number | null {
  if (raw === null) return null;
  switch (normalizer) {
    case 'NONE':
      return raw;
    case 'PER_VEHICLE':
      return den.vehicles > 0 ? raw / den.vehicles : null;
    case 'PER_DRIVER':
      return den.drivers > 0 ? raw / den.drivers : null;
    case 'PER_100_KM':
      return den.km > 0 ? (raw * 100) / den.km : null;
  }
}

/**
 * Estado contra la meta. Con "menos es mejor": cumple si queda en la meta o bajo ella, en
 * riesgo si la pasa hasta la tolerancia (p. ej. 10 % sobre el presupuesto) y no cumple si la
 * pasa más. Con "más es mejor", al revés.
 */
export function evaluateKpi(value: number | null, target: number, direction: KpiDirection, tolerancePct: number): KpiStatus {
  if (value === null || !Number.isFinite(value)) return 'NO_DATA';
  const tol = Math.abs(target) * (tolerancePct / 100);
  const eps = 1e-9;
  if (direction === 'LOWER_IS_BETTER') {
    if (value <= target + eps) return 'MET';
    return value <= target + tol + eps ? 'AT_RISK' : 'MISSED';
  }
  if (value >= target - eps) return 'MET';
  return value >= target - tol - eps ? 'AT_RISK' : 'MISSED';
}

export interface KpiEvaluationInput {
  metric: KpiMetric;
  direction: KpiDirection;
  normalizer: KpiNormalizer;
  tolerancePct: number;
  target: number;
  period: KpiPeriodRange;
  today: string;
  /** Valor bruto (antes de dividir). NULL = sin datos. */
  raw: number | null;
  denominators: KpiDenominators;
}

export interface KpiEvaluation {
  value: number | null;
  /** Solo métricas acumulativas en el período en curso: valor proyectado al cierre a este ritmo. */
  projected: number | null;
  status: KpiStatus;
  /** Avance contra la meta en % (valor / meta). */
  progressPct: number | null;
  /** El período aún no termina: el estado se calcula con la proyección (acumulativas) o con el valor actual. */
  inProgress: boolean;
}

const round = (n: number, decimals = 2) => Math.round(n * 10 ** decimals) / 10 ** decimals;

export function computeKpi(i: KpiEvaluationInput): KpiEvaluation {
  const info = KPI_CATALOG[i.metric];
  const value = normalizeKpi(i.raw, i.normalizer, i.denominators);
  const fraction = elapsedFraction(i.period, i.today);
  const inProgress = fraction > 0 && fraction < 1;
  // Proyección lineal al cierre: si a mitad de mes se gastó 60 % del presupuesto, se proyecta 120 %.
  // Dividir por km no se proyecta (la razón ya es independiente del avance del período).
  const projectable = info.cumulative && i.normalizer !== 'PER_100_KM';
  const projected = projectable && inProgress && value !== null ? value / fraction : null;
  const status = evaluateKpi(projected ?? value, i.target, i.direction, i.tolerancePct);
  return {
    value: value === null ? null : round(value),
    projected: projected === null ? null : round(projected),
    status,
    progressPct: value === null || i.target === 0 ? null : round((value / i.target) * 100, 1),
    inProgress,
  };
}

/** Puntaje de cumplimiento de un supervisor: % de sus KPI con datos que cumple (en riesgo cuenta la mitad). */
export function complianceScore(statuses: readonly KpiStatus[]): number | null {
  const scored = statuses.filter((s) => s !== 'NO_DATA');
  if (!scored.length) return null;
  const points = scored.reduce((sum, s) => sum + (s === 'MET' ? 1 : s === 'AT_RISK' ? 0.5 : 0), 0);
  return Math.round((points / scored.length) * 100);
}

// --- Dashboard configurable ---------------------------------------------------------------

/**
 * Bloques que el gerente (o el supervisor, en el suyo) arma a su gusto:
 * - SUMMARY: cuántos KPI cumplen, están en riesgo o no cumplen, y el ranking de supervisores.
 * - STATUS_DONUT: torta/dona con el reparto de estados (cumple / en riesgo / no cumple) y el % al centro.
 * - SCORECARDS: una tarjeta por KPI con cuántos supervisores lo cumplen.
 * - SUPERVISOR_TABLE: matriz supervisores × KPI con el estado de cada uno.
 * - BAR: un KPI, una barra por supervisor contra su meta.
 * - TREND: un KPI en los últimos períodos, una línea por supervisor.
 * - BREAKDOWN: reparto de un dato de la flota (gasto por categoría o por cliente, alertas por
 *   gravedad, vehículos por estado…) en torta, dona o barras.
 */
export const KPI_WIDGET_TYPES = ['SUMMARY', 'STATUS_DONUT', 'SCORECARDS', 'SUPERVISOR_TABLE', 'BAR', 'TREND', 'BREAKDOWN'] as const;
export type KpiWidgetType = (typeof KPI_WIDGET_TYPES)[number];
export const KPI_WIDGET_WIDTHS = ['FULL', 'HALF'] as const;

/** Forma del gráfico de los bloques de reparto (STATUS_DONUT y BREAKDOWN). */
export const KPI_CHART_KINDS = ['DONUT', 'PIE', 'BAR'] as const;
export type KpiChartKind = (typeof KPI_CHART_KINDS)[number];

/** Datos de la flota que se pueden repartir en un gráfico de torta, dona o barras. */
export const BREAKDOWN_DIMENSIONS = [
  'EXPENSE_BY_CATEGORY',
  'EXPENSE_BY_GROUP',
  'EXPENSE_BY_VEHICLE',
  'ALERTS_BY_SEVERITY',
  'ALERTS_BY_SOURCE',
  'CHECKLISTS_BY_RESULT',
  'VEHICLES_BY_STATUS',
  'FINES_BY_SEVERITY',
  'DRIVING_EVENTS_BY_TYPE',
] as const;
export type BreakdownDimension = (typeof BREAKDOWN_DIMENSIONS)[number];

export const BREAKDOWN_INFO: Record<BreakdownDimension, { unit: 'CURRENCY' | 'COUNT'; /** Foto de hoy (no depende del período). */ snapshot: boolean; /** Las claves son nombres (grupo, móvil), no códigos traducibles. */ named: boolean }> = {
  EXPENSE_BY_CATEGORY: { unit: 'CURRENCY', snapshot: false, named: false },
  EXPENSE_BY_GROUP: { unit: 'CURRENCY', snapshot: false, named: true },
  EXPENSE_BY_VEHICLE: { unit: 'CURRENCY', snapshot: false, named: true },
  ALERTS_BY_SEVERITY: { unit: 'COUNT', snapshot: false, named: false },
  ALERTS_BY_SOURCE: { unit: 'COUNT', snapshot: false, named: false },
  CHECKLISTS_BY_RESULT: { unit: 'COUNT', snapshot: false, named: false },
  VEHICLES_BY_STATUS: { unit: 'COUNT', snapshot: true, named: false },
  FINES_BY_SEVERITY: { unit: 'COUNT', snapshot: false, named: false },
  DRIVING_EVENTS_BY_TYPE: { unit: 'COUNT', snapshot: false, named: false },
};

export interface BreakdownSlice {
  /** Código (categoría, gravedad…), id de grupo/móvil, 'NONE' (sin grupo / gasto general) u 'OTHER' (el resto). */
  key: string;
  /** Nombre del grupo o móvil (solo dimensiones con nombre). */
  label: string | null;
  value: number;
}

/**
 * Máximo de porciones de una torta. Más de 6 no se distinguen: las menores se juntan en "Otros"
 * (regla habitual de visualización de datos; para comparar muchas categorías conviene barras).
 */
export const BREAKDOWN_MAX_SLICES = 6;

/** Ordena de mayor a menor, descarta ceros/negativos y junta las menores en 'OTHER'. */
export function topSlices(slices: readonly BreakdownSlice[], max: number = BREAKDOWN_MAX_SLICES): BreakdownSlice[] {
  const sorted = slices.filter((s) => s.value > 0).sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
  if (sorted.length <= max) return sorted;
  const head = sorted.slice(0, max - 1);
  const rest = sorted.slice(max - 1).reduce((n, s) => n + s.value, 0);
  return [...head, { key: 'OTHER', label: null, value: Math.round(rest * 100) / 100 }];
}

export interface KpiWidget {
  id: string;
  type: KpiWidgetType;
  title: string | null;
  width: (typeof KPI_WIDGET_WIDTHS)[number];
  /** KPI que muestra (vacío = todos). BAR y TREND usan el primero. */
  definitionIds: string[];
  /** Supervisores que muestra (vacío = todos). En BREAKDOWN: vacío = toda la empresa; si hay, el primero (su zona). */
  supervisorIds: string[];
  /** Solo TREND: cuántos períodos hacia atrás. */
  periods: number;
  /** STATUS_DONUT y BREAKDOWN: torta, dona o barras. Dashboards guardados antes no lo traen (= DONUT). */
  chart?: KpiChartKind;
  /** Solo BREAKDOWN: qué dato se reparte. */
  dimension?: BreakdownDimension | null;
  /** Solo BREAKDOWN: período que suma (semana, mes o trimestre en curso). */
  period?: KpiPeriod;
}

export const KPI_DASHBOARD_LIMITS = { widgets: 20, ids: 30, periods: { min: 2, max: 12 } } as const;

/**
 * Dashboard inicial (hasta que la persona lo cambie). Sigue lo que muestran los software de
 * flotas más usados: arriba el estado general (cumplimiento), luego en qué se va la plata y
 * qué está fallando, y al final el detalle por supervisor.
 */
export function defaultKpiDashboard(role: 'ADMIN' | 'SUBADMIN'): KpiWidget[] {
  const w = (id: string, type: KpiWidgetType, width: KpiWidget['width'] = 'FULL', extra: Partial<KpiWidget> = {}): KpiWidget => ({ id, type, title: null, width, definitionIds: [], supervisorIds: [], periods: 6, ...extra });
  const pie = (id: string, dimension: BreakdownDimension, chart: KpiChartKind = 'DONUT') => w(id, 'BREAKDOWN', 'HALF', { chart, dimension, period: 'MONTHLY' });
  return role === 'ADMIN'
    ? [
        w('summary', 'SUMMARY'),
        w('status', 'STATUS_DONUT', 'HALF', { chart: 'DONUT' }),
        pie('expenses', 'EXPENSE_BY_CATEGORY'),
        pie('clients', 'EXPENSE_BY_GROUP'),
        pie('alerts', 'ALERTS_BY_SEVERITY'),
        w('table', 'SUPERVISOR_TABLE'),
        w('cards', 'SCORECARDS'),
      ]
    : [w('status', 'STATUS_DONUT', 'HALF', { chart: 'DONUT' }), pie('expenses', 'EXPENSE_BY_CATEGORY'), w('cards', 'SCORECARDS'), pie('alerts', 'ALERTS_BY_SEVERITY'), pie('vehicles', 'VEHICLES_BY_STATUS')];
}

/** Ejemplos para crear un KPI con un clic en el constructor. */
export const KPI_PRESETS: readonly { key: string; metric: KpiMetric; normalizer: KpiNormalizer; period: KpiPeriod; filters: KpiFilters; target: number }[] = [
  { key: 'monthly_budget', metric: 'EXPENSE_TOTAL', normalizer: 'NONE', period: 'MONTHLY', filters: {}, target: 5_000_000 },
  { key: 'fuel_per_vehicle', metric: 'EXPENSE_TOTAL', normalizer: 'PER_VEHICLE', period: 'MONTHLY', filters: { expenseCategories: ['FUEL'] }, target: 600_000 },
  { key: 'cost_per_km', metric: 'COST_PER_KM', normalizer: 'NONE', period: 'MONTHLY', filters: {}, target: 450 },
  { key: 'checklist_compliance', metric: 'CHECKLIST_COMPLIANCE', normalizer: 'NONE', period: 'MONTHLY', filters: { workDays: [...DEFAULT_WORK_DAYS] }, target: 95 },
  { key: 'critical_alerts_open', metric: 'ALERTS_OPEN', normalizer: 'NONE', period: 'WEEKLY', filters: { alertSeverities: ['CRITICAL'] }, target: 0 },
  { key: 'resolution_time', metric: 'ALERT_RESOLUTION_HOURS', normalizer: 'NONE', period: 'MONTHLY', filters: {}, target: 48 },
  { key: 'expired_documents', metric: 'EXPIRED_DOCUMENTS', normalizer: 'NONE', period: 'MONTHLY', filters: { includeLicenses: true }, target: 0 },
  { key: 'fines_per_100km', metric: 'FINES_COUNT', normalizer: 'PER_100_KM', period: 'QUARTERLY', filters: {}, target: 0.05 },
];
