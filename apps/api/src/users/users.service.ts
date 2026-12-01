import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthService, unusablePasswordHash } from '../auth/auth.service';
import { TokenService } from '../auth/token.service';
import { ApiError, conflict, forbidden, notFound, unprocessable } from '../common/api-error';
import { AuditService } from '../audit/audit.service';
import { canSeeDriver, driverFilter, type TenantPrincipal } from '../common/principal';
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
  driverScope: string[] | null;
  groupScope: string[] | null;
}

type ScopeInput = Pick<Partial<UserInput>, 'permissions' | 'vehicleScope' | 'driverScope' | 'groupScope'>;
type JsonOrNull = Prisma.InputJsonValue | typeof Prisma.DbNull;

const toDate = (d: string | null | undefined) => (d === undefined ? undefined : d === null ? null : new Date(`${d}T00:00:00Z`));

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
  ) {}

  /** El supervisor ve al equipo de gestión y solo los conductores de su alcance. */
  async list(actor: TenantPrincipal) {
    const drivers = driverFilter(actor);
    const users = await this.prisma.user.findMany({
      where: { tenantId: actor.tenantId, ...(drivers ? { OR: [{ role: { not: 'WORKER' } }, { id: drivers }] } : {}) },
      orderBy: [{ role: 'asc' }, { lastName: 'asc' }],
    });
    return users.map(serializeUser);
  }

  /**
   * Permisos y alcance (vehículos y conductores): solo los define el Admin y solo aplican
   * al SUBADMIN. Devuelve los valores a guardar (Prisma.DbNull = "todos" / "por defecto").
   */
  private async scopeData(actor: TenantPrincipal, role: string, input: ScopeInput) {
    const touched = input.permissions !== undefined || input.vehicleScope !== undefined || input.driverScope !== undefined || input.groupScope !== undefined;
    if (touched && actor.role !== 'ADMIN') throw forbidden();
    if (role !== 'SUBADMIN') return { permissions: Prisma.DbNull, vehicleScope: Prisma.DbNull, driverScope: Prisma.DbNull, groupScope: Prisma.DbNull };
    const out: { permissions?: JsonOrNull; vehicleScope?: JsonOrNull; driverScope?: JsonOrNull; groupScope?: JsonOrNull } = {};
    if (input.permissions !== undefined) out.permissions = input.permissions ?? Prisma.DbNull;
    if (input.vehicleScope !== undefined) {
      if (input.vehicleScope) {
        const ids = [...new Set(input.vehicleScope)];
        const found = await this.prisma.vehicle.count({ where: { tenantId: actor.tenantId, id: { in: ids } } });
        if (found !== ids.length) throw unprocessable('invalid_vehicle_scope');
        out.vehicleScope = ids;
      } else out.vehicleScope = Prisma.DbNull;
    }
    if (input.driverScope !== undefined) {
      if (input.driverScope) {
        const ids = [...new Set(input.driverScope)];
        const found = await this.prisma.user.count({ where: { tenantId: actor.tenantId, role: 'WORKER', id: { in: ids } } });
        if (found !== ids.length) throw unprocessable('invalid_driver_scope');
        out.driverScope = ids;
      } else out.driverScope = Prisma.DbNull;
    }
    if (input.groupScope !== undefined) {
      if (input.groupScope) {
        const ids = [...new Set(input.groupScope)];
        const found = await this.prisma.vehicleGroup.count({ where: { tenantId: actor.tenantId, archivedAt: null, id: { in: ids } } });
        if (found !== ids.length) throw unprocessable('invalid_group_scope');
        out.groupScope = ids;
      } else out.groupScope = Prisma.DbNull;
    }
    return out;
  }

  /** Deja constancia de los cambios de alcance/permisos de un supervisor. */
  private async auditScope(actor: TenantPrincipal, user: { id: string; role: string; firstName: string; lastName: string }, before: ScopeInput | null, input: ScopeInput, db?: Prisma.TransactionClient) {
    if (user.role !== 'SUBADMIN') return;
    const after: Record<string, Prisma.InputJsonValue | null> = {};
    const prev: Record<string, Prisma.InputJsonValue | null> = {};
    for (const k of ['permissions', 'vehicleScope', 'driverScope', 'groupScope'] as const) {
      if (input[k] === undefined) continue;
      const was = before?.[k] ?? null;
      const now = input[k] ?? null;
      if (JSON.stringify(was) === JSON.stringify(now)) continue;
      prev[k] = was;
      after[k] = now;
    }
    if (!Object.keys(after).length) return;
    await this.audit.log(
      { tenantId: actor.tenantId, actorId: actor.userId, action: 'user.scope_changed', entityType: 'user', entityId: user.id, data: { name: `${user.firstName} ${user.lastName}`, before: prev, after } },
      db,
    );
  }

  async create(actor: TenantPrincipal, { permissions, vehicleScope, driverScope, groupScope, ...input }: UserInput) {
    // Altas: exclusivas del Admin de la empresa (el controlador ya lo exige).
    if (actor.role !== 'ADMIN') throw forbidden();
    const scope = await this.scopeData(actor, input.role, { permissions, vehicleScope, driverScope, groupScope });
    const email = input.email.trim().toLowerCase();
    const passwordHash = await unusablePasswordHash();

    const user = await this.prisma.$transaction(async (tx) => {
      // Bloquea la fila del tenant: dos altas simultáneas no pueden superar el límite del plan.
      const [tenant] = await tx.$queryRaw<{ max_users: number }[]>`SELECT max_users FROM tenants WHERE id = ${actor.tenantId}::uuid FOR UPDATE`;
      const active = await tx.user.count({ where: { tenantId: actor.tenantId, isActive: true } });
      if (!tenant || active >= tenant.max_users) throw conflict('user_limit_reached');
      try {
        const created = await tx.user.create({
          data: {
            ...input,
            ...scope,
            email,
            tenantId: actor.tenantId,
            passwordHash,
            driverLicenseExpiresAt: toDate(input.driverLicenseExpiresAt),
          },
        });
        await this.audit.log(
          { tenantId: actor.tenantId, actorId: actor.userId, action: 'user.created', entityType: 'user', entityId: created.id, data: { name: `${created.firstName} ${created.lastName}`, role: created.role } },
          tx,
        );
        await this.auditScope(actor, created, null, { permissions, vehicleScope, driverScope, groupScope }, tx);
        return created;
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('email_taken');
        throw e;
      }
    });
    await this.auth.sendInvitation(user);
    return serializeUser(user);
  }

  async update(actor: TenantPrincipal, id: string, { permissions, vehicleScope, driverScope, groupScope, ...patch }: Partial<UserInput> & { isActive?: boolean }) {
    const target = await this.prisma.user.findFirst({ where: { id, tenantId: actor.tenantId } });
    if (!target) throw notFound();
    // Nadie modifica a un Admin desde aquí. El supervisor solo edita los datos de los
    // conductores de su alcance: no cambia roles ni activa/desactiva cuentas.
    if (target.role === 'ADMIN') throw forbidden();
    if (actor.role === 'SUBADMIN') {
      if (target.role !== 'WORKER' || !canSeeDriver(actor, target.id)) throw notFound();
      if ((patch.role && patch.role !== 'WORKER') || patch.isActive !== undefined) throw forbidden();
      // Sí puede cambiar el correo de los conductores de su alcance. Su propio correo
      // nunca pasa por aquí (no es WORKER): solo el gerente (Admin) se lo cambia.
    }
    const newEmail = patch.email?.trim().toLowerCase();
    const emailChanged = newEmail !== undefined && newEmail !== target.email;

    const scope = await this.scopeData(actor, patch.role ?? target.role, { permissions, vehicleScope, driverScope, groupScope });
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
        const saved = await tx.user.update({
          where: { id },
          data: {
            ...patch,
            ...scope,
            email: patch.email?.trim().toLowerCase(),
            driverLicenseExpiresAt: toDate(patch.driverLicenseExpiresAt),
          },
        });
        const before = { permissions: target.permissions, vehicleScope: target.vehicleScope, driverScope: target.driverScope, groupScope: target.groupScope } as ScopeInput;
        await this.auditScope(actor, saved, before, { permissions, vehicleScope, driverScope, groupScope }, tx);
        if (emailChanged) {
          await this.audit.log(
            { tenantId: actor.tenantId, actorId: actor.userId, action: 'user.email_changed', entityType: 'user', entityId: id, data: { name: `${saved.firstName} ${saved.lastName}`, before: target.email, after: saved.email } },
            tx,
          );
        }
        return saved;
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
    if (actor.role === 'SUBADMIN' && (target.role !== 'WORKER' || !canSeeDriver(actor, target.id))) throw notFound();
    await this.auth.sendInvitation(target);
  }
}
