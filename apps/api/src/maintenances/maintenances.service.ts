import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type MaintenanceKind } from '@prisma/client';
import { MAINTENANCE_ENTITY } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { conflict, forbidden, notFound, unprocessable } from '../common/api-error';
import { localDateKey } from '../common/geo';
import { canSeeVehicle, vehicleFilter, type TenantPrincipal } from '../common/principal';
import { env } from '../config/env';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { recomputeVehicleStatus } from '../vehicles/vehicle-status';
import {
  diffValues,
  MAX_MAINTENANCE_FILES,
  pickValues,
  validateMaintenance,
  workshopDays,
  type MaintenancePatch,
  type MaintenanceValues,
} from './maintenance-rules';

export interface OpenMaintenanceInput {
  vehicleId: string;
  kind: MaintenanceKind;
  reason: string | null;
  workshop: string | null;
  sentOn: string;
  odometerKm: number | null;
}

export interface CompleteInput {
  kind?: MaintenanceKind;
  description: string;
  workshop: string | null;
  returnedOn: string;
  odometerKm: number | null;
  cost: number | null;
  fileKeys: string[];
}

/** Registro de una mantención pasada (ya volvió del taller). */
export type RegisterInput = OpenMaintenanceInput & CompleteInput;

export interface ChangeInput {
  reason: string;
  changes: MaintenancePatch;
  addFileKeys: string[];
}

export interface ListFilter {
  vehicleId?: string;
  status?: 'IN_WORKSHOP' | 'COMPLETED' | 'CANCELLED';
  pendingChanges?: boolean;
  limit: number;
}

const include = {
  vehicle: { select: { identifier: true, unitLabel: true, status: true } },
  createdBy: { select: { firstName: true, lastName: true } },
  completedBy: { select: { firstName: true, lastName: true } },
  files: { orderBy: { position: 'asc' }, include: { attachment: { select: { storageKey: true, mimeType: true, sizeBytes: true } } } },
  changes: {
    orderBy: { createdAt: 'asc' },
    include: { requestedBy: { select: { firstName: true, lastName: true } }, reviewedBy: { select: { firstName: true, lastName: true } } },
  },
} satisfies Prisma.VehicleMaintenanceInclude;

type Row = Prisma.VehicleMaintenanceGetPayload<{ include: typeof include }>;
type Tx = Prisma.TransactionClient;

const name = (u: { firstName: string; lastName: string } | null | undefined) => (u ? `${u.firstName} ${u.lastName}` : null);
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const asDate = (d: string) => new Date(`${d}T00:00:00Z`);

function valuesOf(r: Pick<Row, 'kind' | 'reason' | 'description' | 'workshop' | 'sentOn' | 'returnedOn' | 'odometerKm' | 'cost'>): MaintenanceValues {
  return {
    kind: r.kind,
    reason: r.reason,
    description: r.description,
    workshop: r.workshop,
    sentOn: day(r.sentOn)!,
    returnedOn: day(r.returnedOn),
    odometerKm: r.odometerKm,
    cost: r.cost == null ? null : Number(r.cost),
  };
}

/** Columnas a partir de valores del formulario (solo las que vienen). */
function columns(v: MaintenancePatch): Prisma.VehicleMaintenanceUpdateInput {
  const out: Prisma.VehicleMaintenanceUpdateInput = {};
  if (v.kind !== undefined) out.kind = v.kind;
  if (v.reason !== undefined) out.reason = v.reason;
  if (v.description !== undefined) out.description = v.description;
  if (v.workshop !== undefined) out.workshop = v.workshop;
  if (v.sentOn !== undefined) out.sentOn = asDate(v.sentOn);
  if (v.returnedOn !== undefined) out.returnedOn = v.returnedOn ? asDate(v.returnedOn) : null;
  if (v.odometerKm !== undefined) out.odometerKm = v.odometerKm;
  if (v.cost !== undefined) out.cost = v.cost;
  return out;
}

/**
 * Historial de mantenciones del vehículo (ver maintenance-rules.ts para el flujo).
 * El gerente ve todo; el supervisor, los vehículos de su alcance. Registrar y pedir cambios
 * requiere `vehicles.write` (el mismo permiso del botón "Enviar a taller"); aprobar un cambio
 * a una mantención completada, solo el gerente.
 */
