import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Prisma, VehicleGroupKind } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { conflict, notFound, unprocessable } from '../common/api-error';
import { Roles, TenantUser } from '../common/decorators';
import { vehicleFilter, type TenantPrincipal } from '../common/principal';
import { optionalText, parse, uuid } from '../common/zod';
import { normalizeRut } from '../expenses/invoice-extract';
import { PrismaService } from '../prisma/prisma.service';

const groupSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.nativeEnum(VehicleGroupKind).default('CLIENT'),
  /** RUT del cliente final (opcional, para cruzar con facturación). */
  clientTaxId: optionalText(20),
  notes: optionalText(1000),
});
const patchSchema = groupSchema.partial().strict();
const vehiclesSchema = z.object({ vehicleIds: z.array(uuid).max(5000) }).strict();

type GroupInput = z.infer<typeof groupSchema>;

/**
 * Grupos de vehículos: el cliente final al que la flota presta servicio (B2B) o una zona.
 * Solo el Admin los crea y asigna vehículos; el supervisor ve los grupos de su alcance.
 */
@Injectable()
export class VehicleGroupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(p: TenantPrincipal, includeArchived = false) {
    const groups = await this.prisma.vehicleGroup.findMany({
      where: { tenantId: p.tenantId, ...(includeArchived ? {} : { archivedAt: null }), ...(p.groupScope ? { id: { in: [...p.groupScope] } } : {}) },
      orderBy: [{ kind: 'asc' }, { name: 'asc' }],
    });
    // Vehículos activos por grupo, contando solo los que la persona puede ver.
    const counts = await this.prisma.vehicle.groupBy({
      by: ['groupId'],
      where: { tenantId: p.tenantId, archivedAt: null, id: vehicleFilter(p) },
      _count: { _all: true },
    });
    const countOf = new Map(counts.map((c) => [c.groupId ?? '', c._count._all]));
    return {
      groups: groups.map((g) => ({ ...serializeGroup(g), vehicleCount: countOf.get(g.id) ?? 0 })),
      ungroupedVehicleCount: countOf.get('') ?? 0,
    };
  }

  private async clientTaxId(tenantId: string, raw: string | null | undefined) {
    if (!raw) return raw;
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { countryCode: true } });
    if (t.countryCode !== 'CL') return raw;
    const rut = normalizeRut(raw);
    if (!rut) throw unprocessable('invalid_rut', [{ path: ['clientTaxId'], message: 'RUT inválido' }], 'RUT inválido');
    return rut;
  }

  private mapUnique(e: unknown): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('group_name_taken', 'Ya existe un grupo con ese nombre');
    throw e;
  }

  async create(actor: TenantPrincipal, input: GroupInput) {
    const clientTaxId = await this.clientTaxId(actor.tenantId, input.clientTaxId);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const g = await tx.vehicleGroup.create({ data: { ...input, clientTaxId, tenantId: actor.tenantId } });
        await this.audit.log({ tenantId: actor.tenantId, actorId: actor.userId, action: 'vehicle_group.created', entityType: 'vehicle_group', entityId: g.id, data: { name: g.name, kind: g.kind } }, tx);
        return serializeGroup(g);
      });
    } catch (e) {
      this.mapUnique(e);
    }
  }

  private async findActive(tenantId: string, id: string) {
    const g = await this.prisma.vehicleGroup.findFirst({ where: { id, tenantId, archivedAt: null } });
    if (!g) throw notFound();
    return g;
  }

  async update(actor: TenantPrincipal, id: string, patch: Partial<GroupInput>) {
    await this.findActive(actor.tenantId, id);
    const clientTaxId = await this.clientTaxId(actor.tenantId, patch.clientTaxId);
    try {
      const g = await this.prisma.vehicleGroup.update({ where: { id }, data: { ...patch, ...(clientTaxId !== undefined ? { clientTaxId } : {}) } });
      return serializeGroup(g);
    } catch (e) {
      this.mapUnique(e);
    }
  }

  /**
   * Pone estos vehículos en el grupo. Los que llegan de otro grupo o sin número reciben el
   * siguiente número de móvil libre (el Admin puede cambiarlo después en el vehículo).
   */
  async addVehicles(actor: TenantPrincipal, id: string, vehicleIds: string[]) {
    await this.findActive(actor.tenantId, id);
    const ids = [...new Set(vehicleIds)];
    await this.prisma.$transaction(async (tx) => {
      // Bloquea el grupo: dos asignaciones simultáneas no reparten el mismo número.
      await tx.$queryRaw`SELECT id FROM vehicle_groups WHERE id = ${id}::uuid FOR UPDATE`;
      const vehicles = await tx.vehicle.findMany({ where: { tenantId: actor.tenantId, id: { in: ids }, archivedAt: null }, select: { id: true, groupId: true }, orderBy: { identifier: 'asc' } });
      if (vehicles.length !== ids.length) throw unprocessable('invalid_vehicles');
      const max = await tx.vehicle.aggregate({ where: { tenantId: actor.tenantId, groupId: id, archivedAt: null }, _max: { unitNumber: true } });
      let next = (max._max.unitNumber ?? 0) + 1;
      const moved: string[] = [];
      for (const v of vehicles) {
        if (v.groupId === id) continue;
        await tx.vehicle.update({ where: { id: v.id }, data: { groupId: id, unitNumber: next++ } });
        moved.push(v.id);
      }
      if (moved.length) {
        await this.audit.log({ tenantId: actor.tenantId, actorId: actor.userId, action: 'vehicle_group.vehicles_added', entityType: 'vehicle_group', entityId: id, data: { vehicleIds: moved } }, tx);
      }
    });
    return this.list(actor);
  }

  /** Baja lógica: los vehículos quedan sin grupo y sale del alcance de los supervisores. El gasto ya imputado se conserva. */
  async archive(actor: TenantPrincipal, id: string) {
    const g = await this.findActive(actor.tenantId, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.vehicle.updateMany({ where: { tenantId: actor.tenantId, groupId: id }, data: { groupId: null, unitNumber: null } });
      await tx.$executeRaw`UPDATE users SET group_scope = group_scope - ${id}::text WHERE tenant_id = ${actor.tenantId}::uuid AND group_scope ? ${id}::text`;
      await tx.vehicleGroup.update({ where: { id }, data: { archivedAt: new Date() } });
      await this.audit.log({ tenantId: actor.tenantId, actorId: actor.userId, action: 'vehicle_group.archived', entityType: 'vehicle_group', entityId: id, data: { name: g.name } }, tx);
    });
  }
}

