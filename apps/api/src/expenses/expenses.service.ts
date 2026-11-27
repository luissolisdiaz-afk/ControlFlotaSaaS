import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type ExpenseCategory, type ExpenseDocumentType } from '@prisma/client';
import type { Response } from 'express';
import { ApiError, conflict, notFound, unprocessable } from '../common/api-error';
import { localDateKey } from '../common/geo';
import { currencyDecimals } from '../common/money';
import { canSeeGroup, canSeeVehicle, scopeFor, type TenantPrincipal } from '../common/principal';
import { expandVehicleScope } from '../supervisors/effective-scope';
import { safeFileName, ZipWriter } from '../common/zip';
import { PrismaService } from '../prisma/prisma.service';
import { sniffMime } from '../uploads/file-type';
import { compressPdf } from '../uploads/compress';
import { StorageService } from '../uploads/storage.service';
import { normalizeRut, roundTo, type InvoiceExtraction } from './invoice-extract';
import { extractInvoiceFromPdf } from './pdf-text';

/** Suma de PDFs que entra en un ZIP mensual (las facturas pesan ~100 KB). */
const MAX_ZIP_SOURCE_BYTES = 300 * 1024 * 1024;
const AMOUNT_FIELDS = ['netAmount', 'exemptAmount', 'taxAmount', 'otherTaxesAmount', 'totalAmount'] as const;
type AmountKey = (typeof AMOUNT_FIELDS)[number];

const CATEGORY_ES: Record<ExpenseCategory, string> = {
  MAINTENANCE: 'Mantención', REPAIR: 'Reparación', TIRES: 'Neumáticos', PARTS: 'Repuestos',
  FUEL: 'Combustible', WASHING: 'Lavado', TOLLS: 'Peajes', OTHER: 'Otro',
};
const DOCTYPE_ES: Record<ExpenseDocumentType, string> = {
  FACTURA: 'Factura', FACTURA_EXENTA: 'Factura exenta', BOLETA: 'Boleta', NOTA_CREDITO: 'Nota de crédito', OTHER: 'Documento',
};

export interface UploadInput {
  category: ExpenseCategory;
  vehicleId: string | null;
  /** Solo para gastos sin vehículo; con vehículo se usa el grupo del vehículo. */
  groupId?: string | null;
  notes: string | null;
}

export interface UpdateInput {
  vehicleId?: string | null;
  /** Cliente final / grupo al que se imputa. Si cambia el vehículo y no viene, se toma el del vehículo. */
  groupId?: string | null;
  category?: ExpenseCategory;
  documentType?: ExpenseDocumentType;
  documentNumber?: string | null;
  supplierName?: string | null;
  supplierTaxId?: string | null;
  issueDate?: string | null;
  netAmount?: number | null;
  exemptAmount?: number | null;
  taxAmount?: number | null;
  otherTaxesAmount?: number | null;
  totalAmount?: number | null;
  notes?: string | null;
  /** true = la persona revisó los datos: pasa a CONFIRMED y suma al gasto del mes. */
  confirm?: boolean;
}

export interface ListFilter {
  month?: string;
  vehicleId?: string;
  /** Solo Admin: gastos de los vehículos que maneja ese supervisor (su zona). */
  supervisorId?: string;
  /** UUID del grupo, o 'none' = gastos sin grupo. */
  groupId?: string;
  uploadedById?: string;
  status?: 'PENDING_REVIEW' | 'CONFIRMED';
  limit: number;
}

const include = {
  vehicle: { select: { identifier: true } },
  group: { select: { name: true } },
  uploadedBy: { select: { firstName: true, lastName: true } },
  attachment: { select: { storageKey: true, sizeBytes: true } },
} satisfies Prisma.ExpenseInvoiceInclude;
type Row = Prisma.ExpenseInvoiceGetPayload<{ include: typeof include }>;

const num = (d: Prisma.Decimal | null) => (d == null ? null : Number(d));

