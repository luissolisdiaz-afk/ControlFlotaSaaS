/**
 * Rendición de gastos: boletas y facturas (PDF o foto) que suben el Admin, el supervisor y los
 * conductores autorizados. Mismo contrato que `/expenses` de la API (apps/api/src/expenses).
 */
import type { AmountField, AmountSource, ExpenseDocumentType, ExtractionStatus, ExtractionWarning } from '@expenses/invoice-extract';
import type { UUID } from './types';

export type { AmountField, AmountSource, ExpenseDocumentType, ExtractionStatus, ExtractionWarning };

export const EXPENSE_CATEGORIES = ['MAINTENANCE', 'REPAIR', 'TIRES', 'PARTS', 'FUEL', 'WASHING', 'TOLLS', 'OTHER'] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];
export const EXPENSE_DOC_TYPES: ExpenseDocumentType[] = ['FACTURA', 'FACTURA_EXENTA', 'BOLETA', 'NOTA_CREDITO', 'OTHER'];
/** Borrador → enviada (por aprobar) → aprobada, o rechazada (vuelve a quien la subió). */
export type ExpenseReviewStatus = 'PENDING_REVIEW' | 'SUBMITTED' | 'CONFIRMED' | 'REJECTED';
export type { ExpenseViewer } from '@expenses/expense-rules';

export interface ExpenseInvoice {
  id: UUID;
  vehicleId: UUID | null;
  vehicleIdentifier: string | null;
  /** Grupo / cliente final al que se imputa (se copia del vehículo al subir). */
  groupId?: UUID | null;
  groupName?: string | null;
  uploadedById: UUID;
  uploadedByName: string;
  uploadedByRole?: 'ADMIN' | 'SUBADMIN' | 'WORKER';
  category: ExpenseCategory;
  /** Qué es el gasto cuando category = OTHER. */
  categoryDetail?: string | null;
  documentType: ExpenseDocumentType;
  documentNumber: string | null;
  supplierName: string | null;
  supplierTaxId: string | null;
  /** YYYY-MM-DD: define el mes del gasto */
  issueDate: string | null;
  currency: string;
  taxRate: number;
  netAmount: number | null;
  exemptAmount: number | null;
  taxAmount: number | null;
  otherTaxesAmount: number | null;
  totalAmount: number | null;
  extractionStatus: ExtractionStatus;
  extraction: { sources: Partial<Record<AmountField, AmountSource>>; warnings: ExtractionWarning[] };
  manuallyEdited: boolean;
  reviewStatus: ExpenseReviewStatus;
  reviewedAt: string | null;
  reviewedByName?: string | null;
  submittedAt?: string | null;
  /** Motivo del rechazo (lo ve quien la subió para corregirla). */
  rejectionReason?: string | null;
  /** Clave del archivo (verlo con `fileUrl`). */
  fileKey: string;
  fileSizeBytes: number;
  /** application/pdf o image/jpeg|png|webp */
  fileMimeType?: string;
  /** Qué puede hacer quien la ve (lo calcula la API). */
  can: { edit: boolean; submit: boolean; approve: boolean; delete: boolean };
  notes: string | null;
  createdAt: string;
}

export interface ExpenseTotals {
  count: number;
  net: number;
  exempt: number;
  tax: number;
  otherTaxes: number;
  total: number;
}

export interface ExpenseSummary {
  currency: string;
  taxRate: number;
  /** Mes consultado (YYYY-MM) */
  month: string;
  currentMonth: string;
  /** Últimos N meses hasta `month`, del más antiguo al más reciente */
  months: (ExpenseTotals & { month: string })[];
  monthTotals: ExpenseTotals;
  byCategory: (ExpenseTotals & { category: ExpenseCategory })[];
  /** Gasto del mes por móvil, con lo que gastó el mes anterior (para ver cuál explica un alza). */
  byVehicle: (ExpenseTotals & { vehicleId: UUID | null; identifier: string | null; unitLabel?: string | null; groupName?: string | null; previousTotal?: number })[];
  /** Gasto del mes por grupo / cliente final (groupId null = sin grupo o gasto general). */
  byGroup?: (ExpenseTotals & { groupId: UUID | null; name: string | null; kind: string | null })[];
  /** Solo para el Admin: gasto de cada persona que sube facturas */
  byUploader: (ExpenseTotals & { userId: UUID; name: string })[];
  /** Mis borradores y las que me rechazaron. */
  pendingReview: { count: number; total: number };
  /** Las mías enviadas, esperando aprobación. */
  awaitingApproval?: { count: number; total: number };
  /** Las que yo debo aprobar. */
  toApprove?: { count: number; total: number };
}

export interface ExpenseDriverAccess {
  id: UUID;
  name: string;
  expensesEnabled: boolean;
}

export interface ErutFile {
  fileKey: string;
  fileSizeBytes: number;
  uploadedByName: string;
  uploadedAt: string;
}

export interface ErutOverview {
  /** El Admin habilitó la pestaña e-RUT. */
  enabled: boolean;
  mine: ErutFile | null;
  /** Personas cuyo e-RUT carga quien consulta (Admin: todos; supervisor: sus conductores). */
  people: { userId: UUID; name: string; role: 'ADMIN' | 'SUBADMIN' | 'WORKER'; erut: ErutFile | null }[];
}

export interface ExpenseUploadInput {
  category: ExpenseCategory;
  /** Obligatorio cuando category = OTHER. */
  categoryDetail?: string | null;
  vehicleId: UUID | null;
  /** Solo para un gasto sin vehículo: cliente final / grupo al que se imputa. */
  groupId?: UUID | null;
  notes?: string | null;
}

export type ExpensePatch = Partial<
  Pick<
    ExpenseInvoice,
    | 'vehicleId'
    | 'groupId'
    | 'category'
    | 'categoryDetail'
    | 'documentType'
    | 'documentNumber'
    | 'supplierName'
    | 'supplierTaxId'
    | 'issueDate'
    | 'netAmount'
    | 'exemptAmount'
    | 'taxAmount'
    | 'otherTaxesAmount'
    | 'totalAmount'
    | 'notes'
  >
> & { confirm?: boolean };

export type ExpenseApprovePatch = Omit<ExpensePatch, 'confirm'>;

export interface ExpenseFilter {
  month?: string;
  vehicleId?: UUID;
  /** UUID del grupo o 'none' (sin grupo). */
  groupId?: UUID | 'none';
  /** Solo Admin: gastos de los vehículos que maneja ese supervisor (su zona). */
  supervisorId?: UUID;
  uploadedById?: UUID;
  status?: ExpenseReviewStatus;
  /** Solo las que puedo aprobar. */
  approvable?: boolean;
  /** Solo las que subí yo; sin `month`, el historial de todos los meses (las más recientes primero). */
  mine?: boolean;
}
