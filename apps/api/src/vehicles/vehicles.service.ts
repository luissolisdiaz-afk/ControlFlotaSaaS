import { Injectable } from '@nestjs/common';
import { Prisma, type InspectionRegime, type VehicleDocumentType, type VehicleScheduleMode, type VehicleStatus, type VehicleType } from '@prisma/client';
import { ApiError, conflict, forbidden, notFound, unprocessable } from '../common/api-error';
import { canSeeVehicle, vehicleFilter, type TenantPrincipal } from '../common/principal';
import { serializeVehicle } from '../common/serialize';
import { PrismaService } from '../prisma/prisma.service';
import { resolveScheduleMode } from '../checklists/operating-dates';
import { replaceCalendarDates, tenantToday } from './vehicle-schedule.controller';

export interface VehicleDocumentInput {
  type: VehicleDocumentType;
  name: string | null;
  number: string | null;
  issuedAt: string | null;
  expiresAt: string;
}

export interface VehicleInput {
  identifier: string;
  vin: string | null;
  brand: string;
  model: string;
  year: number;
  type: VehicleType;
  color: string | null;
  currentOdometerKm: number;
  fuelCapacityLiters: number | null;
  externalGpsProvider: string | null;
  externalGpsId: string | null;
  gpsIntegrationId: string | null;
  defaultTemplateId: string | null;
  groupId: string | null;
  unitLabel: string | null;
  inspectionRegime: InspectionRegime | null;
  emissionsRegime: InspectionRegime | null;
  operatingDays?: number[];
  scheduleMode?: VehicleScheduleMode;
  /** Modo CALENDAR: fechas desde hoy (reemplazan las futuras del calendario). */
  calendarDates?: string[];
  notes: string | null;
  documents?: VehicleDocumentInput[];
}

const day = (d: string | null) => (d ? new Date(`${d}T00:00:00Z`) : null);
const MANUAL_STATUSES: VehicleStatus[] = ['OPERATIONAL', 'IN_MAINTENANCE', 'OUT_OF_SERVICE'];

