/**
 * Historial de mantenciones del vehículo. Mismo contrato que `/maintenances` y
 * `/vehicles/:id/history` de la API (apps/api/src/maintenances); reglas en `@maintenance`.
 */
import type { MaintenanceChangeStatus, MaintenanceKind, MaintenancePatch, MaintenanceStatus, MaintenanceValues } from '@maintenance/maintenance-rules';
import type { AlertSeverity, AlertStatus, UUID, VehicleDocumentType, VehicleStatus } from './types';

export type { MaintenanceChangeStatus, MaintenanceField, MaintenanceKind, MaintenancePatch, MaintenanceStatus, MaintenanceValues } from '@maintenance/maintenance-rules';
export { MAINTENANCE_FIELDS, MAINTENANCE_KINDS, MAX_MAINTENANCE_FILES, MIN_CHANGE_REASON } from '@maintenance/maintenance-rules';

export interface MaintenanceFile {
  key: string;
  mimeType: string;
  sizeBytes: number;
  /** Se agregó con una modificación (no estaba en el registro original). */
  addedLater: boolean;
}

export interface MaintenanceChange {
  id: UUID;
  status: MaintenanceChangeStatus;
  /** Por qué se modificó (obligatorio) */
  reason: string;
  previous: MaintenancePatch;
  next: MaintenancePatch;
  addedFiles: number;
  requestedByName: string | null;
  requestedAt: string;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
}

export interface Maintenance extends MaintenanceValues {
  id: UUID;
  vehicleId: UUID;
  vehicleIdentifier: string;
  vehicleUnitLabel: string | null;
  status: MaintenanceStatus;
  /** Días en taller (null si se anuló) */
  days: number | null;
  currency: string;
  version: number;
  files: MaintenanceFile[];
  /** Cómo quedó al completarse (null mientras está en taller) */
  original: MaintenanceValues | null;
  /** Se modificó después de completarse */
  edited: boolean;
  changes: MaintenanceChange[];
  pendingChange: MaintenanceChange | null;
  createdByName: string | null;
  completedByName: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  /** El usuario puede registrar y pedir cambios (permiso de editar vehículos) */
  canWrite: boolean;
  /** El usuario (gerente) puede aprobar o rechazar el cambio pendiente */
  canReview: boolean;
}

export interface OpenMaintenanceInput {
  vehicleId: UUID;
  kind?: MaintenanceKind;
  reason?: string | null;
  workshop?: string | null;
  sentOn: string;
  odometerKm?: number | null;
}

export interface CompleteMaintenanceInput {
  kind?: MaintenanceKind;
  description: string;
  workshop?: string | null;
  returnedOn: string;
  odometerKm?: number | null;
  cost?: number | null;
  /** Claves de POST /uploads (PHOTO o DOCUMENT) */
  fileKeys?: string[];
}

export type RegisterMaintenanceInput = OpenMaintenanceInput & CompleteMaintenanceInput;

export interface MaintenanceChangeInput {
  reason: string;
  changes: MaintenancePatch;
  addFileKeys?: string[];
}

export interface MaintenanceFilter {
  vehicleId?: UUID;
  status?: MaintenanceStatus;
  pendingChanges?: boolean;
  limit?: number;
}

export type VehicleHistoryEvent =
  | { type: 'MAINTENANCE'; id: UUID; at: string; maintenance: Maintenance }
  | {
      type: 'CHECKLIST_FAILED';
      id: UUID;
      at: string;
      checklist: { status: 'APPROVED_WITH_OBSERVATIONS' | 'REJECTED_CRITICAL'; nonCompliantCount: number; criticalFailCount: number; odometerKm: number | null; driverName: string | null };
    }
  | {
      type: 'INCIDENT';
      id: UUID;
      at: string;
      incident: { title: string; severity: AlertSeverity; status: AlertStatus; source: 'ROUTE_INCIDENT' | 'MANUAL' | 'TELEMETRY'; resolvedAt: string | null; resolutionNotes: string | null };
    }
  | { type: 'DOCUMENT_RENEWED'; id: UUID; at: string; document: { type: VehicleDocumentType; issuedAt: string | null; expiresAt: string | null } }
  | { type: 'ASSIGNMENT'; id: UUID; at: string; assignment: { driverName: string | null; shiftLabel: string | null; assignedAt: string; unassignedAt: string | null } };

export interface VehicleHistory {
  vehicle: {
    id: UUID;
    identifier: string;
    unitLabel: string | null;
    brand: string;
    model: string;
    year: number;
    status: VehicleStatus;
    currentOdometerKm: number;
    createdAt: string;
    archivedAt: string | null;
  };
  summary: {
    maintenances: number;
    workshopDays: number;
    totalCost: number;
    currency: string;
    lastMaintenanceOn: string | null;
    failedChecklists: number;
    incidents: number;
  };
  events: VehicleHistoryEvent[];
}
