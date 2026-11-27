import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { firstMovementAt, type Reading } from './movement';
import { matchUnitToVehicle, nameContainsPlate, normalizePlate } from './plate-match';

describe('vinculación por patente', () => {
  it('normaliza separadores, acentos y minúsculas', () => {
    assert.equal(normalizePlate('bb·cl-45'), 'BBCL45');
    assert.equal(normalizePlate(' Ñandú 12 '), 'NANDU12');
  });

  it('encuentra la patente dentro del nombre de la unidad', () => {
    assert.ok(nameContainsPlate('Camión 12 - BB·CL·45', 'BBCL-45'));
    assert.ok(nameContainsPlate('bbcl 45 (Juan)', 'BBCL45'));
    assert.ok(!nameContainsPlate('Camión 12', 'BBCL45'));
    // Patentes demasiado cortas no se comparan.
    assert.ok(!nameContainsPlate('Unidad 1234', '1234'));
  });

  it('marca como ambiguo cuando coinciden dos vehículos', () => {
    const vehicles = [
      { id: 'a', identifier: 'ABCD12' },
      { id: 'b', identifier: 'BCD12' },
      { id: 'c', identifier: 'XYZW99' },
    ];
    assert.deepEqual(matchUnitToVehicle('Furgón ABCD-12', vehicles), { match: null, ambiguous: true });
    assert.equal(matchUnitToVehicle('XYZW 99', vehicles).match?.id, 'c');
    assert.deepEqual(matchUnitToVehicle('Sin patente', vehicles), { match: null, ambiguous: false });
  });
});

describe('detección de movimiento', () => {
  const t0 = Date.parse('2026-11-26T10:00:00Z');
  const r = (min: number, lat: number, speed: number | null = null, odo: number | null = null): Reading => ({
    latitude: lat,
    longitude: -70.65,
    recordedAt: new Date(t0 + min * 60_000),
    speedKph: speed,
    odometerKm: odo,
  });

  it('detenido: deriva pequeña y un pico de velocidad aislado no cuentan', () => {
    assert.equal(firstMovementAt([r(0, -33.45), r(5, -33.4501), r(10, -33.45, 40), r(15, -33.4502, 0)]), null);
    assert.equal(firstMovementAt([]), null);
  });

  it('se movió por distancia, kilometraje o velocidad sostenida', () => {
    // ~550 m al norte.
    assert.equal(firstMovementAt([r(0, -33.45), r(5, -33.445)])?.getTime(), t0 + 5 * 60_000);
    assert.equal(firstMovementAt([r(0, -33.45, null, 1000), r(5, -33.45, null, 1000.6)])?.getTime(), t0 + 5 * 60_000);
    assert.equal(firstMovementAt([r(0, -33.45), r(1, -33.45, 25), r(2, -33.4505, 30)])?.getTime(), t0 + 2 * 60_000);
  });
});

describe('umbrales configurables', () => {
  const t0 = Date.parse('2026-11-26T10:00:00Z');
  const at = (min: number, lat: number, speed: number | null = null): Reading => ({ latitude: lat, longitude: -70.65, recordedAt: new Date(t0 + min * 60_000), speedKph: speed, odometerKm: null });

  it('respeta distancia, velocidad y lecturas seguidas de la empresa', () => {
    const drift = [at(0, -33.45), at(5, -33.4485)]; // ~170 m
    assert.equal(firstMovementAt(drift), null);
    assert.ok(firstMovementAt(drift, { distanceM: 100, odometerKm: 0.5, speedKph: 10, consecutiveReadings: 2 }));
    const oneSpike = [at(0, -33.45), at(1, -33.45, 25)];
    assert.equal(firstMovementAt(oneSpike), null);
    assert.ok(firstMovementAt(oneSpike, { distanceM: 300, odometerKm: 0.5, speedKph: 10, consecutiveReadings: 1 }));
    assert.equal(firstMovementAt(oneSpike, { distanceM: 300, odometerKm: 0.5, speedKph: 30, consecutiveReadings: 1 }), null);
  });
});
