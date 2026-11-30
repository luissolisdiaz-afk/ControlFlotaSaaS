import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type PaymentProofStatus } from '@prisma/client';
import { ApiError, conflict, notFound, unprocessable } from '../common/api-error';
import { localDateKey } from '../common/geo';
import { money, roundMoney } from '../common/money';
import { env } from '../config/env';
import { MailService } from '../mail/mail.service';
import { BillingService, serializeInvoice } from '../platform/billing.service';
import { PrismaService } from '../prisma/prisma.service';
import { compressPdf, compressPhoto } from '../uploads/compress';
import { ALLOWED_BY_KIND, sniffMime } from '../uploads/file-type';
import { pdfLinesIsolated } from '../uploads/pdf-jobs';
import { StorageService } from '../uploads/storage.service';
import { onlinePaymentInfo } from './payment-gateways';
import { PaymentSettingsService } from './payment-settings.service';

export interface SubmitProofInput {
  amount: number;
  paidOn: string;
  reference: string | null;
  notes: string | null;
}

export interface ConfirmProofInput {
  /** Monto realmente recibido (si difiere de lo declarado). Por defecto, el declarado. */
  amount?: number;
  /** Fecha en que llegó el dinero (YYYY-MM-DD). Por defecto, la que declaró la empresa. */
  paidOn?: string;
  reference?: string | null;
  note?: string | null;
}

const include = {
  tenant: { select: { name: true, status: true } },
  invoice: { select: { number: true, periodStart: true, total: true, amountPaid: true, status: true, currency: true } },
  attachment: { select: { storageKey: true, mimeType: true, sizeBytes: true } },
  submittedBy: { select: { firstName: true, lastName: true, email: true } },
  reviewedBy: { select: { firstName: true, lastName: true } },
} satisfies Prisma.PaymentProofInclude;
type Row = Prisma.PaymentProofGetPayload<{ include: typeof include }>;

const DAY = 86_400_000;
const day = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (ymd: string, n: number) => day(new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY));
const name = (u: { firstName: string; lastName: string } | null) => (u ? `${u.firstName} ${u.lastName}`.trim() : null);

export function serializeProof(r: Row) {
  return {
    id: r.id,
    tenantId: r.tenantId,
    tenantName: r.tenant.name,
    tenantStatus: r.tenant.status,
    invoiceId: r.invoiceId,
    invoiceNumber: r.invoice.number,
    invoicePeriod: r.invoice.periodStart.toISOString().slice(0, 7),
    invoiceTotal: Number(r.invoice.total),
    invoiceBalance: Number(r.invoice.total.sub(r.invoice.amountPaid)),
    invoiceStatus: r.invoice.status,
    status: r.status,
    amount: Number(r.amount),
    currency: r.currency,
    method: r.method,
    reference: r.reference,
    paidOn: day(r.paidOn),
    notes: r.notes,
    file: { mimeType: r.attachment.mimeType, sizeBytes: r.attachment.sizeBytes },
    submittedByName: name(r.submittedBy),
    reviewedByName: name(r.reviewedBy),
    reviewedAt: r.reviewedAt?.toISOString() ?? null,
    reviewNote: r.reviewNote,
    paymentId: r.paymentId,
    createdAt: r.createdAt.toISOString(),
  };
}

/**
 * Portal de pago de la empresa cliente y bandeja "por confirmar" del dueño.
 * - El Admin de la empresa ve lo que debe, los datos para transferir y sube el comprobante.
 * - El comprobante queda PENDING hasta que el Superadmin lo confirma (se registra el pago
 *   con BillingService.applyPayment, en la misma transacción) o lo rechaza con un motivo.
 */
