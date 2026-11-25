import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthService, unusablePasswordHash } from '../auth/auth.service';
import { TokenService } from '../auth/token.service';
import { conflict, forbidden, notFound, unprocessable } from '../common/api-error';
import type { TenantPrincipal } from '../common/principal';
import { serializeUser } from '../common/serialize';
import { PrismaService } from '../prisma/prisma.service';

export interface UserInput {
  role: 'SUBADMIN' | 'WORKER';
  email: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  nationalId: string | null;
  locale: 'es' | 'en' | 'pt';
  driverLicenseNumber: string | null;
  driverLicenseClass: string | null;
  driverLicenseExpiresAt: string | null;
  permissions: string[] | null;
  vehicleScope: string[] | null;
}

const toDate = (d: string | null | undefined) => (d === undefined ? undefined : d === null ? null : new Date(`${d}T00:00:00Z`));

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
  ) {}

  async list(tenantId: string) {
    const users = await this.prisma.user.findMany({ where: { tenantId }, orderBy: [{ role: 'asc' }, { lastName: 'asc' }] });
    return users.map(serializeUser);
  }

  /**
   * Permisos y alcance por vehículo: solo los define el Admin y solo aplican al SUBADMIN.
   * Devuelve los valores a guardar (Prisma.DbNull = "usar el valor por defecto").
   */
  private async scopeData(actor: TenantPrincipal, role: string, input: Partial<UserInput>) {
    const touched = input.permissions !== undefined || input.vehicleScope !== undefined;
    if (touched && actor.role !== 'ADMIN') throw forbidden();
    if (role !== 'SUBADMIN') return { permissions: Prisma.DbNull, vehicleScope: Prisma.DbNull };
    const out: { permissions?: Prisma.InputJsonValue | typeof Prisma.DbNull; vehicleScope?: Prisma.InputJsonValue | typeof Prisma.DbNull } = {};
    if (input.permissions !== undefined) out.permissions = input.permissions ?? Prisma.DbNull;
    if (input.vehicleScope !== undefined) {
      if (input.vehicleScope) {
        const ids = [...new Set(input.vehicleScope)];
        const found = await this.prisma.vehicle.count({ where: { tenantId: actor.tenantId, id: { in: ids } } });
        if (found !== ids.length) throw unprocessable('invalid_vehicle_scope');
        out.vehicleScope = ids;
      } else out.vehicleScope = Prisma.DbNull;
    }
    return out;
  }

  async create(actor: TenantPrincipal, { permissions, vehicleScope, ...input }: UserInput) {
    // El Subadmin solo puede crear trabajadores.
    if (actor.role === 'SUBADMIN' && input.role !== 'WORKER') throw forbidden();
    const scope = await this.scopeData(actor, input.role, { permissions, vehicleScope });
    const email = input.email.trim().toLowerCase();
    const passwordHash = await unusablePasswordHash();

    const user = await this.prisma.$transaction(async (tx) => {
      // Bloquea la fila del tenant: dos altas simultáneas no pueden superar el límite del plan.
      const [tenant] = await tx.$queryRaw<{ max_users: number }[]>`SELECT max_users FROM tenants WHERE id = ${actor.tenantId}::uuid FOR UPDATE`;
      const active = await tx.user.count({ where: { tenantId: actor.tenantId, isActive: true } });
      if (!tenant || active >= tenant.max_users) throw conflict('user_limit_reached');
      try {
        return await tx.user.create({
          data: {
            ...input,
            ...scope,
            email,
            tenantId: actor.tenantId,
            passwordHash,
            driverLicenseExpiresAt: toDate(input.driverLicenseExpiresAt),
          },
        });
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('email_taken');
        throw e;
      }
    });
    await this.auth.sendInvitation(user);
    return serializeUser(user);
  }

  async update(actor: TenantPrincipal, id: string, { permissions, vehicleScope, ...patch }: Partial<UserInput> & { isActive?: boolean }) {
    const target = await this.prisma.user.findFirst({ where: { id, tenantId: actor.tenantId } });
    if (!target) throw notFound();
    // Nadie modifica a un Admin desde aquí; el Subadmin solo gestiona trabajadores.
    if (target.role === 'ADMIN') throw forbidden();
    if (actor.role === 'SUBADMIN' && (target.role !== 'WORKER' || (patch.role && patch.role !== 'WORKER'))) throw forbidden();

    const scope = await this.scopeData(actor, patch.role ?? target.role, { permissions, vehicleScope });
    const reactivating = patch.isActive === true && !target.isActive;
    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        if (reactivating) {
          const [tenant] = await tx.$queryRaw<{ max_users: number }[]>`SELECT max_users FROM tenants WHERE id = ${actor.tenantId}::uuid FOR UPDATE`;
          const active = await tx.user.count({ where: { tenantId: actor.tenantId, isActive: true } });
          if (!tenant || active >= tenant.max_users) throw conflict('user_limit_reached');
        }
        if (patch.isActive === false) {
          // Un conductor desactivado deja de tener vehículos asignados.
          await tx.vehicleAssignment.updateMany({ where: { tenantId: actor.tenantId, driverId: id, unassignedAt: null }, data: { unassignedAt: new Date() } });
        }
        return tx.user.update({
          where: { id },
          data: {
            ...patch,
            ...scope,
            email: patch.email?.trim().toLowerCase(),
            driverLicenseExpiresAt: toDate(patch.driverLicenseExpiresAt),
          },
        });
      });
      if (patch.isActive === false) await this.tokens.revokeAllForUser(id);
      return serializeUser(updated);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('email_taken');
      throw e;
    }
  }

  /** Reenvía la invitación (por si el correo se perdió o el enlace caducó). */
  async resendInvitation(actor: TenantPrincipal, id: string) {
    const target = await this.prisma.user.findFirst({ where: { id, tenantId: actor.tenantId, isActive: true } });
    if (!target) throw notFound();
    if (actor.role === 'SUBADMIN' && target.role !== 'WORKER') throw forbidden();
    await this.auth.sendInvitation(target);
  }
}
