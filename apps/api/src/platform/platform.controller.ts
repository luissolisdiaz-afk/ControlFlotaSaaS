import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { InvoiceStatus, PaymentMethod } from '@prisma/client';
import { z } from 'zod';
import { CurrentUser, RequirePlatformPermission, Roles } from '../common/decorators';
import { ApiError } from '../common/api-error';
import { PRO_FEATURES } from '../common/features';
import type { Principal } from '../common/principal';
import { isoDateTime, optionalText, parse, timeZone } from '../common/zod';
import { BillingService } from './billing.service';
import { PlatformService } from './platform.service';

/** Demo (con días) o un plan pagado desde el inicio. */
const kindFields = {
  kind: z.enum(['DEMO', 'PLAN']).default('PLAN'),
  /** Solo demo: días que dura (desde hoy). Al editar, reinicia el plazo desde hoy. */
  demoDays: z.number().int().min(1).max(365).optional(),
};

const tenantFields = {
  name: z.string().trim().min(2).max(160),
  legalName: optionalText(200),
  taxId: optionalText(40),
  countryCode: z.string().regex(/^[A-Za-z]{2}$/),
  plan: z.string().min(1).max(40),
  maxVehicles: z.number().int().min(1).max(100_000).optional(),
  maxUsers: z.number().int().min(1).max(100_000).optional(),
  defaultLocale: z.enum(['es', 'en', 'pt']),
  timezone: timeZone,
  distanceUnit: z.enum(['KM', 'MI']),
  volumeUnit: z.enum(['LITERS', 'GALLONS']),
  vehicleIdentifierLabel: z.string().trim().min(1).max(40),
  /**
   * Funciones Pro activas para esta empresa (solo el dueño). Lo que coincide con el plan no se
   * guarda como excepción, así que cambiar de plan sigue aplicando sus valores.
   */
  features: z.object({ expenses: z.boolean(), powerbi: z.boolean(), gps: z.boolean(), driver_scoring: z.boolean() }).partial().strict().optional(),
};

/** Las funciones Pro se cobran: solo el dueño (SUPERADMIN) las cambia, no el staff. */
function assertCanSetFeatures(user: Principal, body: { features?: unknown }) {
  if (body.features !== undefined && user.role !== 'SUPERADMIN') throw new ApiError('forbidden', 403, 'Solo el administrador de la plataforma activa funciones Pro');
}

const createTenantSchema = z
  .object({
    ...tenantFields,
    ...kindFields,
    adminEmail: z.string().email().max(254),
    adminFirstName: z.string().trim().min(1).max(80),
    adminLastName: z.string().trim().min(1).max(80),
    adminPhone: optionalText(32),
  })
  .refine((v) => v.kind !== 'DEMO' || v.demoDays !== undefined, { path: ['demoDays'], message: 'Indica los días de la demo' });

/** Editar la empresa con los mismos campos que al crearla (el Admin se edita en sus usuarios). */
const updateTenantSchema = z
  .object({
    ...tenantFields,
    maxVehicles: z.number().int().min(1).max(100_000),
    maxUsers: z.number().int().min(1).max(100_000),
    kind: z.enum(['DEMO', 'PLAN']),
    demoDays: z.number().int().min(1).max(365),
    currentPeriodEndsAt: isoDateTime.nullable(),
  })
  .partial()
  .strict();

const tenantUserPatchSchema = z
  .object({ isActive: z.boolean().optional(), email: z.string().email().max(254).optional() })
  .strict()
  .refine((v) => v.isActive !== undefined || v.email !== undefined, 'Nada que cambiar');

const statusSchema = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']), reason: optionalText(300) });

/** Funciones premium que el Superadmin puede incluir en un plan. */
const PLAN_FEATURES = PRO_FEATURES;

const planSchema = z.object({
  code: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,39}$/),
  name: z.string().trim().min(1).max(80),
  description: optionalText(1000),
  currency: z.string().regex(/^[A-Z]{3}$/).default('CLP'),
  monthlyPrice: z.number().min(0).max(1e11),
  pricePerVehicle: z.number().min(0).max(1e11).default(0),
  includedVehicles: z.number().int().min(0).default(0),
  taxRate: z.number().min(0).max(1).default(0.19),
  maxVehicles: z.number().int().min(1),
  maxUsers: z.number().int().min(1),
  /** Funciones Pro que trae el plan: expenses (rendiciones y e-RUT), powerbi, gps, driver_scoring. */
  features: z.array(z.enum(PLAN_FEATURES)).max(PLAN_FEATURES.length).optional(),
  isActive: z.boolean().optional(),
});

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const invoiceSchema = z.object({
  tenantId: z.string().uuid(),
  periodStart: ymd,
  periodEnd: ymd,
  lines: z
    .array(z.object({ description: z.string().trim().min(1).max(200), quantity: z.number().positive().max(1e6), unitPrice: z.number().min(0).max(1e11) }))
    .max(50)
    .optional(),
  dueDays: z.number().int().min(0).max(120).default(15),
  issue: z.boolean().default(true),
  notes: optionalText(1000),
  taxDocumentNumber: optionalText(40),
});

const paymentSchema = z.object({
  amount: z.number().positive().max(1e11),
  method: z.nativeEnum(PaymentMethod),
  reference: optionalText(120),
  paidAt: isoDateTime.optional(),
  notes: optionalText(1000),
});

const listInvoicesSchema = z.object({
  tenantId: z.string().uuid().optional(),
  status: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(',') : undefined))
    .pipe(z.array(z.nativeEnum(InvoiceStatus)).optional()),
  overdue: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * Panel del dueño de la plataforma (Superadmin) y de su staff: empresas clientes, planes y
 * cobranza. El staff entra solo a lo que declara @RequirePlatformPermission y tiene otorgado.
 */
