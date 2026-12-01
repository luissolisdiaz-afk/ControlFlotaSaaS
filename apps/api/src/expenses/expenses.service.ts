import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type ExpenseCategory, type ExpenseDocumentType, type ExpenseReviewStatus } from '@prisma/client';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { ApiError, conflict, forbidden, notFound, unprocessable } from '../common/api-error';
import { localDateKey } from '../common/geo';
import { currencyDecimals } from '../common/money';
import { canSeeDriver, canSeeGroup, canSeeVehicle, scopeFor, type TenantPrincipal } from '../common/principal';
import { expandVehicleScope } from '../supervisors/effective-scope';
import { safeFileName, ZipWriter } from '../common/zip';
import { PrismaService } from '../prisma/prisma.service';
import { sniffMime } from '../uploads/file-type';
import { compressPdf, compressPhoto } from '../uploads/compress';
import { StorageService } from '../uploads/storage.service';
import { normalizeRut, roundTo, type InvoiceExtraction } from './invoice-extract';
import { extractInvoiceFromPdf } from './pdf-text';
import { canApproveExpense, canDeleteExpense, canEditExpense, canSubmitExpense, statusOnSubmit, type ExpenseRef, type ExpenseViewer } from './expense-rules';

/** Fotos de boletas que se aceptan (HEIC no: el navegador no lo muestra). */
const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'];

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

const STATUS_ES: Record<ExpenseReviewStatus, string> = { PENDING_REVIEW: 'Borrador', SUBMITTED: 'Por aprobar', CONFIRMED: 'Aprobada', REJECTED: 'Rechazada' };

/** Categoría para mostrar: "Otro: <detalle>" cuando lo hay. */
export function categoryLabelEs(category: ExpenseCategory, detail: string | null) {
  return category === 'OTHER' && detail ? `${CATEGORY_ES.OTHER}: ${detail}` : CATEGORY_ES[category];
}

/** Con "Otro" hay que escribir qué es; con otra categoría no se guarda detalle. */
function resolveCategoryDetail(category: ExpenseCategory, detail: string | null | undefined): string | null {
  if (category !== 'OTHER') return null;
  if (!detail) throw unprocessable('category_detail_required', [{ path: ['categoryDetail'], message: 'Escribe qué es el gasto' }], 'Escribe qué es el gasto');
  return detail;
}

export interface UploadInput {
  category: ExpenseCategory;
  /** Obligatorio cuando category = OTHER. */
  categoryDetail?: string | null;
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
  categoryDetail?: string | null;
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
  /**
   * true = quien la subió revisó los datos y la envía a aprobación (SUBMITTED). El gasto del
   * Admin queda aprobado (CONFIRMED) al enviarlo.
   */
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
  status?: 'PENDING_REVIEW' | 'SUBMITTED' | 'CONFIRMED' | 'REJECTED';
  /** Solo las que esta persona puede aprobar ahora. */
  approvable?: boolean;
  /** Solo las que subió quien consulta (historial: las más recientes primero). */
  mine?: boolean;
  limit: number;
}

const include = {
  vehicle: { select: { identifier: true } },
  group: { select: { name: true } },
  uploadedBy: { select: { firstName: true, lastName: true, role: true } },
  reviewedBy: { select: { firstName: true, lastName: true } },
  attachment: { select: { storageKey: true, sizeBytes: true, mimeType: true } },
} satisfies Prisma.ExpenseInvoiceInclude;
type Row = Prisma.ExpenseInvoiceGetPayload<{ include: typeof include }>;

const num = (d: Prisma.Decimal | null) => (d == null ? null : Number(d));

const refOf = (e: Row): ExpenseRef => ({ uploadedById: e.uploadedById, uploaderRole: e.uploadedBy.role, reviewStatus: e.reviewStatus });

