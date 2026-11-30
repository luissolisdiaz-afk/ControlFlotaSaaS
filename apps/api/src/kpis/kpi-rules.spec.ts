import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { complianceScore, computeKpi, elapsedFraction, evaluateKpi, kpiDefinitionProblems, lastPeriods, normalizeKpi, periodContaining } from './kpi-rules';

describe('períodos de KPI', () => {
  it('semana ISO, mes y trimestre que contienen la fecha', () => {
    assert.deepEqual(periodContaining('WEEKLY', '2026-11-27'), { kind: 'WEEKLY', key: '2026-W48', from: '2026-11-23', to: '2026-11-29' });
    assert.deepEqual(periodContaining('MONTHLY', '2026-02-10'), { kind: 'MONTHLY', key: '2026-02', from: '2026-02-01', to: '2026-02-28' });
    assert.deepEqual(periodContaining('QUARTERLY', '2026-11-27'), { kind: 'QUARTERLY', key: '2026-Q4', from: '2026-10-01', to: '2026-12-31' });
  });

  it('la semana del 1 de enero puede ser del año ISO anterior', () => {
    assert.equal(periodContaining('WEEKLY', '2027-01-01').key, '2026-W53');
    assert.equal(periodContaining('WEEKLY', '2026-01-01').key, '2026-W01');
  });

  it('últimos períodos en orden cronológico', () => {
    assert.deepEqual(lastPeriods('MONTHLY', '2026-02-15', 3).map((p) => p.key), ['2025-12', '2026-01', '2026-02']);
  });

  it('fracción transcurrida', () => {
    const nov = periodContaining('MONTHLY', '2026-11-01');
    assert.equal(elapsedFraction(nov, '2026-10-31'), 0);
    assert.equal(elapsedFraction(nov, '2026-11-15'), 0.5);
    assert.equal(elapsedFraction(nov, '2026-12-03'), 1);
  });
});

describe('evaluación contra la meta', () => {
  it('menos es mejor: cumple, en riesgo dentro de la tolerancia, no cumple', () => {
    assert.equal(evaluateKpi(4_800_000, 5_000_000, 'LOWER_IS_BETTER', 10), 'MET');
    assert.equal(evaluateKpi(5_400_000, 5_000_000, 'LOWER_IS_BETTER', 10), 'AT_RISK');
    assert.equal(evaluateKpi(5_600_000, 5_000_000, 'LOWER_IS_BETTER', 10), 'MISSED');
  });

  it('más es mejor', () => {
    assert.equal(evaluateKpi(96, 95, 'HIGHER_IS_BETTER', 5), 'MET');
    assert.equal(evaluateKpi(91, 95, 'HIGHER_IS_BETTER', 5), 'AT_RISK');
    assert.equal(evaluateKpi(80, 95, 'HIGHER_IS_BETTER', 5), 'MISSED');
  });

  it('meta cero: cualquier alerta crítica abierta no cumple', () => {
    assert.equal(evaluateKpi(0, 0, 'LOWER_IS_BETTER', 10), 'MET');
    assert.equal(evaluateKpi(1, 0, 'LOWER_IS_BETTER', 10), 'MISSED');
  });

  it('sin dato no se evalúa', () => {
    assert.equal(evaluateKpi(null, 10, 'LOWER_IS_BETTER', 10), 'NO_DATA');
  });
});

describe('cálculo del KPI', () => {
  const nov = periodContaining('MONTHLY', '2026-11-15');
  const den = { vehicles: 4, drivers: 5, km: 20_000 };

  it('divide por vehículo, conductor o cada 100 km; sin divisor no hay dato', () => {
    assert.equal(normalizeKpi(1_000, 'PER_VEHICLE', den), 250);
    assert.equal(normalizeKpi(1_000, 'PER_DRIVER', den), 200);
    assert.equal(normalizeKpi(10, 'PER_100_KM', den), 0.05);
    assert.equal(normalizeKpi(10, 'PER_VEHICLE', { ...den, vehicles: 0 }), null);
  });

  it('a mitad de mes el gasto se proyecta al cierre: 60 % del presupuesto queda en riesgo o peor', () => {
    const r = computeKpi({ metric: 'EXPENSE_TOTAL', direction: 'LOWER_IS_BETTER', normalizer: 'NONE', tolerancePct: 10, target: 5_000_000, period: nov, today: '2026-11-15', raw: 3_000_000, denominators: den });
    assert.equal(r.value, 3_000_000);
    assert.equal(r.projected, 6_000_000);
    assert.equal(r.status, 'MISSED');
    assert.equal(r.progressPct, 60);
    assert.equal(r.inProgress, true);
  });

  it('un período cerrado se evalúa con el valor real', () => {
    const r = computeKpi({ metric: 'EXPENSE_TOTAL', direction: 'LOWER_IS_BETTER', normalizer: 'NONE', tolerancePct: 10, target: 5_000_000, period: nov, today: '2026-12-02', raw: 4_900_000, denominators: den });
    assert.equal(r.projected, null);
    assert.equal(r.status, 'MET');
  });

  it('las razones (porcentaje, por 100 km) no se proyectan', () => {
    const r = computeKpi({ metric: 'CHECKLIST_COMPLIANCE', direction: 'HIGHER_IS_BETTER', normalizer: 'NONE', tolerancePct: 5, target: 95, period: nov, today: '2026-11-15', raw: 92, denominators: den });
    assert.equal(r.projected, null);
    assert.equal(r.status, 'AT_RISK');
  });
});

describe('configuración y puntaje', () => {
  it('rechaza filtros o divisores que la métrica no admite', () => {
    assert.deepEqual(kpiDefinitionProblems({ metric: 'EXPENSE_TOTAL', filters: { expenseCategories: ['FUEL'] }, normalizer: 'PER_VEHICLE', tolerancePct: 10 }), []);
    assert.deepEqual(kpiDefinitionProblems({ metric: 'CHECKLIST_COMPLIANCE', filters: { alertSeverities: ['CRITICAL'] }, normalizer: 'PER_VEHICLE', tolerancePct: 10 }), [
      'filter_not_supported:alertSeverities',
      'normalizer_not_supported',
    ]);
  });

  it('puntaje del supervisor: en riesgo vale la mitad y sin dato no cuenta', () => {
    assert.equal(complianceScore(['MET', 'MET', 'AT_RISK', 'MISSED', 'NO_DATA']), 63);
    assert.equal(complianceScore(['NO_DATA']), null);
  });
});

describe('reparto para gráficos de torta', () => {
  it('ordena de mayor a menor, descarta ceros y junta las menores en "Otros" (máximo 6)', async () => {
    const { topSlices, defaultKpiDashboard } = await import('./kpi-rules');
    const s = (key: string, value: number) => ({ key, label: null, value });
    assert.deepEqual(topSlices([s('A', 1), s('B', 0), s('C', 3), s('D', -2)]).map((x) => x.key), ['C', 'A']);
    const many = topSlices([s('a', 10), s('b', 9), s('c', 8), s('d', 7), s('e', 6), s('f', 5), s('g', 4.5)]);
    assert.equal(many.length, 6);
    assert.deepEqual(many.at(-1), { key: 'OTHER', label: null, value: 9.5 });
    assert.equal(topSlices([s('a', 1), s('b', 1)], 6).length, 2);
    // El dashboard inicial del gerente trae tortas de gasto y alertas.
    const types = defaultKpiDashboard('ADMIN').filter((w) => w.type === 'BREAKDOWN').map((w) => w.dimension);
    assert.ok(types.includes('EXPENSE_BY_CATEGORY') && types.includes('ALERTS_BY_SEVERITY'));
  });
});
