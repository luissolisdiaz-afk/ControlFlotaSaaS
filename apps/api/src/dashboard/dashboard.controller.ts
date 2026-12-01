import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  boxDiagonalM,
  checklistDay,
  checklistRulesOf,
  localDateIn,
  movedToday,
  pendingChecklists,
  type VehicleActivity,
} from '../checklists/daily-requirement';
import { RequirePermission, Roles, TenantUser } from '../common/decorators';
import { startOfLocalDay } from '../common/geo';
import { driverFilter, vehicleFilter, type TenantPrincipal } from '../common/principal';
import { DEFAULT_NOTIFICATIONS, gpsRulesOf, serializeTrip, serializeVehicle } from '../common/serialize';
import { RenewalsModule } from '../documents/renewals.controller';
import { RenewalsService } from '../documents/renewals.service';
import { LeavesModule } from '../leaves/leaves.controller';
import { LeavesService } from '../leaves/leaves.service';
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
    private readonly leaves: LeavesService,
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

    const todayKey = localDateIn(tenant.timezone, now);
    const todayDate = new Date(`${todayKey}T00:00:00Z`);
    const [rawVehicles, preTripsToday, assignments, criticalAlertsOpen, documents, licenses, tripsToday, pendingRenewals, pendingLeaves, onLeave, datesToday] = await Promise.all([
      this.prisma.vehicle.findMany({ where: vehicleWhere, select: { id: true, identifier: true, status: true, operatingDays: true, scheduleMode: true } }),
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
      this.leaves.pendingCount(user),
      // Conductores de su alcance con vacaciones o licencia aprobadas que cubren hoy.
      this.prisma.leaveRequest.findMany({
        where: { tenantId: user.tenantId, status: 'APPROVED', startsOn: { lte: todayDate }, endsOn: { gte: todayDate }, userId: driverFilter(user), user: { role: 'WORKER', isActive: true } },
        select: { userId: true, kind: true, endsOn: true, user: { select: { firstName: true, lastName: true } } },
        orderBy: { endsOn: 'asc' },
        take: 200,
      }),
      // Fechas de hoy del calendario personalizado o de la planilla (cada móvil usa las de su modo).
      this.prisma.vehicleOperatingDate.findMany({ where: { tenantId: user.tenantId, date: todayDate, vehicle: vehicleWhere }, select: { vehicleId: true, source: true } }),
    ]);
    const todaySet = new Set(datesToday.map((d) => `${d.vehicleId}:${d.source}`));
    const vehicles = rawVehicles.map((v) => ({ ...v, scheduledToday: todaySet.has(`${v.id}:${v.scheduleMode}`) }));

    const visible = new Set(vehicles.map((v) => v.id));
    const checked = new Set(preTripsToday.map((s) => s.vehicleId));
    const day = checklistDay(checklistRulesOf(tenant.settings), todayKey);
    // Actividad de hoy, solo de los vehículos asignados que aún no tienen checklist.
    const candidates = [...new Set(assignments.map((a) => a.vehicleId))].filter((id) => !checked.has(id) && visible.has(id));
    const activity = new Map<string, VehicleActivity>();
    for (const [vehicleId, moved] of await this.gpsMovement(user.tenantId, candidates, todayStart, tenant.settings)) if (moved) activity.set(vehicleId, 'GPS');
    for (const t of tripsToday) if (candidates.includes(t.vehicleId)) activity.set(t.vehicleId, 'TRIP');
    const pendingToday = pendingChecklists(day, {
      vehicles,
      assignments: assignments.map((a) => ({ vehicleId: a.vehicleId, driverId: a.driverId, driverName: `${a.driver.firstName} ${a.driver.lastName}`, shiftLabel: a.shiftLabel })),
      checked,
      activity,
      absent: new Set(onLeave.map((l) => l.userId)),
    });

    return {
      fleetTotal: vehicles.length,
      fleetOperational: vehicles.filter((v) => v.status === 'OPERATIONAL').length,
      fleetInRoute: vehicles.filter((v) => v.status === 'IN_ROUTE').length,
      fleetBlocked: vehicles.filter((v) => ['MAINTENANCE_REQUIRED', 'IN_MAINTENANCE', 'OUT_OF_SERVICE'].includes(v.status)).length,
      checklistsToday: preTripsToday.length,
      pendingChecklistsToday: pendingToday.length,
      pendingToday,
      /** Si hoy es día de operación según el calendario de la empresa (settings.checklistRules). */
      checklistDay: day,
      criticalAlertsOpen,
      /** Renovaciones de documentos que subieron los conductores y esperan revisión. */
      pendingRenewals,
      /** Vacaciones y licencias médicas que este usuario puede aprobar. */
      pendingLeaves,
      /** Conductores ausentes hoy (no se les pide checklist). */
      driversOnLeave: onLeave.map((l) => ({ driverId: l.userId, name: `${l.user.firstName} ${l.user.lastName}`, kind: l.kind, endsOn: l.endsOn.toISOString().slice(0, 10) })),
      expiringDocuments: documents.map((d) => ({ vehicleId: d.vehicleId, identifier: d.vehicle.identifier, type: d.type, expiresAt: d.expiresAt.toISOString().slice(0, 10) })),
      expiringLicenses: licenses.map((u) => ({ driverId: u.id, name: `${u.firstName} ${u.lastName}`, expiresAt: u.driverLicenseExpiresAt!.toISOString().slice(0, 10) })),
      tripStartsToday: tripsToday.map((t) => ({ ...serializeTrip(t), vehicleIdentifier: t.vehicle.identifier, driverName: `${t.driver.firstName} ${t.driver.lastName}` })),
    };
  }

  /**
   * ¿Qué vehículos se movieron hoy según el GPS? Resume en SQL las lecturas del día (una fila por
   * vehículo) y aplica los umbrales de movimiento de la empresa (settings.gpsRules).
   */
  private async gpsMovement(tenantId: string, vehicleIds: string[], since: Date, settings: unknown): Promise<Map<string, boolean>> {
    if (!vehicleIds.length) return new Map();
    const rules = gpsRulesOf(settings);
    const rows = await this.prisma.$queryRaw<
      { vehicle_id: string; odo: number | null; fast: bigint; min_lat: number; max_lat: number; min_lon: number; max_lon: number }[]
    >`
      SELECT vehicle_id::text AS vehicle_id,
             max(odometer_km) - min(odometer_km) AS odo,
             count(*) FILTER (WHERE speed_kph > ${rules.movementSpeedKph}) AS fast,
             min(latitude) AS min_lat, max(latitude) AS max_lat, min(longitude) AS min_lon, max(longitude) AS max_lon
      FROM telemetry_readings
      WHERE tenant_id = ${tenantId}::uuid AND recorded_at >= ${since} AND vehicle_id IN (${Prisma.join(vehicleIds.map((id) => Prisma.sql`${id}::uuid`))})
      GROUP BY vehicle_id`;
    return new Map(
      rows.map((r) => [
        r.vehicle_id,
        movedToday({ odometerDeltaKm: r.odo, fastReadings: Number(r.fast), spreadM: boxDiagonalM(r.min_lat, r.max_lat, r.min_lon, r.max_lon) }, rules),
      ]),
    );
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
    const [renewals, currentLeave] = await Promise.all([this.renewals.recentForVehicles(user.tenantId, assignments.map((a) => a.vehicleId)), this.leaves.currentFor(user)]);
    return {
      /** Vacaciones o licencia aprobadas en curso o próximas. */
      currentLeave,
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

@Module({ imports: [TemplatesModule, RenewalsModule, LeavesModule], controllers: [DashboardController], providers: [DashboardService] })
export class DashboardModule {}
