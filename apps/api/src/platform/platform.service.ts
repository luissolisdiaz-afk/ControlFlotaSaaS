import { Injectable } from '@nestjs/common';
import { featureOverridesOf as effectiveOverrides, normalizeOverrides, type FeatureOverrides } from '../common/features';
import { Prisma, type Tenant } from '@prisma/client';
import { ApiError, conflict, notFound } from '../common/api-error';
import { serializeTenant, serializeUser } from '../common/serialize';
import type { Principal } from '../common/principal';
import { AuditService } from '../audit/audit.service';
import { AuthService, unusablePasswordHash } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { exportPartsOf } from '../tenant/data-retention.service';
import { StorageService } from '../uploads/storage.service';
import { BillingService } from './billing.service';
import { cloneGlobalTemplates, slugify } from './tenant-provisioning';

const DAY_MS = 86_400_000;

/** Días de demo que quedan (redondeo hacia arriba: vence hoy = 0). */
export function demoDaysLeft(trialEndsAt: Date | null, now = new Date()): number | null {
  return trialEndsAt ? Math.max(0, Math.ceil((trialEndsAt.getTime() - now.getTime()) / DAY_MS)) : null;
}

export interface TenantFieldsInput {
  name: string;
  legalName: string | null;
  taxId: string | null;
  countryCode: string;
  plan: string;
  maxVehicles?: number;
  maxUsers?: number;
  defaultLocale: 'es' | 'en' | 'pt';
  timezone: string;
  distanceUnit: 'KM' | 'MI';
  volumeUnit: 'LITERS' | 'GALLONS';
  vehicleIdentifierLabel: string;
  features?: FeatureOverrides;
}

export interface CreateTenantInput extends TenantFieldsInput {
  kind: 'DEMO' | 'PLAN';
  demoDays?: number;
  adminEmail: string;
  adminFirstName: string;
  adminLastName: string;
  adminPhone?: string | null;
}

export type UpdateTenantInput = Partial<TenantFieldsInput & { maxVehicles: number; maxUsers: number; kind: 'DEMO' | 'PLAN'; demoDays: number; currentPeriodEndsAt: string | null }>;

