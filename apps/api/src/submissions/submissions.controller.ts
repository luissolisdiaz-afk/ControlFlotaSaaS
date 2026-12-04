import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ChecklistKind, ChecklistSubmissionStatus } from '@prisma/client';
import { z } from 'zod';
import { AlertsModule } from '../alerts/alerts.controller';
import { RequireFeature, RequirePermission, Roles, SkipLegalCheck, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { geoFixSchema, isoDateTime, optionalText, parse } from '../common/zod';
import { UploadsModule } from '../uploads/uploads.controller';
import { SubmissionPhotosService } from './photos-zip.service';
import { SubmissionsService } from './submissions.service';

const answerSchema = z
  .object({
    value: z.union([z.string().max(5000), z.number(), z.null()]).optional(),
    comment: z.string().max(2000).optional(),
    photoKeys: z.array(z.string().max(300)).max(10).optional(),
  })
  .strict();

const submitSchema = z.object({
  clientSubmissionId: z.string().uuid(),
  templateId: z.string().uuid(),
  templateVersion: z.number().int().min(1),
  vehicleId: z.string().uuid(),
  kind: z.nativeEnum(ChecklistKind),
  answers: z.record(z.string().max(80), answerSchema).refine((a) => Object.keys(a).length <= 500, 'Demasiadas respuestas'),
  start: geoFixSchema,
  end: geoFixSchema,
  capturedOffline: z.boolean().default(false),
  deviceInfo: z.object({ platform: z.string().max(40), appVersion: z.string().max(40), model: z.string().max(80).optional() }),
  tripId: z.string().uuid().optional(),
});

const listSchema = z.object({
  vehicleId: z.string().uuid().optional(),
  driverId: z.string().uuid().optional(),
  mine: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
  status: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(',') : undefined))
    .pipe(z.array(z.nativeEnum(ChecklistSubmissionStatus)).optional()),
  from: isoDateTime.optional(),
  to: isoDateTime.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

@RequireFeature('checklists')
@Controller('checklist-submissions')
export class SubmissionsController {
  constructor(
    private readonly submissions: SubmissionsService,
    private readonly photos: SubmissionPhotosService,
  ) {}

  /** Envía un checklist (idempotente por clientSubmissionId). SkipLegalCheck: sincroniza datos offline. */
  @Roles('WORKER')
  @SkipLegalCheck()
  @Post()
  @HttpCode(200)
  submit(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.submissions.submit(user, parse(submitSchema, body));
  }

  @Roles('ADMIN', 'SUBADMIN', 'WORKER')
  @RequirePermission('submissions.view')
  @Get()
  list(@TenantUser() user: TenantPrincipal, @Query() query: unknown) {
    return this.submissions.list(user, parse(listSchema, query));
  }

  /** Todas las fotos (y la firma) del checklist en un ZIP, nombradas por sección y pregunta. */
  @Roles('ADMIN', 'SUBADMIN', 'WORKER')
  @RequirePermission('submissions.view')
  @Get(':id/photos.zip')
  async photosZip(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    await this.photos.streamZip(user, id, res);
  }

  @Roles('ADMIN', 'SUBADMIN', 'WORKER')
  @RequirePermission('submissions.view')
  @Get(':id')
  get(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.submissions.get(user, id);
  }

  @Roles('ADMIN', 'SUBADMIN')
  @RequirePermission('submissions.review')
  @Post(':id/review')
  @HttpCode(200)
  review(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.submissions.review(user, id, parse(z.object({ notes: optionalText(2000) }), body ?? {}).notes);
  }
}

@Module({ imports: [AlertsModule, UploadsModule], controllers: [SubmissionsController], providers: [SubmissionsService, SubmissionPhotosService] })
export class SubmissionsModule {}
