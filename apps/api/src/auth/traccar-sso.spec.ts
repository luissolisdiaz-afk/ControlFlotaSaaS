import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectiveFeatures, normalizeOverrides } from '../common/features';
import { hasAnyModule, modulesOf, parseTraccarUser, readSessionCookie, splitName } from './traccar-sso';

describe('entrada desde Traccar', () => {
  it('lee la cookie JSESSIONID y rechaza valores raros', () => {
    assert.equal(readSessionCookie('foo=1; JSESSIONID=node0abc123xyz.node0; bar=2'), 'node0abc123xyz.node0');
    assert.equal(readSessionCookie('JSESSIONID=a;b'), null);
    assert.equal(readSessionCookie('JSESSIONID=abc def ghi jkl'), null);
    assert.equal(readSessionCookie(undefined), null);
    assert.equal(readSessionCookie('OTRA=node0abc123xyz'), null);
  });

  it('acepta solo usuarios de Traccar con id', () => {
    assert.equal(parseTraccarUser({ name: 'x' }), null);
    assert.equal(parseTraccarUser({ id: -1 }), null);
    const u = parseTraccarUser({ id: 7, name: ' Transportes Andinos ', email: 'Gerente@Andinos.CL', administrator: false, attributes: { 'modulo.gastos': 'true' } });
    assert.deepEqual(u, { id: 7, name: 'Transportes Andinos', email: 'gerente@andinos.cl', administrator: false, disabled: false, attributes: { 'modulo.gastos': 'true' } });
  });

  it('convierte los módulos de Traccar en funciones de la empresa', () => {
    const attrs = { 'modulo.checklists': true, 'modulo.gastos': 'true', 'modulo.mantenciones': false };
    const mods = modulesOf(attrs);
    assert.equal(mods.checklists, true);
    assert.equal(mods.expenses, true);
    assert.equal(mods.maintenance, false);
    assert.equal(mods.documents, false);
    assert.equal(hasAnyModule(attrs), true);
    assert.equal(hasAnyModule({ 'ui.enableDashboard': true }), false);

    // Plan sin funciones Pro: quedan solo los módulos activados en Traccar.
    const overrides = normalizeOverrides([], mods);
    assert.deepEqual(effectiveFeatures([], overrides).sort(), ['checklists', 'expenses']);
  });

  it('los módulos base siguen activos en empresas sin excepciones', () => {
    assert.deepEqual(effectiveFeatures(['gps'], {}).sort(), ['checklists', 'documents', 'gps', 'maintenance']);
  });

  it('separa nombre y apellido', () => {
    assert.deepEqual(splitName('Transportes Andinos SpA'), { firstName: 'Transportes', lastName: 'Andinos SpA' });
    assert.deepEqual(splitName('Roadsafe'), { firstName: 'Roadsafe', lastName: '-' });
  });
});
