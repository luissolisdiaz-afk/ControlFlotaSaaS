import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { ApiError, conflict, notFound } from '../common/api-error';
import { CurrentUser, Roles } from '../common/decorators';
import { PLATFORM_PERMISSIONS, platformPermissionsFor } from '../common/platform-permissions';
import type { Principal } from '../common/principal';
import { serializeUser } from '../common/serialize';
import { optionalText, parse } from '../common/zod';
import { AuthService, unusablePasswordHash } from '../auth/auth.service';
import { TokenService } from '../auth/token.service';
import { PrismaService } from '../prisma/prisma.service';

const permissions = z.array(z.enum(PLATFORM_PERMISSIONS)).max(PLATFORM_PERMISSIONS.length);

const createSchema = z
  .object({
    email: z.string().email().max(254),
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    phone: optionalText(32),
    permissions: permissions.default(['tenants.view', 'tickets.answer']),
  })
  .strict();

const patchSchema = z
  .object({
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    phone: optionalText(32),
    email: z.string().email().max(254),
    permissions,
    isActive: z.boolean(),
    /** SUPERADMIN = convertirlo en administrador de la plataforma; STAFF = quitarle ese rol. */
    role: z.enum(['SUPERADMIN', 'STAFF']),
  })
  .partial()
  .strict();

type PlatformUser = Prisma.UserGetPayload<object>;

function serializeStaff(u: PlatformUser) {
  return { ...serializeUser(u), permissions: [...platformPermissionsFor(u.role, u.permissions)] };
}

/**
 * Equipo interno de la plataforma: el dueño crea perfiles para sus trabajadores (STAFF), les
 * otorga privilegios (activar usuarios, responder tickets, ver empresas o facturación…) y
 * puede convertirlos en administradores (SUPERADMIN) con todos los privilegios.
 */
@Injectable()
export class StaffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
  ) {}

  async list() {
    const rows = await this.prisma.user.findMany({ where: { role: { in: ['SUPERADMIN', 'STAFF'] } }, orderBy: [{ role: 'asc' }, { firstName: 'asc' }] });
    return rows.map(serializeStaff);
  }

  async create(input: z.infer<typeof createSchema>) {
    const email = input.email.trim().toLowerCase();
    if (await this.prisma.user.findUnique({ where: { email }, select: { id: true } })) throw conflict('email_taken');
    const user = await this.prisma.user.create({
      data: {
        role: 'STAFF',
        tenantId: null,
        email,
        passwordHash: await unusablePasswordHash(),
        firstName: input.firstName,
        lastName: input.lastName,
        phone: input.phone,
        permissions: input.permissions,
      },
    });
    // Define su contraseña con el enlace de invitación, como cualquier usuario nuevo.
    await this.auth.sendInvitation(user);
    return serializeStaff(user);
  }

  async update(actor: Principal, id: string, patch: z.infer<typeof patchSchema>) {
    const target = await this.prisma.user.findFirst({ where: { id, role: { in: ['SUPERADMIN', 'STAFF'] } } });
    if (!target) throw notFound();
    const demoting = patch.role === 'STAFF' && target.role === 'SUPERADMIN';
    const deactivating = patch.isActive === false && target.isActive;
    if (id === actor.userId && (demoting || deactivating)) throw new ApiError('cannot_change_self', 409, 'No puedes quitarte el rol ni desactivar tu propia cuenta');
    if ((demoting || deactivating) && target.role === 'SUPERADMIN') {
      const others = await this.prisma.user.count({ where: { role: 'SUPERADMIN', isActive: true, id: { not: id } } });
      if (others === 0) throw new ApiError('last_superadmin', 409, 'Debe quedar al menos un administrador de la plataforma');
    }
    const email = patch.email?.trim().toLowerCase();
    if (email && email !== target.email && (await this.prisma.user.findUnique({ where: { email }, select: { id: true } }))) throw conflict('email_taken');

    const role = patch.role ?? target.role;
    const saved = await this.prisma.user.update({
      where: { id },
      data: {
        firstName: patch.firstName,
        lastName: patch.lastName,
        phone: patch.phone,
        email,
        isActive: patch.isActive,
        role,
        // El administrador tiene todos los privilegios; al bajarlo a staff conserva los que se indiquen.
        permissions: role === 'SUPERADMIN' ? Prisma.DbNull : (patch.permissions ?? (demoting ? ['tenants.view', 'tickets.answer'] : undefined)),
      },
    });
    if (deactivating || patch.role !== undefined) await this.tokens.revokeAllForUser(id);
    return serializeStaff(saved);
  }

  async resendInvitation(id: string) {
    const target = await this.prisma.user.findFirst({ where: { id, role: { in: ['SUPERADMIN', 'STAFF'] }, isActive: true } });
    if (!target) throw notFound();
    await this.auth.sendInvitation(target);
  }
}

@Roles('SUPERADMIN')
@Controller('platform/staff')
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  @Get()
  list() {
    return this.staff.list();
  }

  @Post()
  create(@Body() body: unknown) {
    return this.staff.create(parse(createSchema, body));
  }

  @Patch(':id')
  update(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.staff.update(user, id, parse(patchSchema, body));
  }

  @Post(':id/invitation')
  @HttpCode(204)
  async invite(@Param('id', ParseUUIDPipe) id: string) {
    await this.staff.resendInvitation(id);
  }
}
