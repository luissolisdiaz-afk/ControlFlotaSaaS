import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { RequireFeature, Roles, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { dateOnly, optionalText, parse, uuid } from '../common/zod';
import { RENEWABLE_DOCUMENT_TYPES } from './prt-rules';
import { RenewalsService } from './renewals.service';

const createSchema = z
  .object({
    vehicleId: uuid,
    type: z.enum(RENEWABLE_DOCUMENT_TYPES),
    /** Claves devueltas por POST /uploads con kind=DOCUMENT (certificado, reverso, oblea…). */
    fileKeys: z.array(z.string().min(1).max(200)).min(1).max(4),
    issuedAt: dateOnly,
    expiresAt: dateOnly,
    number: optionalText(80),
  })
  .strict();

const approveSchema = z
  .object({
    expiresAt: dateOnly.optional(),
    issuedAt: dateOnly.optional(),
    number: optionalText(80).optional(),
    note: optionalText(500).optional(),
  })
  .strict();

const rejectSchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();

const listSchema = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']).optional(),
  vehicleId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

/**
 * Renovación de documentos del vehículo.
 * - Conductor: sube la renovación de un vehículo asignado (POST) y ve / retira las suyas.
 * - Supervisor (con "documents.review" y el vehículo en su alcance) y Admin: revisan y deciden.
 */
@RequireFeature('documents')
@Controller('document-renewals')
export class RenewalsController {
  constructor(private readonly renewals: RenewalsService) {}

  @Roles('ADMIN', 'SUBADMIN', 'WORKER')
  @Get()
  list(@TenantUser() user: TenantPrincipal, @Query() q: unknown) {
    return this.renewals.list(user, parse(listSchema, q));
  }

  @Roles('ADMIN', 'SUBADMIN', 'WORKER')
  @Get(':id')
  get(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.renewals.get(user, id);
  }

  @Roles('WORKER')
  @Post()
  create(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.renewals.create(user, parse(createSchema, body));
  }

  /** Aprueba: el vencimiento del vehículo pasa a la fecha aprobada (la del conductor o la corregida). */
  @Roles('ADMIN', 'SUBADMIN')
  @Post(':id/approve')
  @HttpCode(200)
  approve(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.renewals.approve(user, id, parse(approveSchema, body ?? {}));
  }

  @Roles('ADMIN', 'SUBADMIN')
  @Post(':id/reject')
  @HttpCode(200)
  reject(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.renewals.reject(user, id, parse(rejectSchema, body).reason);
  }

  @Roles('WORKER')
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.renewals.cancel(user, id);
  }
}

@Module({ controllers: [RenewalsController], providers: [RenewalsService], exports: [RenewalsService] })
export class RenewalsModule {}
