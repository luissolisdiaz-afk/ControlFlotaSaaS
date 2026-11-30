/**
 * Portal de pago en el modo demo: mismas reglas que la API (apps/api/src/billing-portal).
 */
import { buildSimplePdf } from '@expenses/simple-pdf';
import { SEED_IDS } from '@seed/ids';
import { ApiError } from '../client';
import type { BankTransferSettings, PaymentPortal, PaymentProof, PaymentsApi, PortalInvoice } from '../payment-types';
import type { Invoice, UserRole } from '../types';
import type { MockDb, MockUser } from './seed-data';

type DbWithPayments = MockDb & { paymentProofs?: PaymentProof[]; bankTransfer?: BankTransferSettings | null };

interface Ctx {
  me(...roles: UserRole[]): Promise<{ db: MockDb; user: MockUser }>;
  /** Como `me`, pero deja pasar al ADMIN de una empresa suspendida (portal de pago). */
  meBilling(): Promise<{ db: MockDb; user: MockUser }>;
  persist(): Promise<void>;
  today(db: MockDb, tenantId: string): string;
}

const clone = <T>(v: T): T => structuredClone(v);
const nowIso = () => new Date().toISOString();
const ACCEPTED = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

function toDataUrl(bytes: Uint8Array, mime: string): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `data:${mime};base64,${btoa(bin)}`;
}

const DEMO_BANK: BankTransferSettings = {
  enabled: true,
  bankName: 'Banco de Chile',
  accountType: 'Cuenta corriente',
  accountNumber: '00-123-45678-09',
  holderName: 'Control Flota SpA',
  holderTaxId: '77.123.456-7',
  email: 'pagos@controlflota.example',
  instructions: 'Indica el número de factura en el comentario de la transferencia.',
};

/** Comprobante de transferencia de ejemplo (PDF) para la demo. */
function demoReceipt(inv: Invoice, paidOn: string): Uint8Array {
  return buildSimplePdf(
    [
      { text: 'COMPROBANTE DE TRANSFERENCIA', x: 140, y: 770, size: 18, bold: true },
      { text: 'Banco Demo - Transferencia a terceros', x: 170, y: 748, size: 11 },
      { text: 'Destinatario', x: 70, y: 690, size: 10 },
      { text: 'Control Flota SpA - 77.123.456-7', x: 230, y: 690, size: 12 },
      { text: 'Monto', x: 70, y: 665, size: 10 },
      { text: `${inv.currency} ${inv.balance.toLocaleString('es-CL')}`, x: 230, y: 665, size: 14, bold: true },
      { text: 'Fecha', x: 70, y: 640, size: 10 },
      { text: paidOn.split('-').reverse().join('/'), x: 230, y: 640, size: 12 },
      { text: 'Comentario', x: 70, y: 615, size: 10 },
      { text: `Factura ${inv.number}`, x: 230, y: 615, size: 12 },
      { text: 'N. de operacion', x: 70, y: 590, size: 10 },
      { text: 'OP-55120387', x: 230, y: 590, size: 12 },
      { text: 'Documento de ejemplo generado por la demo de ControlFlota.', x: 70, y: 120, size: 9 },
    ],
    [{ x: 50, y: 570, w: 495, h: 220 }],
  );
}

function toProof(db: MockDb, inv: Invoice, p: Omit<PaymentProof, 'tenantName' | 'tenantStatus' | 'invoiceNumber' | 'invoicePeriod' | 'invoiceTotal' | 'invoiceBalance' | 'invoiceStatus'>): PaymentProof {
  const t = db.tenants.find((x) => x.id === inv.tenantId);
  return {
    ...p,
    tenantName: inv.tenantName,
    tenantStatus: t?.status ?? 'ACTIVE',
    invoiceNumber: inv.number,
    invoicePeriod: inv.period,
    invoiceTotal: inv.total,
    invoiceBalance: inv.balance,
    invoiceStatus: inv.status,
  };
}

export class MockPayments implements PaymentsApi {
  constructor(private readonly ctx: Ctx) {}

  /** Primera vez: datos bancarios demo y un comprobante por confirmar de Transportes Andinos. */
  private ensure(db: MockDb): { proofs: PaymentProof[]; fresh: boolean } {
    const d = db as DbWithPayments;
    if (d.paymentProofs) return { proofs: d.paymentProofs, fresh: false };
    d.bankTransfer ??= DEMO_BANK;
    d.paymentProofs = [];
    const inv = db.invoices.find((i) => i.tenantId === SEED_IDS.tenant && i.status === 'ISSUED');
    if (inv) {
      const paidOn = this.ctx.today(db, inv.tenantId);
      const pdf = demoReceipt(inv, paidOn);
      const id = crypto.randomUUID();
      db.files[`receipt/${id}`] = toDataUrl(pdf, 'application/pdf');
      const admin = db.users.find((u) => u.tenantId === inv.tenantId && u.role === 'ADMIN');
      d.paymentProofs.push(
        toProof(db, inv, {
          id,
          tenantId: inv.tenantId,
          invoiceId: inv.id,
          status: 'PENDING',
          amount: inv.balance,
          currency: inv.currency,
          method: 'BANK_TRANSFER',
          reference: 'OP-55120387',
          paidOn,
          notes: null,
          file: { mimeType: 'application/pdf', sizeBytes: pdf.length },
          submittedByName: admin ? `${admin.firstName} ${admin.lastName}` : null,
          reviewedByName: null,
          reviewedAt: null,
          reviewNote: null,
          paymentId: null,
          createdAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        }),
      );
    }
    return { proofs: d.paymentProofs, fresh: true };
  }

