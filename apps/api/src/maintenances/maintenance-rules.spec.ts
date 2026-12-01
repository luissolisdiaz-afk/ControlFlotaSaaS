import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diffValues, validateMaintenance, workshopDays, type MaintenanceValues } from './maintenance-rules';

const base: MaintenanceValues = { kind: 'PREVENTIVE', reason: null, description: 'Cambio de aceite', workshop: 'Taller', sentOn: '2026-11-20', returnedOn: '2026-11-22', odometerKm: 1000, cost: 50000 };

describe('reglas de mantenciones', () => {
  it('diffValues guarda solo lo que cambia, con el valor anterior', () => {
    assert.deepEqual(diffValues(base, { cost: 50000, workshop: 'Otro', description: undefined }), { previous: { workshop: 'Taller' }, next: { workshop: 'Otro' } });
    assert.deepEqual(diffValues(base, { odometerKm: null }), { previous: { odometerKm: 1000 }, next: { odometerKm: null } });
    assert.deepEqual(diffValues(base, {}), { previous: {}, next: {} });
  });

  it('valida fechas y que diga qué se hizo', () => {
    const today = '2026-12-01';
    assert.equal(validateMaintenance(base, today, { completed: true }), null);
    assert.equal(validateMaintenance({ ...base, returnedOn: '2026-11-19' }, today, { completed: true }), 'returned_before_sent');
    assert.equal(validateMaintenance({ ...base, returnedOn: '2026-12-02' }, today, { completed: true }), 'date_in_future');
    assert.equal(validateMaintenance({ ...base, description: '  ' }, today, { completed: true }), 'description_required');
    assert.equal(validateMaintenance({ ...base, description: null, returnedOn: null }, today, { completed: false }), null);
    assert.equal(validateMaintenance({ ...base, sentOn: '2010-01-01' }, today, { completed: false }), 'date_too_old');
  });

  it('cuenta los días en taller incluyendo ida y vuelta', () => {
    assert.equal(workshopDays('2026-11-20', '2026-11-22', '2026-12-01'), 3);
    assert.equal(workshopDays('2026-11-30', null, '2026-12-01'), 2);
  });
});
