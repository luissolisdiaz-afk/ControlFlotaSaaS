/**
 * Texto del resumen periódico (correo en texto plano, legible en cualquier cliente). Función
 * pura para poder probarla sin base de datos.
 */
import type { BreakdownDimension, BreakdownSlice } from '../kpis/kpi-rules';
import type { SummaryPeriod } from './summary-rules';

export interface SummaryBreakdown {
  dimension: BreakdownDimension;
  unit: 'CURRENCY' | 'COUNT';
  total: number;
  slices: BreakdownSlice[];
}

export interface SummaryData {
  companyName: string;
  /** Nombre del supervisor si el resumen es solo de su alcance. */
  scopeName: string | null;
  period: SummaryPeriod;
  currency: string;
  breakdowns: Partial<Record<BreakdownDimension, SummaryBreakdown>>;
  tripsCompleted: number;
  kmDriven: number;
  criticalAlertsOpen: number;
  expiringDocuments: number;
  kpis: { met: number; atRisk: number; missed: number; noData: number; missedNames: string[] };
  appUrl: string;
}

const LABELS: Record<string, string> = {
  // Gasto
  MAINTENANCE: 'Mantención', REPAIR: 'Reparación', TIRES: 'Neumáticos', PARTS: 'Repuestos', FUEL: 'Combustible', WASHING: 'Lavado', TOLLS: 'Peajes y TAG',
  // Alertas
  LOW: 'Baja', MEDIUM: 'Media', HIGH: 'Alta', CRITICAL: 'Crítica',
  CRITICAL_CHECKLIST_FAILURE: 'Falla crítica en checklist', CHECKLIST_OBSERVATION: 'Observación de checklist', ROUTE_INCIDENT: 'Incidencia en ruta',
  DOCUMENT_EXPIRY: 'Vencimiento de documento', TELEMETRY: 'GPS / telemetría', MANUAL: 'Manual',
  // Checklists
  APPROVED: 'Aprobados', APPROVED_WITH_OBSERVATIONS: 'Con observaciones', REJECTED_CRITICAL: 'Rechazados por falla crítica',
  // Vehículos
  OPERATIONAL: 'Operativos', IN_ROUTE: 'En ruta', MAINTENANCE_REQUIRED: 'Requieren mantención', IN_MAINTENANCE: 'En taller', OUT_OF_SERVICE: 'Fuera de servicio',
  // Multas y eventos
  GRAVISIMA: 'Gravísima', GRAVE: 'Grave', MENOS_GRAVE: 'Menos grave', LEVE: 'Leve',
  SPEEDING: 'Exceso de velocidad', HARSH_BRAKING: 'Frenada brusca', HARSH_ACCELERATION: 'Aceleración brusca', HARSH_CORNERING: 'Curva brusca',
};

export function sliceLabel(dimension: BreakdownDimension, s: BreakdownSlice): string {
  if (s.key === 'OTHER') return 'Otros';
  if (s.key === 'NONE') return dimension === 'EXPENSE_BY_GROUP' ? 'Sin cliente / zona' : 'Gasto general';
  return s.label ?? LABELS[s.key] ?? (s.key === 'OTHER' ? 'Otro' : s.key);
}

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const dmy = (d: string) => `${Number(d.slice(8, 10))} de ${MONTHS[Number(d.slice(5, 7)) - 1]}`;

export function periodTitle(p: SummaryPeriod): string {
  if (p.frequency === 'DAILY') return `Resumen diario del ${dmy(p.from)} de ${p.from.slice(0, 4)}`;
  if (p.frequency === 'WEEKLY') return `Resumen semanal del ${dmy(p.from)} al ${dmy(p.to)} de ${p.to.slice(0, 4)}`;
  return `Resumen mensual de ${MONTHS[Number(p.from.slice(5, 7)) - 1]} de ${p.from.slice(0, 4)}`;
}

export function renderSummaryText(d: SummaryData): { subject: string; text: string } {
  const money = (n: number) => new Intl.NumberFormat('es-CL', { style: 'currency', currency: d.currency, maximumFractionDigits: d.currency === 'CLP' ? 0 : 2 }).format(n);
  const num = (n: number) => new Intl.NumberFormat('es-CL', { maximumFractionDigits: 0 }).format(n);
  const fmt = (b: SummaryBreakdown, n: number) => (b.unit === 'CURRENCY' ? money(n) : num(n));
  const pct = (part: number, total: number) => (total > 0 ? ` (${Math.round((part / total) * 100)} %)` : '');
  const block = (title: string, dim: BreakdownDimension, totalLabel = 'Total') => {
    const b = d.breakdowns[dim];
    if (!b) return [];
    if (!b.slices.length) return [`${title}: sin registros.`];
    return [`${title} — ${totalLabel}: ${fmt(b, b.total)}`, ...b.slices.map((s) => `  • ${sliceLabel(dim, s)}: ${fmt(b, s.value)}${pct(s.value, b.total)}`)];
  };
  const title = periodTitle(d.period);
  const k = d.kpis;
  const lines = [
    `${title}`,
    `${d.companyName}${d.scopeName ? ` · Alcance de ${d.scopeName}` : ''}`,
    '',
    'EN CIFRAS',
    `  • Rutas finalizadas: ${num(d.tripsCompleted)} · ${num(d.kmDriven)} km recorridos`,
    `  • Alertas críticas abiertas hoy: ${num(d.criticalAlertsOpen)}`,
    `  • Documentos vencidos o por vencer (30 días): ${num(d.expiringDocuments)}`,
    '',
    ...block('GASTO DEL PERÍODO', 'EXPENSE_BY_CATEGORY'),
    ...(d.breakdowns.EXPENSE_BY_GROUP ? ['', ...block('GASTO POR CLIENTE / ZONA', 'EXPENSE_BY_GROUP')] : []),
    '',
    ...block('CHECKLISTS', 'CHECKLISTS_BY_RESULT', 'Realizados'),
    '',
    ...block('ALERTAS NUEVAS', 'ALERTS_BY_SEVERITY', 'Creadas'),
    '',
    ...block('VEHÍCULOS HOY', 'VEHICLES_BY_STATUS', 'Flota'),
    ...(d.breakdowns.FINES_BY_SEVERITY?.slices.length ? ['', ...block('MULTAS', 'FINES_BY_SEVERITY', 'Registradas')] : []),
    ...(d.breakdowns.DRIVING_EVENTS_BY_TYPE?.slices.length ? ['', ...block('CONDUCCIÓN', 'DRIVING_EVENTS_BY_TYPE', 'Eventos')] : []),
  ];
  if (k.met + k.atRisk + k.missed + k.noData > 0) {
    lines.push('', 'KPI', `  • Cumplen: ${k.met} · En riesgo: ${k.atRisk} · No cumplen: ${k.missed}${k.noData ? ` · Sin datos: ${k.noData}` : ''}`);
    for (const name of k.missedNames.slice(0, 10)) lines.push(`  ✗ ${name}`);
  }
  lines.push('', `Ver el detalle en ControlFlota: ${d.appUrl}`, '', 'Puedes cambiar la frecuencia (diaria, semanal o mensual) o desactivar este resumen en Configuración > Notificaciones.');
  return { subject: `${title} · ${d.companyName}`, text: lines.join('\n') };
}