@Injectable()
export class MaintenancesService {
  private readonly logger = new Logger(MaintenancesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
  ) {}

  private async today(tenantId: string): Promise<string> {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } });
    return localDateKey(new Date(), t.timezone);
  }

  private serialize(r: Row, p: TenantPrincipal, today: string) {
    const pending = r.changes.find((c) => c.status === 'PENDING') ?? null;
    const change = (c: Row['changes'][number]) => ({
      id: c.id,
      status: c.status,
      reason: c.reason,
      previous: c.previous as MaintenancePatch,
      next: c.next as MaintenancePatch,
      addedFiles: c.addFileKeys.length,
      requestedByName: name(c.requestedBy),
      requestedAt: c.createdAt.toISOString(),
      reviewedByName: name(c.reviewedBy),
      reviewedAt: c.reviewedAt?.toISOString() ?? null,
      reviewNote: c.reviewNote,
    });
    const values = valuesOf(r);
    return {
      id: r.id,
      vehicleId: r.vehicleId,
      vehicleIdentifier: r.vehicle.identifier,
      vehicleUnitLabel: r.vehicle.unitLabel,
      status: r.status,
      ...values,
      days: r.status === 'CANCELLED' ? null : workshopDays(values.sentOn, values.returnedOn, today),
      currency: r.currency,
      version: r.version,
      files: r.files.map((f) => ({ key: f.attachment.storageKey, mimeType: f.attachment.mimeType, sizeBytes: f.attachment.sizeBytes, addedLater: f.changeId !== null })),
      original: (r.original as MaintenanceValues | null) ?? null,
      edited: r.version > 1,
      changes: r.changes.map(change),
      pendingChange: pending ? change(pending) : null,
      createdByName: name(r.createdBy),
      completedByName: name(r.completedBy),
      completedAt: r.completedAt?.toISOString() ?? null,
      cancelledAt: r.cancelledAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      canWrite: p.permissions.has('vehicles.write'),
      canReview: p.role === 'ADMIN' && !!pending,
    };
  }

  private async findVisible(p: TenantPrincipal, id: string, db: Tx | PrismaService = this.prisma): Promise<Row> {
    const r = await db.vehicleMaintenance.findFirst({ where: { id, tenantId: p.tenantId, vehicleId: vehicleFilter(p) }, include });
    if (!r) throw notFound();
    return r;
  }

  async list(p: TenantPrincipal, f: ListFilter) {
    if (f.vehicleId && !canSeeVehicle(p, f.vehicleId)) throw notFound();
    const [today, rows] = await Promise.all([
      this.today(p.tenantId),
      this.prisma.vehicleMaintenance.findMany({
        where: {
          tenantId: p.tenantId,
          vehicleId: f.vehicleId ?? vehicleFilter(p),
          ...(f.status ? { status: f.status } : {}),
          ...(f.pendingChanges ? { changes: { some: { status: 'PENDING' } } } : {}),
        },
        include,
        orderBy: [{ sentOn: 'desc' }, { createdAt: 'desc' }],
        take: f.limit,
      }),
    ]);
    return rows.map((r) => this.serialize(r, p, today));
  }

  async get(p: TenantPrincipal, id: string) {
    const [r, today] = await Promise.all([this.findVisible(p, id), this.today(p.tenantId)]);
    return this.serialize(r, p, today);
  }

  private async vehicleFor(p: TenantPrincipal, vehicleId: string, tx: Tx) {
    if (!canSeeVehicle(p, vehicleId)) throw notFound('vehicle_not_found');
    // Bloquea el vehículo: dos "Enviar a taller" simultáneos no abren dos pasadas.
    await tx.$queryRaw`SELECT id FROM vehicles WHERE id = ${vehicleId}::uuid AND tenant_id = ${p.tenantId}::uuid FOR UPDATE`;
    const v = await tx.vehicle.findFirst({ where: { id: vehicleId, tenantId: p.tenantId, archivedAt: null }, select: { id: true, identifier: true, status: true, currentOdometerKm: true } });
    if (!v) throw notFound('vehicle_not_found');
    return v;
  }

  /** Archivos subidos por este usuario (POST /uploads), de la empresa y aún sin usar. */
  private async attachmentsFor(p: Pick<TenantPrincipal, 'tenantId' | 'userId'>, keys: string[], tx: Tx, opts: { uploadedBy: boolean }) {
    if (!keys.length) return [];
    if (new Set(keys).size !== keys.length) throw unprocessable('duplicate_file');
    const atts = await tx.attachment.findMany({
      where: { tenantId: p.tenantId, storageKey: { in: keys }, kind: { in: ['PHOTO', 'DOCUMENT'] }, ...(opts.uploadedBy ? { uploadedById: p.userId } : {}) },
      select: { id: true, storageKey: true, maintenanceFile: { select: { maintenanceId: true } }, submissionId: true, alertId: true },
    });
    if (atts.length !== keys.length) throw unprocessable('invalid_file');
    if (atts.some((a) => a.maintenanceFile || a.submissionId || a.alertId)) throw conflict('file_already_used');
    return keys.map((k) => atts.find((a) => a.storageKey === k)!);
  }

  private async addFiles(tx: Tx, tenantId: string, maintenanceId: string, attachments: { id: string }[], changeId: string | null) {
    if (!attachments.length) return;
    const last = await tx.vehicleMaintenanceFile.aggregate({ where: { maintenanceId, tenantId }, _max: { position: true }, _count: true });
    if (last._count + attachments.length > MAX_MAINTENANCE_FILES) throw unprocessable('too_many_files', { max: MAX_MAINTENANCE_FILES });
    const start = (last._max.position ?? -1) + 1;
    await tx.vehicleMaintenanceFile.createMany({ data: attachments.map((a, i) => ({ maintenanceId, tenantId, attachmentId: a.id, position: start + i, changeId })) });
  }

  /** El vehículo vuelve a operar (si nada lo bloquea) y toma el km si es mayor al último. */
  private async vehicleBack(tx: Tx, tenantId: string, vehicle: { id: string; status: string; currentOdometerKm: number }, odometerKm: number | null) {
    const data: Prisma.VehicleUpdateInput = {};
    if (vehicle.status === 'IN_MAINTENANCE') data.status = 'OPERATIONAL';
    if (odometerKm != null && odometerKm > vehicle.currentOdometerKm) {
      data.currentOdometerKm = odometerKm;
      data.odometerUpdatedAt = new Date();
    }
    if (Object.keys(data).length) await tx.vehicle.update({ where: { id: vehicle.id }, data });
    await recomputeVehicleStatus(tx, tenantId, vehicle.id);
  }

  private mapUnique(e: unknown, code: string): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict(code);
    throw e;
  }

  /** "Enviar a taller": abre la pasada por taller y deja el vehículo "En taller". */
  async open(p: TenantPrincipal, input: OpenMaintenanceInput) {
    const today = await this.today(p.tenantId);
    const err = validateMaintenance({ sentOn: input.sentOn, returnedOn: null, description: null }, today, { completed: false });
    if (err) throw unprocessable(err);
    const id = await this.prisma
      .$transaction(async (tx) => {
        const v = await this.vehicleFor(p, input.vehicleId, tx);
        if (await tx.trip.count({ where: { tenantId: p.tenantId, vehicleId: v.id, status: 'IN_PROGRESS' } })) throw conflict('trip_in_progress');
        const m = await tx.vehicleMaintenance.create({
          data: { tenantId: p.tenantId, vehicleId: v.id, status: 'IN_WORKSHOP', kind: input.kind, reason: input.reason, workshop: input.workshop, sentOn: asDate(input.sentOn), odometerKm: input.odometerKm, createdById: p.userId },
        });
        await tx.vehicle.update({ where: { id: v.id }, data: { status: 'IN_MAINTENANCE' } });
        await this.audit.log(
          { tenantId: p.tenantId, actorId: p.userId, action: 'maintenance.sent_to_workshop', entityType: MAINTENANCE_ENTITY, entityId: m.id, data: { vehicleId: v.id, vehicle: v.identifier, sentOn: input.sentOn, reason: input.reason } },
          tx,
        );
        return m.id;
      })
      .catch((e: unknown) => this.mapUnique(e, 'maintenance_already_open'));
    return this.get(p, id);
  }

  /** Corrige los datos de ida mientras el vehículo sigue en taller (aún no hay nada que auditar). */
  async updateOpen(p: TenantPrincipal, id: string, patch: Pick<MaintenancePatch, 'kind' | 'reason' | 'workshop' | 'sentOn' | 'odometerKm'>) {
    const r = await this.findVisible(p, id);
    if (r.status !== 'IN_WORKSHOP') throw conflict('maintenance_not_open');
    const today = await this.today(p.tenantId);
    const err = validateMaintenance({ sentOn: patch.sentOn ?? day(r.sentOn)!, returnedOn: null, description: null }, today, { completed: false });
    if (err) throw unprocessable(err);
    const updated = await this.prisma.vehicleMaintenance.updateMany({ where: { id, tenantId: p.tenantId, status: 'IN_WORKSHOP' }, data: columns(patch) as Prisma.VehicleMaintenanceUpdateManyMutationInput });
    if (updated.count !== 1) throw conflict('maintenance_not_open');
    return this.get(p, id);
  }

  /** Vuelve del taller: se registra qué se le hizo y el vehículo vuelve a operar. */
  async complete(p: TenantPrincipal, id: string, input: CompleteInput) {
    const r = await this.findVisible(p, id);
    if (r.status !== 'IN_WORKSHOP') throw conflict('maintenance_not_open');
    const today = await this.today(p.tenantId);
    const values = pickValues({
      ...valuesOf(r),
      kind: input.kind ?? r.kind,
      description: input.description,
      workshop: input.workshop ?? r.workshop,
      returnedOn: input.returnedOn,
      odometerKm: input.odometerKm ?? r.odometerKm,
      cost: input.cost,
    });
    const err = validateMaintenance(values, today, { completed: true });
    if (err) throw unprocessable(err);
    await this.prisma
      .$transaction(async (tx) => {
        const v = await this.vehicleFor(p, r.vehicleId, tx);
        const atts = await this.attachmentsFor(p, input.fileKeys, tx, { uploadedBy: true });
        const done = await tx.vehicleMaintenance.updateMany({
          where: { id, tenantId: p.tenantId, status: 'IN_WORKSHOP' },
          data: { ...(columns(values) as Prisma.VehicleMaintenanceUpdateManyMutationInput), status: 'COMPLETED', completedById: p.userId, completedAt: new Date(), original: values as unknown as Prisma.InputJsonObject },
        });
        if (done.count !== 1) throw conflict('maintenance_not_open');
        await this.addFiles(tx, p.tenantId, id, atts, null);
        await this.vehicleBack(tx, p.tenantId, v, values.odometerKm);
        await this.audit.log(
          { tenantId: p.tenantId, actorId: p.userId, action: 'maintenance.completed', entityType: MAINTENANCE_ENTITY, entityId: id, data: { vehicleId: v.id, vehicle: v.identifier, ...values, files: atts.length } },
          tx,
        );
      })
      .catch((e: unknown) => this.mapUnique(e, 'file_already_used'));
    return this.get(p, id);
  }

  /** Registra una mantención pasada (ya volvió): queda completada de inmediato. */
  async register(p: TenantPrincipal, input: RegisterInput) {
    const today = await this.today(p.tenantId);
    const values = pickValues({ ...input, reason: input.reason });
    const err = validateMaintenance(values, today, { completed: true });
    if (err) throw unprocessable(err);
    const id = await this.prisma
      .$transaction(async (tx) => {
        const v = await this.vehicleFor(p, input.vehicleId, tx);
        const atts = await this.attachmentsFor(p, input.fileKeys, tx, { uploadedBy: true });
        const m = await tx.vehicleMaintenance.create({
          data: {
            tenantId: p.tenantId,
            vehicleId: v.id,
            status: 'COMPLETED',
            ...(columns(values) as Omit<Prisma.VehicleMaintenanceUncheckedCreateInput, 'tenantId' | 'vehicleId' | 'sentOn'>),
            sentOn: asDate(values.sentOn),
            createdById: p.userId,
            completedById: p.userId,
            completedAt: new Date(),
            original: values as unknown as Prisma.InputJsonObject,
          },
        });
        await this.addFiles(tx, p.tenantId, m.id, atts, null);
        // Una mantención pasada no cambia el estado del vehículo; solo el km si es mayor.
        if (values.odometerKm != null && values.odometerKm > v.currentOdometerKm) {
          await tx.vehicle.update({ where: { id: v.id }, data: { currentOdometerKm: values.odometerKm, odometerUpdatedAt: new Date() } });
        }
        await this.audit.log(
          { tenantId: p.tenantId, actorId: p.userId, action: 'maintenance.registered', entityType: MAINTENANCE_ENTITY, entityId: m.id, data: { vehicleId: v.id, vehicle: v.identifier, ...values, files: atts.length } },
          tx,
        );
        return m.id;
      })
      .catch((e: unknown) => this.mapUnique(e, 'file_already_used'));
    return this.get(p, id);
  }

  /** Se envió a taller por error: se anula la pasada y el vehículo vuelve a operar. */
  async cancel(p: TenantPrincipal, id: string) {
    const r = await this.findVisible(p, id);
    if (r.status !== 'IN_WORKSHOP') throw conflict('maintenance_not_open');
    await this.prisma.$transaction(async (tx) => {
      const v = await this.vehicleFor(p, r.vehicleId, tx);
      const done = await tx.vehicleMaintenance.updateMany({ where: { id, tenantId: p.tenantId, status: 'IN_WORKSHOP' }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
      if (done.count !== 1) throw conflict('maintenance_not_open');
      await this.vehicleBack(tx, p.tenantId, v, null);
      await this.audit.log({ tenantId: p.tenantId, actorId: p.userId, action: 'maintenance.cancelled', entityType: MAINTENANCE_ENTITY, entityId: id, data: { vehicleId: v.id, vehicle: v.identifier, sentOn: day(r.sentOn) } }, tx);
    });
    return this.get(p, id);
  }

  /**
   * Modificar una mantención completada. Motivo obligatorio. El gerente la aplica de inmediato
   * (él autoriza); el supervisor deja una solicitud pendiente que solo el gerente aprueba.
   */
  async requestChange(p: TenantPrincipal, id: string, input: ChangeInput) {
    const r = await this.findVisible(p, id);
    if (r.status !== 'COMPLETED') throw conflict('maintenance_not_completed');
    const current = valuesOf(r);
    const { previous, next } = diffValues(current, input.changes);
    if (!Object.keys(next).length && !input.addFileKeys.length) throw unprocessable('no_changes');
    const today = await this.today(p.tenantId);
    const err = validateMaintenance({ ...current, ...next }, today, { completed: true });
    if (err) throw unprocessable(err);
    const direct = p.role === 'ADMIN';

    const changeId = await this.prisma
      .$transaction(async (tx) => {
        const atts = await this.attachmentsFor(p, input.addFileKeys, tx, { uploadedBy: true });
        if (r.files.length + atts.length > MAX_MAINTENANCE_FILES) throw unprocessable('too_many_files', { max: MAX_MAINTENANCE_FILES });
        if (await tx.vehicleMaintenanceChange.count({ where: { maintenanceId: id, tenantId: p.tenantId, status: 'PENDING' } })) throw conflict('change_already_pending');
        const c = await tx.vehicleMaintenanceChange.create({
          data: {
            tenantId: p.tenantId,
            maintenanceId: id,
            status: direct ? 'APPROVED' : 'PENDING',
            reason: input.reason,
            baseVersion: r.version,
            previous: previous as Prisma.InputJsonObject,
            next: next as Prisma.InputJsonObject,
            addFileKeys: input.addFileKeys,
            requestedById: p.userId,
            ...(direct ? { reviewedById: p.userId, reviewedAt: new Date() } : {}),
          },
        });
        if (direct) await this.apply(tx, p, r.version, id, c.id, next, atts);
        await this.audit.log(
          {
            tenantId: p.tenantId,
            actorId: p.userId,
            action: direct ? 'maintenance.changed' : 'maintenance.change_requested',
            entityType: MAINTENANCE_ENTITY,
            entityId: id,
            data: { vehicleId: r.vehicleId, vehicle: r.vehicle.identifier, changeId: c.id, reason: input.reason, previous: previous as Prisma.InputJsonObject, next: next as Prisma.InputJsonObject, addedFiles: atts.length },
          },
          tx,
        );
        return c.id;
      })
      .catch((e: unknown) => this.mapUnique(e, 'change_already_pending'));
    if (!direct) void this.notifyAdmins(p.tenantId, r, input.reason, changeId);
    return this.get(p, id);
  }

  /** Aplica un cambio aprobado sobre la versión en que se pidió (si cambió entretanto, no se aplica). */
  private async apply(tx: Tx, p: TenantPrincipal, baseVersion: number, id: string, changeId: string, next: MaintenancePatch, atts: { id: string }[]) {
    const updated = await tx.vehicleMaintenance.updateMany({
      where: { id, tenantId: p.tenantId, status: 'COMPLETED', version: baseVersion },
      data: { ...(columns(next) as Prisma.VehicleMaintenanceUpdateManyMutationInput), version: { increment: 1 } },
    });
    if (updated.count !== 1) throw conflict('maintenance_changed_meanwhile');
    await this.addFiles(tx, p.tenantId, id, atts, changeId);
  }

  private async pendingChange(p: TenantPrincipal, id: string, changeId: string) {
    if (p.role !== 'ADMIN') throw forbidden('only_manager_authorizes');
    const r = await this.findVisible(p, id);
    const c = r.changes.find((x) => x.id === changeId);
    if (!c) throw notFound();
    if (c.status !== 'PENDING') throw conflict('change_not_pending');
    return { r, c };
  }

  async approveChange(p: TenantPrincipal, id: string, changeId: string, note: string | null) {
    const { r, c } = await this.pendingChange(p, id, changeId);
    const next = c.next as MaintenancePatch;
    const today = await this.today(p.tenantId);
    const err = validateMaintenance({ ...valuesOf(r), ...next }, today, { completed: true });
    if (err) throw unprocessable(err);
    await this.prisma
      .$transaction(async (tx) => {
        const decided = await tx.vehicleMaintenanceChange.updateMany({
          where: { id: changeId, tenantId: p.tenantId, status: 'PENDING' },
          data: { status: 'APPROVED', reviewedById: p.userId, reviewedAt: new Date(), reviewNote: note },
        });
        if (decided.count !== 1) throw conflict('change_not_pending');
        // Los archivos los subió quien pidió el cambio.
        const atts = await this.attachmentsFor({ tenantId: p.tenantId, userId: c.requestedById ?? p.userId }, c.addFileKeys, tx, { uploadedBy: false });
        await this.apply(tx, p, c.baseVersion, id, changeId, next, atts);
        await this.audit.log(
          {
            tenantId: p.tenantId,
            actorId: p.userId,
            action: 'maintenance.changed',
            entityType: MAINTENANCE_ENTITY,
            entityId: id,
            data: { vehicleId: r.vehicleId, vehicle: r.vehicle.identifier, changeId, reason: c.reason, requestedBy: name(c.requestedBy), previous: c.previous as Prisma.InputJsonObject, next: c.next as Prisma.InputJsonObject, addedFiles: atts.length, note },
          },
          tx,
        );
      })
      .catch((e: unknown) => this.mapUnique(e, 'file_already_used'));
    void this.notifyRequester(p.tenantId, r, c.requestedById, true, note);
    return this.get(p, id);
  }

  async rejectChange(p: TenantPrincipal, id: string, changeId: string, note: string) {
    const { r, c } = await this.pendingChange(p, id, changeId);
    await this.prisma.$transaction(async (tx) => {
      const decided = await tx.vehicleMaintenanceChange.updateMany({
        where: { id: changeId, tenantId: p.tenantId, status: 'PENDING' },
        data: { status: 'REJECTED', reviewedById: p.userId, reviewedAt: new Date(), reviewNote: note },
      });
      if (decided.count !== 1) throw conflict('change_not_pending');
      await this.audit.log(
        { tenantId: p.tenantId, actorId: p.userId, action: 'maintenance.change_rejected', entityType: MAINTENANCE_ENTITY, entityId: id, data: { vehicleId: r.vehicleId, vehicle: r.vehicle.identifier, changeId, reason: c.reason, requestedBy: name(c.requestedBy), note } },
        tx,
      );
    });
    void this.notifyRequester(p.tenantId, r, c.requestedById, false, note);
    return this.get(p, id);
  }

  /** Cantidad de solicitudes de cambio esperando al gerente (aviso del panel). */
  async pendingCount(p: TenantPrincipal): Promise<number> {
    if (p.role !== 'ADMIN') return 0;
    return this.prisma.vehicleMaintenanceChange.count({ where: { tenantId: p.tenantId, status: 'PENDING' } });
  }

  // --- Historial del vehículo ----------------------------------------------------------------

  /**
   * Todo lo que le ha pasado al vehículo mientras está en la flota, del más reciente al más
   * antiguo: mantenciones, checklists con fallas, incidentes (ruta, manuales, telemetría),
   * documentos renovados y conductores asignados.
   */
  async history(p: TenantPrincipal, vehicleId: string, range: { from?: string; to?: string }) {
    if (!canSeeVehicle(p, vehicleId)) throw notFound();
    const vehicle = await this.prisma.vehicle.findFirst({
      where: { id: vehicleId, tenantId: p.tenantId },
      select: { id: true, identifier: true, unitLabel: true, brand: true, model: true, year: true, status: true, currentOdometerKm: true, createdAt: true, archivedAt: true },
    });
    if (!vehicle) throw notFound();
    const tenantId = p.tenantId;
    const from = range.from ? asDate(range.from) : undefined;
    const to = range.to ? new Date(asDate(range.to).getTime() + 86_400_000) : undefined;
    const at = from || to ? { gte: from, lt: to } : undefined;
    const TAKE = 500;

    const [today, maintenances, submissions, alerts, renewals, assignments] = await Promise.all([
      this.today(tenantId),
      this.prisma.vehicleMaintenance.findMany({ where: { tenantId, vehicleId, ...(at ? { sentOn: at } : {}) }, include, orderBy: { sentOn: 'desc' }, take: TAKE }),
      this.prisma.checklistSubmission.findMany({
        where: { tenantId, vehicleId, status: { not: 'APPROVED' }, ...(at ? { completedAt: at } : {}) },
        select: { id: true, status: true, completedAt: true, nonCompliantCount: true, criticalFailCount: true, odometerKm: true, driver: { select: { firstName: true, lastName: true } } },
        orderBy: { completedAt: 'desc' },
        take: TAKE,
      }),
      this.prisma.maintenanceAlert.findMany({
        where: { tenantId, vehicleId, source: { in: ['ROUTE_INCIDENT', 'MANUAL', 'TELEMETRY'] }, ...(at ? { createdAt: at } : {}) },
        select: { id: true, title: true, severity: true, status: true, source: true, createdAt: true, resolvedAt: true, resolutionNotes: true },
        orderBy: { createdAt: 'desc' },
        take: TAKE,
      }),
      this.prisma.vehicleDocumentRenewal.findMany({
        where: { tenantId, vehicleId, status: 'APPROVED', ...(at ? { reviewedAt: at } : {}) },
        select: { id: true, type: true, approvedExpiresAt: true, expiresAt: true, reviewedAt: true, issuedAt: true },
        orderBy: { reviewedAt: 'desc' },
        take: TAKE,
      }),
      this.prisma.vehicleAssignment.findMany({
        where: { tenantId, vehicleId, ...(at ? { assignedAt: at } : {}) },
        select: { id: true, assignedAt: true, unassignedAt: true, shiftLabel: true, driver: { select: { firstName: true, lastName: true } } },
        orderBy: { assignedAt: 'desc' },
        take: TAKE,
      }),
    ]);

    const events = [
      ...maintenances.map((m) => ({ type: 'MAINTENANCE' as const, id: m.id, at: day(m.returnedOn ?? m.sentOn)!, maintenance: this.serialize(m, p, today) })),
      ...submissions.map((s) => ({
        type: 'CHECKLIST_FAILED' as const,
        id: s.id,
        at: s.completedAt.toISOString(),
        checklist: { status: s.status, nonCompliantCount: s.nonCompliantCount, criticalFailCount: s.criticalFailCount, odometerKm: s.odometerKm, driverName: name(s.driver) },
      })),
      ...alerts.map((a) => ({
        type: 'INCIDENT' as const,
        id: a.id,
        at: a.createdAt.toISOString(),
        incident: { title: a.title, severity: a.severity, status: a.status, source: a.source, resolvedAt: a.resolvedAt?.toISOString() ?? null, resolutionNotes: a.resolutionNotes },
      })),
      ...renewals.map((r) => ({
        type: 'DOCUMENT_RENEWED' as const,
        id: r.id,
        at: (r.reviewedAt ?? r.issuedAt).toISOString(),
        document: { type: r.type, issuedAt: day(r.issuedAt), expiresAt: day(r.approvedExpiresAt ?? r.expiresAt) },
      })),
      ...assignments.map((a) => ({
        type: 'ASSIGNMENT' as const,
        id: a.id,
        at: a.assignedAt.toISOString(),
        assignment: { driverName: name(a.driver), shiftLabel: a.shiftLabel, assignedAt: a.assignedAt.toISOString(), unassignedAt: a.unassignedAt?.toISOString() ?? null },
      })),
    ].sort((a, b) => b.at.localeCompare(a.at));

    const done = maintenances.filter((m) => m.status === 'COMPLETED');
    return {
      vehicle: { ...vehicle, createdAt: vehicle.createdAt.toISOString(), archivedAt: vehicle.archivedAt?.toISOString() ?? null },
      summary: {
        maintenances: done.length,
        workshopDays: done.reduce((s, m) => s + workshopDays(day(m.sentOn)!, day(m.returnedOn), today), 0),
        totalCost: done.reduce((s, m) => s + (m.cost == null ? 0 : Number(m.cost)), 0),
        currency: done[0]?.currency ?? 'CLP',
        lastMaintenanceOn: day(done[0]?.returnedOn ?? null),
        failedChecklists: submissions.length,
        incidents: alerts.length,
      },
      events,
    };
  }

  // --- Avisos por correo ---------------------------------------------------------------------

  private async notifyAdmins(tenantId: string, r: Row, reason: string, changeId: string) {
    try {
      const admins = await this.prisma.user.findMany({ where: { tenantId, role: 'ADMIN', isActive: true }, select: { email: true } });
      const text = `Vehículo ${r.vehicle.identifier}: piden modificar la mantención del ${day(r.sentOn)}. Motivo: ${reason}`;
      await Promise.all(
        admins.slice(0, 20).map((a) =>
          this.mail.send({ to: a.email, template: 'maintenance_change_requested', subject: `Cambio en una mantención de ${r.vehicle.identifier}`, text, link: `${env().APP_PUBLIC_URL}/company/maintenance?change=${changeId}` }),
        ),
      );
    } catch (e) {
      this.logger.warn(`Aviso de cambio de mantención no enviado: ${(e as Error).message}`);
    }
  }

  private async notifyRequester(tenantId: string, r: Row, userId: string | null, approved: boolean, note: string | null) {
    if (!userId) return;
    try {
      const u = await this.prisma.user.findFirst({ where: { id: userId, tenantId, isActive: true }, select: { email: true } });
      if (!u) return;
      const text = `Vehículo ${r.vehicle.identifier}, mantención del ${day(r.sentOn)}: el gerente ${approved ? 'aprobó' : 'rechazó'} el cambio.${note ? ` Nota: ${note}` : ''}`;
      await this.mail.send({ to: u.email, template: 'maintenance_change_decided', subject: `Cambio ${approved ? 'aprobado' : 'rechazado'}: mantención de ${r.vehicle.identifier}`, text, link: `${env().APP_PUBLIC_URL}/company/fleet/${r.vehicleId}/history` });
    } catch (e) {
      this.logger.warn(`Aviso de decisión no enviado: ${(e as Error).message}`);
    }
  }
}
