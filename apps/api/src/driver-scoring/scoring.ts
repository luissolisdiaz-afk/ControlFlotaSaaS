/**
 * Evaluación de conductores: puntaje de 1 a 100 según la forma de manejo.
 * Módulo puro (sin dependencias): lo usan la API y el frontend (alias `@scoring`).
 *
 * Tres factores, cada uno con un subpuntaje de 0 a 100:
 * - Velocidad: episodios sobre el límite de la empresa, ponderados por cuánto se excedió,
 *   normalizados por cada 100 km recorridos (así no castiga más al que maneja más).
 * - Conducción brusca: frenadas, aceleraciones y giros bruscos que informa el GPS, por 100 km.
 * - Multas: puntos por gravedad (Ley de Tránsito: gravísima, grave, menos grave, leve) en una
 *   ventana más larga, porque son menos frecuentes. No se normalizan por kilómetros.
 *
 * Puntaje final = promedio ponderado de los factores con peso > 0 (los pesos los define cada
 * empresa), redondeado y acotado a 1..100. Si el conductor recorrió menos de `minKm` con GPS
 * en el período, los factores de manejo no son confiables y el puntaje queda en "sin datos".
 *
 * Los episodios guardan la velocidad máxima y el límite vigente al detectarlos; la gravedad
 * (leve / media / grave) y los puntos se calculan aquí con la configuración actual, así que
 * cambiar umbrales o pesos recalcula todo el historial.
 */

export const SCORING_FEATURE = 'driver_scoring';

export const DRIVING_EVENT_TYPES = ['SPEEDING', 'HARSH_BRAKING', 'HARSH_ACCELERATION', 'HARSH_CORNERING'] as const;
export type DrivingEventType = (typeof DRIVING_EVENT_TYPES)[number];
export const HARSH_EVENT_TYPES = ['HARSH_BRAKING', 'HARSH_ACCELERATION', 'HARSH_CORNERING'] as const satisfies readonly DrivingEventType[];

/** Clasificación de infracciones de la Ley de Tránsito (Ley 18.290, arts. 199 a 203). */
export const FINE_SEVERITIES = ['GRAVISIMA', 'GRAVE', 'MENOS_GRAVE', 'LEVE'] as const;
export type FineSeverity = (typeof FINE_SEVERITIES)[number];

export const FINE_CATEGORIES = ['SPEEDING', 'RED_LIGHT', 'PHONE', 'SEATBELT', 'ALCOHOL', 'PARKING', 'TOLL', 'DOCUMENTS', 'OTHER'] as const;
export type FineCategory = (typeof FINE_CATEGORIES)[number];

/** ANNULLED (anulada por el juzgado o mal asignada) no cuenta para el puntaje. */
export const FINE_STATUSES = ['PENDING', 'PAID', 'APPEALED', 'ANNULLED'] as const;
export type FineStatus = (typeof FINE_STATUSES)[number];

/** Gravedad sugerida por categoría (el usuario puede cambiarla al registrar la multa). */
export const DEFAULT_FINE_SEVERITY: Readonly<Record<FineCategory, FineSeverity>> = {
  SPEEDING: 'GRAVE',
  RED_LIGHT: 'GRAVISIMA',
  PHONE: 'GRAVE',
  SEATBELT: 'GRAVE',
  ALCOHOL: 'GRAVISIMA',
  PARKING: 'LEVE',
  TOLL: 'MENOS_GRAVE',
  DOCUMENTS: 'MENOS_GRAVE',
  OTHER: 'MENOS_GRAVE',
};

export const SCORING_VEHICLE_TYPES = ['LIGHT_VEHICLE', 'PICKUP', 'VAN', 'BUS', 'CARGO_TRUCK', 'TRACTOR_TRAILER', 'HEAVY_MACHINERY', 'MOTORCYCLE', 'OTHER'] as const;
export type ScoringVehicleType = (typeof SCORING_VEHICLE_TYPES)[number];

export type SpeedingLevel = 'LIGHT' | 'MEDIUM' | 'SEVERE';

