import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeDriverScore,
  DEFAULT_DRIVER_SCORING_RULES as R,
  driverScoringRulesOf,
  foldSpeeding,
  scoreBand,
  scoringRulesProblems,
  speedingLevel,
  speedThreshold,
  tripKm,
  type DriverPeriodData,
} from './scoring';

const base: DriverPeriodData = { gpsKm: 1000, totalKm: 1000, speeding: [], harshCount: 0, fines: [] };
const at = (s: string) => new Date(`2026-11-20T${s}Z`);

describe('puntaje de conductores', () => {
  it('sin eventos ni multas obtiene 100', () => {
    const r = computeDriverScore(base, R);
    assert.equal(r.score, 100);
    assert.equal(r.band, 'EXCELLENT');
  });

  it('la velocidad se pondera por gravedad y se normaliza por 100 km', () => {
    // 1.000 km, 10 episodios graves (6 pts) = 60 pts → 6 pts/100 km × 10 = 60 → subpuntaje 40
    const speeding = Array.from({ length: 10 }, () => ({ maxSpeedKph: 125, limitKph: 100 }));
    const r = computeDriverScore({ ...base, speeding }, R);
    assert.equal(r.speedingByLevel.SEVERE, 10);
    assert.equal(r.factors.speeding.score, 40);
    assert.equal(r.factors.speeding.per100Km, 6);
    // (45×40 + 25×100 + 30×100) / 100 = 73
    assert.equal(r.score, 73);
    assert.equal(r.band, 'FAIR');
    // El mismo número de episodios en el doble de km pesa la mitad.
    assert.equal(computeDriverScore({ ...base, gpsKm: 2000, speeding }, R).factors.speeding.score, 70);
  });

  it('las multas restan puntos según la gravedad', () => {
    const r = computeDriverScore({ ...base, fines: [{ severity: 'GRAVISIMA' }, { severity: 'LEVE' }] }, R);
    assert.equal(r.factors.fines.score, 45);
    assert.equal(r.factors.fines.points, 55);
    assert.equal(r.score, Math.round((45 * 100 + 25 * 100 + 30 * 45) / 100));
  });

  it('con pocos km no hay puntaje, salvo que la empresa evalúe solo multas', () => {
    const few = { ...base, gpsKm: 40 };
    const r = computeDriverScore(few, R);
    assert.equal(r.score, null);
    assert.equal(r.reason, 'insufficient_km');
    assert.equal(r.factors.fines.score, 100);
    const onlyFines = { ...R, weights: { speeding: 0, harsh: 0, fines: 100 } };
    assert.equal(computeDriverScore({ ...few, fines: [{ severity: 'GRAVE' }] }, onlyFines).score, 75);
  });

  it('un factor con peso 0 no cuenta y los pesos se normalizan', () => {
    const rules = { ...R, weights: { speeding: 1, harsh: 0, fines: 1 } };
    const r = computeDriverScore({ ...base, harshCount: 500, fines: [{ severity: 'GRAVE' }] }, rules);
    assert.equal(r.factors.harsh.score, null);
    assert.equal(r.score, Math.round((100 + 75) / 2));
    assert.equal(r.factors.speeding.share, 0.5);
  });

  it('nunca baja de 1', () => {
    const fines = Array.from({ length: 5 }, () => ({ severity: 'GRAVISIMA' as const }));
    const speeding = Array.from({ length: 500 }, () => ({ maxSpeedKph: 150, limitKph: 90 }));
    assert.equal(computeDriverScore({ ...base, fines, speeding, harshCount: 900 }, R).score, 1);
  });

  it('gravedad del exceso y bandas', () => {
    assert.equal(speedingLevel(R, 108, 100), 'LIGHT');
    assert.equal(speedingLevel(R, 110, 100), 'MEDIUM');
    assert.equal(speedingLevel(R, 120, 100), 'SEVERE');
    assert.equal(speedingLevel(R, null, null), 'MEDIUM');
    assert.deepEqual([scoreBand(90), scoreBand(89), scoreBand(75), scoreBand(60), scoreBand(59)], ['EXCELLENT', 'GOOD', 'GOOD', 'FAIR', 'RISK']);
    assert.deepEqual(speedThreshold(R, 'CARGO_TRUCK'), { limitKph: 90, thresholdKph: 95 });
  });

  it('lee la configuración guardada encima de los valores por defecto', () => {
    const r = driverScoringRulesOf({ driverScoring: { weights: { fines: 60 }, speedLimitKph: { BUS: 80 }, minKm: 'x' } });
    assert.deepEqual(r.weights, { speeding: 45, harsh: 25, fines: 60 });
    assert.equal(r.speedLimitKph.BUS, 80);
    assert.equal(r.speedLimitKph.PICKUP, 100);
    assert.equal(r.minKm, R.minKm);
    assert.deepEqual(scoringRulesProblems({ ...R, weights: { speeding: 0, harsh: 0, fines: 0 }, severeOverKph: 5 }), ['weights_all_zero', 'severe_not_above_medium']);
  });

  it('km de una ruta descartan odómetros incoherentes', () => {
    assert.equal(tripKm(1000, 1250), 250);
    assert.equal(tripKm(1000, null), 0);
    assert.equal(tripKm(1000, 900), 0);
    assert.equal(tripKm(0, 50_000), 0);
  });
});

describe('detección de episodios de velocidad', () => {
  const r = (t: string, speedKph: number | null) => ({ recordedAt: at(t), speedKph });

  it('agrupa lecturas consecutivas sobre el umbral y corta con una lectura normal', () => {
    const { created, updated } = foldSpeeding([r('10:00:00', 80), r('10:02:00', 110), r('10:04:00', 118), r('10:06:00', 90), r('10:08:00', 112)], 105);
    assert.equal(updated, null);
    assert.equal(created.length, 2);
    assert.deepEqual(created[0], { startedAt: at('10:02:00'), endedAt: at('10:04:00'), maxSpeedKph: 118, readings: 2 });
    assert.equal(created[1]!.readings, 1);
  });

  it('un hueco largo separa episodios', () => {
    const { created } = foldSpeeding([r('10:00:00', 120), r('10:10:00', 120)], 105);
    assert.equal(created.length, 2);
  });

  it('continúa el episodio abierto del lote anterior y es idempotente ante reenvíos', () => {
    const open = { startedAt: at('10:00:00'), endedAt: at('10:02:00'), maxSpeedKph: 115, readings: 2 };
    const first = foldSpeeding([r('10:02:00', 115), r('10:04:00', 121)], 105, open);
    assert.equal(first.created.length, 0);
    assert.deepEqual(first.updated, { startedAt: at('10:00:00'), endedAt: at('10:04:00'), maxSpeedKph: 121, readings: 3 });
    // Reenvío del mismo lote: nada cambia.
    const again = foldSpeeding([r('10:02:00', 115), r('10:04:00', 121)], 105, first.updated);
    assert.equal(again.updated, null);
    assert.equal(again.created.length, 0);
  });

  it('ignora lecturas sin velocidad', () => {
    assert.equal(foldSpeeding([r('10:00:00', null)], 105).created.length, 0);
  });
});
