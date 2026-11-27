import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectiveScope, substitutionStatus, todayIn } from './effective-scope';

const settings = { subadminPermissions: ['dashboard.view'] };
const sub = (over: Partial<Parameters<typeof effectiveScope>[0]> = {}) => ({ role: 'SUBADMIN' as const, permissions: null, vehicleScope: ['v1'], driverScope: ['d1'], ...over });
const covered = (over: Record<string, unknown> = {}) => ({
  substitutionId: 's1', kind: 'VACATION' as const, userId: 'u2', firstName: 'Ana', lastName: 'Pérez', endsOn: new Date('2026-12-10T00:00:00Z'),
  permissions: ['alerts.manage'], vehicleScope: ['v2'], driverScope: ['d2'], ...over,
});

test('sin reemplazos usa solo el alcance propio', () => {
  const s = effectiveScope(sub(), settings, []);
  assert.deepEqual(s.vehicleScope, ['v1']);
  assert.deepEqual(s.driverScope, ['d1']);
  assert.deepEqual([...s.permissions], ['dashboard.view']);
  assert.deepEqual(s.coveringFor, []);
});

test('el reemplazante suma vehículos, conductores y permisos del titular', () => {
  const s = effectiveScope(sub(), settings, [covered()]);
  assert.deepEqual(s.vehicleScope, ['v1', 'v2']);
  assert.deepEqual(s.driverScope, ['d1', 'd2']);
  assert.deepEqual([...s.permissions].sort(), ['alerts.manage', 'dashboard.view']);
  assert.deepEqual(s.coveringFor, [{ substitutionId: 's1', kind: 'VACATION', userId: 'u2', name: 'Ana Pérez', endsOn: '2026-12-10' }]);
});

test('si el titular ve "todos", el reemplazante también (incluidos los futuros)', () => {
  const s = effectiveScope(sub(), settings, [covered({ vehicleScope: null, driverScope: null })]);
  assert.equal(s.vehicleScope, null);
  assert.equal(s.driverScope, null);
});

test('un Admin no tiene alcance acotado', () => {
  const s = effectiveScope({ ...sub(), role: 'ADMIN' }, settings, [covered()]);
  assert.equal(s.vehicleScope, null);
  assert.equal(s.driverScope, null);
});

test('estado del reemplazo según la fecha local', () => {
  const d = (x: string) => new Date(`${x}T00:00:00Z`);
  const r = { startsOn: d('2026-12-01'), endsOn: d('2026-12-10'), cancelledAt: null };
  assert.equal(substitutionStatus(r, d('2026-11-30')), 'SCHEDULED');
  assert.equal(substitutionStatus(r, d('2026-12-01')), 'ACTIVE');
  assert.equal(substitutionStatus(r, d('2026-12-10')), 'ACTIVE');
  assert.equal(substitutionStatus(r, d('2026-12-11')), 'FINISHED');
  assert.equal(substitutionStatus({ ...r, cancelledAt: new Date() }, d('2026-12-05')), 'CANCELLED');
});

test('"hoy" depende de la zona horaria de la empresa', () => {
  const instant = new Date('2026-12-01T02:00:00Z'); // 23:00 del 30-nov en Santiago (UTC-3)
  assert.equal(todayIn('America/Santiago', instant).toISOString().slice(0, 10), '2026-11-30');
  assert.equal(todayIn('UTC', instant).toISOString().slice(0, 10), '2026-12-01');
});
