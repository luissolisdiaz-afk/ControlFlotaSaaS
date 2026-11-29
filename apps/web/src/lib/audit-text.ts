import type { i18n as I18n } from 'i18next';
import type { AuditLogEntry } from '@/lib/api/types';
import { formatDate } from '@/lib/format';

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Texto legible de una fila del registro de auditoría, en el idioma activo.
 * Las fechas AAAA-MM-DD se muestran con formato local y las listas como su cantidad.
 * Un código sin texto propio cae en `auditLog.fallback`: nunca se muestra el código crudo.
 */
export function describeAuditEntry(i18n: I18n, entry: Pick<AuditLogEntry, 'action' | 'data'>): string {
  const lng = i18n.resolvedLanguage ?? i18n.language ?? 'es';
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(entry.data ?? {})) {
    data[k] = typeof v === 'string' && ISO_DAY.test(v) ? formatDate(v, lng) : v;
  }
  const ids = entry.data?.vehicleIds;
  if (Array.isArray(ids)) data.count = ids.length;
  const kind = entry.data?.kind === 'MEDICAL_LEAVE' ? 'MEDICAL_LEAVE' : 'VACATION';
  data.kindLabel = i18n.t(`vacations.kindLower.${kind}`);

  // i18next separa por puntos: el código "kpi.assigned" se busca como clave anidada.
  const key = `auditLog.action.${entry.action}`;
  return i18n.exists(key) ? i18n.t(key, data) : i18n.t('auditLog.fallback');
}
