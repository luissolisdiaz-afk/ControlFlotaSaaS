import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission, Roles, TenantUser } from '../common/decorators';
import { SUBADMIN_PERMISSIONS, type TenantPrincipal } from '../common/principal';
import { dateOnly, optionalText, parse } from '../common/zod';
import { UsersService } from './users.service';

const userSchema = z.object({
  role: z.enum(['SUBADMIN', 'WORKER']),
  email: z.string().email().max(254),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  phone: optionalText(32),
  nationalId: optionalText(40),
  locale: z.enum(['es', 'en', 'pt']).default('es'),
  driverLicenseNumber: optionalText(40),
  driverLicenseClass: optionalText(20),
  driverLicenseExpiresAt: dateOnly.nullish().transform((v) => v ?? null),
  /** Solo SUBADMIN. NULL = usa los permisos por defecto de la empresa. */
  permissions: z.array(z.enum(SUBADMIN_PERMISSIONS)).max(SUBADMIN_PERMISSIONS.length).nullish().transform((v) => v ?? null),
  /** Solo SUBADMIN. NULL = ve todos los vehículos, incluidos los que se creen después. */
  vehicleScope: z.array(z.string().uuid()).max(5000).nullish().transform((v) => v ?? null),
  /** Solo SUBADMIN. NULL = maneja todos los conductores, incluidos los que se creen después. */
  driverScope: z.array(z.string().uuid()).max(5000).nullish().transform((v) => v ?? null),
  /** Solo SUBADMIN. Grupos (cliente final / zona) que maneja; ve todos sus vehículos. NULL = sin restricción por grupo. */
  groupScope: z.array(z.string().uuid()).max(500).nullish().transform((v) => v ?? null),
});

const patchSchema = userSchema.partial().extend({ isActive: z.boolean().optional() }).strict();

@Roles('ADMIN', 'SUBADMIN')
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  list(@TenantUser() user: TenantPrincipal) {
    return this.users.list(user);
  }

  /** Solo el Admin da de alta usuarios (supervisores y conductores). */
  @Roles('ADMIN')
  @Post()
  create(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.users.create(user, parse(userSchema, body));
  }

  @RequirePermission('users.write')
  @Patch(':id')
  update(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.users.update(user, id, parse(patchSchema, body));
  }

  @RequirePermission('users.write')
  @Post(':id/invitation')
  @HttpCode(204)
  async invite(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    await this.users.resendInvitation(user, id);
  }
}
