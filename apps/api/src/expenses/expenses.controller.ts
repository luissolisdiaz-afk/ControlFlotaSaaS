import { Body, Controller, Delete, Get, HttpCode, Module, Param, ParseUUIDPipe, Patch, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { z } from 'zod';
import { ApiError } from '../common/api-error';
import { Roles, TenantUser } from '../common/decorators';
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
  status: z.enum(['PENDING_REVIEW', 'CONFIRMED']).optional(),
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

/**
 * Facturas de gastos (mantención, reparaciones, neumáticos…) que suben el supervisor y el
 * admin en PDF. El supervisor ve solo las suyas; el admin, las de toda la empresa.
 */
@Controller('expenses')
@Roles('ADMIN', 'SUBADMIN')
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

  /** multipart: `file` (PDF) + `category` + `vehicleId?` + `notes?` → factura leída, por revisar. */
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

  @Get(':id')
  get(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.expenses.get(user, id);
  }

  /** Corrige los datos leídos y/o confirma (`confirm: true`). */
  @Patch(':id')
  update(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.expenses.update(user, id, parse(updateSchema, body));
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    await this.expenses.remove(user, id);
  }
}

@Module({ imports: [UploadsModule], controllers: [ExpensesController], providers: [ExpensesService] })
export class ExpensesModule {}
