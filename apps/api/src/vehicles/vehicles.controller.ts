import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { InspectionRegime, VehicleDocumentType, VehicleScheduleMode, VehicleStatus, VehicleType } from '@prisma/client';
import { z } from 'zod';
import { RequirePermission, Roles, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { dateOnly, optionalText, parse } from '../common/zod';
import { MAX_CALENDAR_DATES } from '../checklists/operating-dates';
import { VehiclesService } from './vehicles.service';

const documentSchema = z.object({
  type: z.nativeEnum(VehicleDocumentType),
  name: optionalText(120),
  number: optionalText(80),
  issuedAt: dateOnly.nullish().transform((v) => v ?? null),
  expiresAt: dateOnly,
});

const vehicleSchema = z.object({
  identifier: z.string().trim().min(1).max(32),
  vin: optionalText(32),
  brand: z.string().trim().min(1).max(60),
  model: z.string().trim().min(1).max(60),
  year: z.number().int().min(1950).max(2100),
  type: z.nativeEnum(VehicleType),
  color: optionalText(40),
  currentOdometerKm: z.number().int().min(0).max(10_000_000),
  fuelCapacityLiters: z.number().positive().max(100_000).nullish().transform((v) => v ?? null),
  externalGpsProvider: optionalText(40),
  externalGpsId: optionalText(80),
  gpsIntegrationId: z.string().uuid().nullish().transform((v) => v ?? null),
  defaultTemplateId: z.string().uuid().nullish().transform((v) => v ?? null),
  /** Grupo (cliente final / zona) y nombre libre del móvil dentro del grupo. Solo el Admin cambia el grupo. */
  groupId: z.string().uuid().nullish().transform((v) => v ?? null),
  unitLabel: optionalText(40),
  /** Excepción a la periodicidad de revisión técnica / gases de la empresa (null = según el tipo). */
  inspectionRegime: z.nativeEnum(InspectionRegime).nullish().transform((v) => v ?? null),
  emissionsRegime: z.nativeEnum(InspectionRegime).nullish().transform((v) => v ?? null),
  /** Días de operación propios (ISO, 1 = lunes). Vacío = los de la empresa. */
  operatingDays: z.array(z.number().int().min(1).max(7)).max(7).optional().transform((v) => (v ? [...new Set(v)].sort((a, b) => a - b) : v)),
  /**
   * Un solo modo activo: empresa, días fijos por semana, calendario o planilla. Si no se envía y
   * llegan `operatingDays`, se deduce como antes (con días = semanal, vacío = empresa).
   */
  scheduleMode: z.nativeEnum(VehicleScheduleMode).optional(),
  /** Modo CALENDAR: fechas `YYYY-MM-DD` desde hoy; reemplazan las futuras del calendario. */
  calendarDates: z.array(dateOnly).max(MAX_CALENDAR_DATES).optional(),
  notes: optionalText(2000),
  documents: z.array(documentSchema).max(30).optional(),
});

/** `?groupId=<uuid>` filtra por grupo; `?groupId=none` lista los vehículos sin grupo. */
const uuidOrNone = z.union([z.literal('none'), z.string().uuid()]);

const patchSchema = vehicleSchema.partial().extend({ status: z.nativeEnum(VehicleStatus).optional() }).strict();

@Roles('ADMIN', 'SUBADMIN')
@Controller('vehicles')
export class VehiclesController {
  constructor(private readonly vehicles: VehiclesService) {}

  @Get()
  list(@TenantUser() user: TenantPrincipal, @Query('includeArchived') includeArchived?: string, @Query('groupId') groupId?: string) {
    return this.vehicles.list(user, includeArchived === 'true', groupId ? parse(uuidOrNone, groupId) : undefined);
  }

  @Get(':id')
  get(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.vehicles.get(user, id);
  }

  /** Solo el Admin da de alta vehículos; el supervisor con `vehicles.write` edita los de su alcance. */
  @Roles('ADMIN')
  @Post()
  create(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.vehicles.create(user, parse(vehicleSchema, body));
  }

  @RequirePermission('vehicles.write')
  @Patch(':id')
  update(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.vehicles.update(user, id, parse(patchSchema, body));
  }

  @Roles('ADMIN')
  @Delete(':id')
  @HttpCode(204)
  async archive(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    await this.vehicles.archive(user, id);
  }
}