/** Configuración por empresa (tenant.settings.driverScoring). */
export interface DriverScoringRules {
  /** Peso de cada factor (0 = no se considera). Se normalizan: no necesitan sumar 100. */
  weights: { speeding: number; harsh: number; fines: number };
  /** Días que cubre el puntaje (velocidad y conducción brusca). */
  periodDays: number;
  /** Días hacia atrás que cuentan las multas. */
  finesLookbackDays: number;
  /** Kilómetros mínimos con GPS en el período para calcular el puntaje. */
  minKm: number;
  /** Velocidad máxima de la política de la empresa por tipo de vehículo (km/h). */
  speedLimitKph: Record<ScoringVehicleType, number>;
  /** Margen sobre el límite antes de registrar un episodio (error del velocímetro / GPS). */
  speedToleranceKph: number;
  /** Exceso (sobre el límite) desde el que el episodio es "medio" y "grave". */
  mediumOverKph: number;
  severeOverKph: number;
  /** Puntos por episodio según su gravedad. */
  speedingPoints: Record<SpeedingLevel, number>;
  /** Puntos por cada evento de conducción brusca. */
  harshPoints: number;
  /** Cuánto baja el subpuntaje por cada punto cada 100 km (velocidad y conducción brusca). */
  penaltyPer100Km: number;
  /** Puntos que resta cada multa según su gravedad (sobre 100). */
  finePoints: Record<FineSeverity, number>;
}

export const DEFAULT_DRIVER_SCORING_RULES: DriverScoringRules = {
  weights: { speeding: 45, harsh: 25, fines: 30 },
  periodDays: 30,
  finesLookbackDays: 180,
  minKm: 100,
  speedLimitKph: {
    LIGHT_VEHICLE: 100,
    PICKUP: 100,
    VAN: 100,
    BUS: 90,
    CARGO_TRUCK: 90,
    TRACTOR_TRAILER: 90,
    HEAVY_MACHINERY: 40,
    MOTORCYCLE: 100,
    OTHER: 90,
  },
  speedToleranceKph: 5,
  mediumOverKph: 10,
  severeOverKph: 20,
  speedingPoints: { LIGHT: 1, MEDIUM: 3, SEVERE: 6 },
  harshPoints: 1,
  penaltyPer100Km: 10,
  finePoints: { GRAVISIMA: 50, GRAVE: 25, MENOS_GRAVE: 10, LEVE: 5 },
};

/** Límites de validación (API y formulario). */
export const SCORING_LIMITS = {
  weight: { min: 0, max: 100 },
  periodDays: { min: 7, max: 365 },
  finesLookbackDays: { min: 30, max: 730 },
  minKm: { min: 0, max: 5000 },
  speedLimitKph: { min: 20, max: 160 },
  speedToleranceKph: { min: 0, max: 30 },
  overKph: { min: 1, max: 80 },
  points: { min: 0, max: 100 },
  penaltyPer100Km: { min: 1, max: 100 },
} as const;

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
function pick<K extends string>(saved: unknown, defaults: Record<K, number>): Record<K, number> {
  const s = (saved && typeof saved === 'object' ? saved : {}) as Partial<Record<K, unknown>>;
  const out = { ...defaults };
  for (const k of Object.keys(defaults) as K[]) out[k] = num(s[k], defaults[k]);
  return out;
}

/** Reglas efectivas: lo guardado en `settings.driverScoring` encima de los valores por defecto. */
export function driverScoringRulesOf(settings: unknown): DriverScoringRules {
  const s = (((settings ?? {}) as { driverScoring?: Partial<Record<keyof DriverScoringRules, unknown>> }).driverScoring ?? {}) as Partial<
    Record<keyof DriverScoringRules, unknown>
  >;
  const d = DEFAULT_DRIVER_SCORING_RULES;
  return {
    weights: pick(s.weights, d.weights),
    periodDays: num(s.periodDays, d.periodDays),
    finesLookbackDays: num(s.finesLookbackDays, d.finesLookbackDays),
    minKm: num(s.minKm, d.minKm),
    speedLimitKph: pick(s.speedLimitKph, d.speedLimitKph),
    speedToleranceKph: num(s.speedToleranceKph, d.speedToleranceKph),
    mediumOverKph: num(s.mediumOverKph, d.mediumOverKph),
    severeOverKph: num(s.severeOverKph, d.severeOverKph),
    speedingPoints: pick(s.speedingPoints, d.speedingPoints),
    harshPoints: num(s.harshPoints, d.harshPoints),
    penaltyPer100Km: num(s.penaltyPer100Km, d.penaltyPer100Km),
    finePoints: pick(s.finePoints, d.finePoints),
  };
}

