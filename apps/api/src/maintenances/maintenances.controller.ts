import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { RequireFeature, RequirePermission, Roles, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { dateOnly, optionalText, parse, uuid } from '../common/zod';
import { MAINTENANCE_KINDS, MAINTENANCE_STATUSES, MAX_MAINTENANCE_FILES, MIN_CHANGE_REASON } from './maintenance-rules';
import { MaintenancesService } from './maintenances.service';

const fileKeys = z.array(z.string().min(1).max(200)).max(MAX_MAINTENANCE_FILES).default([]);
const odometer = z.number().int().min(0).max(10_000_000).nullish().transform((v) => v ?? null);
const cost = z.number().min(0).max(1e12).nullish().transform((v) => v ?? null);
const kind = z.enum(MAINTENANCE_KINDS);

const openSchema = z
  .object({ vehicleId: uuid, kind: kind.default('PREVENTIVE'), reason: optionalText(500), workshop: optionalText(160), sentOn: dateOnly, odometerKm: odometer })
  .strict();

const completeSchema = z
  .object({
    kind: kind.optional(),
    description: z.string().trim().min(3).max(4000),
    workshop: optionalText(160),
    returnedOn: dateOnly,
    odometerKm: odometer,
    cost,
    fileKeys,
  })
  .strict();

const registerSchema = openSchema.extend(completeSchema.shape).extend({ kind: kind.default('PREVENTIVE') }).strict();

const updateOpenSchema = z
  .object({ kind: kind.optional(), reason: optionalText(500).optional(), workshop: optionalText(160).optional(), sentOn: dateOnly.optional(), odometerKm: odometer.optional() })
  .strict();

const changeSchema = z
  .object({
    /** Por qué se modifica (obligatorio): queda en el registro y lo ve el gerente. */
    reason: z.string().trim().min(MIN_CHANGE_REASON).max(500),
    changes: z
      .object({
        kind: kind.optional(),
        reason: optionalText(500).optional(),
        description: z.string().trim().min(3).max(4000).optional(),
        workshop: optionalText(160).optional(),
        sentOn: dateOnly.optional(),
        returnedOn: dateOnly.optional(),
        odometerKm: odometer.optional(),
        cost: cost.optional(),
      })
      .strict()
      .default({}),
    addFileKeys: fileKeys,
  })
  .strict();

const bool = z.preprocess((v) => (v === 'true' || v === '1' ? true : v === 'false' || v === '0' ? false : v), z.boolean().optional());
const listSchema = z.object({
  vehicleId: uuid.optional(),
  status: z.enum(MAINTENANCE_STATUSES).optional(),
  pendingChanges: bool,
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
const rangeSchema = z.object({ from: dateOnly.optional(), to: dateOnly.optional() });

/**
 * Mantenciones del vehículo e historial.
 * - POST /maintenances: "Enviar a taller" (abre la pasada) o, con `returnedOn`, registra una ya hecha.
 * - POST /maintenances/:id/complete: volvió del taller, se registra qué se le hizo.
 * - POST /maintenances/:id/changes: modificar una completada (motivo obligatorio). El gerente la
 *   aplica de inmediato; la del supervisor queda pendiente hasta que el gerente la apruebe.
 * - GET /vehicles/:id/history: línea de tiempo del vehículo.
 */
@Controller()
@Roles('ADMIN', 'SUBADMIN')
export class MaintenancesController {
  constructor(private readonly maintenances: MaintenancesService) {}

  @RequireFeature('maintenance')

  @Get('maintenances')
  list(@TenantUser() user: TenantPrincipal, @Query() q: unknown) {
    return this.maintenances.list(user, parse(listSchema, q));
  }

  @RequireFeature('maintenance')

  @Get('maintenances/:id')
  get(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.maintenances.get(user, id);
  }

  @RequirePermission('vehicles.write')
  @RequireFeature('maintenance')
  @Post('maintenances')
  create(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    const raw = (body ?? {}) as { returnedOn?: unknown };
    if (raw.returnedOn) return this.maintenances.register(user, parse(registerSchema, body));
    return this.maintenances.open(user, parse(openSchema, body));
  }

  @RequirePermission('vehicles.write')
  @RequireFeature('maintenance')
  @Patch('maintenances/:id')
  updateOpen(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.maintenances.updateOpen(user, id, parse(updateOpenSchema, body));
  }

  @RequirePermission('vehicles.write')
  @RequireFeature('maintenance')
  @Post('maintenances/:id/complete')
  @HttpCode(200)
  complete(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.maintenances.complete(user, id, parse(completeSchema, body));
  }

  @RequirePermission('vehicles.write')
  @RequireFeature('maintenance')
  @Post('maintenances/:id/cancel')
  @HttpCode(200)
  cancel(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.maintenances.cancel(user, id);
  }

  @RequirePermission('vehicles.write')
  @RequireFeature('maintenance')
  @Post('maintenances/:id/changes')
  @HttpCode(200)
  requestChange(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.maintenances.requestChange(user, id, parse(changeSchema, body));
  }

  /** Solo el gerente autoriza cambios a una mantención ya registrada. */
  @Roles('ADMIN')
  @RequireFeature('maintenance')
  @Post('maintenances/:id/changes/:changeId/approve')
  @HttpCode(200)
  approve(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Param('changeId', ParseUUIDPipe) changeId: string, @Body() body: unknown) {
    return this.maintenances.approveChange(user, id, changeId, parse(z.object({ note: optionalText(500) }).strict(), body ?? {}).note);
  }

  @Roles('ADMIN')
  @RequireFeature('maintenance')
  @Post('maintenances/:id/changes/:changeId/reject')
  @HttpCode(200)
  reject(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Param('changeId', ParseUUIDPipe) changeId: string, @Body() body: unknown) {
    return this.maintenances.rejectChange(user, id, changeId, parse(z.object({ note: z.string().trim().min(3).max(500) }).strict(), body).note);
  }

  @Get('vehicles/:id/history')
  history(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) {
    return this.maintenances.history(user, id, parse(rangeSchema, q));
  }
}

@Module({ controllers: [MaintenancesController], providers: [MaintenancesService], exports: [MaintenancesService] })
export class MaintenancesModule {}
