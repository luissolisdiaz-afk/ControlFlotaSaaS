import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { RequirePermission, Roles, TenantUser } from '../common/decorators';
import { startOfLocalDay } from '../common/geo';
import { driverFilter, vehicleFilter, type TenantPrincipal } from '../common/principal';
import { DEFAULT_NOTIFICATIONS, serializeTrip, serializeVehicle } from '../common/serialize';
import { RenewalsModule } from '../documents/renewals.controller';
import { RenewalsService } from '../documents/renewals.service';
import { PrismaService } from '../prisma/prisma.service';
import { TemplatesModule } from '../templates/templates.controller';
import { TemplatesService } from '../templates/templates.service';

const DAY = 86_400_000;

@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly templates: TemplatesService,
    private readonly renewals: RenewalsService,
  ) {}

  /** KPIs del panel de la empresa ("hoy" según la zona horaria de la empresa). */
  async company(user: TenantPrincipal) {
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: user.tenantId }, select: { timezone: true, settings: true } });
    const notifications = { ...DEFAULT_NOTIFICATIONS, ...((tenant.settings as { notifications?: object } | null)?.notifications ?? {}) };
    const now = new Date();
    const todayStart = startOfLocalDay(now, tenant.timezone);
    const horizon = new Date(now.getTime() + notifications.documentExpiryDays * DAY);
    const scope = vehicleFilter(user);
    const vehicleWhere = { tenantId: user.tenantId, archivedAt: null, id: scope };

    const [vehicles, preTripsToday, assignments, criticalAlertsOpen, documents, licenses, tripsToday, pendingRenewals] = await Promise.all([
      this.prisma.vehicle.findMany({ where: vehicleWhere, select: { id: true, identifier: true, status: true } }),
      this.prisma.checklistSubmission.findMany({
        where: { tenantId: user.tenantId, vehicleId: scope, kind: 'PRE_TRIP', startedAt: { gte: todayStart } },
        select: { vehicleId: true },
      }),
      this.prisma.vehicleAssignment.findMany({
        where: { tenantId: user.tenantId, unassignedAt: null, vehicle: vehicleWhere, driver: { isActive: true } },
        select: { vehicleId: true, driverId: true, shiftLabel: true, driver: { select: { firstName: true, lastName: true } } },
      }),
      this.prisma.maintenanceAlert.count({
        where: { tenantId: user.tenantId, vehicleId: scope, status: { notIn: ['RESOLVED', 'DISMISSED'] }, OR: [{ severity: 'CRITICAL' }, { blocksVehicle: true }] },
      }),
      this.prisma.vehicleDocument.findMany({
        where: { tenantId: user.tenantId, expiresAt: { lte: horizon }, vehicle: vehicleWhere },
        select: { vehicleId: true, type: true, expiresAt: true, vehicle: { select: { identifier: true } } },
        orderBy: { expiresAt: 'asc' },
        take: 100,
      }),
      this.prisma.user.findMany({
        where: { tenantId: user.tenantId, id: driverFilter(user), role: 'WORKER', isActive: true, driverLicenseExpiresAt: { lte: horizon } },
        select: { id: true, firstName: true, lastName: true, driverLicenseExpiresAt: true },
        orderBy: { driverLicenseExpiresAt: 'asc' },
        take: 100,
      }),
      this.prisma.trip.findMany({
        where: { tenantId: user.tenantId, vehicleId: scope, startedAt: { gte: todayStart } },
        include: { vehicle: { select: { identifier: true } }, driver: { select: { firstName: true, lastName: true } } },
        orderBy: { startedAt: 'desc' },
        take: 500,
      }),
      this.renewals.pendingCount(user),
    ]);

    const statusOf = new Map(vehicles.map((v) => [v.id, v]));
    const checked = new Set(preTripsToday.map((s) => s.vehicleId));
    // Pendientes: vehículo operativo, con conductor asignado y sin checklist pre-operacional hoy.
    const pendingToday = assignments
      .filter((a) => !checked.has(a.vehicleId) && statusOf.get(a.vehicleId)?.status === 'OPERATIONAL')
      .map((a) => ({
        vehicleId: a.vehicleId,
        identifier: statusOf.get(a.vehicleId)!.identifier,
        driverId: a.driverId,
        driverName: `${a.driver.firstName} ${a.driver.lastName}`,
        shiftLabel: a.shiftLabel,
      }));

    return {
      fleetTotal: vehicles.length,
      fleetOperational: vehicles.filter((v) => v.status === 'OPERATIONAL').length,
      fleetInRoute: vehicles.filter((v) => v.status === 'IN_ROUTE').length,
      fleetBlocked: vehicles.filter((v) => ['MAINTENANCE_REQUIRED', 'IN_MAINTENANCE', 'OUT_OF_SERVICE'].includes(v.status)).length,
      checklistsToday: preTripsToday.length,
      pendingChecklistsToday: new Set(pendingToday.map((p) => p.vehicleId)).size,
      pendingToday,
      criticalAlertsOpen,
      /** Renovaciones de documentos que subieron los conductores y esperan revisión. */
      pendingRenewals,
      expiringDocuments: documents.map((d) => ({ vehicleId: d.vehicleId, identifier: d.vehicle.identifier, type: d.type, expiresAt: d.expiresAt.toISOString().slice(0, 10) })),
      expiringLicenses: licenses.map((u) => ({ driverId: u.id, name: `${u.firstName} ${u.lastName}`, expiresAt: u.driverLicenseExpiresAt!.toISOString().slice(0, 10) })),
      tripStartsToday: tripsToday.map((t) => ({ ...serializeTrip(t), vehicleIdentifier: t.vehicle.identifier, driverName: `${t.driver.firstName} ${t.driver.lastName}` })),
    };
  }

  /** Pantalla de inicio del conductor: sus vehículos con la plantilla publicada y su ruta activa. */
  async worker(user: TenantPrincipal) {
    const [assignments, trip] = await Promise.all([
      this.prisma.vehicleAssignment.findMany({
        where: { tenantId: user.tenantId, driverId: user.userId, unassignedAt: null, vehicle: { archivedAt: null } },
        include: { vehicle: { include: { documents: true } } },
        orderBy: { assignedAt: 'asc' },
      }),
      this.prisma.trip.findFirst({ where: { tenantId: user.tenantId, driverId: user.userId, status: 'IN_PROGRESS' }, include: { vehicle: { select: { identifier: true } } } }),
    ]);
    const templateIds = [...new Set(assignments.map((a) => a.vehicle.defaultTemplateId).filter((id): id is string => !!id))];
    const templates = new Map(await Promise.all(templateIds.map(async (id) => [id, await this.templates.latestPublished(id)] as const)));
    const renewals = await this.renewals.recentForVehicles(user.tenantId, assignments.map((a) => a.vehicleId));
    return {
      vehicles: assignments.map((a) => ({
        ...serializeVehicle(a.vehicle),
        shiftLabel: a.shiftLabel,
        template: a.vehicle.defaultTemplateId ? (templates.get(a.vehicle.defaultTemplateId) ?? null) : null,
        lastOdometerKm: a.vehicle.currentOdometerKm,
        /** Última renovación de cada documento (en revisión, o aprobada / rechazada hace poco). */
        renewals: renewals.filter((r) => r.vehicleId === a.vehicleId),
      })),
      activeTrip: trip ? { ...serializeTrip(trip), vehicleIdentifier: trip.vehicle.identifier } : null,
    };
  }
}

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Roles('ADMIN', 'SUBADMIN')
  @RequirePermission('dashboard.view')
  @Get('company')
  company(@TenantUser() user: TenantPrincipal) {
    return this.dashboard.company(user);
  }

  @Roles('WORKER')
  @Get('worker')
  worker(@TenantUser() user: TenantPrincipal) {
    return this.dashboard.worker(user);
  }
}

@Module({ imports: [TemplatesModule, RenewalsModule], controllers: [DashboardController], providers: [DashboardService] })
export class DashboardModule {}
