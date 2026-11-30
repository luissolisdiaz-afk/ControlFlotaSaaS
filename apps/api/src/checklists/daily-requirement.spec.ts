import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_GPS_RULES } from '../common/serialize';
import { boxDiagonalM, checklistDay, checklistRulesOf, DEFAULT_CHECKLIST_RULES, isoWeekday, movedToday, pendingChecklists, type PendingInput, type VehicleActivity } from './daily-requirement';

const SUNDAY = '2026-11-29';
const MONDAY = '2026-11-30';

const input = (over: Partial<PendingInput> = {}): PendingInput => ({
  vehicles: [
    { id: 'rktb', identifier: 'RKTB-21', status: 'OPERATIONAL' },
    { id: 'sfgh', identifier: 'SFGH-58', status: 'OPERATIONAL' },
    { id: 'pzlw', identifier: 'PZLW-90', status: 'IN_MAINTENANCE' },
  ],
  assignments: [
    { vehicleId: 'rktb', driverId: 'juan', driverName: 'Juan Pérez', shiftLabel: null },
    { vehicleId: 'rktb', driverId: 'marcela', driverName: 'Marcela González', shiftLabel: null },
    { vehicleId: 'sfgh', driverId: 'juan', driverName: 'Juan Pérez', shiftLabel: null },
    { vehicleId: 'pzlw', driverId: 'marcela', driverName: 'Marcela González', shiftLabel: null },
  ],
  checked: new Set(),
  activity: new Map(),
  ...over,
});

describe('checklist diario', () => {
  it('días ISO', () => {
    assert.equal(isoWeekday(SUNDAY), 7);
    assert.equal(isoWeekday(MONDAY), 1);
  });

  it('por defecto lunes a sábado; domingo y feriados no son días de operación', () => {
    assert.deepEqual(checklistRulesOf(null), DEFAULT_CHECKLIST_RULES);
    assert.equal(checklistDay(DEFAULT_CHECKLIST_RULES, MONDAY).operating, true);
    assert.deepEqual(checklistDay(DEFAULT_CHECKLIST_RULES, SUNDAY), { date: SUNDAY, operating: false, reason: 'DAY_OFF', requireWhen: 'OPERATING_DAYS' });
    const rules = checklistRulesOf({ checklistRules: { holidays: [MONDAY, 'basura'] } });
    assert.deepEqual(rules.holidays, [MONDAY]);
    assert.equal(checklistDay(rules, MONDAY).reason, 'HOLIDAY');
  });

  it('un aviso por vehículo aunque tenga dos conductores; no avisa vehículos en taller', () => {
    const list = pendingChecklists(checklistDay(DEFAULT_CHECKLIST_RULES, MONDAY), input());
    assert.deepEqual(list.map((p) => p.identifier), ['RKTB-21', 'SFGH-58']);
    assert.deepEqual(list[0]!.drivers.map((d) => d.driverName), ['Juan Pérez', 'Marcela González']);
    assert.equal(list[0]!.reason, 'SCHEDULED');
  });

  it('basta el checklist de cualquiera de los conductores', () => {
    const list = pendingChecklists(checklistDay(DEFAULT_CHECKLIST_RULES, MONDAY), input({ checked: new Set(['rktb']) }));
    assert.deepEqual(list.map((p) => p.identifier), ['SFGH-58']);
  });

  it('domingo: solo avisa los vehículos que se movieron sin checklist', () => {
    const day = checklistDay(DEFAULT_CHECKLIST_RULES, SUNDAY);
    assert.deepEqual(pendingChecklists(day, input()), []);
    const list = pendingChecklists(day, input({ activity: new Map<string, VehicleActivity>([['sfgh', 'GPS']]) }));
    assert.deepEqual(list.map((p) => [p.identifier, p.reason, p.activity]), [['SFGH-58', 'ACTIVITY', 'GPS']]);
  });

  it('modo solo actividad: un lunes sin movimiento no avisa; con ruta iniciada va primero', () => {
    const rules = checklistRulesOf({ checklistRules: { requireWhen: 'ACTIVITY_ONLY' } });
    const day = checklistDay(rules, MONDAY);
    assert.equal(day.operating, false);
    assert.deepEqual(pendingChecklists(day, input()), []);
    const onDay = pendingChecklists(checklistDay(DEFAULT_CHECKLIST_RULES, MONDAY), input({ activity: new Map<string, VehicleActivity>([['sfgh', 'TRIP']]) }));
    assert.deepEqual(onDay.map((p) => p.identifier), ['SFGH-58', 'RKTB-21']);
  });

  it('movimiento GPS con los umbrales de la empresa', () => {
    const still = { odometerDeltaKm: 0.1, fastReadings: 1, spreadM: 40 };
    assert.equal(movedToday(still, DEFAULT_GPS_RULES), false);
    assert.equal(movedToday({ ...still, spreadM: 301 }, DEFAULT_GPS_RULES), true);
    assert.equal(movedToday({ ...still, odometerDeltaKm: 0.5 }, DEFAULT_GPS_RULES), true);
    assert.equal(movedToday({ ...still, fastReadings: 2 }, DEFAULT_GPS_RULES), true);
    assert.equal(movedToday({ ...still, odometerDeltaKm: null }, DEFAULT_GPS_RULES), false);
    // 0,01° de latitud ≈ 1,1 km
    assert.ok(Math.abs(boxDiagonalM(-33.45, -33.44, -70.66, -70.66) - 1113) < 5);
  });

  it('conductores de vacaciones o con licencia aprobada: no se les pide', () => {
    const day = checklistDay(DEFAULT_CHECKLIST_RULES, MONDAY);
    // Juan de vacaciones: RKTB lo sigue pidiendo solo a Marcela; SFGH (solo Juan) sale del aviso.
    const out = pendingChecklists(day, input({ absent: new Set(['juan']) }));
    assert.deepEqual(out.map((p) => p.identifier), ['RKTB-21']);
    assert.deepEqual(out[0].drivers.map((d) => d.driverId), ['marcela']);
    // Pero si SFGH se movió igual, se avisa y se marca que Juan está ausente.
    const moved = pendingChecklists(day, input({ absent: new Set(['juan']), activity: new Map([['sfgh', 'GPS' as VehicleActivity]]) }));
    const sfgh = moved.find((p) => p.vehicleId === 'sfgh')!;
    assert.equal(sfgh.reason, 'ACTIVITY');
    assert.equal(sfgh.drivers[0].onLeave, true);
  });
});
