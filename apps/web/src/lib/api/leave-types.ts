/**
 * Vacaciones y licencias médicas de conductores y supervisores. Mismo contrato que
 * `/leave-requests` de la API (apps/api/src/leaves); las reglas son las mismas (@leaves).
 */
import type { LeaveKind, LeavePhase, LeaveStatus } from '@leaves/leave-rules';
import type { LeaveExtraction, LeaveExtractionStatus, LeaveExtractionWarning } from '@leaves/medical-leave-extract';
import type { UserRole, UUID } from './types';

export type { LeaveKind, LeavePhase, LeaveStatus } from '@leaves/leave-rules';
export type { LeaveExtraction, LeaveExtractionStatus, LeaveExtractionWarning } from '@leaves/medical-leave-extract';
export { LEAVE_KINDS, LEAVE_STATUSES } from '@leaves/leave-rules';

export interface LeaveRequest {
  id: UUID;
  userId: UUID;
  userName: string;
  userRole: UserRole;
  kind: LeaveKind;
  status: LeaveStatus;
  /** Solo aprobadas: próxima, en curso o terminada. */
  phase: LeavePhase | null;
  startsOn: string;
  /** Inclusive */
  endsOn: string;
  /** Días corridos */
  days: number;
  /** Días hábiles (lunes a viernes, sin los feriados de la empresa) */
  businessDays: number;
  folio: string | null;
  note: string | null;
  fileKey: string | null;
  fileMimeType: string | null;
  extraction: { status: LeaveExtractionStatus; warnings: LeaveExtractionWarning[] } | null;
  /** Se cambiaron a mano las fechas leídas del PDF */
  manuallyEdited: boolean;
  submittedByName: string | null;
  /** La registró un supervisor o el gerente en nombre de la persona */
  onBehalf: boolean;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  substitution: { id: UUID; substituteName: string; cancelled: boolean; endsOn: string } | null;
  cancelledByName: string | null;
  cancelledAt: string | null;
  createdAt: string;
  /** El usuario actual puede aprobarla o rechazarla */
  canReview: boolean;
  /** El usuario actual puede retirarla, anularla o terminarla hoy */
  canCancel: boolean;
}

export interface CreateLeaveInput {
  kind: LeaveKind;
  startsOn: string;
  endsOn: string;
  /** Clave de POST /uploads (kind DOCUMENT). Obligatoria en la licencia médica. */
  fileKey?: string | null;
  folio?: string | null;
  note?: string | null;
  /** Supervisor / gerente: registrar en nombre de otra persona (queda aprobada) */
  userId?: UUID | null;
}

export interface LeaveFilter {
  status?: LeaveStatus;
  userId?: UUID;
  mine?: boolean;
  toReview?: boolean;
  from?: string;
  to?: string;
  limit?: number;
}

export interface ApproveLeaveInput {
  note?: string | null;
  /** Solo gerente, al aprobar la ausencia de un supervisor */
  substituteId?: UUID | null;
}

export type { LeaveExtraction as LeaveExtractionResult };
