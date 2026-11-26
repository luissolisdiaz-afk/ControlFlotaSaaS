import { Body, Controller, Delete, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { conflict, notFound } from '../common/api-error';
import { RequirePermission, Roles, TenantUser } from '../common/decorators';
import { canSeeDriver, canSeeVehicle, vehicleFilter, type TenantPrincipal } from '../common/principal';
import { serializeAssignment } from '../common/serialize';
import { optionalText, parse } from '../common/zod';
import { PrismaService } from '../prisma/prisma.service';

const assignSchema = z.object({
  vehicleId: z.string().uuid(),
  driverId: z.string().uuid(),
  shiftLabel: optionalText(60),
  notes: optionalText(1000),
});

@Injectable()
export class AssignmentsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(p: TenantPrincipal, active: boolean) {
    const rows = await this.prisma.vehicleAssignment.findMany({
      where: { tenantId: p.tenantId, vehicleId: vehicleFilter(p), ...(active ? { unassignedAt: null } : {}) },
      orderBy: { assignedAt: 'desc' },
      take: active ? undefined : 500,
    });
    return rows.map(serializeAssignment);
  }

  async assign(actor: TenantPrincipal, input: z.infer<typeof assignSchema>) {
    // El supervisor solo asigna vehículos y conductores de su alcance.
    if (!canSeeVehicle(actor, input.vehicleId) || !canSeeDriver(actor, input.driverId)) throw notFound();
    const [vehicle, driver] = await Promise.all([
      this.prisma.vehicle.findFirst({ where: { id: input.vehicleId, tenantId: actor.tenantId, archivedAt: null }, select: { id: true } }),
      this.prisma.user.findFirst({ where: { id: input.driverId, tenantId: actor.tenantId, role: 'WORKER', isActive: true }, select: { id: true } }),
    ]);
    if (!vehicle || !driver) throw notFound();
    try {
      const a = await this.prisma.vehicleAssignment.create({
        data: { ...input, tenantId: actor.tenantId, assignedById: actor.userId },
      });
      return serializeAssignment(a);
    } catch (e) {
      // Índice único parcial (vehicle_id, driver_id) WHERE unassigned_at IS NULL.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('already_assigned');
      throw e;
    }
  }

  async unassign(actor: TenantPrincipal, id: string): Promise<void> {
    const a = await this.prisma.vehicleAssignment.findFirst({ where: { id, tenantId: actor.tenantId, vehicleId: vehicleFilter(actor) } });
    if (!a) throw notFound();
    if (!a.unassignedAt) await this.prisma.vehicleAssignment.update({ where: { id }, data: { unassignedAt: new Date() } });
  }
}

@Roles('ADMIN', 'SUBADMIN')
@Controller('assignments')
export class AssignmentsController {
  constructor(private readonly assignments: AssignmentsService) {}

  /** `?active=false` incluye el historial (últimas 500). */
  @Get()
  list(@TenantUser() user: TenantPrincipal, @Query('active') active?: string) {
    return this.assignments.list(user, active !== 'false');
  }

  @RequirePermission('assignments.write')
  @Post()
  assign(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.assignments.assign(user, parse(assignSchema, body));
  }

  @RequirePermission('assignments.write')
  @Delete(':id')
  @HttpCode(204)
  async unassign(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    await this.assignments.unassign(user, id);
  }
}

@Module({ controllers: [AssignmentsController], providers: [AssignmentsService] })
export class AssignmentsModule {}
