import { Injectable } from '@nestjs/common';
import { Prisma, type DocumentRenewalStatus, type VehicleDocumentType } from '@prisma/client';
import { conflict, forbidden, notFound, unprocessable } from '../common/api-error';
import { localDateKey } from '../common/geo';
import { canSeeVehicle, vehicleFilter, type TenantPrincipal } from '../common/principal';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { daysBetween, documentRulesOf, dueDateMismatch, regimeFor, renewalWindowOpen, suggestDueDate, type InspectionRegime, type RenewableDocumentType } from './prt-rules';

export interface CreateRenewalInput {
  vehicleId: string;
  type: RenewableDocumentType;
  fileKeys: string[];
  issuedAt: string;
  expiresAt: string;
  number: string | null;
}

export interface ApproveInput {
  /** El supervisor puede corregir lo que declaró el conductor mirando el certificado. */
  expiresAt?: string;
  issuedAt?: string;
  number?: string | null;
  note?: string | null;
}

export interface ListRenewalsFilter {
  status?: DocumentRenewalStatus;
  vehicleId?: string;
  limit: number;
}

/** Antigüedad máxima del certificado al subirlo y vigencia máxima aceptada (CHIe: hasta 48 meses). */
const MAX_ISSUED_AGE_DAYS = 120;
const MAX_VALIDITY_DAYS = 50 * 31;

const include = {
  vehicle: { select: { identifier: true, type: true, inspectionRegime: true, emissionsRegime: true } },
  submittedBy: { select: { firstName: true, lastName: true } },
  reviewedBy: { select: { firstName: true, lastName: true } },
  files: { orderBy: { position: 'asc' }, include: { attachment: { select: { storageKey: true, mimeType: true, sizeBytes: true } } } },
} satisfies Prisma.VehicleDocumentRenewalInclude;
type Row = Prisma.VehicleDocumentRenewalGetPayload<{ include: typeof include }>;

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const toDate = (s: string) => new Date(`${s}T00:00:00Z`);
const isInspection = (t: VehicleDocumentType): t is 'TECHNICAL_INSPECTION' | 'EMISSIONS' => t === 'TECHNICAL_INSPECTION' || t === 'EMISSIONS';

export function serializeRenewal(r: Row) {
  const expiresAt = day(r.expiresAt)!;
  const suggested = day(r.suggestedExpiresAt);
  return {
    id: r.id,
    vehicleId: r.vehicleId,
    vehicleIdentifier: r.vehicle.identifier,
    vehicleType: r.vehicle.type,
    type: r.type,
    status: r.status,
    submittedById: r.submittedById,
    submittedByName: `${r.submittedBy.firstName} ${r.submittedBy.lastName}`,
    number: r.number,
    issuedAt: day(r.issuedAt)!,
    expiresAt,
    suggestedExpiresAt: suggested,
    previousExpiresAt: day(r.previousExpiresAt),
    /** La fecha declarada se aleja más de un mes de la calculada por patente: revisar con cuidado. */
    dateMismatch: dueDateMismatch(expiresAt, suggested),
    files: r.files.map((f) => ({ key: f.attachment.storageKey, mimeType: f.attachment.mimeType, sizeBytes: f.attachment.sizeBytes })),
    reviewedById: r.reviewedById,
    reviewedByName: r.reviewedBy ? `${r.reviewedBy.firstName} ${r.reviewedBy.lastName}` : null,
    reviewedAt: r.reviewedAt?.toISOString() ?? null,
    approvedExpiresAt: day(r.approvedExpiresAt),
    reviewNote: r.reviewNote,
    createdAt: r.createdAt.toISOString(),
  };
}

/**
 * Renovación de documentos del vehículo: el conductor asignado sube el certificado nuevo
 * (revisión técnica, gases, SOAP…) y un supervisor con el vehículo en su alcance lo revisa.
 * El vencimiento del vehículo solo cambia al aprobar.
 */
