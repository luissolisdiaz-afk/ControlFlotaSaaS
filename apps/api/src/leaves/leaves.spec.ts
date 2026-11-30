import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { absentOn, businessDays, calendarDays, endFromDays, leavePhase, validateLeaveDates } from './leave-rules';
import { extractMedicalLeave } from './medical-leave-extract';

const TODAY = '2026-11-30'; // lunes

describe('reglas de ausencias', () => {
  it('cuenta días corridos y hábiles (sin sábado, domingo ni feriados)', () => {
    assert.equal(calendarDays('2026-12-01', '2026-12-07'), 7);
    assert.equal(endFromDays('2026-12-01', 7), '2026-12-07');
    // 1 al 14 de diciembre: 10 hábiles; con el 8 (Inmaculada Concepción) feriado, 9.
    assert.equal(businessDays('2026-12-01', '2026-12-14'), 10);
    assert.equal(businessDays('2026-12-01', '2026-12-14', ['2026-12-08']), 9);
  });

  it('valida fechas según quién registra', () => {
    const base = { kind: 'VACATION' as const, today: TODAY, onBehalf: false };
    assert.equal(validateLeaveDates({ ...base, startsOn: '2026-12-10', endsOn: '2026-12-01' }), 'leave_invalid_dates');
    assert.equal(validateLeaveDates({ ...base, startsOn: '2026-11-20', endsOn: '2026-12-01' }), 'leave_in_past');
    assert.equal(validateLeaveDates({ ...base, startsOn: '2026-12-01', endsOn: '2027-06-01' }), 'leave_too_long');
    assert.equal(validateLeaveDates({ ...base, startsOn: TODAY, endsOn: '2026-12-11' }), null);
    // La licencia llega después de empezar el reposo: se acepta hasta 60 días atrás.
    assert.equal(validateLeaveDates({ ...base, kind: 'MEDICAL_LEAVE', startsOn: '2026-11-25', endsOn: '2026-12-01' }), null);
    assert.equal(validateLeaveDates({ ...base, kind: 'MEDICAL_LEAVE', startsOn: '2026-08-01', endsOn: '2026-08-05' }), 'leave_too_old');
    // El supervisor o el gerente pueden regularizar vacaciones pasadas.
    assert.equal(validateLeaveDates({ ...base, onBehalf: true, startsOn: '2026-11-02', endsOn: '2026-11-06' }), null);
  });

  it('solo las aprobadas que cubren el día cuentan como ausencia', () => {
    const leaves = [
      { userId: 'a', status: 'APPROVED' as const, startsOn: '2026-11-25', endsOn: '2026-12-02' },
      { userId: 'b', status: 'PENDING' as const, startsOn: '2026-11-25', endsOn: '2026-12-02' },
      { userId: 'c', status: 'APPROVED' as const, startsOn: '2026-12-01', endsOn: '2026-12-02' },
    ];
    assert.deepEqual([...absentOn(leaves, TODAY)], ['a']);
    assert.equal(leavePhase(leaves[0], TODAY), 'ONGOING');
    assert.equal(leavePhase(leaves[2], TODAY), 'UPCOMING');
  });
});

describe('lectura de licencia médica en PDF', () => {
  it('lee "Etiqueta: valor" y calcula el término con inicio + días', () => {
    const ex = extractMedicalLeave([
      'COMPROBANTE LICENCIA MÉDICA ELECTRÓNICA',
      'Folio: 3-45678912',
      'Fecha de emisión: 27/11/2026',
      'Diagnóstico: J11 Influenza',
      'Fecha inicio reposo: 27/11/2026',
      'N° de días: 7',
    ]);
    assert.equal(ex.status, 'EXTRACTED');
    assert.equal(ex.folio, '3-45678912');
    assert.equal(ex.startsOn, '2026-11-27');
    assert.equal(ex.days, 7);
    assert.equal(ex.endsOn, '2026-12-03');
    assert.equal(ex.sources.endsOn, 'CALCULATED');
    assert.equal(ex.issuedOn, '2026-11-27');
    // Nunca sale nada del diagnóstico.
    assert.ok(!JSON.stringify(ex).includes('J11'));
  });

  it('lee tablas (encabezados arriba, valores abajo) y "desde … hasta …"', () => {
    const table = extractMedicalLeave(['N° LICENCIA\tINICIO REPOSO\tDÍAS', '12345678-9\t01-12-2026\t10']);
    assert.equal(table.startsOn, '2026-12-01');
    assert.equal(table.days, 10);
    assert.equal(table.endsOn, '2026-12-10');
    assert.equal(table.folio, '12345678-9');

    const range = extractMedicalLeave(['Reposo total desde 2 de diciembre de 2026 hasta 6 de diciembre de 2026']);
    assert.equal(range.startsOn, '2026-12-02');
    assert.equal(range.endsOn, '2026-12-06');
    assert.equal(range.days, 5);
  });

  it('marca la diferencia cuando inicio + días no calza con el término impreso', () => {
    const ex = extractMedicalLeave(['Inicio: 01/12/2026', 'Término: 10/12/2026', 'Días: 7']);
    assert.ok(ex.warnings.includes('days_mismatch'));
    assert.equal(ex.endsOn, '2026-12-10');
  });

  it('sin texto (escaneo) queda para rellenar a mano', () => {
    const ex = extractMedicalLeave([]);
    assert.equal(ex.status, 'FAILED');
    assert.deepEqual(ex.warnings, ['no_text']);
  });
});
