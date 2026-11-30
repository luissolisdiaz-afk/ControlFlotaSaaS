/**
 * Portal de pago de la empresa cliente y comprobantes "por confirmar" del dueño.
 * Coincide con apps/api/src/billing-portal.
 */
import type { Invoice, ISODate, Page, PaymentMethod, TenantStatus, UUID } from './types';

export type PaymentProofStatus = 'PENDING' | 'CONFIRMED' | 'REJECTED' | 'CANCELLED';
export type PaymentProvider = 'MANUAL' | 'FLOW' | 'MERCADO_PAGO' | 'WEBPAY';

export interface PaymentProof {
  id: UUID;
  tenantId: UUID;
  tenantName: string;
  tenantStatus: TenantStatus;
  invoiceId: UUID;
  invoiceNumber: string;
  /** Mes facturado, YYYY-MM. */
  invoicePeriod: string;
  invoiceTotal: number;
  invoiceBalance: number;
  invoiceStatus: Invoice['status'];
  status: PaymentProofStatus;
  amount: number;
  currency: string;
  method: PaymentMethod;
  reference: string | null;
  /** Fecha de la transferencia (YYYY-MM-DD). */
  paidOn: string;
  notes: string | null;
  file: { mimeType: string; sizeBytes: number };
  submittedByName: string | null;
  reviewedByName: string | null;
  reviewedAt: ISODate | null;
  reviewNote: string | null;
  paymentId: UUID | null;
  createdAt: ISODate;
}

/** Factura vista por la empresa (sin notas internas del dueño). */
export type PortalInvoice = Omit<Invoice, 'tenantName'> & {
  pendingProof: { id: UUID; amount: number; paidOn: string; createdAt: ISODate } | null;
};

export interface BankTransferSettings {
  enabled: boolean;
  bankName: string;
  accountType: string;
  accountNumber: string;
  holderName: string;
  holderTaxId: string;
  email: string | null;
  instructions: string | null;
}

export interface PaymentPortal {
  tenant: { name: string; status: TenantStatus; planName: string; currentPeriodEndsAt: ISODate | null };
  /** Saldo por moneda: total, vencido y lo que ya está informado por confirmar. */
  balances: { currency: string; balance: number; overdue: number; awaitingConfirmation: number }[];
  /** Emitidas con saldo (primero las que vencen antes) y las últimas pagadas. */
  invoices: PortalInvoice[];
  proofs: PaymentProof[];
  /** null si el dueño aún no configuró la cuenta para transferencias. */
  bankTransfer: BankTransferSettings | null;
  /** Pago en línea / suscripción con cobro automático: aún no disponible (próximamente). */
  onlinePayment: {
    available: boolean;
    providers: { provider: PaymentProvider; label: string; subscriptions: boolean }[];
    subscription: { provider: PaymentProvider; status: string; paymentMethodLabel: string | null; nextChargeAt: string | null } | null;
  };
}

export interface PaymentProofInput {
  amount: number;
  /** YYYY-MM-DD */
  paidOn: string;
  reference?: string;
  notes?: string;
}

export interface ConfirmProofInput {
  amount?: number;
  paidOn?: string;
  reference?: string | null;
  note?: string | null;
}

/** Métodos del cliente de la API para el portal de pago (ApiClient los incluye). */
export interface PaymentsApi {
  /** GET /billing (solo ADMIN; funciona con la empresa suspendida) */
  getPaymentPortal(): Promise<PaymentPortal>;
  /** POST /billing/invoices/:id/proofs (multipart: file + datos) */
  submitPaymentProof(invoiceId: UUID, file: File, input: PaymentProofInput): Promise<PaymentProof>;
  /** POST /billing/proofs/:id/cancel */
  cancelPaymentProof(id: UUID): Promise<PaymentProof>;
  /** GET /billing/proofs/:id/file (empresa) o /platform/payment-proofs/:id/file (dueño) → URL temporal */
  paymentProofFileUrl(id: UUID, scope?: 'tenant' | 'platform'): Promise<string>;
  /** GET /platform/payment-proofs?status=&tenantId=&limit=&offset= */
  listPaymentProofs(filter?: { status?: PaymentProofStatus; tenantId?: UUID; limit?: number; offset?: number }): Promise<Page<PaymentProof>>;
  /** POST /platform/payment-proofs/:id/confirm */
  confirmPaymentProof(id: UUID, input?: ConfirmProofInput): Promise<{ proof: PaymentProof; invoice: Invoice }>;
  /** POST /platform/payment-proofs/:id/reject */
  rejectPaymentProof(id: UUID, reason: string): Promise<PaymentProof>;
  /** GET /platform/settings/bank-transfer */
  getBankTransferSettings(): Promise<BankTransferSettings | null>;
  /** PUT /platform/settings/bank-transfer */
  saveBankTransferSettings(input: BankTransferSettings): Promise<BankTransferSettings>;
}
