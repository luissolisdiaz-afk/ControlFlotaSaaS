/**
 * Textos legibles de cada acción del registro de auditoría (catálogo en
 * apps/api/src/audit/audit-actions.ts). es es la fuente; en y pt deben tener las mismas
 * claves (lo comprueba el tipo) y audit-text.test.ts exige un texto por cada código.
 * `fallback` cubre un código desconocido para que nunca se muestre el código crudo.
 */
type Widen<T> = T extends string ? string : { [K in keyof T]: Widen<T[K]> };

export const auditLogEs = {
  auditLog: {
    fallback: 'Hizo un cambio en la configuración de la empresa',
    action: {
      'substitution.created': 'Activó un reemplazo por {{kindLabel}}: {{substituteName}} cubre a {{absentName}} ({{startsOn}} → {{endsOn}})',
      'substitution.end_changed': 'Cambió el término del reemplazo de {{absentName}} ({{kindLabel}}) del {{previousEndsOn}} al {{endsOn}}',
      'substitution.cancelled': 'Canceló el reemplazo de {{absentName}} por {{substituteName}}',
      'substitution.ended_early': 'Terminó antes el reemplazo de {{absentName}} por {{substituteName}}',
      'user.created': 'Dio de alta a {{name}}',
      'user.scope_changed': 'Cambió el alcance o los permisos de {{name}}',
      'document_renewal.approved': 'Aprobó la renovación de un documento del vehículo (nuevo vencimiento {{expiresAt}})',
      'document_renewal.rejected': 'Rechazó la renovación de un documento: {{reason}}',
      'vehicle_group.created': 'Creó el grupo de vehículos {{name}}',
      'vehicle_group.vehicles_added': 'Agregó vehículos a un grupo ({{count}})',
      'vehicle_group.archived': 'Archivó un grupo de vehículos',
      'kpi.created': 'Creó el KPI {{name}}',
      'kpi.updated': 'Modificó un KPI',
      'kpi.archived': 'Archivó un KPI',
      'kpi.assigned': 'Asignó un KPI a un supervisor',
      'kpi.assignment_updated': 'Cambió la meta de un KPI asignado',
      'kpi.unassigned': 'Quitó un KPI asignado a un supervisor',
      'kpi.dashboard_delivered': 'Entregó o actualizó el dashboard de un supervisor',
      'driver_scoring.settings_changed': 'Cambió la configuración de la evaluación de conductores',
      'driving_event.dismissed': 'Descartó un evento de manejo',
      'driving_event.restored': 'Restauró un evento de manejo descartado',
      'driving_event.driver_changed': 'Cambió el conductor de un evento de manejo',
      'traffic_fine.created': 'Registró una multa de tránsito',
      'traffic_fine.updated': 'Modificó una multa de tránsito',
      'leave.registered': 'Registró {{kindLabel}} de {{userName}} ({{startsOn}} → {{endsOn}})',
      'leave.approved': 'Aprobó {{kindLabel}} de {{userName}} ({{startsOn}} → {{endsOn}})',
      'leave.rejected': 'Rechazó {{kindLabel}} de {{userName}}: {{reason}}',
      'leave.cancelled': 'Anuló {{kindLabel}} de {{userName}} ({{startsOn}} → {{endsOn}})',
      'leave.ended_early': 'Terminó antes {{kindLabel}} de {{userName}}: vuelve el día siguiente al {{newEndsOn}}',
    },
  },
};

export type AuditLogMessages = Widen<typeof auditLogEs>;