@Injectable()
export class RenewalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async tenantCtx(tenantId: string) {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true, settings: true } });
    return { today: localDateKey(new Date(), t.timezone), rules: documentRulesOf(t.settings) };
  }

  /** ADMIN siempre; SUPERVISOR con el permiso "documents.review" (el alcance se valida aparte). */
  static canReview(p: TenantPrincipal): boolean {
    return p.role === 'ADMIN' || (p.role === 'SUBADMIN' && p.permissions.has('documents.review'));
  }

  private visibleWhere(p: TenantPrincipal): Prisma.VehicleDocumentRenewalWhereInput {
    if (p.role === 'WORKER') return { tenantId: p.tenantId, submittedById: p.userId };
    return { tenantId: p.tenantId, vehicleId: vehicleFilter(p) };
  }

  /** Vencimiento sugerido de una revisión técnica o de gases para ese vehículo. */
  suggestion(
    vehicle: { identifier: string; type: Row['vehicle']['type']; inspectionRegime: InspectionRegime | null; emissionsRegime: InspectionRegime | null },
    type: VehicleDocumentType,
    issuedAt: string,
    rules: ReturnType<typeof documentRulesOf>,
  ) {
    if (!isInspection(type)) return null;
    return suggestDueDate({ regime: regimeFor(vehicle, type, rules), identifier: vehicle.identifier, inspectedOn: issuedAt });
  }

  async list(p: TenantPrincipal, f: ListRenewalsFilter) {
    if (f.vehicleId && p.role !== 'WORKER' && !canSeeVehicle(p, f.vehicleId)) return [];
    const rows = await this.prisma.vehicleDocumentRenewal.findMany({
      where: { ...this.visibleWhere(p), ...(f.status ? { status: f.status } : {}), ...(f.vehicleId ? { vehicleId: f.vehicleId } : {}) },
      include,
      // Pendientes: la más antigua primero (orden de llegada); el resto, la más reciente primero.
      orderBy: { createdAt: f.status === 'PENDING' ? 'asc' : 'desc' },
      take: f.limit,
    });
    return rows.map(serializeRenewal);
  }

  async get(p: TenantPrincipal, id: string) {
    const row = await this.prisma.vehicleDocumentRenewal.findFirst({ where: { id, ...this.visibleWhere(p) }, include });
    if (!row) throw notFound();
    const current = await this.prisma.vehicleDocument.findFirst({
      where: { tenantId: p.tenantId, vehicleId: row.vehicleId, type: row.type },
      orderBy: { expiresAt: 'desc' },
      select: { number: true, issuedAt: true, expiresAt: true },
    });
    return { ...serializeRenewal(row), currentDocument: current ? { number: current.number, issuedAt: day(current.issuedAt), expiresAt: day(current.expiresAt)! } : null };
  }

  async create(p: TenantPrincipal, input: CreateRenewalInput) {
    const { today, rules } = await this.tenantCtx(p.tenantId);
    const assignment = await this.prisma.vehicleAssignment.findFirst({
      where: { tenantId: p.tenantId, driverId: p.userId, vehicleId: input.vehicleId, unassignedAt: null, vehicle: { archivedAt: null } },
      select: { vehicle: { select: { identifier: true, type: true, inspectionRegime: true, emissionsRegime: true } } },
    });
    if (!assignment) throw forbidden('vehicle_not_assigned');
    const vehicle = assignment.vehicle;

    // Fechas coherentes: certificado reciente, que venza en el futuro y con vigencia razonable.
    if (input.issuedAt > today) throw unprocessable('renewal_issued_in_future');
    if (daysBetween(input.issuedAt, today) > MAX_ISSUED_AGE_DAYS) throw unprocessable('renewal_issued_too_old');
    if (input.expiresAt <= today) throw unprocessable('renewal_already_expired');
    if (input.expiresAt <= input.issuedAt || daysBetween(input.issuedAt, input.expiresAt) > MAX_VALIDITY_DAYS) throw unprocessable('renewal_invalid_dates');

    const current = await this.prisma.vehicleDocument.findFirst({
      where: { tenantId: p.tenantId, vehicleId: input.vehicleId, type: input.type },
      orderBy: { expiresAt: 'desc' },
      select: { expiresAt: true },
    });
    if (current && !renewalWindowOpen(day(current.expiresAt), today, rules.renewalWindowDays)) {
      throw conflict('renewal_window_closed', `Se puede subir desde ${rules.renewalWindowDays} días antes del vencimiento`);
    }

    // Archivos: subidos por el mismo conductor como DOCUMENT y sin usar en otra renovación.
    const keys = [...new Set(input.fileKeys)];
    const attachments = await this.prisma.attachment.findMany({
      where: { tenantId: p.tenantId, storageKey: { in: keys }, uploadedById: p.userId, kind: 'DOCUMENT' },
      select: { id: true, storageKey: true, renewalFile: { select: { renewalId: true } } },
    });
    if (attachments.length !== keys.length) throw unprocessable('renewal_invalid_files');
    if (attachments.some((a) => a.renewalFile)) throw conflict('renewal_file_already_used');
    const byKey = new Map(attachments.map((a) => [a.storageKey, a.id]));

    const suggested = this.suggestion(vehicle, input.type, input.issuedAt, rules);
    try {
      const row = await this.prisma.vehicleDocumentRenewal.create({
        data: {
          tenantId: p.tenantId,
          vehicleId: input.vehicleId,
          type: input.type,
          submittedById: p.userId,
          number: input.number,
          issuedAt: toDate(input.issuedAt),
          expiresAt: toDate(input.expiresAt),
          suggestedExpiresAt: suggested?.dueOn ? toDate(suggested.dueOn) : null,
          previousExpiresAt: current?.expiresAt ?? null,
          files: { create: keys.map((k, position) => ({ attachmentId: byKey.get(k)!, position })) },
        },
        include,
      });
      return serializeRenewal(row);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('renewal_already_pending');
      throw e;
    }
  }

  /** Busca una renovación pendiente que el revisor puede decidir (alcance + permiso). */
  private async pendingForReview(p: TenantPrincipal, id: string) {
    if (!RenewalsService.canReview(p)) throw forbidden('missing_permission');
    const row = await this.prisma.vehicleDocumentRenewal.findFirst({ where: { id, tenantId: p.tenantId, vehicleId: vehicleFilter(p) }, include });
    if (!row) throw notFound();
    if (row.status !== 'PENDING') throw conflict('renewal_not_pending');
    return row;
  }

  async approve(p: TenantPrincipal, id: string, input: ApproveInput) {
    const row = await this.pendingForReview(p, id);
    const issuedAt = input.issuedAt ?? day(row.issuedAt)!;
    const expiresAt = input.expiresAt ?? day(row.expiresAt)!;
    if (expiresAt <= issuedAt || daysBetween(issuedAt, expiresAt) > MAX_VALIDITY_DAYS) throw unprocessable('renewal_invalid_dates');
    const number = input.number !== undefined ? input.number : row.number;
    const fileKey = row.files[0]?.attachment.storageKey ?? null;
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      // Solo una decisión gana si dos supervisores aprueban a la vez.
      const updated = await tx.vehicleDocumentRenewal.updateMany({
        where: { id, tenantId: p.tenantId, status: 'PENDING' },
        data: { status: 'APPROVED', reviewedById: p.userId, reviewedAt: now, approvedExpiresAt: toDate(expiresAt), number, reviewNote: input.note ?? null },
      });
      if (updated.count !== 1) throw conflict('renewal_not_pending');

      const doc = await tx.vehicleDocument.findFirst({
        where: { tenantId: p.tenantId, vehicleId: row.vehicleId, type: row.type },
        orderBy: { expiresAt: 'desc' },
        select: { id: true },
      });
      const data = { number, issuedAt: toDate(issuedAt), expiresAt: toDate(expiresAt), fileKey };
      if (doc) await tx.vehicleDocument.update({ where: { id: doc.id }, data });
      else await tx.vehicleDocument.create({ data: { ...data, tenantId: p.tenantId, vehicleId: row.vehicleId, type: row.type } });

      await this.audit.log(
        {
          tenantId: p.tenantId,
          actorId: p.userId,
          action: 'document_renewal.approved',
          entityType: 'vehicle',
          entityId: row.vehicleId,
          data: { renewalId: id, type: row.type, previousExpiresAt: day(row.previousExpiresAt), expiresAt, declaredExpiresAt: day(row.expiresAt), submittedById: row.submittedById },
        },
        tx,
      );
    });
    return this.get(p, id);
  }

  async reject(p: TenantPrincipal, id: string, reason: string) {
    const row = await this.pendingForReview(p, id);
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.vehicleDocumentRenewal.updateMany({
        where: { id, tenantId: p.tenantId, status: 'PENDING' },
        data: { status: 'REJECTED', reviewedById: p.userId, reviewedAt: new Date(), reviewNote: reason },
      });
      if (updated.count !== 1) throw conflict('renewal_not_pending');
      await this.audit.log(
        { tenantId: p.tenantId, actorId: p.userId, action: 'document_renewal.rejected', entityType: 'vehicle', entityId: row.vehicleId, data: { renewalId: id, type: row.type, reason } },
        tx,
      );
    });
    return this.get(p, id);
  }

  /** El conductor retira su renovación pendiente (p. ej. subió el archivo equivocado). */
  async cancel(p: TenantPrincipal, id: string) {
    const updated = await this.prisma.vehicleDocumentRenewal.updateMany({
      where: { id, tenantId: p.tenantId, submittedById: p.userId, status: 'PENDING' },
      data: { status: 'CANCELLED' },
    });
    if (updated.count !== 1) {
      const exists = await this.prisma.vehicleDocumentRenewal.count({ where: { id, tenantId: p.tenantId, submittedById: p.userId } });
      throw exists ? conflict('renewal_not_pending') : notFound();
    }
    return this.get(p, id);
  }

  /** Para la pantalla del conductor: lo último de cada documento de sus vehículos (pendiente o revisado hace poco). */
  async recentForVehicles(tenantId: string, vehicleIds: string[]) {
    if (!vehicleIds.length) return [];
    const since = new Date(Date.now() - 30 * 86_400_000);
    const rows = await this.prisma.vehicleDocumentRenewal.findMany({
      where: { tenantId, vehicleId: { in: vehicleIds }, OR: [{ status: 'PENDING' }, { status: { in: ['APPROVED', 'REJECTED'] }, reviewedAt: { gte: since } }] },
      include,
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const seen = new Set<string>();
    return rows.filter((r) => !seen.has(`${r.vehicleId}:${r.type}`) && seen.add(`${r.vehicleId}:${r.type}`)).map(serializeRenewal);
  }

  pendingCount(p: TenantPrincipal) {
    // Solo cuenta lo que esta persona puede revisar: el supervisor necesita documents.review.
    if (!RenewalsService.canReview(p)) return Promise.resolve(0);
    return this.prisma.vehicleDocumentRenewal.count({ where: { tenantId: p.tenantId, vehicleId: vehicleFilter(p), status: 'PENDING' } });
  }
}