/** Problemas de coherencia que la validación por campo no detecta. */
export function scoringRulesProblems(r: DriverScoringRules): string[] {
  const problems: string[] = [];
  if (r.weights.speeding + r.weights.harsh + r.weights.fines <= 0) problems.push('weights_all_zero');
  if (r.severeOverKph <= r.mediumOverKph) problems.push('severe_not_above_medium');
  return problems;
}

/** Velocidad desde la que se registra un episodio para un tipo de vehículo. */
export function speedThreshold(rules: DriverScoringRules, type: ScoringVehicleType): { limitKph: number; thresholdKph: number } {
  const limitKph = rules.speedLimitKph[type] ?? DEFAULT_DRIVER_SCORING_RULES.speedLimitKph.OTHER;
  return { limitKph, thresholdKph: limitKph + rules.speedToleranceKph };
}

/** Gravedad de un episodio de velocidad según cuánto superó el límite. */
export function speedingLevel(rules: Pick<DriverScoringRules, 'mediumOverKph' | 'severeOverKph'>, maxSpeedKph: number | null, limitKph: number | null): SpeedingLevel {
  // Alarma de exceso del proveedor sin velocidad: se considera media.
  if (maxSpeedKph === null || limitKph === null) return 'MEDIUM';
  const over = maxSpeedKph - limitKph;
  if (over >= rules.severeOverKph) return 'SEVERE';
  if (over >= rules.mediumOverKph) return 'MEDIUM';
  return 'LIGHT';
}

export type ScoreBand = 'EXCELLENT' | 'GOOD' | 'FAIR' | 'RISK';
export function scoreBand(score: number): ScoreBand {
  if (score >= 90) return 'EXCELLENT';
  if (score >= 75) return 'GOOD';
  if (score >= 60) return 'FAIR';
  return 'RISK';
}

/** Lo que se sabe de un conductor en el período (ya excluidos eventos descartados y multas anuladas). */
export interface DriverPeriodData {
  /** Km de rutas terminadas en vehículos con GPS (base de los factores de manejo). */
  gpsKm: number;
  /** Km de todas sus rutas terminadas (informativo). */
  totalKm: number;
  speeding: readonly { maxSpeedKph: number | null; limitKph: number | null }[];
  harshCount: number;
  fines: readonly { severity: FineSeverity }[];
}

export interface FactorResult {
  /** 0..100; null si no aplica (peso 0 o datos insuficientes). */
  score: number | null;
  /** Peso configurado. */
  weight: number;
  /** Peso real en el puntaje final (0..1). */
  share: number;
  count: number;
  points: number;
  /** Puntos cada 100 km (solo velocidad y conducción brusca). */
  per100Km: number | null;
}