@Roles('SUPERADMIN', 'STAFF')
@Controller('platform')
export class PlatformController {
  constructor(
    private readonly platform: PlatformService,
    private readonly billing: BillingService,
  ) {}

  @RequirePlatformPermission('tenants.view')
  @Get('metrics')
  metrics() {
    return this.platform.metrics();
  }

  @RequirePlatformPermission('tenants.view')
  @Get('tenants')
  tenants() {
    return this.platform.listTenants();
  }

  /** Crea la empresa cliente, su Admin (recibe invitación) y le copia las plantillas globales. */
  @RequirePlatformPermission('tenants.manage')
  @Post('tenants')
  createTenant(@CurrentUser() user: Principal, @Body() body: unknown) {
    const input = parse(createTenantSchema, body);
    assertCanSetFeatures(user, input);
    return this.platform.createTenant(input, user.userId);
  }

  @RequirePlatformPermission('tenants.manage')
  @Patch('tenants/:id')
  updateTenant(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const patch = parse(updateTenantSchema, body);
    assertCanSetFeatures(user, patch);
    return this.platform.updateTenant(id, patch);
  }

  @RequirePlatformPermission('tenants.manage')
  @Post('tenants/:id/status')
  @HttpCode(200)
  setStatus(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { status, reason } = parse(statusSchema, body);
    return this.platform.setStatus(id, status, reason);
  }

  /** Cotización del cargo mensual de una empresa con su plan y vehículos actuales. */
  @RequirePlatformPermission('billing.view')
  @Get('tenants/:id/quote')
  async quote(@Param('id', ParseUUIDPipe) id: string) {
    const { tenant: _t, subtotal, taxAmount, total, ...rest } = await this.billing.quote(id);
    return { ...rest, subtotal: Number(subtotal), taxAmount: Number(taxAmount), total: Number(total) };
  }

  // --- Usuarios de una empresa (soporte: activar cuentas, reenviar invitación, corregir correo) ---
  @RequirePlatformPermission('tenants.view')
  @Get('tenants/:id/users')
  tenantUsers(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.tenantUsers(id);
  }

  @RequirePlatformPermission('users.activate')
  @Patch('tenants/:id/users/:userId')
  updateTenantUser(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string, @Body() body: unknown) {
    return this.platform.updateTenantUser(id, userId, parse(tenantUserPatchSchema, body), user);
  }

  @RequirePlatformPermission('users.activate')
  @Post('tenants/:id/users/:userId/invitation')
  @HttpCode(204)
  async inviteTenantUser(@Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string) {
    await this.platform.resendTenantInvitation(id, userId);
  }

  // --- Planes -----------------------------------------------------------------------------
  @RequirePlatformPermission('tenants.view')
  @Get('plans')
  plans() {
    return this.billing.listPlans();
  }

  @Roles('SUPERADMIN')
  @Post('plans')
  createPlan(@Body() body: unknown) {
    return this.billing.createPlan(parse(planSchema, body));
  }

  @Roles('SUPERADMIN')
  @Patch('plans/:id')
  updatePlan(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.billing.updatePlan(id, parse(planSchema.omit({ code: true }).partial().strict(), body));
  }

  @RequirePlatformPermission('billing.view')
  // --- Facturación ------------------------------------------------------------------------
  /** Ingresos, MRR, cuentas por cobrar, morosidad y principales deudores. */
  @Get('billing/summary')
  summary() {
    return this.billing.summary();
  }

  @RequirePlatformPermission('billing.view')
  @Get('invoices')
  invoices(@Query() query: unknown) {
    return this.billing.listInvoices(parse(listInvoicesSchema, query));
  }

  @RequirePlatformPermission('billing.view')
  @Get('invoices/:id')
  invoice(@Param('id', ParseUUIDPipe) id: string) {
    return this.billing.getInvoice(id);
  }

  @RequirePlatformPermission('billing.manage')
  @Post('invoices')
  createInvoice(@CurrentUser() user: Principal, @Body() body: unknown) {
    return this.billing.createInvoice(parse(invoiceSchema, body), user.userId);
  }

  /** Factura un mes completo a todas las empresas activas (idempotente). */
  @RequirePlatformPermission('billing.manage')
  @Post('invoices/generate')
  @HttpCode(200)
  generate(@CurrentUser() user: Principal, @Body() body: unknown) {
    const input = parse(z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), dueDays: z.number().int().min(0).max(120).default(15) }), body);
    return this.billing.generateMonth(input.month, input.dueDays, user.userId);
  }

  @RequirePlatformPermission('billing.manage')
  @Post('invoices/:id/issue')
  @HttpCode(200)
  issue(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.billing.issueInvoice(id, parse(z.object({ dueDays: z.number().int().min(0).max(120).default(15) }), body ?? {}).dueDays);
  }

  @RequirePlatformPermission('billing.manage')
  @Post('invoices/:id/void')
  @HttpCode(200)
  void(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.billing.voidInvoice(id, parse(z.object({ reason: z.string().trim().min(3).max(300) }), body).reason);
  }

  /** Marca pagada: registra un pago por el saldo completo. */
  @RequirePlatformPermission('billing.manage')
  @Post('invoices/:id/mark-paid')
  @HttpCode(200)
  markPaid(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(z.object({ method: z.nativeEnum(PaymentMethod).optional(), reference: optionalText(120) }), body ?? {});
    return this.billing.markPaid(id, input, user.userId);
  }

  @RequirePlatformPermission('billing.manage')
  @Post('invoices/:id/payments')
  pay(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.billing.recordPayment(id, parse(paymentSchema, body), user.userId);
  }
}
