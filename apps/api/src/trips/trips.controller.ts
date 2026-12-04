import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { TripStatus } from '@prisma/client';
import { z } from 'zod';
import { notFound, unprocessable } from '../common/api-error';
import { RequireFeature, RequirePermission, Roles, SkipLegalCheck, TenantUser } from '../common/decorators';
import { vehicleFilter, type TenantPrincipal } from '../common/principal';
import { serializeTrip } from '../common/serialize';
import { geoFixSchema, isoDateTime, parse, type GeoFixInput } from '../common/zod';
import { GeoService } from '../geo/geo.service';
import { PrismaService } from '../prisma/prisma.service';
import { recomputeVehicleStatus } from '../vehicles/vehicle-status';

@Injectable()
export class TripsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly geo: GeoService,
  ) {}

  async list(user: TenantPrincipal, filter: { status?: TripStatus; from?: string; to?: string; limit: number }) {
    const rows = await this.prisma.trip.findMany({
      where: {
        tenantId: user.tenantId,
        vehicleId: vehicleFilter(user),
        ...(user.role === 'WORKER' ? { driverId: user.userId } : {}),
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.from || filter.to ? { startedAt: { ...(filter.from ? { gte: new Date(filter.from) } : {}), ...(filter.to ? { lte: new Date(filter.to) } : {}) } } : {}),
      },
      orderBy: { startedAt: 'desc' },
      take: filter.limit,
    });
    return rows.map(serializeTrip);
  }

  /** Cierra la ruta con odómetro y ubicación final. Idempotente: si ya terminó la devuelve igual. */
  async end(user: TenantPrincipal, tripId: string, input: { odometerKm: number; end: GeoFixInput }) {
    const trip = await this.prisma.trip.findFirst({ where: { id: tripId, tenantId: user.tenantId, driverId: user.userId } });
    if (!trip) throw notFound();
    if (trip.status !== 'IN_PROGRESS') return serializeTrip(trip);
    if (input.odometerKm < trip.startOdometerKm) throw unprocessable('odometer_below_start');
    if (Date.parse(input.end.timestampUtc) < trip.startedAt.getTime()) throw unprocessable('invalid_timestamps');
    const endAddress = input.end.address ?? (await this.geo.reverse(input.end.latitude, input.end.longitude));
    const updated = await this.prisma.$transaction(async (tx) => {
      const t = await tx.trip.update({
        where: { id: tripId },
        data: {
          status: 'COMPLETED',
          endedAt: new Date(input.end.timestampUtc),
          endLatitude: input.end.latitude,
          endLongitude: input.end.longitude,
          endAddress,
          endOdometerKm: input.odometerKm,
        },
      });
      await tx.vehicle.updateMany({
        where: { id: trip.vehicleId, currentOdometerKm: { lt: input.odometerKm } },
        data: { currentOdometerKm: input.odometerKm, odometerUpdatedAt: new Date() },
      });
      await recomputeVehicleStatus(tx, user.tenantId, trip.vehicleId);
      return t;
    });
    return serializeTrip(updated);
  }
}

@RequireFeature('checklists')
@Controller('trips')
export class TripsController {
  constructor(private readonly trips: TripsService) {}

  @Roles('ADMIN', 'SUBADMIN', 'WORKER')
  @RequirePermission('trips.view')
  @Get()
  list(@TenantUser() user: TenantPrincipal, @Query() query: unknown) {
    const input = parse(
      z.object({ status: z.nativeEnum(TripStatus).optional(), from: isoDateTime.optional(), to: isoDateTime.optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }),
      query,
    );
    return this.trips.list(user, input);
  }

  @Roles('WORKER')
  @SkipLegalCheck()
  @Post(':id/end')
  @HttpCode(200)
  end(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.trips.end(user, id, parse(z.object({ odometerKm: z.number().int().min(0).max(10_000_000), end: geoFixSchema }), body));
  }
}

@Module({ controllers: [TripsController], providers: [TripsService] })
export class TripsModule {}
