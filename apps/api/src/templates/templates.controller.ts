import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ChecklistKind, VehicleType } from '@prisma/client';
import { z } from 'zod';
import { CurrentUser, RequireFeature, RequirePermission, Roles } from '../common/decorators';
import type { Principal } from '../common/principal';
import { optionalText, parse } from '../common/zod';
import { TemplatesService } from './templates.service';

const templateInput = z.object({
  name: z.string().trim().min(2).max(160),
  description: optionalText(2000),
  kind: z.nativeEnum(ChecklistKind).default('PRE_TRIP'),
  vehicleTypes: z.array(z.nativeEnum(VehicleType)).max(20).default([]),
  schema: z.unknown(),
});

@RequireFeature('checklists')
@Controller('checklist-templates')
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  @Roles('SUPERADMIN', 'ADMIN', 'SUBADMIN')
  @Get()
  list(@CurrentUser() user: Principal, @Query('scope') scope?: string) {
    return this.templates.list(user, scope === 'global' ? 'global' : 'tenant');
  }

  @Get(':id')
  get(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.templates.get(user, id);
  }

  @Roles('SUPERADMIN', 'ADMIN', 'SUBADMIN')
  @RequirePermission('templates.write')
  @Post()
  create(@CurrentUser() user: Principal, @Body() body: unknown) {
    return this.templates.create(user, parse(templateInput, body));
  }

  @Roles('SUPERADMIN', 'ADMIN', 'SUBADMIN')
  @RequirePermission('templates.write')
  @Patch(':id')
  update(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.templates.update(user, id, parse(templateInput, body));
  }

  @Roles('SUPERADMIN', 'ADMIN', 'SUBADMIN')
  @RequirePermission('templates.write')
  @Post(':id/clone')
  clone(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.templates.clone(user, id);
  }

  @Roles('SUPERADMIN', 'ADMIN', 'SUBADMIN')
  @RequirePermission('templates.write')
  @Post(':id/publish')
  @HttpCode(200)
  publish(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.templates.publish(user, id);
  }

  @Roles('SUPERADMIN', 'ADMIN')
  @Post(':id/archive')
  @HttpCode(200)
  archive(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.templates.archive(user, id);
  }
}

@Module({ controllers: [TemplatesController], providers: [TemplatesService], exports: [TemplatesService] })
export class TemplatesModule {}
