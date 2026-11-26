import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { documentRulesOf, documentState, dueDateMismatch, plateDigit, regimeFor, renewalWindowOpen, suggestDueDate } from './prt-rules';

describe('calendario de revisión técnica (DS 156, art. 7)', () => {
  it('lee el último dígito de la patente', () => {
    assert.equal(plateDigit('BBCL-12'), 2);
    assert.equal(plateDigit('ab1234'), 4);
    assert.equal(plateDigit('TRUCK-X'), null);
  });

  it('anual por patente: vence en el mes del dígito del año siguiente', () => {
    // Patente terminada en 4 → julio
    assert.equal(suggestDueDate({ regime: 'ANNUAL_BY_PLATE', identifier: 'KLTR-34', inspectedOn: '2026-07-15' }).dueOn, '2027-07-31');
    // Adelantada al mes anterior: no pierde vigencia
    assert.equal(suggestDueDate({ regime: 'ANNUAL_BY_PLATE', identifier: 'KLTR-34', inspectedOn: '2026-06-20' }).dueOn, '2027-07-31');
    // Atrasada (septiembre): vence igual en julio del año siguiente
    assert.equal(suggestDueDate({ regime: 'ANNUAL_BY_PLATE', identifier: 'KLTR-34', inspectedOn: '2026-09-02' }).dueOn, '2027-07-31');
    // Dígito 9 → enero; hecha en diciembre (mes anterior) → enero del año subsiguiente
    assert.equal(suggestDueDate({ regime: 'ANNUAL_BY_PLATE', identifier: 'HJKL-19', inspectedOn: '2026-12-10' }).dueOn, '2028-01-31');
    // Dígito 0 → febrero (año bisiesto)
    assert.equal(suggestDueDate({ regime: 'ANNUAL_BY_PLATE', identifier: 'GHTR-20', inspectedOn: '2027-02-03' }).dueOn, '2028-02-29');
  });

  it('semestral: meses del dígito y seis meses después', () => {
    // Dígito 4 → julio y enero
    assert.equal(suggestDueDate({ regime: 'SEMIANNUAL', identifier: 'KLTR-34', inspectedOn: '2026-03-05' }).dueOn, '2026-07-31');
    assert.equal(suggestDueDate({ regime: 'SEMIANNUAL', identifier: 'KLTR-34', inspectedOn: '2026-07-05' }).dueOn, '2027-01-31');
    assert.equal(suggestDueDate({ regime: 'SEMIANNUAL', identifier: 'KLTR-34', inspectedOn: '2026-12-28' }).dueOn, '2027-07-31');
  });

  it('sin dígito: fecha de la revisión más el periodo', () => {
    const s = suggestDueDate({ regime: 'EVERY_4_MONTHS', identifier: 'BUS-A', inspectedOn: '2026-10-31' });
    assert.equal(s.dueOn, '2027-02-28');
    assert.equal(s.basis, 'FROM_INSPECTION_DATE');
  });

  it('no aplica: sin fecha', () => {
    assert.equal(suggestDueDate({ regime: 'NOT_REQUIRED', identifier: 'GRUA-1', inspectedOn: '2026-10-31' }).dueOn, null);
  });
});

describe('periodicidad por empresa y vehículo', () => {
  it('gases puede ir separada de la técnica (RM, persona jurídica)', () => {
    const rules = documentRulesOf({ documentRules: { emissionsByType: { PICKUP: 'SEMIANNUAL' } } });
    const hilux = { identifier: 'KLTR-34', type: 'PICKUP' as const, inspectionRegime: null, emissionsRegime: null };
    assert.equal(regimeFor(hilux, 'TECHNICAL_INSPECTION', rules), 'ANNUAL_BY_PLATE');
    assert.equal(regimeFor(hilux, 'EMISSIONS', rules), 'SEMIANNUAL');
  });

  it('la excepción del vehículo manda sobre el tipo', () => {
    const rules = documentRulesOf(null);
    const camion = { identifier: 'ABCD-11', type: 'CARGO_TRUCK' as const, inspectionRegime: 'ANNUAL_BY_PLATE' as const, emissionsRegime: null };
    assert.equal(regimeFor(camion, 'TECHNICAL_INSPECTION', rules), 'ANNUAL_BY_PLATE');
    assert.equal(regimeFor(camion, 'EMISSIONS', rules), 'ANNUAL_BY_PLATE');
    assert.equal(regimeFor({ ...camion, inspectionRegime: null }, 'EMISSIONS', rules), 'SEMIANNUAL');
  });

  it('estado, ventana de renovación y diferencia con la sugerida', () => {
    assert.equal(documentState('2026-12-01', '2026-11-26', 30), 'EXPIRING');
    assert.equal(documentState('2026-11-25', '2026-11-26', 30), 'EXPIRED');
    assert.equal(documentState('2027-06-01', '2026-11-26', 30), 'VALID');
    assert.equal(renewalWindowOpen('2027-06-01', '2026-11-26', 45), false);
    assert.equal(renewalWindowOpen('2026-12-20', '2026-11-26', 45), true);
    assert.equal(renewalWindowOpen(null, '2026-11-26', 45), true);
    assert.equal(dueDateMismatch('2027-07-31', '2027-07-31'), false);
    assert.equal(dueDateMismatch('2028-07-31', '2027-07-31'), true);
  });
});
