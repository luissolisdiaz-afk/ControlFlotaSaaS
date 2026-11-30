import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { DEFAULT_SUMMARY_HOUR, SUMMARY_FREQUENCIES } from '../summaries/summary-rules';
import { WHATSAPP_NUMBER } from '../messaging/whatsapp.service';
import { Roles, TenantUser } from '../common/decorators';
import { SUBADMIN_PERMISSIONS, type TenantPrincipal } from '../common/principal';
import { optionalText, parse, timeZone } from '../common/zod';
import { CHECKLIST_REQUIRE_MODES, MAX_HOLIDAYS } from '../checklists/daily-requirement';
import { INSPECTION_REGIMES, VEHICLE_TYPES } from '../documents/prt-rules';
import { BillingService } from '../platform/billing.service';
import { TenantService } from './tenant.service';

const settingsSchema = z
  .object({
    name: z.string().trim().min(2).max(160),
    legalName: optionalText(200),
    taxId: optionalText(40),
    defaultLocale: z.enum(['es', 'en', 'pt']),
    timezone: timeZone,
    distanceUnit: z.enum(['KM', 'MI']),
    volumeUnit: z.enum(['LITERS', 'GALLONS']),
    vehicleIdentifierLabel: z.string().trim().min(1).max(40),
    subadminPermissions: z.array(z.enum(SUBADMIN_PERMISSIONS)).max(SUBADMIN_PERMISSIONS.length),
    /** Avisos: correo ante fallas críticas, destinatarios extra, días de anticipación de vencimientos y resumen diario. */
    notifications: z
      .object({
        criticalEmail: z.boolean(),
        recipients: z.array(z.string().email().max(254)).max(20),
        documentExpiryDays: z.number().int().min(1).max(180),
        /** Obsoleto: lo reemplaza summaryFrequency (se acepta por compatibilidad). */
        dailyDigest: z.boolean().default(false),
        /** Resumen por correo: nunca, diario, semanal o mensual, a la hora local elegida. */
        summaryFrequency: z.enum(SUMMARY_FREQUENCIES).optional(),
        summaryHour: z.number().int().min(0).max(23).default(DEFAULT_SUMMARY_HOUR),
        /** Cada supervisor recibe además el resumen de su propio alcance. */
        summaryToSupervisors: z.boolean().default(false),
        whatsappCritical: z.boolean().default(false),
        whatsappNumbers: z.array(z.string().regex(WHATSAPP_NUMBER, 'número inválido (usa formato +56912345678)')).max(10).default([]),
      })
      .strict(),
    /** Cruce checklist ↔ GPS: plazos en minutos y distancia en metros (0 desactiva la regla). */
    gpsRules: z
      .object({
        tripNoMovementMinutes: z.number().int().min(0).max(720),
        movementWithoutTripMinutes: z.number().int().min(0).max(720),
        gpsSilentMinutes: z.number().int().min(0).max(720),
        phoneToVehicleMaxM: z.number().int().min(0).max(50_000),
        movementDistanceM: z.number().int().min(20).max(50_000),
        movementOdometerKm: z.number().min(0.1).max(100),
        movementSpeedKph: z.number().min(1).max(200),
        movementConsecutiveReadings: z.number().int().min(1).max(20),
      })
      .partial()
      .strict(),
    /**
     * Revisión técnica y de gases: desde cuántos días antes del vencimiento el conductor puede
     * subir la renovación y la periodicidad por tipo de vehículo (DS 156/1990 MTT, art. 7).
     */
    documentRules: z
      .object({
        renewalWindowDays: z.number().int().min(1).max(120),
        technicalByType: z.partialRecord(z.enum(VEHICLE_TYPES), z.enum(INSPECTION_REGIMES)),
        emissionsByType: z.partialRecord(z.enum(VEHICLE_TYPES), z.enum([...INSPECTION_REGIMES, 'SAME_AS_TECHNICAL'])),
      })
      .partial()
      .strict(),
    /**
     * Cuándo se pide el checklist diario: modo, días de operación (ISO, 1 = lunes) y feriados.
     * Si un vehículo se mueve sin checklist se avisa siempre, sea o no día de operación.
     */
    checklistRules: z
      .object({
        requireWhen: z.enum(CHECKLIST_REQUIRE_MODES),
        operatingDays: z.array(z.number().int().min(1).max(7)).max(7),
        holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(MAX_HOLIDAYS),
      })
      .partial()
      .strict(),
    /** Pestaña e-RUT: el Admin, los supervisores y los conductores muestran el e-RUT de la empresa al comprar. */
    erutEnabled: z.boolean(),
    /** Webhook de alertas (n8n, Zapier, endpoint propio) para Push / WhatsApp / correo. */
    alertWebhookUrl: z.string().url().startsWith('https://').max(500).nullable(),
  })
  .partial()
  .strict();

@Controller('tenant')
export class TenantController {
  constructor(
    private readonly tenants: TenantService,
    private readonly billing: BillingService,
  ) {}

  @Roles('ADMIN', 'SUBADMIN', 'WORKER')
  @Get()
  get(@TenantUser() user: TenantPrincipal) {
    return this.tenants.get(user.tenantId);
  }

  @Roles('ADMIN')
  @Patch()
  update(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.tenants.update(user.tenantId, parse(settingsSchema, body));
  }

  /** Secreto para verificar la firma `X-ControlFlota-Signature` del webhook de alertas (se muestra una vez). */
  @Roles('ADMIN')
  @Post('alert-webhook/secret')
  @HttpCode(200)
  rotateSecret(@TenantUser() user: TenantPrincipal) {
    return this.tenants.rotateWebhookSecret(user.tenantId);
  }

  @Roles('ADMIN')
  @Post('subscription/cancel')
  @HttpCode(200)
  cancel(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    const { reason } = parse(z.object({ reason: optionalText(500) }), body ?? {});
    return this.tenants.cancel(user.tenantId, user.userId, reason);
  }

  @Roles('ADMIN')
  @Post('subscription/resume')
  @HttpCode(200)
  resume(@TenantUser() user: TenantPrincipal) {
    return this.tenants.resume(user.tenantId);
  }

  /** Facturas de la propia empresa (el Admin las ve también con el plan cancelado). */
  @Roles('ADMIN')
  @Get('invoices')
  async invoices(@TenantUser() user: TenantPrincipal) {
    const page = await this.billing.listInvoices({ tenantId: user.tenantId, status: ['ISSUED', 'PAID'], limit: 100, offset: 0 });
    return page;
  }

  @Roles('ADMIN')
  @Get('invoices/:id')
  invoice(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.billing.getInvoice(id, user.tenantId);
  }
}