@Injectable()
export class PlatformService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly billing: BillingService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  async metrics() {
    const since30 = new Date(Date.now() - 30 * 86_400_000);
    const since14 = new Date(Date.now() - 13 * 86_400_000);
    since14.setUTCHours(0, 0, 0, 0);
    const [byStatus, totalVehicles, totalUsers, submissionsLast30d, daily, demos, openTickets] = await Promise.all([
      this.prisma.tenant.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.vehicle.count({ where: { archivedAt: null } }),
      this.prisma.user.count({ where: { isActive: true, tenantId: { not: null } } }),
      this.prisma.checklistSubmission.count({ where: { syncedAt: { gte: since30 } } }),
      this.prisma.$queryRaw<{ date: string; count: bigint }[]>`
        SELECT to_char(date_trunc('day', synced_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS date, count(*) AS count
        FROM checklist_submissions WHERE synced_at >= ${since14}
        GROUP BY 1 ORDER BY 1`,
      this.prisma.tenant.findMany({ where: { status: 'TRIAL' }, select: { id: true, name: true, trialEndsAt: true }, orderBy: { trialEndsAt: 'asc' }, take: 50 }),
      this.prisma.supportTicket.count({ where: { status: { in: ['OPEN', 'IN_PROGRESS'] } } }),
    ]);
    const count = (s: string) => byStatus.find((b) => b.status === s)?._count._all ?? 0;
    const map = new Map(daily.map((d) => [d.date, Number(d.count)]));
    const submissionsByDay = Array.from({ length: 14 }, (_, i) => {
      const date = new Date(since14.getTime() + i * 86_400_000).toISOString().slice(0, 10);
      return { date, count: map.get(date) ?? 0 };
    });
    return {
      activeTenants: count('ACTIVE'),
      trialTenants: count('TRIAL'),
      suspendedTenants: count('SUSPENDED'),
      cancelledTenants: count('CANCELLED'),
      totalVehicles,
      totalUsers,
      submissionsLast30d,
      submissionsByDay,
      /** Demos en curso con los días que les quedan (la más próxima a vencer primero). */
      demos: demos.map((d) => ({ id: d.id, name: d.name, trialEndsAt: d.trialEndsAt?.toISOString() ?? null, daysLeft: demoDaysLeft(d.trialEndsAt) })),
      openTickets,
    };
  }

  /** Empresas con su uso (vehículos, usuarios y checklists de 30 días) en 4 consultas, sin N+1. */
  async listTenants() {
    const tenants = await this.prisma.tenant.findMany({ orderBy: { createdAt: 'desc' } });
    return this.withUsage(tenants);
  }

  private async withUsage(tenants: Tenant[]) {
    const ids = tenants.map((t) => t.id);
    const since = new Date(Date.now() - 30 * 86_400_000);
    const [vehicles, users, submissions, plans, admins] = await Promise.all([
      this.prisma.vehicle.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, archivedAt: null }, _count: { _all: true } }),
      this.prisma.user.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, isActive: true }, _count: { _all: true } }),
      this.prisma.checklistSubmission.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, syncedAt: { gte: since } }, _count: { _all: true } }),
      this.prisma.plan.findMany({ where: { code: { in: [...new Set(tenants.map((t) => t.plan))] } } }),
      this.prisma.user.findMany({
        where: { tenantId: { in: ids }, role: 'ADMIN' },
        select: { id: true, tenantId: true, email: true, firstName: true, lastName: true, phone: true, isActive: true, lastLoginAt: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    const get = (rows: { tenantId: string | null; _count: { _all: number } }[], id: string) => rows.find((r) => r.tenantId === id)?._count._all ?? 0;
    return tenants.map((t) => {
      const vehicleCount = get(vehicles, t.id);
      const plan = plans.find((p) => p.code === t.plan)!;
      return {
      ...serializeTenant(t, { monthlyFee: Number(this.billing.price(plan, vehicleCount).subtotal), currency: plan.currency }, plan.features),
      vehicleCount,
      userCount: get(users, t.id),
      submissionsLast30d: get(submissions, t.id),
      /** Demo: días que quedan (null si no es demo). */
      demoDaysLeft: t.status === 'TRIAL' ? demoDaysLeft(t.trialEndsAt) : null,
      /** Primer Admin (gerente) de la empresa: contacto y estado de su invitación. */
      admin: (() => {
        const a = admins.find((x) => x.tenantId === t.id);
        return a ? { id: a.id, email: a.email, firstName: a.firstName, lastName: a.lastName, phone: a.phone, isActive: a.isActive, lastLoginAt: a.lastLoginAt?.toISOString() ?? null } : null;
      })(),
      };
    });
  }

  private async one(id: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id } });
    if (!tenant) throw notFound();
    return (await this.withUsage([tenant]))[0]!;
  }

  async createTenant(input: CreateTenantInput, createdBy: string) {
    const email = input.adminEmail.trim().toLowerCase();
    const plan = await this.prisma.plan.findUnique({ where: { code: input.plan } });
    if (!plan || !plan.isActive) throw new ApiError('unknown_plan', 422);
    if (await this.prisma.user.findUnique({ where: { email }, select: { id: true } })) throw conflict('email_taken');

    // Slug único: si ya existe se agrega un sufijo (-2, -3…).
    const base = slugify(input.name);
    const taken = await this.prisma.tenant.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } });
    const takenSet = new Set(taken.map((t) => t.slug));
    let slug = base;
    for (let i = 2; takenSet.has(slug); i++) slug = `${base}-${i}`;

    const isDemo = input.kind === 'DEMO';
    const trialEndsAt = isDemo ? new Date(Date.now() + (input.demoDays ?? 14) * DAY_MS) : null;
    const passwordHash = await unusablePasswordHash();

    const { tenant, admin } = await this.prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({
        data: {
          name: input.name,
          slug,
          legalName: input.legalName,
          taxId: input.taxId,
          countryCode: input.countryCode.toUpperCase(),
          // Demo = TRIAL por N días con las funciones del plan elegido; plan = ACTIVE desde hoy.
          status: isDemo ? 'TRIAL' : 'ACTIVE',
          plan: plan.code,
          maxVehicles: input.maxVehicles ?? plan.maxVehicles,
          maxUsers: input.maxUsers ?? plan.maxUsers,
          defaultLocale: input.defaultLocale,
          timezone: input.timezone,
          distanceUnit: input.distanceUnit,
          volumeUnit: input.volumeUnit,
          vehicleIdentifierLabel: input.vehicleIdentifierLabel,
          settings: { subadminPermissions: ['dashboard.view', 'trips.view', 'submissions.view', 'alerts.manage', 'assignments.write', 'documents.review'] },
          trialEndsAt,
          currentPeriodEndsAt: trialEndsAt,
          featureOverrides: normalizeOverrides(plan.features, input.features ?? {}),
        },
      });
      const admin = await tx.user.create({
        data: {
          tenantId: tenant.id,
          role: 'ADMIN',
          email,
          passwordHash,
          firstName: input.adminFirstName,
          lastName: input.adminLastName,
          phone: input.adminPhone || null,
          locale: input.defaultLocale,
        },
      });
      await cloneGlobalTemplates(tx, tenant.id, createdBy);
      return { tenant, admin };
    });

    await this.auth.sendInvitation(admin);
    return this.one(tenant.id);
  }

  async updateTenant(id: string, patch: UpdateTenantInput) {
    const current = await this.prisma.tenant.findUnique({ where: { id } });
    if (!current) throw notFound();
    const plan = await this.prisma.plan.findUnique({ where: { code: patch.plan ?? current.plan } });
    if (!plan) throw new ApiError('unknown_plan', 422);
    const { kind, demoDays, currentPeriodEndsAt, countryCode, features, plan: planCode, ...fields } = patch;
    const data: Prisma.TenantUpdateInput = {
      ...fields,
      ...(planCode ? { planRef: { connect: { code: planCode } } } : {}),
      // Funciones Pro: las pedidas o, si solo cambia el plan, las excepciones que ya tenía.
      ...(features !== undefined || planCode
        ? { featureOverrides: normalizeOverrides(plan.features, features ?? effectiveOverrides(current.featureOverrides)) }
        : {}),
      ...(countryCode ? { countryCode: countryCode.toUpperCase() } : {}),
      currentPeriodEndsAt: currentPeriodEndsAt === undefined ? undefined : currentPeriodEndsAt ? new Date(currentPeriodEndsAt) : null,
    };
    const isDemo = current.status === 'TRIAL';
    const wantsDemo = kind === 'DEMO' || (kind === undefined && isDemo && demoDays !== undefined);
    if (wantsDemo) {
      // Demo nueva o extendida: el plazo corre desde hoy y se vuelven a enviar los avisos.
      if (!isDemo && current.status !== 'ACTIVE') throw new ApiError('tenant_not_active', 409, 'Reactiva la empresa antes de darle una demo');
      const days = demoDays ?? 14;
      const ends = new Date(Date.now() + days * DAY_MS);
      Object.assign(data, { status: 'TRIAL', trialEndsAt: ends, trialNoticeDays: null });
    } else if (kind === 'PLAN' && isDemo) {
      // La demo pasa a plan pagado.
      Object.assign(data, { status: 'ACTIVE', trialEndsAt: null, trialNoticeDays: null });
    }
    await this.prisma.tenant.update({ where: { id }, data });
    return this.one(id);
  }

  // --- Usuarios de una empresa (soporte) -------------------------------------------------
  async tenantUsers(tenantId: string) {
    await this.one(tenantId);
    const users = await this.prisma.user.findMany({ where: { tenantId }, orderBy: [{ role: 'asc' }, { lastName: 'asc' }] });
    return users.map(serializeUser);
  }

  /** Activar/desactivar una cuenta o corregir su correo (dueño o staff con `users.activate`). */
  async updateTenantUser(tenantId: string, userId: string, patch: { isActive?: boolean; email?: string }, actor: Principal) {
    const target = await this.prisma.user.findFirst({ where: { id: userId, tenantId } });
    if (!target) throw notFound();
    const email = patch.email?.trim().toLowerCase();
    if (email && email !== target.email && (await this.prisma.user.findUnique({ where: { email }, select: { id: true } }))) throw conflict('email_taken');
    if (patch.isActive === true && !target.isActive) {
      const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { maxUsers: true } });
      const active = await this.prisma.user.count({ where: { tenantId, isActive: true } });
      if (active >= tenant.maxUsers) throw conflict('user_limit_reached');
    }
    const saved = await this.prisma.user.update({ where: { id: userId }, data: { isActive: patch.isActive, email } });
    if (patch.isActive === false) {
      await this.prisma.vehicleAssignment.updateMany({ where: { tenantId, driverId: userId, unassignedAt: null }, data: { unassignedAt: new Date() } });
      await this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    await this.audit.log({
      tenantId,
      actorId: actor.userId,
      action: 'platform.user_updated',
      entityType: 'user',
      entityId: userId,
      data: { name: `${target.firstName} ${target.lastName}`, before: { isActive: target.isActive, email: target.email }, after: { isActive: saved.isActive, email: saved.email } },
    });
    return serializeUser(saved);
  }

  async resendTenantInvitation(tenantId: string, userId: string) {
    const target = await this.prisma.user.findFirst({ where: { id: userId, tenantId, isActive: true } });
    if (!target) throw notFound();
    await this.auth.sendInvitation(target);
  }

  async setStatus(id: string, status: 'ACTIVE' | 'SUSPENDED', reason: string | null) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id } });
    if (!tenant) throw notFound();
    // Pasado el plazo de retención ya no hay datos que reactivar: se crea una empresa nueva.
    if (status === 'ACTIVE' && tenant.dataPurgedAt) throw new ApiError('tenant_data_purged', 409, 'La información de esta empresa ya fue borrada');
    const data: Prisma.TenantUpdateInput =
      status === 'SUSPENDED'
        ? { status, suspendedAt: new Date(), suspendedReason: reason }
        : {
            status,
            suspendedAt: null,
            suspendedReason: null,
            // Reactivar una empresa cancelada deshace la cancelación.
            cancelledAt: null,
            cancelRequestedAt: null,
            cancelRequestedBy: { disconnect: true },
            cancelEffectiveAt: null,
            cancellationReason: null,
            // Vuelve a pagar: se anula el borrado programado y la exportación.
            dataPurgeAt: null,
            dataExport: Prisma.DbNull,
          };
    await this.prisma.tenant.update({ where: { id }, data });
    if (status === 'ACTIVE') {
      for (const p of exportPartsOf(tenant.dataExport)) await this.storage.remove(p.key).catch(() => undefined);
    }
    if (status === 'SUSPENDED') {
      // Cierra las sesiones: el guard ya bloquea, pero así ni siquiera pueden renovar tokens.
      await this.prisma.refreshToken.updateMany({ where: { user: { tenantId: id }, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    return this.one(id);
  }
}
