/**
 * Detección de movimiento sobre lecturas GPS normalizadas (iguales para todos los proveedores).
 * Un salto aislado del GPS no cuenta: hace falta alejarse del punto de referencia, que suba el
 * kilometraje o dos lecturas seguidas con velocidad.
 */
import { haversineM } from '../common/geo';

export interface Reading {
  latitude: number;
  longitude: number;
  recordedAt: Date;
  speedKph: number | null;
  odometerKm: number | null;
}

/** Umbrales de movimiento; cada empresa los ajusta en `settings.gpsRules`. */
export interface MovementThresholds {
  /** Distancia desde el punto de referencia que cuenta como desplazamiento (m). */
  distanceM: number;
  /** Aumento del kilometraje del equipo que cuenta como desplazamiento (km). */
  odometerKm: number;
  /** Velocidad que, sostenida, cuenta como movimiento (km/h). */
  speedKph: number;
  /** Lecturas seguidas sobre `speedKph` necesarias (1 = basta una). */
  consecutiveReadings: number;
}

export const DEFAULT_MOVEMENT: MovementThresholds = { distanceM: 300, odometerKm: 0.5, speedKph: 10, consecutiveReadings: 2 };

/**
 * Hora de la primera lectura en la que el vehículo se movió respecto de `readings[0]`
 * (la referencia), o null si no se movió. Las lecturas deben venir ordenadas por hora.
 */
export function firstMovementAt(readings: Reading[], t: MovementThresholds = DEFAULT_MOVEMENT): Date | null {
  const ref = readings[0];
  if (!ref) return null;
  let fast = (ref.speedKph ?? 0) > t.speedKph ? 1 : 0;
  for (let i = 1; i < readings.length; i++) {
    const r = readings[i]!;
    if (haversineM(ref.latitude, ref.longitude, r.latitude, r.longitude) > t.distanceM) return r.recordedAt;
    if (ref.odometerKm !== null && r.odometerKm !== null && r.odometerKm - ref.odometerKm >= t.odometerKm) return r.recordedAt;
    fast = (r.speedKph ?? 0) > t.speedKph ? fast + 1 : 0;
    if (fast >= Math.max(1, t.consecutiveReadings)) return r.recordedAt;
  }
  return null;
}
