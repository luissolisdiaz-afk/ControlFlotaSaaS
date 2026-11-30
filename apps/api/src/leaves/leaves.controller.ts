import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Roles, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { dateOnly, optionalText, parse, uuid } from '../common/zod';
import { SubstitutionsModule } from '../supervisors/substitutions.controller';
import { UploadsModule } from '../uploads/uploads.controller';
import { LEAVE_KINDS, LEAVE_STATUSES } from './leave-rules';
import { LeavesService } from './leaves.service';

const fileKey = z.string().min(1).max(200);

const createSchema = z
  .object({
    kind: z.enum(LEAVE_KINDS),
    startsOn: dateOnly,
    endsOn: dateOnly,
    fileKey: fileKey.nullish().transform((v) => v ?? null),
    folio: optionalText(40),
    note: optionalText(500),
    userId: uuid.nullish().transform((v) => v ?? null),
  })
  .strict();

const bool = z.preprocess((v) => (v === 'true' || v === '1' ? true : v === 'false' || v === '0' ? false : v), z.boolean().optional());

const listSchema = z.object({
  status: z.enum(LEAVE_STATUSES).optional(),
  userId: uuid.optional(),
  mine: bool,
  toReview: bool,
  from: dateOnly.optional(),
  to: dateOnly.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

const approveSchema = z.object({ note: optionalText(500), substituteId: uuid.nullish() }).strict();
const rejectSchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();

/**
 * Vacaciones y licencias médicas de conductores y supervisores.
 * - POST /leave-requests/extract: lee la licencia (PDF) para autorrellenar; foto = a mano.
 * - POST /leave-requests: solicitar (propia) o registrar en nombre de otro (`userId`, queda aprobada).
 * - approve / reject: supervisor (sus conductores) o gerente (todos, incluidos supervisores).
 * - cancel: quien la pidió (antes de empezar) o quien aprueba (también "terminar hoy").
 */
@Controller('leave-requests')
@Roles('ADMIN', 'SUBADMIN', 'WORKER')
export class LeavesController {
  constructor(private readonly leaves: LeavesService) {}

  @Get()
  list(@TenantUser() user: TenantPrincipal, @Query() q: unknown) {
    return this.leaves.list(user, parse(listSchema, q));
  }

  /** Ausencia aprobada en curso o próxima del usuario (o null). */
  @Get('current')
  current(@TenantUser() user: TenantPrincipal) {
    return this.leaves.currentFor(user);
  }

  @Post('extract')
  @HttpCode(200)
  extract(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.leaves.extract(user, parse(z.object({ fileKey }).strict(), body).fileKey);
  }

  @Get(':id')
  get(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.leaves.get(user, id);
  }

  @Post()
  create(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.leaves.create(user, parse(createSchema, body));
  }

  @Roles('ADMIN', 'SUBADMIN')
  @Post(':id/approve')
  @HttpCode(200)
  approve(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.leaves.approve(user, id, parse(approveSchema, body ?? {}));
  }

  @Roles('ADMIN', 'SUBADMIN')
  @Post(':id/reject')
  @HttpCode(200)
  reject(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.leaves.reject(user, id, parse(rejectSchema, body).reason);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.leaves.cancel(user, id);
  }
}

@Module({ imports: [UploadsModule, SubstitutionsModule], controllers: [LeavesController], providers: [LeavesService], exports: [LeavesService] })
export class LeavesModule {}
