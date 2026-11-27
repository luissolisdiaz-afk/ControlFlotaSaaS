import { Body, Controller, Get, Module, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Roles, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { dateOnly, isoDateTime, optionalText, parse, uuid } from '../common/zod';
import { DriverScoringService } from './driver-scoring.service';
import { DrivingEventsDetector } from './driving-events.detector';
import { DRIVING_EVENT_TYPES, FINE_CATEGORIES, FINE_SEVERITIES, FINE_STATUSES, SCORING_LIMITS as L, SCORING_VEHICLE_TYPES } from './scoring';

const int = (r: { min: number; max: number }) => z.number().int().min(r.min).max(r.max);
const record = <K extends readonly [string, ...string[]]>(keys: K, value: z.ZodNumber) =>
  z.object(Object.fromEntries(keys.map((k) => [k, value])) as { [P in K[number]]: z.ZodNumber }).strict();

const rulesSchema = z
  .object({
    weights: z.object({ speeding: int(L.weight), harsh: int(L.weight), fines: int(L.weight) }).strict(),
    periodDays: int(L.periodDays),
    finesLookbackDays: int(L.finesLookbackDays),
    minKm: int(L.minKm),
    speedLimitKph: record(SCORING_VEHICLE_TYPES, int(L.speedLimitKph)),
    speedToleranceKph: int(L.speedToleranceKph),
    mediumOverKph: int(L.overKph),
    severeOverKph: int(L.overKph),
    speedingPoints: z.object({ LIGHT: int(L.points), MEDIUM: int(L.points), SEVERE: int(L.points) }).strict(),
    harshPoints: int(L.points),
    penaltyPer100Km: int(L.penaltyPer100Km),
    finePoints: record(FINE_SEVERITIES, int(L.points)),
  })
  .strict();

const periodSchema = z.object({ from: dateOnly.optional(), to: dateOnly.optional() });

const rankingSchema = periodSchema.extend({ includeInactive: z.enum(['true', 'false']).optional().transform((v) => v === 'true') });

const eventsSchema = periodSchema.extend({
  driverId: uuid.optional(),
  vehicleId: uuid.optional(),
  type: z.enum(DRIVING_EVENT_TYPES).optional(),
  unattributed: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

const eventPatchSchema = z
  .object({
    dismissed: z.boolean().optional(),
    reason: optionalText(300).optional(),
    driverId: uuid.nullable().optional(),
  })
  .strict()
  .refine((v) => v.dismissed !== undefined || v.driverId !== undefined, 'Nada que cambiar');

const finesSchema = periodSchema.extend({
  driverId: uuid.optional(),
  vehicleId: uuid.optional(),
  status: z.enum(FINE_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

const fineFields = {
  driverId: uuid.nullish().transform((v) => v ?? null),
  occurredAt: isoDateTime,
  category: z.enum(FINE_CATEGORIES),
  severity: z.enum(FINE_SEVERITIES),
  status: z.enum(FINE_STATUSES).optional(),
  ticketNumber: optionalText(60),
  authority: optionalText(120),
  location: optionalText(200),
  amount: z.number().min(0).max(1_000_000_000).nullish().transform((v) => v ?? null),
  description: optionalText(500),
};

const createFineSchema = z.object({ vehicleId: uuid, ...fineFields }).strict();
const updateFineSchema = z.object(fineFields).partial().strict();

const suggestSchema = z.object({ vehicleId: uuid, at: isoDateTime });

/**
 * Evaluación de conductores (`plans.features` incluye "driver_scoring").
 * Admin y supervisores con el permiso "drivers.scoring" (solo su alcance).
 * La configuración la cambia únicamente el Admin.
 */
@Controller('driver-scoring')
@Roles('ADMIN', 'SUBADMIN')
export class DriverScoringController {
  constructor(private readonly scoring: DriverScoringService) {}

  /** Ranking del período: puntaje, factores, variación contra el período anterior y resumen. */
  @Get()
  ranking(@TenantUser() user: TenantPrincipal, @Query() q: unknown) {
    return this.scoring.ranking(user, parse(rankingSchema, q));
  }

  @Get('settings')
  settings(@TenantUser() user: TenantPrincipal) {
    return this.scoring.settings(user);
  }

  @Roles('ADMIN')
  @Put('settings')
  updateSettings(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.scoring.updateSettings(user, parse(rulesSchema, body));
  }

  @Get('drivers/:id')
  driver(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) {
    return this.scoring.driver(user, id, parse(periodSchema, q));
  }

  @Get('events')
  events(@TenantUser() user: TenantPrincipal, @Query() q: unknown) {
    return this.scoring.events(user, parse(eventsSchema, q));
  }

  /** `{ dismissed: true, reason }` descarta (deja de contar), `{ dismissed: false }` lo restaura, `{ driverId }` lo atribuye. */
  @Patch('events/:id')
  updateEvent(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.scoring.updateEvent(user, id, parse(eventPatchSchema, body));
  }

  @Get('fines')
  fines(@TenantUser() user: TenantPrincipal, @Query() q: unknown) {
    return this.scoring.fines(user, parse(finesSchema, q));
  }

  /** Conductor que manejaba el vehículo en ese momento (ruta en curso o único asignado). */
  @Get('fines/suggest-driver')
  suggestDriver(@TenantUser() user: TenantPrincipal, @Query() q: unknown) {
    const { vehicleId, at } = parse(suggestSchema, q);
    return this.scoring.suggestDriver(user, vehicleId, new Date(at));
  }

  @Post('fines')
  createFine(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.scoring.createFine(user, parse(createFineSchema, body));
  }

  @Patch('fines/:id')
  updateFine(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.scoring.updateFine(user, id, parse(updateFineSchema, body));
  }
}

@Module({
  controllers: [DriverScoringController],
  providers: [DriverScoringService, DrivingEventsDetector],
  exports: [DrivingEventsDetector],
})
export class DriverScoringModule {}