export interface DriverScoreResult {
  /** 1..100, o null si no hay datos suficientes. */
  score: number | null;
  band: ScoreBand | null;
  reason: 'insufficient_km' | null;
  gpsKm: number;
  totalKm: number;
  speedingByLevel: Record<SpeedingLevel, number>;
  factors: { speeding: FactorResult; harsh: FactorResult; fines: FactorResult };
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export function computeDriverScore(data: DriverPeriodData, rules: DriverScoringRules): DriverScoreResult {
  const km = Math.max(0, data.gpsKm);
  const drivingWeight = rules.weights.speeding + rules.weights.harsh;
  const insufficient = drivingWeight > 0 && km < Math.max(rules.minKm, 1);

  const byLevel: Record<SpeedingLevel, number> = { LIGHT: 0, MEDIUM: 0, SEVERE: 0 };
  for (const e of data.speeding) byLevel[speedingLevel(rules, e.maxSpeedKph, e.limitKph)]++;
  const speedingPts = byLevel.LIGHT * rules.speedingPoints.LIGHT + byLevel.MEDIUM * rules.speedingPoints.MEDIUM + byLevel.SEVERE * rules.speedingPoints.SEVERE;
  const harshPts = data.harshCount * rules.harshPoints;
  const finePts = data.fines.reduce((sum, f) => sum + (rules.finePoints[f.severity] ?? 0), 0);

  const per100 = (pts: number) => (km > 0 ? (pts / km) * 100 : null);
  const drivingScore = (pts: number) => {
    const p = per100(pts);
    return p === null ? 100 : clamp(100 - p * rules.penaltyPer100Km, 0, 100);
  };

  const factor = (weight: number, applicable: boolean, score: number, count: number, points: number, perKm: number | null): FactorResult => ({
    score: weight > 0 && applicable ? round1(score) : null,
    weight,
    share: 0,
    count,
    points,
    per100Km: perKm === null ? null : round1(perKm),
  });

  const factors = {
    speeding: factor(rules.weights.speeding, !insufficient, drivingScore(speedingPts), data.speeding.length, speedingPts, per100(speedingPts)),
    harsh: factor(rules.weights.harsh, !insufficient, drivingScore(harshPts), data.harshCount, harshPts, per100(harshPts)),
    fines: factor(rules.weights.fines, true, clamp(100 - finePts, 0, 100), data.fines.length, finePts, null),
  };

  let score: number | null = null;
  if (!insufficient) {
    const active = Object.values(factors).filter((f) => f.score !== null);
    const total = active.reduce((s, f) => s + f.weight, 0);
    if (total > 0) {
      for (const f of active) f.share = round1((f.weight / total) * 1000) / 1000;
      score = clamp(Math.round(active.reduce((s, f) => s + f.weight * (f.score as number), 0) / total), 1, 100);
    }
  }

  return {
    score,
    band: score === null ? null : scoreBand(score),
    reason: insufficient ? 'insufficient_km' : null,
    gpsKm: round1(km),
    totalKm: round1(Math.max(0, data.totalKm)),
    speedingByLevel: byLevel,
    factors,
  };
}

/** Km de una ruta terminada; descarta odómetros incoherentes (más de 3.000 km en una ruta). */
export function tripKm(startOdometerKm: number, endOdometerKm: number | null): number {
  if (endOdometerKm === null) return 0;
  const d = endOdometerKm - startOdometerKm;
  return d > 0 && d <= 3000 ? d : 0;
}

// --- Detección de episodios de velocidad -------------------------------------------------------

/** Dos lecturas sobre el límite separadas por más que esto son episodios distintos. */
export const SPEEDING_MERGE_GAP_SECONDS = 180;

export interface SpeedReading {
  recordedAt: Date;
  speedKph: number | null;
}

export interface SpeedingEpisode {
  startedAt: Date;
  endedAt: Date;
  maxSpeedKph: number;
  readings: number;
}

/**
 * Agrupa lecturas (de UN vehículo, en cualquier orden) en episodios sobre `thresholdKph`.
 * Una lectura bajo el umbral o un hueco mayor a `SPEEDING_MERGE_GAP_SECONDS` cierra el episodio.
 * `open` es el último episodio guardado del vehículo: si la primera lectura lo continúa, se extiende.
 */
export function foldSpeeding(
  readings: readonly SpeedReading[],
  thresholdKph: number,
  open: SpeedingEpisode | null = null,
): { updated: SpeedingEpisode | null; created: SpeedingEpisode[] } {
  const sorted = [...readings]
    .filter((r) => r.speedKph !== null && Number.isFinite(r.speedKph))
    .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
  const openCopy: SpeedingEpisode | null = open ? { ...open } : null;
  let current: SpeedingEpisode | null = openCopy;
  let touched = false;
  const created: SpeedingEpisode[] = [];
  const gapMs = SPEEDING_MERGE_GAP_SECONDS * 1000;

  for (const r of sorted) {
    const t = r.recordedAt.getTime();
    const speed = r.speedKph as number;
    const over = speed > thresholdKph;
    // Lectura dentro de un episodio ya conocido (reenvío del proveedor): solo puede subir la máxima.
    const inside = [openCopy, ...created].find((e) => e && t >= e.startedAt.getTime() && t <= e.endedAt.getTime());
    if (inside) {
      if (over && speed > inside.maxSpeedKph) {
        inside.maxSpeedKph = speed;
        if (inside === openCopy) touched = true;
      }
      continue;
    }
    if (!over) {
      if (current && t > current.endedAt.getTime()) current = null;
      continue;
    }
    if (current && t > current.endedAt.getTime() && t - current.endedAt.getTime() <= gapMs) {
      current.endedAt = r.recordedAt;
      current.maxSpeedKph = Math.max(current.maxSpeedKph, speed);
      current.readings++;
      if (current === openCopy) touched = true;
      continue;
    }
    // Después de un hueco (o anterior al episodio abierto, si llegó tarde): episodio nuevo.
    current = { startedAt: r.recordedAt, endedAt: r.recordedAt, maxSpeedKph: speed, readings: 1 };
    created.push(current);
  }
  return { updated: touched ? openCopy : null, created };
}