export function serializeExpense(e: Row) {
  return {
    id: e.id,
    vehicleId: e.vehicleId,
    vehicleIdentifier: e.vehicle?.identifier ?? null,
    groupId: e.groupId,
    groupName: e.group?.name ?? null,
    uploadedById: e.uploadedById,
    uploadedByName: `${e.uploadedBy.firstName} ${e.uploadedBy.lastName}`,
    category: e.category,
    documentType: e.documentType,
    documentNumber: e.documentNumber,
    supplierName: e.supplierName,
    supplierTaxId: e.supplierTaxId,
    issueDate: e.issueDate ? e.issueDate.toISOString().slice(0, 10) : null,
    currency: e.currency,
    taxRate: Number(e.taxRate),
    netAmount: num(e.netAmount),
    exemptAmount: num(e.exemptAmount),
    taxAmount: num(e.taxAmount),
    otherTaxesAmount: num(e.otherTaxesAmount),
    totalAmount: num(e.totalAmount),
    extractionStatus: e.extractionStatus,
    extraction: e.extraction as { sources: InvoiceExtraction['sources']; warnings: InvoiceExtraction['warnings'] },
    manuallyEdited: e.manuallyEdited,
    reviewStatus: e.reviewStatus,
    reviewedAt: e.reviewedAt?.toISOString() ?? null,
    fileKey: e.attachment.storageKey,
    fileSizeBytes: e.attachment.sizeBytes,
    notes: e.notes,
    createdAt: e.createdAt.toISOString(),
  };
}