export function serializeGroup(g: { id: string; name: string; kind: VehicleGroupKind; clientTaxId: string | null; notes: string | null; archivedAt: Date | null; createdAt: Date }) {
  return { id: g.id, name: g.name, kind: g.kind, clientTaxId: g.clientTaxId, notes: g.notes, archivedAt: g.archivedAt?.toISOString() ?? null, createdAt: g.createdAt.toISOString() };
}

@Roles('ADMIN', 'SUBADMIN')
@Controller('vehicle-groups')
export class VehicleGroupsController {
  constructor(private readonly groups: VehicleGroupsService) {}

  /** Grupos (los del alcance, si es supervisor) con la cantidad de vehículos de cada uno. */
  @Get()
  list(@TenantUser() user: TenantPrincipal, @Query('includeArchived') includeArchived?: string) {
    return this.groups.list(user, includeArchived === 'true');
  }

  @Roles('ADMIN')
  @Post()
  create(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.groups.create(user, parse(groupSchema, body));
  }

  @Roles('ADMIN')
  @Patch(':id')
  update(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.groups.update(user, id, parse(patchSchema, body));
  }

  /** Agrega vehículos al grupo y les da número de móvil. Para sacar uno, PATCH /vehicles/:id { groupId: null }. */
  @Roles('ADMIN')
  @Post(':id/vehicles')
  addVehicles(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.groups.addVehicles(user, id, parse(vehiclesSchema, body).vehicleIds);
  }

  @Roles('ADMIN')
  @Delete(':id')
  @HttpCode(204)
  async archive(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    await this.groups.archive(user, id);
  }
}