  /** Comprobantes por confirmar (resumen del panel del dueño). */
  pendingCount(db: MockDb): number {
    return this.ensure(db).proofs.filter((p) => p.status === 'PENDING').length;
  }

  private async session(owner: boolean) {
    const { db, user } = owner ? await this.ctx.me('SUPERADMIN') : await this.ctx.meBilling();
    const { proofs, fresh } = this.ensure(db);
    if (fresh) await this.ctx.persist();
    return { db, user, proofs };
  }

  /** Refresca los datos de factura que el comprobante muestra. */
  private view(db: MockDb, p: PaymentProof): PaymentProof {
    const inv = db.invoices.find((i) => i.id === p.invoiceId);
    return clone(inv ? toProof(db, inv, p) : p);
  }

  getPaymentPortal: PaymentsApi['getPaymentPortal'] = async () => {
    const { db, user, proofs } = await this.session(false);
    const t = db.tenants.find((x) => x.id === user.tenantId)!;
    const mine = db.invoices.filter((i) => i.tenantId === t.id);
    const open = mine.filter((i) => i.status === 'ISSUED').sort((a, b) => (a.dueAt ?? '').localeCompare(b.dueAt ?? ''));
    const paid = mine.filter((i) => i.status === 'PAID').sort((a, b) => b.period.localeCompare(a.period)).slice(0, 12);
    const pending = new Map(proofs.filter((p) => p.tenantId === t.id && p.status === 'PENDING').map((p) => [p.invoiceId, p]));
    const invoices: PortalInvoice[] = [...open, ...paid].map(({ tenantName: _n, ...i }) => {
      const p = pending.get(i.id);
      return { ...i, pendingProof: p ? { id: p.id, amount: p.amount, paidOn: p.paidOn, createdAt: p.createdAt } : null };
    });
    const balances = new Map<string, PaymentPortal['balances'][number]>();
    for (const i of invoices.filter((x) => x.status === 'ISSUED')) {
      const b = balances.get(i.currency) ?? { currency: i.currency, balance: 0, overdue: 0, awaitingConfirmation: 0 };
      b.balance += i.balance;
      if (i.overdue) b.overdue += i.balance;
      if (i.pendingProof) b.awaitingConfirmation += Math.min(i.pendingProof.amount, i.balance);
      balances.set(i.currency, b);
    }
    const bank = (db as DbWithPayments).bankTransfer;
    const planName = db.plans.find((p) => p.code === t.plan)?.name ?? t.plan;
    return clone({
      tenant: { name: t.name, status: t.status, planName, currentPeriodEndsAt: t.currentPeriodEndsAt ?? null },
      balances: [...balances.values()],
      invoices,
      proofs: proofs.filter((p) => p.tenantId === t.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 30).map((p) => this.view(db, p)),
      bankTransfer: bank?.enabled ? bank : null,
      onlinePayment: { available: false, providers: [], subscription: null },
    });
  };

  submitPaymentProof: PaymentsApi['submitPaymentProof'] = async (invoiceId, file, input) => {
    const { db, user, proofs } = await this.session(false);
    if (!ACCEPTED.includes(file.type)) throw new ApiError('unsupported_file_type', 415);
    const inv = db.invoices.find((i) => i.id === invoiceId && i.tenantId === user.tenantId);
    if (!inv) throw new ApiError('not_found', 404);
    if (inv.status !== 'ISSUED') throw new ApiError('invoice_not_payable', 409);
    if (!(input.amount > 0) || input.amount > inv.balance) throw new ApiError('invalid_amount', 422, undefined, { balance: inv.balance });
    const today = this.ctx.today(db, inv.tenantId);
    if (input.paidOn > today) throw new ApiError('paid_on_in_future', 422);
    if (proofs.some((p) => p.invoiceId === invoiceId && p.status === 'PENDING')) throw new ApiError('proof_already_pending', 409);
    const key = `receipt/${crypto.randomUUID()}`;
    db.files[key] = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    const proof = toProof(db, inv, {
      id: key.slice('receipt/'.length),
      tenantId: inv.tenantId,
      invoiceId,
      status: 'PENDING',
      amount: input.amount,
      currency: inv.currency,
      method: 'BANK_TRANSFER',
      reference: input.reference?.trim() || null,
      paidOn: input.paidOn,
      notes: input.notes?.trim() || null,
      file: { mimeType: file.type, sizeBytes: file.size },
      submittedByName: `${user.firstName} ${user.lastName}`,
      reviewedByName: null,
      reviewedAt: null,
      reviewNote: null,
      paymentId: null,
      createdAt: nowIso(),
    });
    proofs.push(proof);
    await this.ctx.persist();
    return clone(proof);
  };