/** Mes `YYYY-MM` → [inicio, inicio del mes siguiente) como fechas UTC (columna DATE). */
function monthRange(month: string): { gte: Date; lt: Date } {
  const [y, m] = month.split('-').map(Number);
  return { gte: new Date(Date.UTC(y, m - 1, 1)), lt: new Date(Date.UTC(y, m, 1)) };
}
function addMonths(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

@Injectable()
export class ExpensesService {
  private readonly logger = new Logger(ExpensesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** Moneda, tasa de IVA, RUT propio y zona horaria de la empresa. */
  private async tenantContext(tenantId: string) {
    const t = await this.prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { taxId: true, countryCode: true, timezone: true, planRef: { select: { currency: true, taxRate: true } } },
    });
    const chile = t.countryCode === 'CL';
    const currency = chile ? 'CLP' : t.planRef.currency;
    return { chile, currency, taxRate: chile ? 0.19 : Number(t.planRef.taxRate), decimals: currencyDecimals(currency), ownTaxId: t.taxId, timezone: t.timezone };
  }

  /** El supervisor solo ve y edita las facturas que él subió; el admin, todas. */
  private ownerFilter(user: TenantPrincipal): Prisma.ExpenseInvoiceWhereInput {
    return user.role === 'SUBADMIN' ? { uploadedById: user.userId } : {};
  }

  /** Valida el vehículo y devuelve su grupo (NULL si no tiene vehículo o grupo). */
  private async assertVehicle(user: TenantPrincipal, vehicleId: string | null | undefined): Promise<string | null> {
    if (!vehicleId) return null;
    const v = await this.prisma.vehicle.findFirst({ where: { id: vehicleId, tenantId: user.tenantId }, select: { id: true, groupId: true } });
    if (!v || !canSeeVehicle(user, v.id)) throw notFound('vehicle_not_found');
    return v.groupId;
  }

  private async assertGroup(user: TenantPrincipal, groupId: string | null | undefined) {
    if (!groupId) return;
    const g = await this.prisma.vehicleGroup.findFirst({ where: { id: groupId, tenantId: user.tenantId, archivedAt: null }, select: { id: true } });
    if (!g || !canSeeGroup(user, g.id)) throw notFound('group_not_found');
  }

  /**
   * Solo Admin: vehículos que maneja un supervisor (su zona), con los de sus grupos. Sin
   * restricción = sin filtro. Sirve para ver "qué pasó en la zona norte" y bajar a cada móvil.
   */
  private async supervisorWhere(user: TenantPrincipal, supervisorId: string | undefined): Promise<Prisma.ExpenseInvoiceWhereInput> {
    if (!supervisorId || user.role !== 'ADMIN') return {};
    const s = await this.prisma.user.findFirst({ where: { id: supervisorId, tenantId: user.tenantId, role: 'SUBADMIN' }, select: { vehicleScope: true, groupScope: true } });
    if (!s) throw notFound('supervisor_not_found');
    const groups = scopeFor('SUBADMIN', s.groupScope) ?? [];
    const rows = groups.length ? await this.prisma.vehicle.findMany({ where: { tenantId: user.tenantId, groupId: { in: groups } }, select: { id: true, groupId: true } }) : [];
    const map = new Map<string, string[]>();
    for (const r of rows) map.set(r.groupId!, [...(map.get(r.groupId!) ?? []), r.id]);
    const ids = expandVehicleScope('SUBADMIN', s.vehicleScope, s.groupScope, map);
    return ids ? { vehicleId: { in: ids } } : {};
  }

  /** Filtro por grupo: UUID o 'none' (sin grupo). */
  private groupWhere(groupId: string | undefined): Prisma.ExpenseInvoiceWhereInput {
    return groupId ? { groupId: groupId === 'none' ? null : groupId } : {};
  }

  private async findOwned(user: TenantPrincipal, id: string): Promise<Row> {
    const e = await this.prisma.expenseInvoice.findFirst({ where: { id, tenantId: user.tenantId, ...this.ownerFilter(user) }, include });
    if (!e) throw notFound();
    return e;
  }

  private async duplicateBy(tenantId: string, where: Prisma.ExpenseInvoiceWhereInput, exceptId?: string) {
    return this.prisma.expenseInvoice.findFirst({ where: { tenantId, ...where, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
  }

  /**
   * Sube el PDF, lee los montos y crea la factura en PENDING_REVIEW. La persona la revisa y
   * confirma (PATCH con confirm=true). Se rechaza el mismo archivo o la misma factura dos veces.
   */
  async upload(user: TenantPrincipal, file: { buffer: Buffer; size: number }, input: UploadInput) {
    if (sniffMime(file.buffer)?.mime !== 'application/pdf') throw new ApiError('pdf_required', 415, 'La factura debe ser un PDF');
    const vehicleGroup = await this.assertVehicle(user, input.vehicleId);
    if (!input.vehicleId) await this.assertGroup(user, input.groupId);
    const groupId = input.vehicleId ? vehicleGroup : (input.groupId ?? null);
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const sameFile = await this.duplicateBy(user.tenantId, { fileSha256: sha256 });
    if (sameFile) throw new ApiError('duplicate_invoice', 409, 'Esta factura ya fue subida', { expenseId: sameFile.id });

    const ctx = await this.tenantContext(user.tenantId);
    const ex = await extractInvoiceFromPdf(file.buffer, { taxRate: ctx.taxRate, decimals: ctx.decimals, ownTaxId: ctx.ownTaxId });
    if (ex.supplierTaxId && ex.documentNumber) {
      const sameDoc = await this.duplicateBy(user.tenantId, { supplierTaxId: ex.supplierTaxId, documentType: ex.documentType, documentNumber: ex.documentNumber });
      if (sameDoc) throw new ApiError('duplicate_invoice', 409, 'Esta factura ya fue registrada', { expenseId: sameDoc.id });
    }

    // Los montos ya se leyeron del original; un escaneo pesado se guarda a menor resolución.
    const body = (await compressPdf(file.buffer, !ex.warnings.includes('no_text'))) ?? file.buffer;
    const key = `tenants/${user.tenantId}/expense/${new Date().toISOString().slice(0, 7)}/${randomUUID()}.pdf`;
    await this.storage.put(key, body, 'application/pdf');
    const dec = (v: number | null) => (v == null ? null : new Prisma.Decimal(v));
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const att = await tx.attachment.create({
          data: {
            tenantId: user.tenantId, kind: 'DOCUMENT', storageKey: key, mimeType: 'application/pdf', sizeBytes: body.length,
            sha256: body === file.buffer ? sha256 : createHash('sha256').update(body).digest('hex'), uploadedById: user.userId,
          },
          select: { id: true },
        });
        return tx.expenseInvoice.create({
          data: {
            tenantId: user.tenantId,
            vehicleId: input.vehicleId,
            groupId,
            uploadedById: user.userId,
            attachmentId: att.id,
            category: input.category,
            documentType: ex.documentType,
            documentNumber: ex.documentNumber?.slice(0, 20) ?? null,
            supplierName: ex.supplierName?.slice(0, 200) ?? null,
            supplierTaxId: ex.supplierTaxId,
            issueDate: ex.issueDate ? new Date(`${ex.issueDate}T00:00:00Z`) : null,
            currency: ctx.currency,
            taxRate: new Prisma.Decimal(ctx.taxRate),
            netAmount: dec(ex.netAmount),
            exemptAmount: dec(ex.exemptAmount),
            taxAmount: dec(ex.taxAmount),
            otherTaxesAmount: dec(ex.otherTaxesAmount),
            totalAmount: dec(ex.totalAmount),
            extractionStatus: ex.status,
            extraction: {
              sources: ex.sources,
              warnings: ex.warnings,
              values: Object.fromEntries(AMOUNT_FIELDS.map((f) => [f, ex[f]])),
            },
            fileSha256: sha256,
            notes: input.notes,
          },
          include,
        });
      });
      this.logger.log(`Factura de gasto ${created.id} subida (${ex.status}) por ${user.userId}`);
      return serializeExpense(created);
    } catch (e) {
      await this.storage.remove(key).catch(() => undefined);
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('duplicate_invoice', 'Esta factura ya fue subida');
      throw e;
    }
  }

  async list(user: TenantPrincipal, f: ListFilter) {
    const where: Prisma.ExpenseInvoiceWhereInput = {
      tenantId: user.tenantId,
      ...this.ownerFilter(user),
      ...this.groupWhere(f.groupId),
      AND: [await this.supervisorWhere(user, f.supervisorId), f.vehicleId ? { vehicleId: f.vehicleId } : {}],
      ...(f.uploadedById && user.role === 'ADMIN' ? { uploadedById: f.uploadedById } : {}),
      ...(f.status ? { reviewStatus: f.status } : {}),
    };
    if (f.month) {
      const range = monthRange(f.month);
      // Las pendientes sin fecha se muestran en el mes en que se subieron.
      where.OR = [{ issueDate: range }, { issueDate: null, createdAt: range }];
    }
    const rows = await this.prisma.expenseInvoice.findMany({
      where,
      include,
      orderBy: [{ issueDate: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
      take: f.limit,
    });
    return rows.map(serializeExpense);
  }

  async get(user: TenantPrincipal, id: string) {
    return serializeExpense(await this.findOwned(user, id));
  }

  async update(user: TenantPrincipal, id: string, input: UpdateInput) {
    const current = await this.findOwned(user, id);
    const ctx = await this.tenantContext(user.tenantId);
    const vehicleGroup = input.vehicleId !== undefined ? await this.assertVehicle(user, input.vehicleId) : undefined;
    if (input.groupId !== undefined) await this.assertGroup(user, input.groupId);

    let supplierTaxId = input.supplierTaxId;
    if (supplierTaxId && ctx.chile) {
      const rut = normalizeRut(supplierTaxId);
      if (!rut) throw unprocessable('invalid_rut', [{ path: ['supplierTaxId'], message: 'RUT inválido' }], 'RUT inválido');
      supplierTaxId = rut;
    }

    const data: Prisma.ExpenseInvoiceUncheckedUpdateInput = {};
    const set = <K extends keyof UpdateInput>(k: K, v: unknown) => {
      if (input[k] !== undefined) (data as Record<string, unknown>)[k] = v;
    };
    set('vehicleId', input.vehicleId);
    if (input.groupId !== undefined) data.groupId = input.groupId;
    else if (input.vehicleId !== undefined && input.vehicleId !== current.vehicleId) data.groupId = vehicleGroup ?? null;
    set('category', input.category);
    set('documentType', input.documentType);
    set('documentNumber', input.documentNumber);
    set('supplierName', input.supplierName);
    set('supplierTaxId', supplierTaxId);
    set('issueDate', input.issueDate ? new Date(`${input.issueDate}T00:00:00Z`) : null);
    set('notes', input.notes);

    // Montos resultantes (los que no vienen quedan como estaban).
    const amounts = {} as Record<AmountKey, number | null>;
    for (const f of AMOUNT_FIELDS) {
      const v = input[f] !== undefined ? input[f] : num(current[f]);
      amounts[f] = v == null ? null : roundTo(v, ctx.decimals);
      if (input[f] !== undefined) data[f] = amounts[f] == null ? null : new Prisma.Decimal(amounts[f]!);
    }
    const read = (current.extraction as { values?: Partial<Record<AmountKey, number | null>> }).values ?? {};
    const edited = AMOUNT_FIELDS.some((f) => (amounts[f] ?? null) !== (read[f] ?? null));
    data.manuallyEdited = edited;

    const confirming = input.confirm === true || current.reviewStatus === 'CONFIRMED';
    if (confirming) {
      const issueDate = input.issueDate !== undefined ? input.issueDate : current.issueDate;
      const missing = [...AMOUNT_FIELDS.filter((f) => amounts[f] == null), ...(issueDate ? [] : ['issueDate'])];
      if (missing.length) throw unprocessable('expense_incomplete', missing.map((m) => ({ path: [m], message: 'Requerido' })), 'Faltan datos para confirmar');
      const sum = roundTo(amounts.netAmount! + amounts.exemptAmount! + amounts.taxAmount! + amounts.otherTaxesAmount!, ctx.decimals);
      if (sum !== amounts.totalAmount) {
        throw unprocessable('totals_do_not_add_up', { expectedTotal: sum }, 'Neto + exento + IVA + otros impuestos no suma el total');
      }
      if (current.reviewStatus !== 'CONFIRMED') {
        data.reviewStatus = 'CONFIRMED';
        data.reviewedAt = new Date();
        data.reviewedById = user.userId;
      }
    }

    // Misma factura (RUT + tipo + folio) ya registrada con otro archivo.
    const docType = input.documentType ?? current.documentType;
    const docNumber = input.documentNumber !== undefined ? input.documentNumber : current.documentNumber;
    const taxId = supplierTaxId !== undefined ? supplierTaxId : current.supplierTaxId;
    if (taxId && docNumber) {
      const dup = await this.duplicateBy(user.tenantId, { supplierTaxId: taxId, documentType: docType, documentNumber: docNumber }, id);
      if (dup) throw new ApiError('duplicate_invoice', 409, 'Esta factura ya fue registrada', { expenseId: dup.id });
    }

    try {
      const updated = await this.prisma.expenseInvoice.update({ where: { id: current.id }, data, include });
      return serializeExpense(updated);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('duplicate_invoice', 'Esta factura ya fue registrada');
      throw e;
    }
  }

  async remove(user: TenantPrincipal, id: string) {
    const e = await this.findOwned(user, id);
    await this.prisma.$transaction([
      this.prisma.expenseInvoice.delete({ where: { id: e.id } }),
      this.prisma.attachment.delete({ where: { id: e.attachmentId } }),
    ]);
    await this.storage.remove(e.attachment.storageKey).catch((err) => this.logger.warn(`No se pudo borrar ${e.attachment.storageKey}: ${err}`));
  }

  /**
   * Gasto mensual (solo facturas CONFIRMED, en la moneda de la empresa; las notas de crédito
   * restan). El mes de una factura es el de su fecha de emisión.
   */
  async summary(user: TenantPrincipal, opts: { months: number; uploadedById?: string; month?: string; groupId?: string; supervisorId?: string; vehicleId?: string }) {
    const ctx = await this.tenantContext(user.tenantId);
    const currentMonth = localDateKey(new Date(), ctx.timezone).slice(0, 7);
    const focus = opts.month ?? currentMonth;
    const firstMonth = addMonths(focus, -(opts.months - 1));
    const base: Prisma.ExpenseInvoiceWhereInput = {
      tenantId: user.tenantId,
      ...this.ownerFilter(user),
      ...(opts.uploadedById && user.role === 'ADMIN' ? { uploadedById: opts.uploadedById } : {}),
      ...this.groupWhere(opts.groupId),
      AND: [await this.supervisorWhere(user, opts.supervisorId), opts.vehicleId ? { vehicleId: opts.vehicleId } : {}],
    };
    const [rows, pending] = await Promise.all([
      this.prisma.expenseInvoice.findMany({
        where: { ...base, reviewStatus: 'CONFIRMED', currency: ctx.currency, issueDate: { gte: monthRange(firstMonth).gte, lt: monthRange(focus).lt } },
        select: {
          issueDate: true, documentType: true, category: true, vehicleId: true, uploadedById: true, groupId: true,
          netAmount: true, exemptAmount: true, taxAmount: true, otherTaxesAmount: true, totalAmount: true,
          vehicle: { select: { identifier: true, unitLabel: true, group: { select: { name: true } } } }, uploadedBy: { select: { firstName: true, lastName: true } }, group: { select: { name: true, kind: true } },
        },
        take: 50_000,
      }),
      this.prisma.expenseInvoice.aggregate({ where: { ...base, reviewStatus: 'PENDING_REVIEW' }, _count: true, _sum: { totalAmount: true } }),
    ]);

    type Totals = { count: number; net: number; exempt: number; tax: number; otherTaxes: number; total: number };
    const zero = (): Totals => ({ count: 0, net: 0, exempt: 0, tax: 0, otherTaxes: 0, total: 0 });
    const r = (n: number) => roundTo(n, ctx.decimals);
    const months = new Map<string, Totals>();
    for (let i = 0; i < opts.months; i++) months.set(addMonths(firstMonth, i), zero());
    const byCategory = new Map<ExpenseCategory, Totals>();
    const byVehicle = new Map<string, Totals & { identifier: string | null; unitLabel: string | null; groupName: string | null; previousTotal: number }>();
    const previousMonth = addMonths(focus, -1);
    const prevByVehicle = new Map<string, number>();
    const byUploader = new Map<string, Totals & { name: string }>();
    const byGroup = new Map<string, Totals & { name: string | null; kind: string | null }>();
    const add = (t: Totals, row: (typeof rows)[number]) => {
      const sign = row.documentType === 'NOTA_CREDITO' ? -1 : 1;
      t.count += 1;
      t.net = r(t.net + sign * Number(row.netAmount));
      t.exempt = r(t.exempt + sign * Number(row.exemptAmount));
      t.tax = r(t.tax + sign * Number(row.taxAmount));
      t.otherTaxes = r(t.otherTaxes + sign * Number(row.otherTaxesAmount));
      t.total = r(t.total + sign * Number(row.totalAmount));
    };
    for (const row of rows) {
      const m = row.issueDate!.toISOString().slice(0, 7);
      const mt = months.get(m);
      if (mt) add(mt, row);
      if (m === previousMonth) {
        const sign = row.documentType === 'NOTA_CREDITO' ? -1 : 1;
        prevByVehicle.set(row.vehicleId ?? '', r((prevByVehicle.get(row.vehicleId ?? '') ?? 0) + sign * Number(row.totalAmount)));
      }
      if (m !== focus) continue;
      if (!byCategory.has(row.category)) byCategory.set(row.category, zero());
      add(byCategory.get(row.category)!, row);
      const vk = row.vehicleId ?? '';
      if (!byVehicle.has(vk)) byVehicle.set(vk, { ...zero(), identifier: row.vehicle?.identifier ?? null, unitLabel: row.vehicle?.unitLabel ?? null, groupName: row.vehicle?.group?.name ?? null, previousTotal: 0 });
      add(byVehicle.get(vk)!, row);
      const gk = row.groupId ?? '';
      if (!byGroup.has(gk)) byGroup.set(gk, { ...zero(), name: row.group?.name ?? null, kind: row.group?.kind ?? null });
      add(byGroup.get(gk)!, row);
      if (!byUploader.has(row.uploadedById)) byUploader.set(row.uploadedById, { ...zero(), name: `${row.uploadedBy.firstName} ${row.uploadedBy.lastName}` });
      add(byUploader.get(row.uploadedById)!, row);
    }
    // Variación por móvil: cuánto gastó el mes anterior (para ver cuál explica el alza).
    for (const [k, v] of byVehicle) v.previousTotal = prevByVehicle.get(k) ?? 0;
    const desc = <T extends Totals>(a: T, b: T) => b.total - a.total;
    return {
      currency: ctx.currency,
      taxRate: ctx.taxRate,
      month: focus,
      currentMonth,
      months: [...months].map(([month, t]) => ({ month, ...t })),
      monthTotals: months.get(focus) ?? zero(),
      byCategory: [...byCategory].map(([category, t]) => ({ category, ...t })).sort(desc),
      byVehicle: [...byVehicle].map(([vehicleId, t]) => ({ vehicleId: vehicleId || null, ...t })).sort(desc),
      // Gasto del mes por cliente final / grupo (groupId null = sin grupo o gasto general).
      byGroup: [...byGroup].map(([groupId, t]) => ({ groupId: groupId || null, ...t })).sort(desc),
      byUploader: user.role === 'ADMIN' ? [...byUploader].map(([userId, t]) => ({ userId, ...t })).sort(desc) : [],
      pendingReview: { count: pending._count, total: num(pending._sum.totalAmount) ?? 0 },
    };
  }

  /** ZIP del mes con todos los PDF y un resumen CSV (para el contador o la rendición). */
  async streamMonthZip(user: TenantPrincipal, month: string, res: Response, uploadedById?: string, groupId?: string) {
    const range = monthRange(month);
    const rows = await this.prisma.expenseInvoice.findMany({
      where: {
        tenantId: user.tenantId,
        ...this.ownerFilter(user),
        ...(uploadedById && user.role === 'ADMIN' ? { uploadedById } : {}),
        ...this.groupWhere(groupId),
        OR: [{ issueDate: range }, { issueDate: null, createdAt: range }],
      },
      include,
      orderBy: [{ issueDate: 'asc' }, { createdAt: 'asc' }],
    });
    if (!rows.length) throw new ApiError('no_expenses', 404, 'No hay facturas en ese mes');
    if (rows.reduce((n, e) => n + e.attachment.sizeBytes, 0) > MAX_ZIP_SOURCE_BYTES) throw new ApiError('zip_too_large', 413, 'Demasiadas facturas para un solo ZIP');

    const zipName = `facturas_${month}.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    const zip = new ZipWriter(res);
    try {
      const csv: string[] = [
        ['Fecha', 'Proveedor', 'RUT', 'Tipo', 'Folio', 'Vehículo', 'Grupo / cliente', 'Categoría', 'Neto', 'Exento', 'IVA', 'Otros impuestos', 'Total', 'Estado', 'Subida por', 'Archivo'].join(';'),
      ];
      for (const [i, e] of rows.entries()) {
        const date = e.issueDate?.toISOString().slice(0, 10) ?? 'sin-fecha';
        const name = `${String(i + 1).padStart(3, '0')} - ${safeFileName(`${date} - ${e.supplierName ?? 'Proveedor'} - ${DOCTYPE_ES[e.documentType]} ${e.documentNumber ?? ''}`, 120)}.pdf`;
        await zip.add(name, await this.storage.read(e.attachment.storageKey), e.createdAt);
        const cell = (v: unknown) => {
          const s = v == null ? '' : String(v);
          // Comillas para el separador y prefijo para que Excel no ejecute fórmulas.
          const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
          return /[;"\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
        };
        csv.push(
          [
            date, e.supplierName, e.supplierTaxId, DOCTYPE_ES[e.documentType], e.documentNumber, e.vehicle?.identifier, e.group?.name, CATEGORY_ES[e.category],
            num(e.netAmount), num(e.exemptAmount), num(e.taxAmount), num(e.otherTaxesAmount), num(e.totalAmount),
            e.reviewStatus === 'CONFIRMED' ? 'Confirmada' : 'Por revisar', `${e.uploadedBy.firstName} ${e.uploadedBy.lastName}`, name,
          ].map(cell).join(';'),
        );
      }
      // BOM para que Excel abra el CSV con tildes.
      await zip.add('resumen.csv', Buffer.from(`﻿${csv.join('\r\n')}\r\n`, 'utf8'));
      await zip.finish();
    } catch (e) {
      this.logger.error(`ZIP de facturas ${month} falló: ${e instanceof Error ? e.message : e}`);
      res.destroy(e instanceof Error ? e : undefined);
    }
  }
}
