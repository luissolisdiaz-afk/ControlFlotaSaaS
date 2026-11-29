import i18next from 'i18next';
import { describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@audit/audit-actions';
import en from '@/i18n/locales/en';
import es from '@/i18n/locales/es';
import pt from '@/i18n/locales/pt';
import { describeAuditEntry } from './audit-text';

async function instance(lng: 'es' | 'en' | 'pt') {
  const i = i18next.createInstance();
  await i.init({ lng, resources: { es: { translation: es }, en: { translation: en }, pt: { translation: pt } }, fallbackLng: 'es', interpolation: { escapeValue: false } });
  return i;
}

describe('registro de auditoría legible', () => {
  it.each(['es', 'en', 'pt'] as const)('cada código del catálogo tiene texto en %s y nunca se muestra crudo', async (lng) => {
    const i = await instance(lng);
    for (const action of AUDIT_ACTIONS) {
      expect(i.exists(`auditLog.action.${action}`), `${lng}: falta ${action}`).toBe(true);
      const text = describeAuditEntry(i, { action, data: {} });
      expect(text).not.toContain(action);
      expect(text).not.toMatch(/[a-z_]+\.[a-z_]+/);
    }
  });

  it('traduce los códigos que aparecían crudos', async () => {
    const i = await instance('es');
    expect(describeAuditEntry(i, { action: 'kpi.assigned', data: {} })).toBe('Asignó un KPI a un supervisor');
    expect(describeAuditEntry(i, { action: 'kpi.created', data: { name: 'Costo por km' } })).toBe('Creó el KPI Costo por km');
    expect(describeAuditEntry(i, { action: 'vehicle_group.vehicles_added', data: { vehicleIds: ['a', 'b'] } })).toBe('Agregó vehículos a un grupo (2)');
  });

  it('un código desconocido cae en el texto genérico', async () => {
    const i = await instance('es');
    expect(describeAuditEntry(i, { action: 'algo.nuevo', data: {} })).toBe('Hizo un cambio en la configuración de la empresa');
  });

  it('reemplazo por licencia médica con fechas locales', async () => {
    const i = await instance('es');
    const text = describeAuditEntry(i, {
      action: 'substitution.created',
      data: { kind: 'MEDICAL_LEAVE', absentName: 'Ana', substituteName: 'Luis', startsOn: '2026-12-01', endsOn: '2026-12-10' },
    });
    expect(text).toContain('licencia médica');
    expect(text).toContain('Luis cubre a Ana');
    expect(text).not.toContain('2026-12-01');
  });
});