  cancelPaymentProof: PaymentsApi['cancelPaymentProof'] = async (id) => {
    const { db, user, proofs } = await this.session(false);
    const p = proofs.find((x) => x.id === id && x.tenantId === user.tenantId);
    if (!p) throw new ApiError('not_found', 404);
    if (p.status !== 'PENDING') throw new ApiError('proof_not_pending', 409);
    p.status = 'CANCELLED';
    await this.ctx.persist();
    return this.view(db, p);
  };

  paymentProofFileUrl: PaymentsApi['paymentProofFileUrl'] = async (id, scope = 'tenant') => {
    const { db, user, proofs } = await this.session(scope === 'platform');
    const p = proofs.find((x) => x.id === id && (user.role === 'SUPERADMIN' || x.tenantId === user.tenantId));
    if (!p) throw new ApiError('not_found', 404);
    const url = db.files[`receipt/${id}`];
    if (!url) throw new ApiError('not_found', 404);
    return url;
  };

  listPaymentProofs: PaymentsApi['listPaymentProofs'] = async (filter = {}) => {
    const { db, proofs } = await this.session(true);
    const items = proofs
      .filter((p) => (!filter.status || p.status === filter.status) && (!filter.tenantId || p.tenantId === filter.tenantId))
      .sort((a, b) => (filter.status === 'PENDING' ? a.createdAt.localeCompare(b.createdAt) : b.createdAt.localeCompare(a.createdAt)));
    const offset = filter.offset ?? 0;
    return { items: items.slice(offset, offset + (filter.limit ?? 50)).map((p) => this.view(db, p)), total: items.length };
  };

  confirmPaymentProof: PaymentsApi['confirmPaymentProof'] = async (id, input = {}) => {
    const { db, user, proofs } = await this.session(true);
    const p = proofs.find((x) => x.id === id);
    if (!p) throw new ApiError('not_found', 404);
    if (p.status !== 'PENDING') throw new ApiError('proof_not_pending', 409);
    const inv = db.invoices.find((i) => i.id === p.invoiceId)!;
    if (inv.status !== 'ISSUED') throw new ApiError('invoice_not_payable', 409);
    const amount = input.amount ?? p.amount;
    if (!(amount > 0) || amount > inv.balance) throw new ApiError('invalid_amount', 422, undefined, { balance: inv.balance });
    inv.amountPaid = Math.round((inv.amountPaid + amount) * 100) / 100;
    inv.balance = Math.round((inv.total - inv.amountPaid) * 100) / 100;
    if (inv.balance <= 0) {
      inv.balance = 0;
      inv.status = 'PAID';
      inv.overdue = false;
      inv.paidAt = `${input.paidOn ?? p.paidOn}T12:00:00.000Z`;
    }
    Object.assign(p, {
      status: 'CONFIRMED',
      paymentId: crypto.randomUUID(),
      reviewedByName: `${user.firstName} ${user.lastName}`,
      reviewedAt: nowIso(),
      reviewNote: input.note ?? null,
      ...(input.reference !== undefined ? { reference: input.reference } : {}),
    });
    await this.ctx.persist();
    return { proof: this.view(db, p), invoice: clone(inv) };
  };

  rejectPaymentProof: PaymentsApi['rejectPaymentProof'] = async (id, reason) => {
    const { db, user, proofs } = await this.session(true);
    const p = proofs.find((x) => x.id === id);
    if (!p) throw new ApiError('not_found', 404);
    if (p.status !== 'PENDING') throw new ApiError('proof_not_pending', 409);
    if (reason.trim().length < 3) throw new ApiError('validation_failed', 422);
    Object.assign(p, { status: 'REJECTED', reviewedByName: `${user.firstName} ${user.lastName}`, reviewedAt: nowIso(), reviewNote: reason.trim() });
    await this.ctx.persist();
    return this.view(db, p);
  };

  getBankTransferSettings: PaymentsApi['getBankTransferSettings'] = async () => {
    const { db } = await this.session(true);
    return clone((db as DbWithPayments).bankTransfer ?? null);
  };

  saveBankTransferSettings: PaymentsApi['saveBankTransferSettings'] = async (input) => {
    const { db } = await this.session(true);
    (db as DbWithPayments).bankTransfer = clone(input);
    await this.ctx.persist();
    return clone(input);
  };
}
