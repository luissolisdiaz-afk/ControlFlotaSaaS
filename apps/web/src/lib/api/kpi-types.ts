/**
 * Tipos de los KPI de supervisores (GET/POST /kpis/...). Las constantes y reglas vienen de la
 * API (`@kpis/kpi-rules`) para que la web y el backend calculen igual.
 */
import type { KpiDirection, KpiFilters, KpiMetric, KpiMetricInfo, KpiNormalizer, KpiPeriod, KpiPeriodRange, KpiStatus, KpiUnit, KpiWidget, KpiWidgetType, KPI_PRESETS } from '@kpis/kpi-rules';
import type { UUID } from './types';

export type { KpiDirection, KpiFilters, KpiMetric, KpiNormalizer, KpiPeriod, KpiStatus, KpiUnit, KpiWidget, KpiWidgetType };

export interface KpiCatalog {
  metrics: (KpiMetricInfo & { metric: KpiMetric })[];
  presets: typeof KPI_PRESETS;
}

export interface KpiAssignment {
  id: UUID;
  supervisorId: UUID;
  supervisorName: string;
  /** NULL = todo el alcance del supervisor. */
  groupId: UUID | null;
  groupName: string | null;
  target: number;
}

export interface KpiDefinition {
  id: UUID;
  name: string;
  description: string | null;
  metric: KpiMetric;
  unit: KpiUnit;
  filters: KpiFilters;
  normalizer: KpiNormalizer;
  direction: KpiDirection;
  period: KpiPeriod;
  tolerancePct: number;
  defaultTarget: number | null;
  createdAt: string;
  assignments: KpiAssignment[];
}

export interface KpiDefinitionInput {
  name: string;
  description?: string | null;
  metric: KpiMetric;
  filters?: KpiFilters;
  normalizer?: KpiNormalizer;
  direction?: KpiDirection;
  period?: KpiPeriod;
  tolerancePct?: number;
  defaultTarget?: number | null;
}

export interface KpiAssignmentInput {
  supervisorId: UUID;
  groupId?: UUID | null;
  target: number;
}

export type KpiNoDataReason = 'future_period' | 'no_history' | 'no_activity';

export interface KpiResult {
  assignmentId: UUID;
  definitionId: UUID;
  definitionName: string;
  metric: KpiMetric;
  unit: KpiUnit;
  normalizer: KpiNormalizer;
  direction: KpiDirection;
  tolerancePct: number;
  supervisorId: UUID;
  supervisorName: string;
  groupId: UUID | null;
  groupName: string | null;
  period: KpiPeriodRange & { current: boolean };
  target: number;
  value: number | null;
  projected: number | null;
  status: KpiStatus;
  progressPct: number | null;
  inProgress: boolean;
  noDataReason: KpiNoDataReason | null;
}

export interface KpiSupervisorSummary {
  supervisorId: UUID;
  name: string;
  groups: string[];
  total: number;
  met: number;
  atRisk: number;
  missed: number;
  noData: number;
  /** % de cumplimiento (en riesgo vale la mitad). NULL sin KPI con datos. */
  score: number | null;
}

export interface KpiResults {
  date: string;
  today: string;
  currency: string;
  supervisors: KpiSupervisorSummary[];
  results: KpiResult[];
}

export interface KpiHistory {
  assignmentId: UUID;
  definitionId: UUID;
  definitionName: string;
  supervisorId: UUID;
  supervisorName: string;
  groupName: string | null;
  unit: KpiUnit;
  currency: string;
  points: { period: KpiPeriodRange & { current: boolean }; value: number | null; projected: number | null; target: number; status: KpiStatus }[];
}

export interface KpiDashboardLayout {
  widgets: KpiWidget[];
  /** false = dashboard inicial (nadie lo armó todavía). */
  custom: boolean;
  updatedAt: string | null;
  /** Solo supervisores: el gerente le permite armar su propio sub-dashboard. */
  allowCustom: boolean;
  /** Su sub-dashboard (null si no está habilitado). */
  customWidgets: KpiWidget[] | null;
}

/** Dashboard que el gerente le entrega a un supervisor. */
export interface KpiSupervisorDashboard extends KpiDashboardLayout {
  supervisorId: UUID;
}
