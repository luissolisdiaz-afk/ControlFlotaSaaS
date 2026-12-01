/**
 * Catálogo de acciones del registro de auditoría. Compartido con la web (alias `@audit`):
 * cada código debe tener su texto en es/en/pt (`audit.action.*`); una prueba de la web lo exige.
 * Para auditar algo nuevo, agrega el código aquí primero: `AuditService.log` no acepta otro.
 */
export const AUDIT_ACTIONS = [
  'substitution.created',
  'substitution.end_changed',
  'substitution.cancelled',
  'substitution.ended_early',
  'user.created',
  'user.scope_changed',
  'user.email_changed',
  'document_renewal.approved',
  'document_renewal.rejected',
  'vehicle_group.created',
  'vehicle_group.vehicles_added',
  'vehicle_group.archived',
  'kpi.created',
  'kpi.updated',
  'kpi.archived',
  'kpi.assigned',
  'kpi.assignment_updated',
  'kpi.unassigned',
  'kpi.dashboard_delivered',
  'driver_scoring.settings_changed',
  'driving_event.dismissed',
  'driving_event.restored',
  'driving_event.driver_changed',
  'traffic_fine.created',
  'traffic_fine.updated',
  /** El dueño de la plataforma o su staff activó/desactivó una cuenta o corrigió su correo. */
  'platform.user_updated',
  'leave.registered',
  'leave.approved',
  'leave.rejected',
  'leave.cancelled',
  'leave.ended_early',
  'expense.submitted',
  'expense.approved',
  'expense.rejected',
  'user.expenses_enabled',
  'user.expenses_disabled',
  'erut.uploaded',
  'erut.removed',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Tipo de entidad de los reemplazos por vacaciones o licencia médica. */
export const SUBSTITUTION_ENTITY = 'substitution';

/** Tipo de entidad de las vacaciones y licencias médicas de conductores y supervisores. */
export const LEAVE_ENTITY = 'leave';
