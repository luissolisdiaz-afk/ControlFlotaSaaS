import { Body, Controller, Delete, Get, HttpCode, Module, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { z } from 'zod';
import { ApiError } from '../common/api-error';
import { RequireFeature, Roles, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { dateOnly, optionalText, parse, uuid } from '../common/zod';
import { env } from '../config/env';
import { UploadsModule } from '../uploads/uploads.controller';
import { ExpensesService } from './expenses.service';

const CATEGORIES = ['MAINTENANCE', 'REPAIR', 'TIRES', 'PARTS', 'FUEL', 'WASHING', 'TOLLS', 'OTHER'] as const;
const DOC_TYPES = ['FACTURA', 'FACTURA_EXENTA', 'BOLETA', 'NOTA_CREDITO', 'OTHER'] as const;
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Formato YYYY-MM');
const amount = z.number().min(0).max(999_999_999_999).nullable().optional();

const uploadSchema = z.object({
  category: z.enum(CATEGORIES),
  /** Qué es el gasto: obligatorio cuando category = OTHER. */
  categoryDetail: optionalText(120),
  vehicleId: z.preprocess((v) => (v === '' ? null : v), uuid.nullish()).transform((v) => v ?? null),
  /** Cliente final / grupo de un gasto sin vehículo (con vehículo se usa el grupo del vehículo). */
  groupId: z.preprocess((v) => (v === '' ? null : v), uuid.nullish()).transform((v) => v ?? null),
  notes: optionalText(1000),
});

const updateSchema = z
  .object({
    vehicleId: uuid.nullable().optional(),
    groupId: uuid.nullable().optional(),
    category: z.enum(CATEGORIES).optional(),
    categoryDetail: optionalText(120).optional(),
    documentType: z.enum(DOC_TYPES).optional(),
    documentNumber: z.string().trim().regex(/^\d{1,20}$/, 'Solo números').nullable().optional(),
    supplierName: optionalText(200).optional(),
    supplierTaxId: z.string().trim().max(20).nullable().optional(),
    issueDate: dateOnly.nullable().optional(),
    netAmount: amount,
    exemptAmount: amount,
    taxAmount: amount,
    otherTaxesAmount: amount,
    totalAmount: amount,
    notes: optionalText(1000).optional(),
    confirm: z.boolean().optional(),
  })
  .strict();

/** UUID del grupo o `none` (gastos sin grupo). */
const groupFilter = z.union([z.literal('none'), uuid]).optional();

const listSchema = z.object({
  month: month.optional(),
  vehicleId: uuid.optional(),
  groupId: groupFilter,
  /** Solo Admin: gastos de los vehículos de ese supervisor (su zona). */
  supervisorId: uuid.optional(),
  uploadedById: uuid.optional(),
  status: z.enum(['PENDING_REVIEW', 'SUBMITTED', 'CONFIRMED', 'REJECTED']).optional(),
  /** true = solo las que quien consulta puede aprobar ahora. */
  approvable: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  /** true = solo las mías, de todos los meses si no viene `month` (historial con su estado). */
  mine: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

const summarySchema = z.object({
  months: z.coerce.number().int().min(1).max(24).default(12),
  month: month.optional(),
  uploadedById: uuid.optional(),
  groupId: groupFilter,
  supervisorId: uuid.optional(),
  /** Un solo móvil: para bajar al detalle cuando el gasto sube. */
  vehicleId: uuid.optional(),
});

const approveSchema = updateSchema.omit({ confirm: true });
const rejectSchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();
const accessSchema = z.object({ enabled: z.boolean() }).strict();

/**
 * Rendición de gastos: boletas y facturas (PDF o foto) que suben el Admin, el supervisor y los
 * conductores autorizados. El gasto del supervisor lo aprueba el Admin; el del conductor, su
 * supervisor. Reglas en `expense-rules.ts`.
 */
@RequireFeature('expenses')
@Controller('expenses')
@Roles('ADMIN', 'SUBADMIN', 'WORKER')
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

  /** multipart: `file` (PDF o foto) + `category` + `categoryDetail?` (obligatorio con OTHER) + `vehicleId?` + `notes?` → borrador (del PDF se leen los montos). */
  @Post()
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: env().UPLOAD_MAX_BYTES, files: 1, fields: 10 } }))
  upload(@TenantUser() user: TenantPrincipal, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: unknown) {
    const input = parse(uploadSchema, body);
    if (!file) throw new ApiError('file_required', 422);
    return this.expenses.upload(user, file, input);
  }

  @Get()
  list(@TenantUser() user: TenantPrincipal, @Query() q: unknown) {
    return this.expenses.list(user, parse(listSchema, q));
  }

  /** Gasto por mes (neto, IVA y total), por categoría, vehículo, grupo / cliente final y supervisor. `?groupId=` acota a un cliente. */
  @Get('summary')
  summary(@TenantUser() user: TenantPrincipal, @Query() q: unknown) {
    return this.expenses.summary(user, parse(summarySchema, q));
  }

  /** ZIP con los PDF del mes y un resumen.csv. */
  @Get('export.zip')
  async exportZip(@TenantUser() user: TenantPrincipal, @Query() q: unknown, @Res() res: Response) {
    const { month: m, uploadedById, groupId } = parse(z.object({ month, uploadedById: uuid.optional(), groupId: groupFilter }), q);
    await this.expenses.streamMonthZip(user, m, res, uploadedById, groupId);
  }

  /** Conductores del alcance y si pueden rendir gastos desde su app. */
  @Get('drivers')
  @Roles('ADMIN', 'SUBADMIN')
  drivers(@TenantUser() user: TenantPrincipal) {
    return this.expenses.listDrivers(user);
  }

  /** El supervisor (o el Admin) habilita o quita la rendición de gastos a un conductor. */
  @Put('drivers/:id')
  @Roles('ADMIN', 'SUBADMIN')
  setDriverAccess(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.expenses.setDriverAccess(user, id, parse(accessSchema, body).enabled);
  }

  @Get(':id')
  get(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.expenses.get(user, id);
  }

  /** Corrige los datos y/o la envía a aprobación (`confirm: true`). */
  @Patch(':id')
  update(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.expenses.update(user, id, parse(updateSchema, body));
  }

  /** Aprueba (con correcciones opcionales en el cuerpo): desde aquí suma al gasto. */
  @Post(':id/approve')
  @HttpCode(200)
  @Roles('ADMIN', 'SUBADMIN')
  approve(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.expenses.approve(user, id, parse(approveSchema, body ?? {}));
  }

  /** Rechaza con motivo: vuelve a quien la subió para corregirla. */
  @Post(':id/reject')
  @HttpCode(200)
  @Roles('ADMIN', 'SUBADMIN')
  reject(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.expenses.reject(user, id, parse(rejectSchema, body).reason);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    await this.expenses.remove(user, id);
  }
}

@Module({ imports: [UploadsModule], controllers: [ExpensesController], providers: [ExpensesService], exports: [ExpensesService] })
export class ExpensesModule {}
