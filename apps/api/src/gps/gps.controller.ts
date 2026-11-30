import { Body, Controller, Delete, Get, Headers, HttpCode, Module, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { GpsProvider } from '@prisma/client';
import { z } from 'zod';
import { notFound } from '../common/api-error';
import { Public, RequireFeature, RequirePermission, Roles, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { optionalText, parse } from '../common/zod';
import { verifyWebhookToken } from './credentials';
import { AlertNotifier } from '../alerts/alert-notifier.service';
import { AlertsModule } from '../alerts/alerts.controller';
import { DriverScoringModule } from '../driver-scoring/driver-scoring.controller';
import { PrismaService } from '../prisma/prisma.service';
import { GpsService } from './gps.service';
import { MovementMonitor } from './movement-monitor.service';

const createSchema = z.object({
  provider: z.nativeEnum(GpsProvider),
  name: z.string().trim().min(1).max(80).optional(),
  baseUrl: z.string().url().max(300).nullish(),
  username: optionalText(120),
  secret: z.string().min(1).max(500).nullish(),
  pollIntervalSeconds: z.number().int().min(30).max(86_400).optional(),
});

const updateSchema = createSchema.omit({ provider: true }).partial().extend({ paused: z.boolean().optional() }).strict();

const linkSchema = z.object({ integrationId: z.string().uuid(), externalId: z.string().trim().min(1).max(80) }).nullable();

@Roles('ADMIN')
@RequireFeature('gps')
@Controller('integrations/gps')
export class GpsController {
  constructor(private readonly gps: GpsService) {}

  @Get()
  list(@TenantUser() user: TenantPrincipal) {
    return this.gps.list(user.tenantId);
  }

  @Post()
  create(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.gps.create(user.tenantId, parse(createSchema, body));
  }

  @Patch(':id')
  update(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.gps.update(user.tenantId, id, parse(updateSchema, body));
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    await this.gps.remove(user.tenantId, id);
  }

  @Post(':id/test')
  @HttpCode(200)
  test(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.gps.test(user.tenantId, id);
  }

  @Get(':id/devices')
  devices(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.gps.devices(user.tenantId, id);
  }

  /** Vincula los equipos cuyo nombre contiene la patente de un único vehículo sin GPS. */
  @Post(':id/auto-link')
  @HttpCode(200)
  autoLink(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.gps.autoLinkByPlate(user.tenantId, id);
  }
}

@Controller('vehicles')
export class VehicleGpsLinkController {
  constructor(private readonly gps: GpsService) {}

  /** Vincula el vehículo a un equipo GPS: `{ integrationId, externalId }` o `null` para desvincular. */
  @Roles('ADMIN', 'SUBADMIN')
  @RequirePermission('vehicles.write')
  @RequireFeature('gps')
  @Put(':id/gps-link')
  @HttpCode(204)
  async link(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.gps.link(user.tenantId, id, parse(linkSchema, body ?? null));
  }
}

/**
 * Recepción de posiciones en tiempo real. El token va en la URL (Traccar `forward.url`) o en
 * `Authorization: Bearer <token>` (`forward.header`). Siempre responde rápido: la plataforma
 * reintenta si no recibe 2xx.
 */
@Controller('webhooks/gps')
export class GpsWebhookController {
  constructor(private readonly gps: GpsService) {}

  @Public()
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @Post(':id/:token')
  @HttpCode(200)
  withToken(@Param('id', ParseUUIDPipe) id: string, @Param('token') token: string, @Body() body: unknown) {
    if (!verifyWebhookToken(id, token)) throw notFound();
    return this.gps.ingestWebhook(id, body);
  }

  @Public()
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @Post(':id')
  @HttpCode(200)
  withHeader(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') auth: string | undefined, @Body() body: unknown) {
    const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!token || !verifyWebhookToken(id, token)) throw notFound();
    return this.gps.ingestWebhook(id, body);
  }
}

@Module({
  imports: [AlertsModule, DriverScoringModule],
  controllers: [GpsController, VehicleGpsLinkController, GpsWebhookController],
  providers: [GpsService, { provide: MovementMonitor, useFactory: (prisma: PrismaService, notifier: AlertNotifier) => new MovementMonitor(prisma, notifier), inject: [PrismaService, AlertNotifier] }],
  exports: [GpsService],
})
export class GpsModule {}