@Injectable()
export class VehiclesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(p: TenantPrincipal, includeArchived = false, groupId?: string) {
    const vehicles = await this.prisma.vehicle.findMany({
      where: {
        tenantId: p.tenantId,
        id: vehicleFilter(p),
        ...(includeArchived ? {} : { archivedAt: null }),
        ...(groupId ? { groupId: groupId === 'none' ? null : groupId } : {}),
      },
      include: { documents: { orderBy: { expiresAt: 'asc' } } },
      // Dentro de un grupo se ordenan como "Móvil 1, 2, 3…"; los sin número van al final por patente.
      orderBy: groupId && groupId !== 'none' ? [{ unitLabel: { sort: 'asc', nulls: 'last' } }, { identifier: 'asc' }] : { identifier: 'asc' },
    });
    return vehicles.map(serializeVehicle);
  }

  async get(p: Pick<TenantPrincipal, 'tenantId' | 'vehicleScope'>, id: string) {
    if (!canSeeVehicle(p, id)) throw notFound();
    const v = await this.prisma.vehicle.findFirst({ where: { id, tenantId: p.tenantId }, include: { documents: { orderBy: { expiresAt: 'asc' } } } });
    if (!v) throw notFound();
    return serializeVehicle(v);
  }

  /** Valida referencias a otras entidades: deben ser de la misma empresa. */
  private async checkRefs(tenantId: string, input: Partial<Omit<VehicleInput, 'documents'>>): Promise<Partial<Omit<VehicleInput, 'documents'>>> {
    const out = { ...input };
    if (input.defaultTemplateId) {
      const tpl = await this.prisma.checklistTemplate.findFirst({ where: { id: input.defaultTemplateId, tenantId }, select: { id: true } });
      if (!tpl) throw unprocessable('invalid_template', undefined, 'La plantilla no pertenece a la empresa');
    }
    if (input.groupId) {
      const g = await this.prisma.vehicleGroup.findFirst({ where: { id: input.groupId, tenantId, archivedAt: null }, select: { id: true } });
      if (!g) throw unprocessable('invalid_group', undefined, 'El grupo no existe');
    }
    if (input.gpsIntegrationId) {
      const integ = await this.prisma.gpsIntegration.findFirst({ where: { id: input.gpsIntegrationId, tenantId }, select: { provider: true } });
      if (!integ) throw unprocessable('invalid_gps_integration');
      out.externalGpsProvider = integ.provider.toLowerCase();
    }
    if (input.externalGpsId !== undefined && !input.externalGpsId) {
      out.externalGpsId = null;
      out.externalGpsProvider = null;
      out.gpsIntegrationId = null;
    } else if (input.externalGpsId && !out.externalGpsProvider) {
      throw unprocessable('gps_provider_required', undefined, 'Indica el proveedor GPS o la integración');
    }
    return out;
  }

  private mapUniqueError(e: unknown): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const target = String((e.meta as { target?: unknown })?.target ?? '');
      if (target.includes('external_gps') || target.includes('externalGps')) throw conflict('gps_id_taken');
      if (target.includes('unit_label') || target.includes('unitLabel')) throw conflict('unit_label_taken', 'Ese nombre de móvil ya existe en el grupo');
      throw conflict('identifier_taken');
    }
    throw e;
  }

  async create(actor: TenantPrincipal, { documents = [], calendarDates, ...input }: VehicleInput) {
    const data = await this.checkRefs(actor.tenantId, input);
    data.scheduleMode = resolveScheduleMode(input) ?? 'COMPANY';
    const today = calendarDates ? await tenantToday(this.prisma, actor.tenantId) : null;
    const identifier = input.identifier.trim().toUpperCase();
    try {
      const id = await this.prisma.$transaction(async (tx) => {
        const [tenant] = await tx.$queryRaw<{ max_vehicles: number }[]>`SELECT max_vehicles FROM tenants WHERE id = ${actor.tenantId}::uuid FOR UPDATE`;
        const count = await tx.vehicle.count({ where: { tenantId: actor.tenantId, archivedAt: null } });
        if (!tenant || count >= tenant.max_vehicles) throw conflict('vehicle_limit_reached');
        const v = await tx.vehicle.create({
          data: {
            ...(data as Omit<VehicleInput, 'documents'>),
            identifier,
            tenantId: actor.tenantId,
            odometerUpdatedAt: new Date(),
            documents: {
              create: documents.map((d) => ({ ...d, tenantId: actor.tenantId, issuedAt: day(d.issuedAt), expiresAt: day(d.expiresAt)! })),
            },
          },
        });
        if (calendarDates && today) await replaceCalendarDates(tx, actor.tenantId, v.id, calendarDates, today, actor.userId);
        return v.id;
      });
      return this.get(actor, id);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      this.mapUniqueError(e);
    }
  }

  async update(actor: TenantPrincipal, id: string, { documents, status, calendarDates, ...patch }: Partial<VehicleInput> & { status?: VehicleStatus }) {
    const vehicle = canSeeVehicle(actor, id) ? await this.prisma.vehicle.findFirst({ where: { id, tenantId: actor.tenantId, archivedAt: null } }) : null;
    if (!vehicle) throw notFound();
    // Cambiar de grupo cambia qué supervisores ven el vehículo: solo lo hace el Admin.
    if (actor.role !== 'ADMIN' && patch.groupId !== undefined && patch.groupId !== vehicle.groupId) throw forbidden();
    const data = await this.checkRefs(actor.tenantId, patch);
    // Sin grupo no hay nombre de móvil.
    if (data.groupId === null) data.unitLabel = null;
    if (data.identifier) data.identifier = data.identifier.trim().toUpperCase();
    const mode = resolveScheduleMode(patch, vehicle);
    if (mode) data.scheduleMode = mode;
    else delete data.scheduleMode;
    const today = calendarDates ? await tenantToday(this.prisma, actor.tenantId) : null;

    if (status && status !== vehicle.status) {
      if (!MANUAL_STATUSES.includes(status)) throw unprocessable('invalid_status', undefined, 'Ese estado lo calcula el sistema');
      const [blocking, inRoute] = await Promise.all([
        this.prisma.maintenanceAlert.count({ where: { tenantId: actor.tenantId, vehicleId: id, blocksVehicle: true, status: { notIn: ['RESOLVED', 'DISMISSED'] } } }),
        this.prisma.trip.count({ where: { tenantId: actor.tenantId, vehicleId: id, status: 'IN_PROGRESS' } }),
      ]);
      if (inRoute) throw conflict('trip_in_progress');
      if (status === 'OPERATIONAL' && blocking) throw conflict('vehicle_has_blocking_alerts', 'Resuelve las fallas críticas antes de habilitar el vehículo');
      // Con una pasada por taller abierta, se vuelve registrando qué se le hizo (POST /maintenances/:id/complete).
      if (status !== 'IN_MAINTENANCE' && (await this.prisma.vehicleMaintenance.count({ where: { tenantId: actor.tenantId, vehicleId: id, status: 'IN_WORKSHOP' } }))) {
        throw conflict('maintenance_open', 'Registra la vuelta del taller para habilitar el vehículo');
      }
    }
    if (data.currentOdometerKm !== undefined && data.currentOdometerKm < vehicle.currentOdometerKm) {
      throw unprocessable('odometer_below_last');
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.vehicle.update({
          where: { id },
          data: {
            ...data,
            ...(status ? { status } : {}),
            ...(data.currentOdometerKm !== undefined && data.currentOdometerKm !== vehicle.currentOdometerKm ? { odometerUpdatedAt: new Date() } : {}),
          },
        });
        if (calendarDates && today) await replaceCalendarDates(tx, actor.tenantId, id, calendarDates, today, actor.userId);
        if (documents) {
          // La lista enviada reemplaza a la anterior (el formulario edita todos los documentos juntos).
          // Se conserva el archivo del certificado (renovación aprobada) si el documento no cambió.
          const previous = await tx.vehicleDocument.findMany({ where: { vehicleId: id, tenantId: actor.tenantId }, select: { type: true, expiresAt: true, fileKey: true } });
          const fileOf = (d: VehicleDocumentInput) => previous.find((p) => p.type === d.type && p.expiresAt.toISOString().slice(0, 10) === d.expiresAt)?.fileKey ?? null;
          await tx.vehicleDocument.deleteMany({ where: { vehicleId: id, tenantId: actor.tenantId } });
          await tx.vehicleDocument.createMany({
            data: documents.map((d) => ({ ...d, vehicleId: id, tenantId: actor.tenantId, issuedAt: day(d.issuedAt), expiresAt: day(d.expiresAt)!, fileKey: fileOf(d) })),
          });
        }
      });
    } catch (e) {
      this.mapUniqueError(e);
    }
    return this.get(actor, id);
  }

  /** Baja lógica: conserva el historial y libera las asignaciones vigentes. */
  async archive(actor: TenantPrincipal, id: string): Promise<void> {
    const vehicle = await this.prisma.vehicle.findFirst({ where: { id, tenantId: actor.tenantId } });
    if (!vehicle) throw notFound();
    if (vehicle.archivedAt) return;
    if (await this.prisma.trip.count({ where: { tenantId: actor.tenantId, vehicleId: id, status: 'IN_PROGRESS' } })) throw conflict('trip_in_progress');
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.vehicle.update({ where: { id }, data: { archivedAt: now } }),
      this.prisma.vehicleAssignment.updateMany({ where: { tenantId: actor.tenantId, vehicleId: id, unassignedAt: null }, data: { unassignedAt: now } }),
    ]);
  }
}
