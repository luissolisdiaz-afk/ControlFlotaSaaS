/**
 * Evaluación de conductores (puntaje 1-100). Mismo contrato que `/driver-scoring` de la API
 * (apps/api/src/driver-scoring); el cálculo es el mismo archivo que usa la API (@scoring).
 */
import type { DriverScoreResult, DriverScoringRules, DrivingEventType, FineCategory, FineSeverity, FineStatus, SpeedingLevel } from '@scoring/scoring';
import type { UUID } from './types';

export type { DriverScoreResult, DriverScoringRules, DrivingEventType, FactorResult, FineCategory, FineSeverity, FineStatus, ScoreBand, SpeedingLevel } from '@scoring/scoring';
export { DEFAULT_DRIVER_SCORING_RULES, DEFAULT_FINE_SEVERITY, DRIVING_EVENT_TYPES, FINE_CATEGORIES, FINE_SEVERITIES, FINE_STATUSES, SCORING_LIMITS, SCORING_VEHICLE_TYPES, SCORING_FEATURE, scoreBand } from '@scoring/scoring';

export interface ScoringPeriod {
  /** YYYY-MM-DD (zona horaria de la empresa, ambos inclusive) */
  from: string;
  to: string;
  /** Desde cuándo cuentan las multas */
  finesFrom: string;
}

export interface DriverScoreRow extends DriverScoreResult {
  driverId: UUID;
  name: string;
  nationalId: string | null;
  isActive: boolean;
  previousScore: number | null;
  /** Diferencia contra el período anterior de igual largo */
  delta: number | null;
  maxSpeedKph: number | null;
  lastEventAt: string | null;
}

export interface ScoringSummary {
  drivers: number;
  average: number | null;
  excellent: number;
  good: number;
  fair: number;
  risk: number;
  noData: number;
  /** Eventos del período sin conductor (sin ruta ni asignación única) */
  unattributedEvents: number;
}

export type DriverScoringOverview =
  | { enabled: false; feature: string; planName: string }
  | { enabled: true; feature: string; period: ScoringPeriod; rules: DriverScoringRules; summary: ScoringSummary; drivers: DriverScoreRow[] };

export interface DrivingEvent {
  id: UUID;
  type: DrivingEventType;
  source: 'GPS_SPEED' | 'PROVIDER_ALARM';
  vehicleId: UUID;
  vehicleIdentifier: string;
  driverId: UUID | null;
  driverName: string | null;
  tripId: UUID | null;
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
  latitude: number;
  longitude: number;
  maxSpeedKph: number | null;
  limitKph: number | null;
  level: SpeedingLevel | null;
  dismissedAt: string | null;
  dismissedByName: string | null;
  dismissReason: string | null;
}

export interface TrafficFine {
  id: UUID;
  vehicleId: UUID;
  vehicleIdentifier: string;
  driverId: UUID | null;
  driverName: string | null;
  /** El sistema lo propuso (ruta de ese momento) y nadie lo cambió */
  driverAutoAssigned: boolean;
  occurredAt: string;
  category: FineCategory;
  severity: FineSeverity;
  status: FineStatus;
  ticketNumber: string | null;
  authority: string | null;
  location: string | null;
  amount: number | null;
  currency: string;
  description: string | null;
  createdByName: string | null;
  createdAt: string;
}

export interface DriverScoreDetail {
  driver: { id: UUID; name: string; nationalId: string | null; isActive: boolean; licenseClass: string | null; licenseExpiresAt: string | null };
  period: ScoringPeriod;
  rules: DriverScoringRules;
  score: DriverScoreResult & { maxSpeedKph: number | null };
  trend: { month: string; score: number | null; gpsKm: number; events: number; fines: number }[];
  events: DrivingEvent[];
  fines: TrafficFine[];
}

export interface DriverScoringSettings {
  enabled: boolean;
  feature: string;
  planName: string;
  rules: DriverScoringRules;
}

export interface ScoringPeriodFilter {
  from?: string;
  to?: string;
}

export interface DrivingEventFilter extends ScoringPeriodFilter {
  driverId?: UUID;
  vehicleId?: UUID;
  type?: DrivingEventType;
  unattributed?: boolean;
  limit?: number;
}

export interface FineFilter extends ScoringPeriodFilter {
  driverId?: UUID;
  vehicleId?: UUID;
  status?: FineStatus;
  limit?: number;
}

export interface DrivingEventPatch {
  dismissed?: boolean;
  reason?: string | null;
  driverId?: UUID | null;
}

export interface FineInput {
  vehicleId: UUID;
  /** null = el conductor de la ruta de ese momento */
  driverId: UUID | null;
  occurredAt: string;
  category: FineCategory;
  severity: FineSeverity;
  status?: FineStatus;
  ticketNumber: string | null;
  authority: string | null;
  location: string | null;
  amount: number | null;
  description: string | null;
}

export type FinePatch = Partial<Omit<FineInput, 'vehicleId'>>;

export interface FineDriverSuggestion {
  driverId: UUID | null;
  driverName: string | null;
  tripId: UUID | null;
  source: 'trip' | 'assignment' | null;
}
