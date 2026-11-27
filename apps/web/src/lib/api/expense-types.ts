/**
 * Facturas de gastos (mantención, reparaciones…) que suben el supervisor y el admin en PDF.
 * Mismo contrato que `GET/POST/PATCH /expenses` de la API (apps/api/src/expenses).
 */
import type { AmountField, AmountSource, ExpenseDocumentType, ExtractionStatus, ExtractionWarning } from '@expenses/invoice-extract';
import type { UUID } from './types';

export type { AmountField, AmountSource, ExpenseDocumentType, ExtractionStatus, ExtractionWarning };

export const EXPENSE_CATEGORIES = ['MAINTENANCE', 'REPAIR', 'TIRES', 'PARTS', 'FUEL', 'WASHING', 'TOLLS', 'OTHER'] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];
export const EXPENSE_DOC_TYPES: ExpenseDocumentType[] = ['FACTURA', 'FACTURA_EXENTA', 'BOLETA', 'NOTA_CREDITO', 'OTHER'];
export type ExpenseReviewStatus = 'PENDING_REVIEW' | 'CONFIRMED';

export interface ExpenseInvoice {
  id: UUID;
  vehicleId: UUID | null;
  vehicleIdentifier: string | null;
  /** Grupo / cliente final al que se imputa (se copia del vehículo al subir). */
  groupId?: UUID | null;
  groupName?: string | null;
  uploadedById: UUID;
  uploadedByName: string;
  category: ExpenseCategory;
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
  /** Clave del PDF (verlo con `fileUrl`). */
  fileKey: string;
  fileSizeBytes: number;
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
  pendingReview: { count: number; total: number };
}

export interface ExpenseUploadInput {
  category: ExpenseCategory;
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

export interface ExpenseFilter {
  month?: string;
  vehicleId?: UUID;
  /** UUID del grupo o 'none' (sin grupo). */
  groupId?: UUID | 'none';
  /** Solo Admin: gastos de los vehículos que maneja ese supervisor (su zona). */
  supervisorId?: UUID;
  uploadedById?: UUID;
  status?: ExpenseReviewStatus;
}