@Injectable()
export class PaymentProofsService {
  private readonly logger = new Logger('PaymentProofs');

  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
    private readonly storage: StorageService,
    private readonly settings: PaymentSettingsService,
    private readonly mail: MailService,
  ) {}

  // --- Empresa --------------------------------------------------------------------------------

  /** Resumen del portal: deuda por moneda, facturas, comprobantes recientes y cómo pagar. */
  async portal(tenantId: string) {
    const tenant = await this.prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { name: true, status: true, currentPeriodEndsAt: true, planRef: { select: { name: true } } },
    });
    const [open, history, proofs, bank, subscription] = await Promise.all([
      this.prisma.invoice.findMany({ where: { tenantId, status: 'ISSUED' }, orderBy: [{ dueAt: 'asc' }, { periodStart: 'asc' }] }),
      this.prisma.invoice.findMany({ where: { tenantId, status: 'PAID' }, orderBy: { periodStart: 'desc' }, take: 12 }),
      this.prisma.paymentProof.findMany({ where: { tenantId }, include, orderBy: { createdAt: 'desc' }, take: 30 }),
      this.settings.bankTransfer(),
      this.prisma.billingSubscription.findUnique({ where: { tenantId } }),
    ]);
    const pendingByInvoice = new Map(proofs.filter((p) => p.status === 'PENDING').map((p) => [p.invoiceId, p]));
    const invoices = [...open, ...history].map((i) => {
      const s = serializeInvoice(i);
      const pending = pendingByInvoice.get(i.id);
      // Para la empresa no se exponen notas internas del dueño.
      const { notes: _n, tenantName: _t, ...rest } = s;
      return { ...rest, pendingProof: pending ? { id: pending.id, amount: Number(pending.amount), paidOn: day(pending.paidOn), createdAt: pending.createdAt.toISOString() } : null };
    });
    const byCurrency = new Map<string, { currency: string; balance: number; overdue: number; awaitingConfirmation: number }>();
    for (const inv of invoices.filter((i) => i.status === 'ISSUED')) {
      const b = byCurrency.get(inv.currency) ?? { currency: inv.currency, balance: 0, overdue: 0, awaitingConfirmation: 0 };
      b.balance += inv.balance;
      if (inv.overdue) b.overdue += inv.balance;
      if (inv.pendingProof) b.awaitingConfirmation += Math.min(inv.pendingProof.amount, inv.balance);
      byCurrency.set(inv.currency, b);
    }
    return {
      tenant: {
        name: tenant.name,
        status: tenant.status,
        planName: tenant.planRef.name,
        currentPeriodEndsAt: tenant.currentPeriodEndsAt?.toISOString() ?? null,
      },
      balances: [...byCurrency.values()],
      invoices,
      proofs: proofs.map(serializeProof),
      bankTransfer: bank?.enabled ? bank : null,
      onlinePayment: {
        ...onlinePaymentInfo(),
        subscription: subscription
          ? { provider: subscription.provider, status: subscription.status, paymentMethodLabel: subscription.paymentMethodLabel, nextChargeAt: subscription.nextChargeAt ? day(subscription.nextChargeAt) : null }
          : null,
      },
    };
  }

  /** Sube el comprobante (imagen o PDF) de una transferencia para una factura emitida. */
  async submit(tenantId: string, userId: string, invoiceId: string, file: Express.Multer.File | undefined, input: SubmitProofInput) {
    if (!file) throw new ApiError('file_required', 422);
    const sniffed = sniffMime(file.buffer);
    if (!sniffed || !ALLOWED_BY_KIND.RECEIPT.includes(sniffed.mime)) throw new ApiError('unsupported_file_type', 415);

    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } });
    const invoice = await this.prisma.invoice.findFirst({ where: { id: invoiceId, tenantId } });
    if (!invoice) throw notFound();
    if (invoice.status !== 'ISSUED') throw conflict('invoice_not_payable', 'La factura no tiene saldo por pagar');
    const balance = invoice.total.sub(invoice.amountPaid);
    const amount = roundMoney(money(input.amount), invoice.currency);
    if (amount.lte(0) || amount.gt(balance)) throw unprocessable('invalid_amount', { balance: Number(balance) });
    const today = localDateKey(new Date(), tenant.timezone);
    if (input.paidOn > today) throw unprocessable('paid_on_in_future');
    if (input.paidOn < addDays(today, -365)) throw unprocessable('paid_on_too_old');
    if (await this.prisma.paymentProof.findFirst({ where: { invoiceId, status: 'PENDING' }, select: { id: true } })) {
      throw conflict('proof_already_pending', 'Esta factura ya tiene un comprobante por confirmar');
    }

    // Compresión como el resto de los archivos (fotos a WEBP/JPEG, PDF escaneados más livianos).
    let content: Buffer = file.buffer;
    let stored = sniffed;
    if (sniffed.mime.startsWith('image/')) {
      const small = await compressPhoto(content, sniffed.mime);
      if (small) {
        content = small.buffer;
        stored = { mime: small.mime, ext: small.ext };
      }
    } else {
      const hasText = await pdfLinesIsolated(content, 1)
        .then((l) => l.length > 3)
        .catch(() => false);
      content = (await compressPdf(content, hasText)) ?? content;
    }
    const key = `tenants/${tenantId}/receipt/${new Date().toISOString().slice(0, 7)}/${randomUUID()}.${stored.ext}`;
    await this.storage.put(key, content, stored.mime);

    let proof: Row;
    try {
      proof = await this.prisma.$transaction(async (tx) => {
        const att = await tx.attachment.create({
          data: {
            tenantId,
            kind: 'RECEIPT',
            storageKey: key,
            mimeType: stored.mime,
            sizeBytes: content.length,
            sha256: createHash('sha256').update(content).digest('hex'),
            uploadedById: userId,
          },
        });
        return tx.paymentProof.create({
          data: {
            tenantId,
            invoiceId,
            amount,
            currency: invoice.currency,
            method: 'BANK_TRANSFER',
            reference: input.reference,
            paidOn: new Date(`${input.paidOn}T00:00:00Z`),
            notes: input.notes,
            attachmentId: att.id,
            submittedById: userId,
          },
          include,
        });
      });
    } catch (e) {
      await this.storage.remove(key).catch(() => undefined);
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('proof_already_pending', 'Esta factura ya tiene un comprobante por confirmar');
      throw e;
    }
    void this.notifyOwner(proof);
    return serializeProof(proof);
  }

  /** La empresa retira un comprobante que aún no se revisó (p. ej. subió el archivo equivocado). */
  async cancel(tenantId: string, id: string) {
    const { count } = await this.prisma.paymentProof.updateMany({ where: { id, tenantId, status: 'PENDING' }, data: { status: 'CANCELLED' } });
    if (count === 0) {
      const exists = await this.prisma.paymentProof.findFirst({ where: { id, tenantId }, select: { id: true } });
      if (!exists) throw notFound();
      throw conflict('proof_not_pending', 'El comprobante ya fue revisado');
    }
    return this.get(id, tenantId);
  }

  async get(id: string, tenantId?: string) {
    const row = await this.prisma.paymentProof.findFirst({ where: { id, ...(tenantId ? { tenantId } : {}) }, include });
    if (!row) throw notFound();
    return serializeProof(row);
  }

  /** URL temporal (5 min) para ver el comprobante. Con tenantId, solo los de esa empresa. */
  async fileUrl(id: string, tenantId?: string) {
    const row = await this.prisma.paymentProof.findFirst({ where: { id, ...(tenantId ? { tenantId } : {}) }, select: { attachment: { select: { storageKey: true } } } });
    if (!row) throw notFound();
    return { url: await this.storage.signedUrl(row.attachment.storageKey) };
  }

  // --- Dueño de la plataforma -----------------------------------------------------------------

  async list(filter: { status?: PaymentProofStatus; tenantId?: string; limit: number; offset: number }) {
    const where: Prisma.PaymentProofWhereInput = {
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.tenantId ? { tenantId: filter.tenantId } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.paymentProof.findMany({
        where,
        include,
        // Por confirmar: el más antiguo primero (orden de llegada); el resto, el más reciente primero.
        orderBy: { createdAt: filter.status === 'PENDING' ? 'asc' : 'desc' },
        take: filter.limit,
        skip: filter.offset,
      }),
      this.prisma.paymentProof.count({ where }),
    ]);
    return { items: items.map(serializeProof), total };
  }

  /** Confirma el comprobante: registra el pago en la factura y deja el comprobante CONFIRMED. */
  async confirm(id: string, input: ConfirmProofInput, reviewerId: string) {
    const proof = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM payment_proofs WHERE id = ${id}::uuid FOR UPDATE`;
      if (locked.length === 0) throw notFound();
      const p = await tx.paymentProof.findUniqueOrThrow({ where: { id } });
      if (p.status !== 'PENDING') throw conflict('proof_not_pending', 'El comprobante ya fue revisado');
      const paidOn = input.paidOn ?? day(p.paidOn);
      const payment = await this.billing.applyPayment(
        tx,
        p.invoiceId,
        {
          amount: input.amount ?? p.amount,
          method: p.method,
          reference: input.reference !== undefined ? input.reference : p.reference,
          // Mediodía UTC: el pago cae en el mismo día y mes en Chile (UTC-3/-4).
          paidAt: new Date(`${paidOn}T12:00:00Z`),
          notes: input.note ?? null,
        },
        reviewerId,
      );
      return tx.paymentProof.update({
        where: { id },
        data: { status: 'CONFIRMED', paymentId: payment.id, reviewedById: reviewerId, reviewedAt: new Date(), reviewNote: input.note ?? null },
        include,
      });
    });
    void this.notifyTenant(proof);
    return { proof: serializeProof(proof), invoice: await this.billing.getInvoice(proof.invoiceId) };
  }

  async reject(id: string, reason: string, reviewerId: string) {
    const { count } = await this.prisma.paymentProof.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'REJECTED', reviewedById: reviewerId, reviewedAt: new Date(), reviewNote: reason },
    });
    if (count === 0) {
      if (!(await this.prisma.paymentProof.findUnique({ where: { id }, select: { id: true } }))) throw notFound();
      throw conflict('proof_not_pending', 'El comprobante ya fue revisado');
    }
    const proof = await this.prisma.paymentProof.findUniqueOrThrow({ where: { id }, include });
    void this.notifyTenant(proof);
    return serializeProof(proof);
  }

  // --- Avisos por correo (nunca rompen la operación) -------------------------------------------

  private async notifyOwner(p: Row) {
    try {
      const owners = await this.prisma.user.findMany({ where: { role: 'SUPERADMIN', isActive: true }, select: { email: true } });
      const amount = `${Number(p.amount).toLocaleString('es-CL')} ${p.currency}`;
      for (const o of owners) {
        await this.mail.send({
          to: o.email,
          template: 'payment_proof_submitted',
          subject: `Comprobante por confirmar: ${p.tenant.name} (${p.invoice.number})`,
          text: `${p.tenant.name} informa una transferencia de ${amount} del ${day(p.paidOn)} para la factura ${p.invoice.number}.`,
          link: `${env().APP_PUBLIC_URL}/platform/billing`,
        });
      }
    } catch (e) {
      this.logger.error(`No se pudo avisar del comprobante ${p.id}: ${(e as Error).message}`);
    }
  }

  private async notifyTenant(p: Row) {
    if (!p.submittedBy?.email) return;
    const confirmed = p.status === 'CONFIRMED';
    await this.mail.send({
      to: p.submittedBy.email,
      template: confirmed ? 'payment_proof_confirmed' : 'payment_proof_rejected',
      subject: confirmed ? `Pago confirmado: factura ${p.invoice.number}` : `Comprobante no confirmado: factura ${p.invoice.number}`,
      text: confirmed ? `Registramos tu pago de la factura ${p.invoice.number}.` : `Motivo: ${p.reviewNote ?? '—'}. Puedes subir un nuevo comprobante desde el portal de pago.`,
      link: `${env().APP_PUBLIC_URL}/company/billing`,
    });
  }
}
