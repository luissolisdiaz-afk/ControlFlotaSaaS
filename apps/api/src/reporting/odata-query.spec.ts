import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findDataset } from './datasets';
import { encodeSkipToken, ODataError, parseFilter, parseQuery } from './odata-query';

const gastos = findDataset('Gastos')!;
const sql = (f: string) => parseFilter(f, gastos);

describe('$filter de OData', () => {
  it('traduce el rango de la actualización incremental de Power BI a SQL parametrizado', () => {
    const q = sql('Actualizado ge 2026-01-01T00:00:00.0000000Z and Actualizado lt 2026-02-01T00:00:00-03:00');
    assert.equal(q.sql, '((t.updated_at >= ?::timestamptz) AND (t.updated_at < ?::timestamptz))');
    assert.deepEqual(q.values, ['2026-01-01T00:00:00.000Z', '2026-02-01T03:00:00.000Z']);
  });

  it('acepta fechas, textos con comillas, números, null, or/not y paréntesis', () => {
    const q = sql("(FechaEmision ge 2026-01-01 or Proveedor eq 'O''Higgins') and not (Total gt 1000.5) and Patente ne null");
    assert.match(q.sql, /t\.issue_date >= \?::date/);
    assert.match(q.sql, /t\.supplier_name = \?/);
    assert.match(q.sql, /NOT COALESCE/);
    assert.match(q.sql, /v\.identifier IS NOT NULL/);
    assert.deepEqual(q.values, ['2026-01-01', "O'Higgins", '1000.5']);
  });

  it('contains/startswith escapan los comodines de LIKE', () => {
    const q = sql("contains(Proveedor,'50%_x') and startswith(Categoria,'Neu')");
    assert.deepEqual(q.values, ['%50\\%\\_x%', 'Neu%']);
  });

  it('compara GUID y booleanos con su tipo', () => {
    const q = parseFilter('VehiculoId eq 0b2a6a3e-4b1f-4c55-9a77-1d2e3f405162 and Vigente', findDataset('Asignaciones')!);
    assert.equal(q.sql, '((t.vehicle_id = ?::uuid) AND ((t.unassigned_at IS NULL) = true))');
  });

  it('acepta el literal invertido (valor op columna)', () => {
    assert.equal(sql('100 lt Total').sql, '(t.total_amount > ?::numeric)');
  });

  it('rechaza columnas inexistentes, tipos que no calzan y SQL inyectado', () => {
    assert.throws(() => sql('tenant_id eq 1'), ODataError);
    assert.throws(() => sql("Total eq 'mil'"), ODataError);
    assert.throws(() => sql('Total eq 1; DROP TABLE users'), ODataError);
    assert.throws(() => sql("Proveedor eq 'x' or 1 eq 1"), ODataError);
    assert.throws(() => sql('substringof(Proveedor, 1)'), ODataError);
    assert.throws(() => sql('Total gt null'), ODataError);
  });
});

describe('opciones de consulta', () => {
  it('lee $select, $orderby, $top, $skip y el tamaño de página preferido', () => {
    const q = parseQuery(gastos, { $select: 'Id,Total', $orderby: 'Total desc,Mes', $top: '10', $skip: '5', $count: 'true' }, 'odata.maxpagesize=100');
    assert.deepEqual(q.select.map((c) => c.name), ['Id', 'Total']);
    assert.deepEqual(q.orderBy.map((o) => [o.col.name, o.desc]), [['Total', true], ['Mes', false]]);
    assert.equal(q.top, 10);
    assert.equal(q.skip, 5);
    assert.equal(q.count, true);
    assert.equal(q.pageSize, 100);
  });

  it('rechaza opciones no soportadas o repetidas y tokens adulterados', () => {
    assert.throws(() => parseQuery(gastos, { $expand: 'Vehiculo' }), ODataError);
    assert.throws(() => parseQuery(gastos, { $top: ['1', '2'] }), ODataError);
    assert.throws(() => parseQuery(gastos, { $skiptoken: 'xx' }), ODataError);
    assert.throws(() => parseQuery(gastos, { $skiptoken: encodeSkipToken({ k: "1' OR '1'='1" }) }), ODataError);
  });

  it('acepta un token de continuación válido', () => {
    const q = parseQuery(gastos, { $skiptoken: encodeSkipToken({ k: '0B2A6A3E-4B1F-4C55-9A77-1D2E3F405162', r: 3 }) });
    assert.deepEqual(q.skipToken, { k: '0b2a6a3e-4b1f-4c55-9a77-1d2e3f405162', r: 3 });
  });
});
