import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { excelSerialToDate, normalizePlate, parseOperationDate, planImport, rowsFromTable, sampleImportRows } from './operating-dates';

describe('días de operación por fechas (calendario y planilla)', () => {
  it('lee fechas como vienen en una planilla chilena', () => {
    assert.equal(parseOperationDate('05-12-2026'), '2026-12-05');
    assert.equal(parseOperationDate('5/12/2026'), '2026-12-05');
    assert.equal(parseOperationDate('05.12.26'), '2026-12-05');
    assert.equal(parseOperationDate('2026-12-05'), '2026-12-05');
    assert.equal(parseOperationDate('2026/12/05'), '2026-12-05');
    assert.equal(parseOperationDate('2026-12-05T00:00:00.000Z'), '2026-12-05');
    assert.equal(parseOperationDate('05-12-2026 08:30'), '2026-12-05');
    assert.equal(parseOperationDate(46361), '2026-12-05'); // fecha de Excel
    assert.equal(parseOperationDate('46361'), '2026-12-05');
    assert.equal(excelSerialToDate(44900, true), '2026-12-06');
    for (const bad of ['31-02-2026', 'mañana', '', null, '13/13/2026', 0, -5]) assert.equal(parseOperationDate(bad), null, String(bad));
  });

  it('patentes comparables sin guiones, puntos ni espacios', () => {
    assert.equal(normalizePlate(' rk-tb.21 '), 'RKTB21');
    assert.equal(normalizePlate('RKTB21'), normalizePlate('RK TB 21'));
  });

  it('usa los encabezados en cualquier orden; sin encabezados, A = fecha y B = patente', () => {
    assert.deepEqual(rowsFromTable([['Patente', 'Fecha'], ['RKTB21', '07-12-2026'], [null, null], ['SFGH58', 46363]]), [
      { row: 2, date: '07-12-2026', plate: 'RKTB21' },
      { row: 4, date: 46363, plate: 'SFGH58' },
    ]);
    assert.deepEqual(rowsFromTable([['07-12-2026', 'RKTB21']]), [{ row: 1, date: '07-12-2026', plate: 'RKTB21' }]);
    assert.equal(rowsFromTable([['Día de ruta', 'Móvil asignado'], ['07-12-2026', 'RKTB21']]).length, 1);
  });

  it('valida cada fila y agrupa las fechas por móvil', () => {
    const vehicles = [{ id: 'a', identifier: 'RKTB-21' }, { id: 'b', identifier: 'SFGH-58' }];
    const plan = planImport(
      [
        { row: 2, date: '07-12-2026', plate: 'rktb21' },
        { row: 3, date: '07-12-2026', plate: 'RKTB-21' },
        { row: 4, date: '31-02-2026', plate: 'RKTB-21' },
        { row: 5, date: '09-12-2026', plate: 'ZZZZ99' },
        { row: 6, date: '30-11-2026', plate: 'SFGH58' },
        { row: 7, date: '11-12-2026', plate: 'SFGH58' },
        { row: 8, date: '11-12-2026', plate: null },
        { row: 9, date: '01-06-2028', plate: 'SFGH58' },
      ],
      vehicles,
      '2026-12-01',
    );
    assert.deepEqual(plan.rows.map((r) => r.status), ['OK', 'DUPLICATE', 'INVALID_DATE', 'UNKNOWN_PLATE', 'PAST_DATE', 'OK', 'MISSING_PLATE', 'TOO_FAR']);
    assert.deepEqual([...plan.byVehicle.get('a')!], ['2026-12-07']);
    assert.deepEqual([...plan.byVehicle.get('b')!], ['2026-12-11']);
    assert.equal(plan.from, '2026-12-07');
    assert.equal(plan.to, '2026-12-11');
  });

  it('la planilla de ejemplo usa las patentes del cliente y fechas futuras', () => {
    const rows = sampleImportRows(['RKTB-21', 'SFGH-58'], '2026-12-01');
    assert.ok(rows.every((r) => r.date >= '2026-12-01'));
    assert.deepEqual([...new Set(rows.map((r) => r.plate))].sort(), ['RKTB-21', 'SFGH-58']);
    assert.equal(rows[0]!.date, '2026-12-07'); // próximo lunes
  });
});
