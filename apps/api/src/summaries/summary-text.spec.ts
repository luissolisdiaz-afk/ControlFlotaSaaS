import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { previousPeriod } from './summary-rules';
import { periodTitle, renderSummaryText } from './summary-text';

describe('texto del resumen', () => {
  it('títulos por frecuencia', () => {
    assert.equal(periodTitle(previousPeriod('DAILY', '2026-11-30')), 'Resumen diario del 29 de noviembre de 2026');
    assert.equal(periodTitle(previousPeriod('WEEKLY', '2026-11-30')), 'Resumen semanal del 23 de noviembre al 29 de noviembre de 2026');
    assert.equal(periodTitle(previousPeriod('MONTHLY', '2026-12-01')), 'Resumen mensual de noviembre de 2026');
  });

  it('arma el correo con repartos, porcentajes y KPI que no cumplen', () => {
    const { subject, text } = renderSummaryText({
      companyName: 'Transportes Andinos',
      scopeName: null,
      period: previousPeriod('MONTHLY', '2026-12-01'),
      currency: 'CLP',
      breakdowns: {
        EXPENSE_BY_CATEGORY: { dimension: 'EXPENSE_BY_CATEGORY', unit: 'CURRENCY', total: 1_000_000, slices: [{ key: 'FUEL', label: null, value: 750_000 }, { key: 'OTHER', label: null, value: 250_000 }] },
        ALERTS_BY_SEVERITY: { dimension: 'ALERTS_BY_SEVERITY', unit: 'COUNT', total: 0, slices: [] },
      },
      tripsCompleted: 12,
      kmDriven: 3450,
      criticalAlertsOpen: 1,
      expiringDocuments: 2,
      kpis: { met: 2, atRisk: 1, missed: 1, noData: 0, missedNames: ['Presupuesto mensual — Andrés'] },
      appUrl: 'https://app.example/company',
    });
    assert.match(subject, /Resumen mensual de noviembre de 2026 · Transportes Andinos/);
    assert.match(text, /Combustible: \$750\.000 \(75 %\)/);
    assert.match(text, /Otros: \$250\.000 \(25 %\)/);
    assert.match(text, /ALERTAS NUEVAS: sin registros\./);
    assert.match(text, /✗ Presupuesto mensual — Andrés/);
    assert.match(text, /3\.450 km/);
  });
});