export function serializeExpense(e: Row, viewer?: ExpenseViewer) {
  const ref = refOf(e);
  return {
    id: e.id,
    vehicleId: e.vehicleId,
    vehicleIdentifier: e.vehicle?.identifier ?? null,
    groupId: e.groupId,
    groupName: e.group?.name ?? null,
    uploadedById: e.uploadedById,
    uploadedByName: `${e.uploadedBy.firstName} ${e.uploadedBy.lastName}`,
    uploadedByRole: e.uploadedBy.role,
    category: e.category,
    categoryDetail: e.categoryDetail,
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
    reviewedByName: e.reviewedBy ? `${e.reviewedBy.firstName} ${e.reviewedBy.lastName}` : null,
    submittedAt: e.submittedAt?.toISOString() ?? null,
    rejectionReason: e.rejectionReason,
    fileKey: e.attachment.storageKey,
    fileSizeBytes: e.attachment.sizeBytes,
    fileMimeType: e.attachment.mimeType,
    notes: e.notes,
    createdAt: e.createdAt.toISOString(),
    // Qué puede hacer quien la está viendo (la web muestra los botones según esto).
    can: viewer
      ? { edit: canEditExpense(viewer, ref), submit: canSubmitExpense(viewer, ref), approve: canApproveExpense(viewer, ref), delete: canDeleteExpense(viewer, ref) }
      : { edit: false, submit: false, approve: false, delete: false },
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
    private readonly audit: AuditService,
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

  /** El conductor solo rinde gastos si su supervisor (o el Admin) lo autorizó. */
  async assertAccess(user: TenantPrincipal) {
    if (user.role !== 'WORKER') return;
    const u = await this.prisma.user.findUnique({ where: { id: user.userId }, select: { expensesEnabled: true } });
    if (!u?.expensesEnabled) throw new ApiError('expenses_disabled', 403, 'Tu supervisor aún no te habilitó la rendición de gastos');
  }

  /**
   * Qué rendiciones ve cada uno: el conductor, las suyas; el supervisor, las suyas y las que
   * enviaron los conductores de su alcance; el Admin, las suyas y las enviadas por todos. Los
   * borradores de otros no se ven (aún no se rinden).
   */
  private visibleWhere(user: TenantPrincipal): Prisma.ExpenseInvoiceWhereInput {
    if (user.role === 'WORKER') return { uploadedById: user.userId };
    const sent: Prisma.ExpenseInvoiceWhereInput = { reviewStatus: { not: 'PENDING_REVIEW' } };
    if (user.role === 'ADMIN') return { OR: [{ uploadedById: user.userId }, sent] };
    const drivers: Prisma.UserWhereInput = { role: 'WORKER', ...(user.driverScope ? { id: { in: [...user.driverScope] } } : {}) };
    return { OR: [{ uploadedById: user.userId }, { ...sent, uploadedBy: drivers }] };
  }

  /** Las que esta persona puede aprobar ahora (mismas reglas que `canApproveExpense`). */
  private approvableWhere(user: TenantPrincipal): Prisma.ExpenseInvoiceWhereInput {
    const base: Prisma.ExpenseInvoiceWhereInput = { reviewStatus: 'SUBMITTED', uploadedById: { not: user.userId } };
    if (user.role === 'ADMIN') return { ...base, uploadedBy: { role: { in: ['SUBADMIN', 'WORKER'] } } };
    if (user.role === 'SUBADMIN') return { ...base, uploadedBy: { role: 'WORKER', ...(user.driverScope ? { id: { in: [...user.driverScope] } } : {}) } };
    return { id: { in: [] } };
  }

  /** Rendiciones que esta persona debe aprobar ahora (aviso "Por aprobar" del panel y de la barra lateral). */
  pendingCount(user: TenantPrincipal): Promise<number> {
    if (user.role !== 'ADMIN' && user.role !== 'SUBADMIN') return Promise.resolve(0);
    return this.prisma.expenseInvoice.count({ where: { AND: [{ tenantId: user.tenantId }, this.approvableWhere(user)] } });
  }

  /** Valida el vehículo y devuelve su grupo (NULL si no tiene vehículo o grupo). El conductor, solo los que tiene asignados. */
  private async assertVehicle(user: TenantPrincipal, vehicleId: string | null | undefined): Promise<string | null> {
    if (!vehicleId) return null;
    const v = await this.prisma.vehicle.findFirst({ where: { id: vehicleId, tenantId: user.tenantId }, select: { id: true, groupId: true } });
    if (!v || !canSeeVehicle(user, v.id)) throw notFound('vehicle_not_found');
    if (user.role === 'WORKER') {
      const assigned = await this.prisma.vehicleAssignment.findFirst({ where: { tenantId: user.tenantId, vehicleId, driverId: user.userId, unassignedAt: null }, select: { id: true } });
      if (!assigned) throw notFound('vehicle_not_found');
    }
    return v.groupId;
  }

  private async assertGroup(user: TenantPrincipal, groupId: string | null | undefined) {
    if (!groupId) return;
    if (user.role === 'WORKER') throw notFound('group_not_found');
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

  private async findVisible(user: TenantPrincipal, id: string): Promise<Row> {
    const e = await this.prisma.expenseInvoice.findFirst({ where: { id, tenantId: user.tenantId, AND: [this.visibleWhere(user)] }, include });
    if (!e) throw notFound();
    return e;
  }

  private async duplicateBy(tenantId: string, where: Prisma.ExpenseInvoiceWhereInput, exceptId?: string) {
    return this.prisma.expenseInvoice.findFirst({ where: { tenantId, ...where, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
  }

  /** Faltan datos o los montos no cuadran: no se puede enviar ni aprobar. */
  private assertComplete(amounts: Record<AmountKey, number | null>, issueDate: unknown, decimals: number) {
    const missing = [...AMOUNT_FIELDS.filter((f) => amounts[f] == null), ...(issueDate ? [] : ['issueDate'])];
    if (missing.length) throw unprocessable('expense_incomplete', missing.map((m) => ({ path: [m], message: 'Requerido' })), 'Faltan datos para enviar');
    const sum = roundTo(amounts.netAmount! + amounts.exemptAmount! + amounts.taxAmount! + amounts.otherTaxesAmount!, decimals);
    if (sum !== amounts.totalAmount) throw unprocessable('totals_do_not_add_up', { expectedTotal: sum }, 'Neto + exento + IVA + otros impuestos no suma el total');
  }

  /**
   * Sube el PDF o la foto y crea la rendición en borrador (PENDING_REVIEW). Del PDF se leen los
   * montos; la foto se completa a mano. Se rechaza el mismo archivo o la misma factura dos veces.
   */
  async upload(user: TenantPrincipal, file: { buffer: Buffer; size: number }, input: UploadInput) {
    await this.assertAccess(user);
    const mime = sniffMime(file.buffer)?.mime;
    const isPdf = mime === 'application/pdf';
    if (!isPdf && !(mime && IMAGE_MIMES.includes(mime))) {
      throw new ApiError(mime === 'image/heic' ? 'heic_not_supported' : 'file_type_not_allowed', 415, 'Sube un PDF o una foto JPG o PNG');
    }
    const categoryDetail = resolveCategoryDetail(input.category, input.categoryDetail);
    const vehicleGroup = await this.assertVehicle(user, input.vehicleId);
    if (!input.vehicleId) await this.assertGroup(user, input.groupId);
    const groupId = input.vehicleId ? vehicleGroup : (input.groupId ?? null);
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const sameFile = await this.duplicateBy(user.tenantId, { fileSha256: sha256 });
    if (sameFile) throw new ApiError('duplicate_invoice', 409, 'Esta factura ya fue subida', { expenseId: sameFile.id });

    const ctx = await this.tenantContext(user.tenantId);
    let ex: InvoiceExtraction | null = null;
    let body: Buffer;
    let storedMime: string;
    let ext: string;
    if (isPdf) {
      ex = await extractInvoiceFromPdf(file.buffer, { taxRate: ctx.taxRate, decimals: ctx.decimals, ownTaxId: ctx.ownTaxId });
      if (ex.supplierTaxId && ex.documentNumber) {
        const sameDoc = await this.duplicateBy(user.tenantId, { supplierTaxId: ex.supplierTaxId, documentType: ex.documentType, documentNumber: ex.documentNumber });
        if (sameDoc) throw new ApiError('duplicate_invoice', 409, 'Esta factura ya fue registrada', { expenseId: sameDoc.id });
      }
      // Los montos ya se leyeron del original; un escaneo pesado se guarda a menor resolución.
      body = (await compressPdf(file.buffer, !ex.warnings.includes('no_text'))) ?? file.buffer;
      storedMime = 'application/pdf';
      ext = 'pdf';
    } else {
      // Foto: se achica (lado mayor 1600 px) y se le quitan los metadatos (ubicación).
      const small = await compressPhoto(file.buffer, mime!);
      body = small?.buffer ?? file.buffer;
      storedMime = small?.mime ?? mime!;
      ext = small?.ext ?? sniffMime(file.buffer)!.ext;
    }
    const key = `tenants/${user.tenantId}/expense/${new Date().toISOString().slice(0, 7)}/${randomUUID()}.${ext}`;
    await this.storage.put(key, body, storedMime);
    const dec = (v: number | null | undefined) => (v == null ? null : new Prisma.Decimal(v));
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const att = await tx.attachment.create({
          data: {
            tenantId: user.tenantId, kind: isPdf ? 'DOCUMENT' : 'PHOTO', storageKey: key, mimeType: storedMime, sizeBytes: body.length,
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
            categoryDetail,
            documentType: ex?.documentType ?? 'FACTURA',
            documentNumber: ex?.documentNumber?.slice(0, 20) ?? null,
            supplierName: ex?.supplierName?.slice(0, 200) ?? null,
            supplierTaxId: ex?.supplierTaxId ?? null,
            issueDate: ex?.issueDate ? new Date(`${ex.issueDate}T00:00:00Z`) : null,
            currency: ctx.currency,
            taxRate: new Prisma.Decimal(ctx.taxRate),
            netAmount: dec(ex?.netAmount),
            exemptAmount: dec(ex?.exemptAmount),
            taxAmount: dec(ex?.taxAmount),
            otherTaxesAmount: dec(ex?.otherTaxesAmount),
            totalAmount: dec(ex?.totalAmount),
            extractionStatus: ex?.status ?? 'MANUAL',
            extraction: ex
              ? { sources: ex.sources, warnings: ex.warnings, values: Object.fromEntries(AMOUNT_FIELDS.map((f) => [f, ex![f]])) }
              : { sources: {}, warnings: [], values: {} },
            fileSha256: sha256,
            notes: input.notes,
          },
          include,
        });
      });
      this.logger.log(`Gasto ${created.id} subido (${created.extractionStatus}) por ${user.userId}`);
      return serializeExpense(created, user);
    } catch (e) {
      await this.storage.remove(key).catch(() => undefined);
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('duplicate_invoice', 'Esta factura ya fue subida');
      throw e;
    }
  }

  async list(user: TenantPrincipal, f: ListFilter) {
    await this.assertAccess(user);
    const and: Prisma.ExpenseInvoiceWhereInput[] = [
      this.visibleWhere(user),
      this.groupWhere(f.groupId),
      await this.supervisorWhere(user, f.supervisorId),
      f.vehicleId ? { vehicleId: f.vehicleId } : {},
      f.uploadedById && user.role !== 'WORKER' ? { uploadedById: f.uploadedById } : {},
      f.status ? { reviewStatus: f.status } : {},
      f.approvable ? this.approvableWhere(user) : {},
      f.mine ? { uploadedById: user.userId } : {},
    ];
    if (f.month) {
      const range = monthRange(f.month);
      // Las que no tienen fecha se muestran en el mes en que se subieron.
      and.push({ OR: [{ issueDate: range }, { issueDate: null, createdAt: range }] });
    }
    const rows = await this.prisma.expenseInvoice.findMany({
      where: { tenantId: user.tenantId, AND: and },
      include,
      orderBy: f.approvable ? [{ submittedAt: 'asc' }] : f.mine && !f.month ? [{ createdAt: 'desc' }] : [{ issueDate: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
      take: f.limit,
    });
    return rows.map((r) => serializeExpense(r, user));
  }

  async get(user: TenantPrincipal, id: string) {
    await this.assertAccess(user);
    return serializeExpense(await this.findVisible(user, id), user);
  }

  async update(user: TenantPrincipal, id: string, input: UpdateInput) {
    await this.assertAccess(user);
    const current = await this.findVisible(user, id);
    const ref = refOf(current);
    if (!canEditExpense(user, ref)) throw new ApiError('expense_locked', 409, 'Esta rendición ya no se puede modificar');
    if (input.confirm && !canSubmitExpense(user, ref)) throw new ApiError('expense_locked', 409, 'Solo quien la subió puede enviarla');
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
    if (input.category !== undefined || input.categoryDetail !== undefined) {
      data.categoryDetail = resolveCategoryDetail(input.category ?? current.category, input.categoryDetail !== undefined ? input.categoryDetail : current.categoryDetail);
    } else if (input.confirm && current.category === 'OTHER') {
      resolveCategoryDetail(current.category, current.categoryDetail);
    }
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
    data.manuallyEdited = AMOUNT_FIELDS.some((f) => (amounts[f] ?? null) !== (read[f] ?? null));

    const issueDate = input.issueDate !== undefined ? input.issueDate : current.issueDate;
    if (input.confirm || current.reviewStatus === 'CONFIRMED') this.assertComplete(amounts, issueDate, ctx.decimals);
    let submitted: 'SUBMITTED' | 'CONFIRMED' | null = null;
    if (input.confirm) {
      submitted = statusOnSubmit(user.role as 'ADMIN' | 'SUBADMIN' | 'WORKER') as 'SUBMITTED' | 'CONFIRMED';
      data.reviewStatus = submitted;
      data.submittedAt = new Date();
      data.rejectionReason = null;
      if (submitted === 'CONFIRMED') {
        data.reviewedAt = new Date();
        data.reviewedById = user.userId;
      } else {
        data.reviewedAt = null;
        data.reviewedById = null;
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
      const updated = await this.prisma.$transaction(async (tx) => {
        const row = await tx.expenseInvoice.update({ where: { id: current.id }, data, include });
        if (submitted) {
          await this.audit.log(
            { tenantId: user.tenantId, actorId: user.userId, action: 'expense.submitted', entityType: 'expense', entityId: row.id, data: { total: num(row.totalAmount), supplier: row.supplierName ?? '—', autoApproved: submitted === 'CONFIRMED' } },
            tx,
          );
        }
        return row;
      });
      return serializeExpense(updated, user);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('duplicate_invoice', 'Esta factura ya fue registrada');
      throw e;
    }
  }

  /** Aprueba una rendición enviada (con correcciones opcionales de quien aprueba). Desde aquí suma al gasto. */
  async approve(user: TenantPrincipal, id: string, input: Omit<UpdateInput, 'confirm'>) {
    const fields = Object.entries(input).filter(([, v]) => v !== undefined);
    if (fields.length) await this.update(user, id, Object.fromEntries(fields));
    const current = await this.findVisible(user, id);
    if (!canApproveExpense(user, refOf(current))) throw forbidden('cannot_approve_expense');
    const ctx = await this.tenantContext(user.tenantId);
    const amounts = Object.fromEntries(AMOUNT_FIELDS.map((f) => [f, num(current[f])])) as Record<AmountKey, number | null>;
    this.assertComplete(amounts, current.issueDate, ctx.decimals);
    const row = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.expenseInvoice.updateMany({
        where: { id, tenantId: user.tenantId, reviewStatus: 'SUBMITTED' },
        data: { reviewStatus: 'CONFIRMED', reviewedAt: new Date(), reviewedById: user.userId, rejectionReason: null },
      });
      if (!count) throw conflict('expense_locked', 'Otra persona ya revisó esta rendición');
      await this.audit.log({ tenantId: user.tenantId, actorId: user.userId, action: 'expense.approved', entityType: 'expense', entityId: id, data: { total: num(current.totalAmount), uploadedById: current.uploadedById } }, tx);
      return tx.expenseInvoice.findUniqueOrThrow({ where: { id }, include });
    });
    return serializeExpense(row, user);
  }

  /** Rechaza una rendición enviada: vuelve a quien la subió con el motivo para que la corrija. */
  async reject(user: TenantPrincipal, id: string, reason: string) {
    const current = await this.findVisible(user, id);
    if (!canApproveExpense(user, refOf(current))) throw forbidden('cannot_approve_expense');
    const row = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.expenseInvoice.updateMany({
        where: { id, tenantId: user.tenantId, reviewStatus: 'SUBMITTED' },
        data: { reviewStatus: 'REJECTED', reviewedAt: new Date(), reviewedById: user.userId, rejectionReason: reason },
      });
      if (!count) throw conflict('expense_locked', 'Otra persona ya revisó esta rendición');
      await this.audit.log({ tenantId: user.tenantId, actorId: user.userId, action: 'expense.rejected', entityType: 'expense', entityId: id, data: { reason, uploadedById: current.uploadedById } }, tx);
      return tx.expenseInvoice.findUniqueOrThrow({ where: { id }, include });
    });
    return serializeExpense(row, user);
  }

  async remove(user: TenantPrincipal, id: string) {
    await this.assertAccess(user);
    const e = await this.findVisible(user, id);
    if (!canDeleteExpense(user, refOf(e))) throw new ApiError('expense_locked', 409, 'Una rendición aprobada solo la borra el Admin');
    await this.prisma.$transaction([
      this.prisma.expenseInvoice.delete({ where: { id: e.id } }),
      this.prisma.attachment.delete({ where: { id: e.attachmentId } }),
    ]);
    await this.storage.remove(e.attachment.storageKey).catch((err) => this.logger.warn(`No se pudo borrar ${e.attachment.storageKey}: ${err}`));
  }

  /** Conductores que este supervisor (o el Admin) puede habilitar para rendir gastos. */
  async listDrivers(user: TenantPrincipal) {
    const rows = await this.prisma.user.findMany({
      where: { tenantId: user.tenantId, role: 'WORKER', isActive: true, ...(user.role === 'SUBADMIN' && user.driverScope ? { id: { in: [...user.driverScope] } } : {}) },
      select: { id: true, firstName: true, lastName: true, expensesEnabled: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });
    return rows.map((r) => ({ id: r.id, name: `${r.firstName} ${r.lastName}`, expensesEnabled: r.expensesEnabled }));
  }

  async setDriverAccess(user: TenantPrincipal, driverId: string, enabled: boolean) {
    const d = await this.prisma.user.findFirst({ where: { id: driverId, tenantId: user.tenantId, role: 'WORKER' }, select: { id: true, firstName: true, lastName: true, expensesEnabled: true } });
    if (!d || !canSeeDriver(user, d.id)) throw notFound('driver_not_found');
    if (d.expensesEnabled !== enabled) {
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: d.id }, data: { expensesEnabled: enabled } });
        await this.audit.log({ tenantId: user.tenantId, actorId: user.userId, action: enabled ? 'user.expenses_enabled' : 'user.expenses_disabled', entityType: 'user', entityId: d.id, data: { name: `${d.firstName} ${d.lastName}` } }, tx);
      });
    }
    return { id: d.id, name: `${d.firstName} ${d.lastName}`, expensesEnabled: enabled };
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
    await this.assertAccess(user);
    const base: Prisma.ExpenseInvoiceWhereInput = {
      tenantId: user.tenantId,
      AND: [
        this.visibleWhere(user),
        opts.uploadedById && user.role !== 'WORKER' ? { uploadedById: opts.uploadedById } : {},
        this.groupWhere(opts.groupId),
        await this.supervisorWhere(user, opts.supervisorId),
        opts.vehicleId ? { vehicleId: opts.vehicleId } : {},
      ],
    };
    const agg = (where: Prisma.ExpenseInvoiceWhereInput) => this.prisma.expenseInvoice.aggregate({ where: { AND: [base, where] }, _count: true, _sum: { totalAmount: true } });
    const [rows, pending, awaiting, toApprove] = await Promise.all([
      this.prisma.expenseInvoice.findMany({
        where: { ...base, reviewStatus: 'CONFIRMED', currency: ctx.currency, issueDate: { gte: monthRange(firstMonth).gte, lt: monthRange(focus).lt } },
        select: {
          issueDate: true, documentType: true, category: true, vehicleId: true, uploadedById: true, groupId: true,
          netAmount: true, exemptAmount: true, taxAmount: true, otherTaxesAmount: true, totalAmount: true,
          vehicle: { select: { identifier: true, unitLabel: true, group: { select: { name: true } } } }, uploadedBy: { select: { firstName: true, lastName: true } }, group: { select: { name: true, kind: true } },
        },
        take: 50_000,
      }),
      // Mis borradores y las que me rechazaron: falta que yo haga algo.
      agg({ uploadedById: user.userId, reviewStatus: { in: ['PENDING_REVIEW', 'REJECTED'] } }),
      // Las mías enviadas, esperando aprobación.
      agg({ uploadedById: user.userId, reviewStatus: 'SUBMITTED' }),
      // Las que yo debo aprobar.
      agg(this.approvableWhere(user)),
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
      byUploader: user.role !== 'WORKER' ? [...byUploader].map(([userId, t]) => ({ userId, ...t })).sort(desc) : [],
      pendingReview: { count: pending._count, total: num(pending._sum.totalAmount) ?? 0 },
      awaitingApproval: { count: awaiting._count, total: num(awaiting._sum.totalAmount) ?? 0 },
      toApprove: { count: toApprove._count, total: num(toApprove._sum.totalAmount) ?? 0 },
    };
  }

  /** ZIP del mes con todos los PDF y un resumen CSV (para el contador o la rendición). */
  async streamMonthZip(user: TenantPrincipal, month: string, res: Response, uploadedById?: string, groupId?: string) {
    await this.assertAccess(user);
    const range = monthRange(month);
    const rows = await this.prisma.expenseInvoice.findMany({
      where: {
        tenantId: user.tenantId,
        AND: [
          this.visibleWhere(user),
          uploadedById && user.role !== 'WORKER' ? { uploadedById } : {},
          this.groupWhere(groupId),
          { OR: [{ issueDate: range }, { issueDate: null, createdAt: range }] },
        ],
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
        const ext = e.attachment.mimeType === 'application/pdf' ? 'pdf' : e.attachment.mimeType === 'image/png' ? 'png' : e.attachment.mimeType === 'image/webp' ? 'webp' : 'jpg';
        const name = `${String(i + 1).padStart(3, '0')} - ${safeFileName(`${date} - ${e.supplierName ?? 'Proveedor'} - ${DOCTYPE_ES[e.documentType]} ${e.documentNumber ?? ''}`, 120)}.${ext}`;
        await zip.add(name, await this.storage.read(e.attachment.storageKey), e.createdAt);
        const cell = (v: unknown) => {
          const s = v == null ? '' : String(v);
          // Comillas para el separador y prefijo para que Excel no ejecute fórmulas.
          const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
          return /[;"\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
        };
        csv.push(
          [
            date, e.supplierName, e.supplierTaxId, DOCTYPE_ES[e.documentType], e.documentNumber, e.vehicle?.identifier, e.group?.name, categoryLabelEs(e.category, e.categoryDetail),
            num(e.netAmount), num(e.exemptAmount), num(e.taxAmount), num(e.otherTaxesAmount), num(e.totalAmount),
            STATUS_ES[e.reviewStatus], `${e.uploadedBy.firstName} ${e.uploadedBy.lastName}`, name,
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
