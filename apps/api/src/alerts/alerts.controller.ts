import { Body, Controller, Get, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { AlertSeverity, AlertStatus } from '@prisma/client';
import { z } from 'zod';
import { MessagingModule } from '../messaging/platform-settings.controller';
import { RequirePermission, Roles, SkipLegalCheck, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { geoFixSchema, optionalText, parse } from '../common/zod';
import { AlertNotifier } from './alert-notifier.service';
import { AlertsService } from './alerts.service';

const listSchema = z.object({
  status: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(',') : undefined))
    .pipe(z.array(z.nativeEnum(AlertStatus)).optional()),
  vehicleId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

const updateSchema = z.object({
  status: z.nativeEnum(AlertStatus),
  resolutionNotes: optionalText(2000),
  assignedToId: z.string().uuid().nullable().optional(),
});

const incidentSchema = z.object({
  clientIncidentId: z.string().uuid(),
  vehicleId: z.string().uuid(),
  tripId: z.string().uuid().nullish().transform((v) => v ?? null),
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().min(1).max(4000),
  severity: z.nativeEnum(AlertSeverity),
  blocksVehicle: z.boolean().default(false),
  photoKeys: z.array(z.string().max(300)).max(10).default([]),
  location: geoFixSchema.nullish().transform((v) => v ?? null),
});

@Controller('alerts')
export class AlertsController {
  constructor(private readonly alerts: AlertsService) {}

  @Roles('ADMIN', 'SUBADMIN')
  @RequirePermission('alerts.manage')
  @Get()
  list(@TenantUser() user: TenantPrincipal, @Query() query: unknown) {
    return this.alerts.list(user, parse(listSchema, query));
  }

  @Roles('ADMIN', 'SUBADMIN')
  @RequirePermission('alerts.manage')
  @Patch(':id')
  update(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.alerts.update(user, id, parse(updateSchema, body));
  }

  @Roles('WORKER')
  @SkipLegalCheck()
  @Post('incidents')
  incident(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.alerts.reportIncident(user, parse(incidentSchema, body));
  }
}

@Module({ imports: [MessagingModule], controllers: [AlertsController], providers: [AlertsService, AlertNotifier], exports: [AlertNotifier] })
export class AlertsModule {}
