import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Put, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { PaymentProofStatus } from '@prisma/client';
import { memoryStorage } from 'multer';
import { z } from 'zod';
import { AllowSuspendedTenant, CurrentUser, RequirePlatformPermission, Roles, TenantUser } from '../common/decorators';
import type { Principal, TenantPrincipal } from '../common/principal';
import { dateOnly, optionalText, parse } from '../common/zod';
import { env } from '../config/env';
import { PlatformModule } from '../platform/platform.module';
import { UploadsModule } from '../uploads/uploads.controller';
import { PaymentProofsService } from './payment-proofs.service';
import { PaymentSettingsService } from './payment-settings.service';

const submitSchema = z.object({
  amount: z.coerce.number().positive().max(1e11),
  paidOn: dateOnly,
  reference: optionalText(120),
  notes: optionalText(500),
});

const confirmSchema = z
  .object({
    amount: z.number().positive().max(1e11).optional(),
    paidOn: dateOnly.optional(),
    reference: optionalText(120).optional(),
    note: optionalText(500).optional(),
  })
  .strict();

const listSchema = z.object({
  status: z.nativeEnum(PaymentProofStatus).optional(),
  tenantId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const bankSchema = z
  .object({
    enabled: z.boolean(),
    bankName: z.string().trim().min(2).max(80),
    accountType: z.string().trim().min(2).max(40),
    accountNumber: z.string().trim().min(3).max(40),
    holderName: z.string().trim().min(2).max(120),
    holderTaxId: z.string().trim().min(3).max(20),
    email: z.string().trim().email().max(254).nullish().or(z.literal('')).transform((v) => v || null),
    instructions: optionalText(500),
  })
  .strict();

/**
 * Portal de pago de la empresa cliente (solo ADMIN). Funciona aunque la empresa esté
 * suspendida por no pago, para que pueda ver lo que debe y pagar.
 */
@Roles('ADMIN')
@AllowSuspendedTenant()
@Controller('billing')
export class BillingPortalController {
  constructor(private readonly proofs: PaymentProofsService) {}

  /** Deuda, facturas, comprobantes, datos para transferir y estado del pago en línea. */
  @Get()
  portal(@TenantUser() user: TenantPrincipal) {
    return this.proofs.portal(user.tenantId);
  }

  /** Comprobante de transferencia (multipart: `file` + amount, paidOn, reference?, notes?). Queda por confirmar. */
  @Post('invoices/:id/proofs')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: env().UPLOAD_MAX_BYTES, files: 1, fields: 10 } }))
  submit(
    @TenantUser() user: TenantPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: unknown,
  ) {
    return this.proofs.submit(user.tenantId, user.userId, id, file, parse(submitSchema, body));
  }

  @Post('proofs/:id/cancel')
  @HttpCode(200)
  cancel(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.proofs.cancel(user.tenantId, id);
  }

  @Get('proofs/:id/file')
  file(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.proofs.fileUrl(id, user.tenantId);
  }
}

/**
 * Bandeja de comprobantes "por confirmar" (dueño y staff con billing.view / billing.manage)
 * y datos bancarios (solo el dueño).
 */
@Roles('SUPERADMIN', 'STAFF')
@Controller('platform')
export class PaymentProofsAdminController {
  constructor(
    private readonly proofs: PaymentProofsService,
    private readonly settings: PaymentSettingsService,
  ) {}

  @RequirePlatformPermission('billing.view')
  @Get('payment-proofs')
  list(@Query() q: unknown) {
    return this.proofs.list(parse(listSchema, q));
  }

  @RequirePlatformPermission('billing.view')
  @Get('payment-proofs/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.proofs.get(id);
  }

  @RequirePlatformPermission('billing.view')
  @Get('payment-proofs/:id/file')
  file(@Param('id', ParseUUIDPipe) id: string) {
    return this.proofs.fileUrl(id);
  }

  /** Confirma: registra el pago (por el monto declarado o el corregido) en la factura. */
  @RequirePlatformPermission('billing.manage')
  @Post('payment-proofs/:id/confirm')
  @HttpCode(200)
  confirm(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.proofs.confirm(id, parse(confirmSchema, body ?? {}), user.userId);
  }

  @RequirePlatformPermission('billing.manage')
  @Post('payment-proofs/:id/reject')
  @HttpCode(200)
  reject(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.proofs.reject(id, parse(z.object({ reason: z.string().trim().min(3).max(500) }).strict(), body).reason, user.userId);
  }

  /** Cuenta bancaria que ven las empresas en su portal de pago (null si nunca se configuró). */
  @Roles('SUPERADMIN')
  @Get('settings/bank-transfer')
  bank() {
    return this.settings.bankTransfer();
  }

  @Roles('SUPERADMIN')
  @Put('settings/bank-transfer')
  saveBank(@CurrentUser() user: Principal, @Body() body: unknown) {
    return this.settings.saveBankTransfer(parse(bankSchema, body), user.userId);
  }
}

@Module({
  imports: [PlatformModule, UploadsModule],
  controllers: [BillingPortalController, PaymentProofsAdminController],
  providers: [PaymentProofsService, PaymentSettingsService],
})
export class BillingPortalModule {}
