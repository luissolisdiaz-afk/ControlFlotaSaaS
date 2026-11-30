import { Injectable } from '@nestjs/common';
import { InvoiceStatus, PaymentMethod, Prisma, type Invoice, type Payment, type PaymentProvider, type Plan } from '@prisma/client';
import { ApiError, conflict, notFound, unprocessable } from '../common/api-error';
import { money, roundMoney, toNumber } from '../common/money';
import { PrismaService } from '../prisma/prisma.service';

export interface InvoiceLine {
  description: string;
  quantity: number;
  unitPrice: number;
  amount: number;
}

export interface PlanInput {
  code: string;
  name: string;
  description?: string | null;
  currency: string;
  monthlyPrice: number;
  pricePerVehicle: number;
  includedVehicles: number;
  taxRate: number;
  maxVehicles: number;
  maxUsers: number;
  features?: string[];
  isActive?: boolean;
}

const DAY = 86_400_000;
const dateOnly = (s: string) => new Date(`${s}T00:00:00Z`);
const today = () => dateOnly(new Date().toISOString().slice(0, 10));

export function serializePlan(p: Plan) {
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    description: p.description,
    currency: p.currency,
    monthlyPrice: Number(p.monthlyPrice),
    pricePerVehicle: Number(p.pricePerVehicle),
    includedVehicles: p.includedVehicles,
    taxRate: Number(p.taxRate),
    maxVehicles: p.maxVehicles,
    maxUsers: p.maxUsers,
    features: p.features,
    isActive: p.isActive,
  };
}

export function serializePayment(p: Payment) {
  return {
    id: p.id,
    invoiceId: p.invoiceId,
    tenantId: p.tenantId,
    amount: Number(p.amount),
    currency: p.currency,
    method: p.method,
    provider: p.provider,
    reference: p.reference,
    paidAt: p.paidAt.toISOString(),
    notes: p.notes,
    createdAt: p.createdAt.toISOString(),
  };
}

export function serializeInvoice(i: Invoice & { tenant?: { name: string } | null; payments?: Payment[] }) {
  const balance = Number(i.total) - Number(i.amountPaid);
  const due = i.dueAt ? i.dueAt.toISOString().slice(0, 10) : null;
  return {
    id: i.id,
    tenantId: i.tenantId,
    tenantName: i.tenant?.name ?? null,
    number: i.number,
    status: i.status,
    currency: i.currency,
    periodStart: i.periodStart.toISOString().slice(0, 10),
    periodEnd: i.periodEnd.toISOString().slice(0, 10),
    /** Mes facturado `YYYY-MM` (inicio del período). */
    period: i.periodStart.toISOString().slice(0, 7),
    lines: i.lines as unknown as InvoiceLine[],
    subtotal: Number(i.subtotal),
    taxAmount: Number(i.taxAmount),
    total: Number(i.total),
    amount: Number(i.total),
    amountPaid: Number(i.amountPaid),
    balance,
    /** Emitida, con saldo y vencida. */
    overdue: i.status === 'ISSUED' && balance > 0 && !!i.dueAt && i.dueAt < today(),
    issuedAt: i.issuedAt?.toISOString() ?? null,
    dueAt: due,
    paidAt: i.paidAt?.toISOString() ?? null,
    voidedAt: i.voidedAt?.toISOString() ?? null,
    voidReason: i.voidReason,
    taxDocumentNumber: i.taxDocumentNumber,
    notes: i.notes,
    payments: i.payments?.map(serializePayment),
    createdAt: i.createdAt.toISOString(),
  };
}

/**
 * Facturación del dueño de la plataforma: planes con precio, facturas por período,
 * registro de pagos y resumen de ingresos / cuentas por cobrar.
 * Los montos se calculan con Decimal (nunca con float) y se redondean según la moneda.
 */
@Injectable()
export class BillingService {
  constructor(private readonly prisma: PrismaService) {}

  // --- Planes -----------------------------------------------------------------------------
  async listPlans() {
    return (await this.prisma.plan.findMany({ orderBy: { monthlyPrice: 'asc' } })).map(serializePlan);
  }

  async createPlan(input: PlanInput) {
    if (await this.prisma.plan.findUnique({ where: { code: input.code } })) throw conflict('plan_code_taken');
    return serializePlan(await this.prisma.plan.create({ data: input }));
  }

