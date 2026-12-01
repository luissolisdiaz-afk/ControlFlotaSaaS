import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseOperationDate, rowsFromTable } from '@contract/operating-dates';
import { buildXlsx, dateToExcelSerial, readCsv, readSpreadsheet, readXlsx, SpreadsheetError } from './spreadsheet';

const fixture = (name: string) => {
  const b = readFileSync(fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url)));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

describe('planillas', () => {
  it('lee un .xlsx real (comprimido, textos compartidos, fechas con formato)', async () => {
    const table = await readXlsx(fixture('rutas-openpyxl.xlsx'));
    expect(table.date1904).toBe(false);
    const rows = rowsFromTable(table.rows);
    expect(rows.map((r) => [r.row, parseOperationDate(r.date), r.plate])).toEqual([
      [2, '2026-12-07', 'RKTB-21'],
      [3, '2026-12-09', 'sfgh 58'],
      [5, '2026-12-11', 'RKTB21'],
    ]);
    expect(table.rows[4]![2]).toBe('Ruta & sur <b>');
  });

  it('la planilla de ejemplo que genera se vuelve a leer igual', async () => {
    const blob = buildXlsx([{ name: 'Días', header: true, rows: [['Fecha', 'Patente'], [{ date: '2026-12-07' }, 'RKTB-21'], [{ date: '2027-01-04' }, 'SFGH-58']] }, { name: 'Instrucciones', rows: [['Texto con "comillas" & <signos>']] }]);
    const table = await readSpreadsheet(blob);
    expect(table.rows[0]).toEqual(['Fecha', 'Patente']);
    expect(table.rows[1]).toEqual([dateToExcelSerial('2026-12-07'), 'RKTB-21']);
    expect(rowsFromTable(table.rows).map((r) => parseOperationDate(r.date))).toEqual(['2026-12-07', '2027-01-04']);
  });

  it('CSV con punto y coma o coma y comillas', () => {
    expect(readCsv('﻿Fecha;Patente\r\n07-12-2026;RKTB-21\r\n;\r\n').rows).toEqual([['Fecha', 'Patente'], ['07-12-2026', 'RKTB-21'], [null, null]]);
    expect(readCsv('fecha,patente\n"07/12/2026","AB ""CD"" 12"').rows[1]).toEqual(['07/12/2026', 'AB "CD" 12']);
  });

  it('rechaza el formato .xls antiguo', async () => {
    const xls = new Blob([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0])]);
    await expect(readSpreadsheet(xls)).rejects.toBeInstanceOf(SpreadsheetError);
  });
});
