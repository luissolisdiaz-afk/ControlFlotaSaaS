import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { addMonths, ExportBuilder, toCsv } from './data-retention.service';

describe('retención de datos', () => {
  it('suma 6 meses en UTC', () => {
    assert.equal(addMonths(new Date('2026-11-26T10:00:00Z'), 6).toISOString(), '2027-05-26T10:00:00.000Z');
  });

  it('CSV con ";" y sin fórmulas peligrosas', () => {
    const csv = toCsv([{ a: 'Taller; Ltda', b: '=HYPERLINK("x")', c: -5, d: new Date('2026-01-02T00:00:00Z'), e: null }]);
    assert.equal(csv, 'a;b;c;d;e\r\n"Taller; Ltda";"\'=HYPERLINK(""x"")";-5;2026-01-02T00:00:00.000Z;\r\n');
  });

  it('arma un ZIP válido y entrega cada parte', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cf-test-'));
    const parts: Buffer[] = [];
    const b = new ExportBuilder(dir, async (p) => void parts.push(await readFile(p)));
    await b.addText('LEEME.txt', 'hola');
    await b.addJson('datos/x.json', [{ id: 1n }]);
    await b.close();
    await rm(dir, { recursive: true, force: true });
    assert.equal(parts.length, 1);
    assert.equal(parts[0].subarray(0, 2).toString(), 'PK');
    assert.ok(parts[0].includes('datos/x.json'));
  });
});