  async updatePlan(id: string, patch: Partial<Omit<PlanInput, 'code'>>) {
    const plan = await this.prisma.plan.findUnique({ where: { id } });
    if (!plan) throw notFound();
    return serializePlan(await this.prisma.plan.update({ where: { id }, data: patch }));
  }

  // --- Cotización -------------------------------------------------------------------------
  /** Líneas y totales del cargo mensual de una empresa según su plan y vehículos activos. */
  async quote(tenantId: string, months = 1) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, include: { planRef: true } });
    if (!tenant) throw notFound();
    const vehicles = await this.prisma.vehicle.count({ where: { tenantId, archivedAt: null } });
    return { tenant, ...this.price(tenant.planRef, vehicles, months) };
  }

  price(plan: Plan, vehicles: number, months = 1) {
    const lines: InvoiceLine[] = [];
    if (plan.monthlyPrice.gt(0)) {
      lines.push({ description: `Plan ${plan.name}`, quantity: months, unitPrice: Number(plan.monthlyPrice), amount: Number(plan.monthlyPrice.mul(months)) });
    }
    const extra = Math.max(0, vehicles - plan.includedVehicles);
    if (extra > 0 && plan.pricePerVehicle.gt(0)) {
      const qty = extra * months;
      lines.push({ description: 'Vehículos adicionales', quantity: qty, unitPrice: Number(plan.pricePerVehicle), amount: Number(plan.pricePerVehicle.mul(qty)) });
    }
    return { lines, ...this.totals(lines, plan.currency, Number(plan.taxRate)) };
  }

  private totals(lines: InvoiceLine[], currency: string, taxRate: number) {
    const subtotal = roundMoney(lines.reduce((acc, l) => acc.add(money(l.amount)), money(0)), currency);
    const taxAmount = roundMoney(subtotal.mul(taxRate), currency);
    return { currency, subtotal, taxAmount, total: subtotal.add(taxAmount) };
  }

  // --- Facturas ---------------------------------------------------------------------------
  private async nextNumber(tx: Prisma.TransactionClient, year: number): Promise<string> {
    const [{ n }] = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('invoice_number_seq') AS n`;
    return `CF-${year}-${String(n).padStart(6, '0')}`;
  }

  async createInvoice(
    input: {
      tenantId: string;
      periodStart: string;
      periodEnd: string;
      lines?: { description: string; quantity: number; unitPrice: number }[];
      dueDays: number;
      issue: boolean;
      notes?: string | null;
      taxDocumentNumber?: string | null;
    },
    createdById: string,
  ) {
    const { tenant, ...quote } = await this.quote(input.tenantId);
    const currency = tenant.planRef.currency;
    let lines = quote.lines;
    let totals = { subtotal: quote.subtotal, taxAmount: quote.taxAmount, total: quote.total };
    if (input.lines?.length) {
      lines = input.lines.map((l) => ({ ...l, amount: Number(roundMoney(money(l.unitPrice).mul(l.quantity), currency)) }));
      totals = this.totals(lines, currency, Number(tenant.planRef.taxRate));
    }
    if (lines.length === 0) throw unprocessable('empty_invoice', undefined, 'El plan no tiene precio: agrega líneas manualmente');
    if (input.periodStart > input.periodEnd) throw unprocessable('invalid_period');

    const now = new Date();
    try {
      const invoice = await this.prisma.$transaction(async (tx) =>
        tx.invoice.create({
          data: {
            tenantId: tenant.id,
            number: await this.nextNumber(tx, now.getUTCFullYear()),
            status: input.issue ? 'ISSUED' : 'DRAFT',
            currency,
            periodStart: dateOnly(input.periodStart),
            periodEnd: dateOnly(input.periodEnd),
            lines: lines as unknown as Prisma.InputJsonValue,
            ...totals,
            issuedAt: input.issue ? now : null,
            dueAt: input.issue ? new Date(today().getTime() + input.dueDays * DAY) : null,
            notes: input.notes ?? null,
            taxDocumentNumber: input.taxDocumentNumber ?? null,
            createdById,
          },
          include: { tenant: { select: { name: true } } },
        }),
      );
      return serializeInvoice(invoice);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('period_already_invoiced');
      throw e;
    }
  }

  /**
   * Factura el mes `YYYY-MM` a todas las empresas ACTIVAS que aún no lo tienen facturado.
   * Idempotente: volver a ejecutarlo no duplica (índice único parcial por período).
   */
  async generateMonth(month: string, dueDays: number, createdById: string) {
    const [y, m] = month.split('-').map(Number) as [number, number];
    const periodStart = `${month}-01`;
    const periodEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const tenants = await this.prisma.tenant.findMany({
      where: { status: 'ACTIVE', invoices: { none: { periodStart: dateOnly(periodStart), periodEnd: dateOnly(periodEnd), status: { not: 'VOID' } } } },
      select: { id: true, name: true },
    });
    const created: string[] = [];
    const skipped: { tenantId: string; reason: string }[] = [];
    for (const t of tenants) {
      try {
        const inv = await this.createInvoice({ tenantId: t.id, periodStart, periodEnd, dueDays, issue: true }, createdById);
        created.push(inv.number);
      } catch (e) {
        skipped.push({ tenantId: t.id, reason: e instanceof ApiError ? e.code : 'error' });
      }
    }
    return { periodStart, periodEnd, created, skipped };
  }

  async listInvoices(filter: { tenantId?: string; status?: InvoiceStatus[]; overdue?: boolean; limit: number; offset: number }) {
    const where: Prisma.InvoiceWhereInput = {
      ...(filter.tenantId ? { tenantId: filter.tenantId } : {}),
      ...(filter.status?.length ? { status: { in: filter.status } } : {}),
      ...(filter.overdue ? { status: 'ISSUED', dueAt: { lt: today() } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.invoice.findMany({
        where,
        include: { tenant: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: filter.limit,
        skip: filter.offset,
      }),
      this.prisma.invoice.count({ where }),
    ]);
    return { items: items.map(serializeInvoice), total };
  }

  async getInvoice(id: string, tenantId?: string) {
    const invoice = await this.prisma.invoice.findFirst({
      where: { id, ...(tenantId ? { tenantId } : {}) },
      include: { tenant: { select: { name: true } }, payments: { orderBy: { paidAt: 'asc' } } },
    });
    if (!invoice) throw notFound();
    return serializeInvoice(invoice);
  }

  async issueInvoice(id: string, dueDays: number) {
    const inv = await this.prisma.invoice.findUnique({ where: { id } });
    if (!inv) throw notFound();
    if (inv.status === 'ISSUED') return this.getInvoice(id);
    if (inv.status !== 'DRAFT') throw conflict('invoice_not_draft');
    await this.prisma.invoice.update({ where: { id }, data: { status: 'ISSUED', issuedAt: new Date(), dueAt: new Date(today().getTime() + dueDays * DAY) } });
    return this.getInvoice(id);
  }

  async voidInvoice(id: string, reason: string) {
    const inv = await this.prisma.invoice.findUnique({ where: { id } });
    if (!inv) throw notFound();
    if (inv.status === 'VOID') return this.getInvoice(id);
    if (inv.amountPaid.gt(0)) throw conflict('invoice_has_payments', 'No se puede anular una factura con pagos registrados');
    await this.prisma.invoice.update({ where: { id }, data: { status: 'VOID', voidedAt: new Date(), voidReason: reason } });
    return this.getInvoice(id);
  }

  /** Registra un pago. Bloquea la fila de la factura para que dos pagos simultáneos no excedan el total. */
  async recordPayment(
    invoiceId: string,
    input: { amount: number; method: PaymentMethod; reference?: string | null; paidAt?: string; notes?: string | null },
    recordedById: string,
  ) {
    await this.prisma.$transaction((tx) => this.applyPayment(tx, invoiceId, { ...input, paidAt: input.paidAt ? new Date(input.paidAt) : new Date() }, recordedById));
    return this.getInvoice(invoiceId);
  }

  /**
   * Aplica un pago dentro de una transacción: bloquea la factura (FOR UPDATE), valida que esté
   * emitida y que el monto no supere el saldo, crea el Payment y marca PAID al completar.
   * Lo usan el registro manual, la confirmación de comprobantes y (pronto) las pasarelas.
   */
  async applyPayment(
    tx: Prisma.TransactionClient,
    invoiceId: string,
    input: {
      amount: number | Prisma.Decimal;
      method: PaymentMethod;
      reference?: string | null;
      paidAt: Date;
      notes?: string | null;
      provider?: PaymentProvider;
      providerPaymentId?: string | null;
    },
    recordedById: string | null,
  ): Promise<Payment> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM invoices WHERE id = ${invoiceId}::uuid FOR UPDATE`;
    if (rows.length === 0) throw notFound();
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    if (inv.status !== 'ISSUED') throw conflict('invoice_not_payable');
    const amount = roundMoney(money(input.amount), inv.currency);
    const balance = inv.total.sub(inv.amountPaid);
    if (amount.lte(0) || amount.gt(balance)) throw unprocessable('invalid_amount', { balance: Number(balance) });
    const payment = await tx.payment.create({
      data: {
        tenantId: inv.tenantId,
        invoiceId,
        amount,
        currency: inv.currency,
        method: input.method,
        reference: input.reference ?? null,
        paidAt: input.paidAt,
        notes: input.notes ?? null,
        recordedById,
        provider: input.provider ?? 'MANUAL',
        providerPaymentId: input.providerPaymentId ?? null,
      },
    });
    const amountPaid = inv.amountPaid.add(amount);
    const paid = amountPaid.eq(inv.total);
    await tx.invoice.update({
      where: { id: invoiceId },
      data: { amountPaid, ...(paid ? { status: 'PAID', paidAt: input.paidAt } : {}) },
    });
    return payment;
  }

  /**
   * Base del cobro automático: registra un cobro aprobado por una pasarela (Flow, Mercado Pago,
   * Webpay). Idempotente por (provider, providerPaymentId): un webhook repetido no duplica el pago.
   * Aún no hay pasarela conectada; ver src/billing-portal/payment-gateways.ts.
   */
  async recordGatewayPayment(input: {
    provider: Exclude<PaymentProvider, 'MANUAL'>;
    providerPaymentId: string;
    invoiceId: string;
    amount: number;
    method: PaymentMethod;
    paidAt: Date;
  }) {
    const existing = await this.prisma.payment.findUnique({
      where: { provider_providerPaymentId: { provider: input.provider, providerPaymentId: input.providerPaymentId } },
    });
    if (existing) return { payment: serializePayment(existing), duplicate: true };
    try {
      const payment = await this.prisma.$transaction((tx) =>
        this.applyPayment(tx, input.invoiceId, { ...input, reference: input.providerPaymentId }, null),
      );
      return { payment: serializePayment(payment), duplicate: false };
    } catch (e) {
      // Dos webhooks simultáneos: el segundo choca con el índice único y se trata como repetido.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const p = await this.prisma.payment.findUniqueOrThrow({
          where: { provider_providerPaymentId: { provider: input.provider, providerPaymentId: input.providerPaymentId } },
        });
        return { payment: serializePayment(p), duplicate: true };
      }
      throw e;
    }
  }

  /** Registra un pago por el saldo completo (atajo del panel). */
  async markPaid(invoiceId: string, input: { method?: PaymentMethod; reference?: string | null }, recordedById: string) {
    const inv = await this.prisma.invoice.findUnique({ where: { id: invoiceId } });
    if (!inv) throw notFound();
    if (inv.status === 'PAID') return this.getInvoice(invoiceId);
    const balance = Number(inv.total.sub(inv.amountPaid));
    return this.recordPayment(invoiceId, { amount: balance, method: input.method ?? 'BANK_TRANSFER', reference: input.reference ?? null }, recordedById);
  }

  // --- Resumen del dueño --------------------------------------------------------------------
  /**
   * Ingresos y cuentas por cobrar, por moneda:
   * - mrr: ingreso mensual recurrente estimado (precio actual del plan de cada empresa ACTIVA, sin IVA).
   * - revenueThisMonth / revenueByMonth: pagos recibidos (caja), últimos 12 meses.
   * - receivable / overdue: saldo de facturas emitidas, total y vencido.
   */
  async summary() {
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const yearAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));
    const todayDate = today();

    const [activeTenants, revenueRows, receivableRows, overdueRows, statusRows, debtorRows, trialEnding, pendingRows] = await Promise.all([
      this.prisma.tenant.findMany({ where: { status: 'ACTIVE' }, select: { id: true, planRef: true, _count: { select: { vehicles: { where: { archivedAt: null } } } } } }),
      this.prisma.$queryRaw<{ month: string; currency: string; amount: Prisma.Decimal }[]>`
        SELECT to_char(date_trunc('month', paid_at AT TIME ZONE 'UTC'), 'YYYY-MM') AS month, currency, sum(amount) AS amount
        FROM payments WHERE paid_at >= ${yearAgo} GROUP BY 1, 2 ORDER BY 1`,
      this.prisma.$queryRaw<{ currency: string; amount: Prisma.Decimal; count: bigint }[]>`
        SELECT currency, sum(total - amount_paid) AS amount, count(*) AS count
        FROM invoices WHERE status = 'ISSUED' GROUP BY currency`,
      this.prisma.$queryRaw<{ currency: string; amount: Prisma.Decimal; count: bigint; tenants: bigint }[]>`
        SELECT currency, sum(total - amount_paid) AS amount, count(*) AS count, count(DISTINCT tenant_id) AS tenants
        FROM invoices WHERE status = 'ISSUED' AND due_at < ${todayDate} GROUP BY currency`,
      this.prisma.invoice.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.$queryRaw<{ tenant_id: string; name: string; currency: string; balance: Prisma.Decimal; oldest_due: Date | null }[]>`
        SELECT i.tenant_id, t.name, i.currency, sum(i.total - i.amount_paid) AS balance, min(i.due_at) AS oldest_due
        FROM invoices i JOIN tenants t ON t.id = i.tenant_id
        WHERE i.status = 'ISSUED' AND i.due_at < ${todayDate}
        GROUP BY i.tenant_id, t.name, i.currency ORDER BY balance DESC LIMIT 10`,
      this.prisma.tenant.count({ where: { status: 'TRIAL', trialEndsAt: { lte: new Date(now.getTime() + 7 * DAY) } } }),
      // Saldo pendiente de las facturas emitidas, por mes facturado.
      this.prisma.$queryRaw<{ month: string; currency: string; amount: Prisma.Decimal }[]>`
        SELECT to_char(period_start, 'YYYY-MM') AS month, currency, sum(total - amount_paid) AS amount
        FROM invoices WHERE status = 'ISSUED' AND period_start >= ${yearAgo}::date GROUP BY 1, 2`,
    ]);

    const currencies = new Set<string>([
      ...activeTenants.map((t) => t.planRef.currency),
      ...revenueRows.map((r) => r.currency),
      ...receivableRows.map((r) => r.currency),
    ]);
    if (currencies.size === 0) currencies.add('CLP');

    const months = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(yearAgo.getUTCFullYear(), yearAgo.getUTCMonth() + i, 1)).toISOString().slice(0, 7));
    const thisMonth = monthStart.toISOString().slice(0, 7);

    const byCurrency = [...currencies].map((currency) => {
      const mrr = activeTenants
        .filter((t) => t.planRef.currency === currency)
        .reduce((acc, t) => acc.add(this.price(t.planRef, t._count.vehicles).subtotal), money(0));
      const revenue = revenueRows.filter((r) => r.currency === currency);
      const rec = receivableRows.find((r) => r.currency === currency);
      const ov = overdueRows.find((r) => r.currency === currency);
      return {
        currency,
        mrr: Number(mrr),
        revenueThisMonth: toNumber(revenue.find((r) => r.month === thisMonth)?.amount) ?? 0,
        /** amount = cobrado en el mes (pagos); pending = saldo aún impago de lo facturado ese mes. */
        revenueByMonth: months.map((month) => ({
          month,
          amount: toNumber(revenue.find((r) => r.month === month)?.amount) ?? 0,
          pending: toNumber(pendingRows.find((r) => r.month === month && r.currency === currency)?.amount) ?? 0,
        })),
        receivable: toNumber(rec?.amount) ?? 0,
        openInvoices: Number(rec?.count ?? 0),
        overdue: toNumber(ov?.amount) ?? 0,
        overdueInvoices: Number(ov?.count ?? 0),
        overdueTenants: Number(ov?.tenants ?? 0),
      };
    });

    return {
      byCurrency,
      invoicesByStatus: Object.fromEntries(Object.values(InvoiceStatus).map((s) => [s, statusRows.find((r) => r.status === s)?._count._all ?? 0])),
      topDebtors: debtorRows.map((d) => ({
        tenantId: d.tenant_id,
        name: d.name,
        currency: d.currency,
        balance: Number(d.balance),
        oldestDueAt: d.oldest_due ? d.oldest_due.toISOString().slice(0, 10) : null,
        daysOverdue: d.oldest_due ? Math.floor((todayDate.getTime() - d.oldest_due.getTime()) / DAY) : 0,
      })),
      activeTenants: activeTenants.length,
      trialsEndingIn7Days: trialEnding,
      /** Comprobantes de transferencia que las empresas subieron y esperan confirmación del dueño. */
      pendingPaymentProofs: await this.prisma.paymentProof.count({ where: { status: 'PENDING' } }),
    };
  }
}
