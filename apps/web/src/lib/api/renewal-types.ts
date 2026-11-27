/**
 * Renovación de documentos del vehículo: el conductor sube el certificado renovado y el
 * supervisor lo aprueba o rechaza. Mismo contrato que `/document-renewals` de la API
 * (apps/api/src/documents). Las reglas de vencimiento son las mismas de la API (@documents).
 */
import type { DocumentRules, InspectionRegime, RenewableDocumentType } from '@documents/prt-rules';
import type { UUID, VehicleType } from './types';

export type { DocumentRules, EmissionsRegime, InspectionRegime, RenewableDocumentType } from '@documents/prt-rules';
export { INSPECTION_REGIMES, RENEWABLE_DOCUMENT_TYPES, DOCUMENT_RULE_PRESETS, DEFAULT_DOCUMENT_RULES } from '@documents/prt-rules';

export type RenewalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

export interface RenewalFile {
  key: string;
  mimeType: string;
  sizeBytes: number;
}

export interface DocumentRenewal {
  id: UUID;
  vehicleId: UUID;
  vehicleIdentifier: string;
  vehicleType: VehicleType;
  type: RenewableDocumentType;
  status: RenewalStatus;
  submittedById: UUID;
  submittedByName: string;
  number: string | null;
  /** Fecha de la revisión / emisión (YYYY-MM-DD) */
  issuedAt: string;
  /** Vencimiento que declaró el conductor */
  expiresAt: string;
  /** Vencimiento calculado por patente y periodicidad (solo revisión técnica y gases) */
  suggestedExpiresAt: string | null;
  /** Vencimiento vigente cuando se subió */
  previousExpiresAt: string | null;
  /** La fecha declarada se aleja más de un mes de la sugerida */
  dateMismatch: boolean;
  files: RenewalFile[];
  reviewedById: UUID | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  /** Vencimiento que quedó en el vehículo al aprobar */
  approvedExpiresAt: string | null;
  /** Motivo del rechazo u observación del supervisor */
  reviewNote: string | null;
  createdAt: string;
}

export interface DocumentRenewalDetail extends DocumentRenewal {
  currentDocument: { number: string | null; issuedAt: string | null; expiresAt: string } | null;
}

export interface CreateRenewalInput {
  vehicleId: UUID;
  type: RenewableDocumentType;
  /** Claves de POST /uploads (kind DOCUMENT), en orden: certificado primero */
  fileKeys: string[];
  issuedAt: string;
  expiresAt: string;
  number?: string | null;
}

export interface ApproveRenewalInput {
  expiresAt?: string;
  issuedAt?: string;
  number?: string | null;
  note?: string | null;
}

export interface RenewalFilter {
  status?: RenewalStatus;
  vehicleId?: UUID;
  limit?: number;
}

export type { InspectionRegime as VehicleInspectionRegime };
export type TenantDocumentRules = DocumentRules;