export const auditLogEn: AuditLogMessages = {
  auditLog: {
    fallback: 'Made a change to the company settings',
    action: {
      'substitution.created': 'Activated a {{kindLabel}} cover: {{substituteName}} covers for {{absentName}} ({{startsOn}} → {{endsOn}})',
      'substitution.end_changed': 'Changed the end of the cover for {{absentName}} ({{kindLabel}}) from {{previousEndsOn}} to {{endsOn}}',
      'substitution.cancelled': 'Cancelled the cover of {{absentName}} by {{substituteName}}',
      'substitution.ended_early': 'Ended early the cover of {{absentName}} by {{substituteName}}',
      'user.created': 'Added {{name}}',
      'user.scope_changed': 'Changed the scope or permissions of {{name}}',
      'document_renewal.approved': 'Approved a vehicle document renewal (new expiry {{expiresAt}})',
      'document_renewal.rejected': 'Rejected a document renewal: {{reason}}',
      'vehicle_group.created': 'Created the vehicle group {{name}}',
      'vehicle_group.vehicles_added': 'Added vehicles to a group ({{count}})',
      'vehicle_group.archived': 'Archived a vehicle group',
      'kpi.created': 'Created the KPI {{name}}',
      'kpi.updated': 'Edited a KPI',
      'kpi.archived': 'Archived a KPI',
      'kpi.assigned': 'Assigned a KPI to a supervisor',
      'kpi.assignment_updated': 'Changed the target of an assigned KPI',
      'kpi.unassigned': 'Removed a KPI assigned to a supervisor',
      'kpi.dashboard_delivered': 'Delivered or updated a supervisor dashboard',
      'driver_scoring.settings_changed': 'Changed the driver scoring settings',
      'driving_event.dismissed': 'Dismissed a driving event',
      'driving_event.restored': 'Restored a dismissed driving event',
      'driving_event.driver_changed': 'Changed the driver of a driving event',
      'traffic_fine.created': 'Recorded a traffic fine',
      'traffic_fine.updated': 'Edited a traffic fine',
      'leave.registered': 'Recorded {{kindLabel}} for {{userName}} ({{startsOn}} → {{endsOn}})',
      'leave.approved': 'Approved {{kindLabel}} for {{userName}} ({{startsOn}} → {{endsOn}})',
      'leave.rejected': 'Rejected {{kindLabel}} for {{userName}}: {{reason}}',
      'leave.cancelled': 'Cancelled {{kindLabel}} for {{userName}} ({{startsOn}} → {{endsOn}})',
      'leave.ended_early': 'Ended {{kindLabel}} for {{userName}} early: back the day after {{newEndsOn}}',
    },
  },
};

export const auditLogPt: AuditLogMessages = {
  auditLog: {
    fallback: 'Fez uma alteração na configuração da empresa',
    action: {
      'substitution.created': 'Ativou uma substituição por {{kindLabel}}: {{substituteName}} substitui {{absentName}} ({{startsOn}} → {{endsOn}})',
      'substitution.end_changed': 'Mudou o término da substituição de {{absentName}} ({{kindLabel}}) de {{previousEndsOn}} para {{endsOn}}',
      'substitution.cancelled': 'Cancelou a substituição de {{absentName}} por {{substituteName}}',
      'substitution.ended_early': 'Encerrou antes a substituição de {{absentName}} por {{substituteName}}',
      'user.created': 'Cadastrou {{name}}',
      'user.scope_changed': 'Alterou o escopo ou as permissões de {{name}}',
      'document_renewal.approved': 'Aprovou a renovação de um documento do veículo (novo vencimento {{expiresAt}})',
      'document_renewal.rejected': 'Recusou a renovação de um documento: {{reason}}',
      'vehicle_group.created': 'Criou o grupo de veículos {{name}}',
      'vehicle_group.vehicles_added': 'Adicionou veículos a um grupo ({{count}})',
      'vehicle_group.archived': 'Arquivou um grupo de veículos',
      'kpi.created': 'Criou o KPI {{name}}',
      'kpi.updated': 'Alterou um KPI',
      'kpi.archived': 'Arquivou um KPI',
      'kpi.assigned': 'Atribuiu um KPI a um supervisor',
      'kpi.assignment_updated': 'Mudou a meta de um KPI atribuído',
      'kpi.unassigned': 'Removeu um KPI atribuído a um supervisor',
      'kpi.dashboard_delivered': 'Entregou ou atualizou o dashboard de um supervisor',
      'driver_scoring.settings_changed': 'Alterou a configuração da avaliação de motoristas',
      'driving_event.dismissed': 'Descartou um evento de direção',
      'driving_event.restored': 'Restaurou um evento de direção descartado',
      'driving_event.driver_changed': 'Mudou o motorista de um evento de direção',
      'traffic_fine.created': 'Registrou uma multa de trânsito',
      'traffic_fine.updated': 'Alterou uma multa de trânsito',
      'leave.registered': 'Registrou {{kindLabel}} de {{userName}} ({{startsOn}} → {{endsOn}})',
      'leave.approved': 'Aprovou {{kindLabel}} de {{userName}} ({{startsOn}} → {{endsOn}})',
      'leave.rejected': 'Recusou {{kindLabel}} de {{userName}}: {{reason}}',
      'leave.cancelled': 'Anulou {{kindLabel}} de {{userName}} ({{startsOn}} → {{endsOn}})',
      'leave.ended_early': 'Encerrou antes {{kindLabel}} de {{userName}}: volta no dia seguinte a {{newEndsOn}}',
    },
  },
};
