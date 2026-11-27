import { Injectable } from '@nestjs/common';
import { Prisma, type Tenant } from '@prisma/client';
import { ApiError, conflict, notFound } from '../common/api-error';
import { serializeTenant } from '../common/serialize';
import { AuthService, unusablePasswordHash } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { exportPartsOf } from '../tenant/data-retention.service';
import { StorageService } from '../uploads/storage.service';
import { BillingService } from './billing.service';
import { cloneGlobalTemplates, slugify } from './tenant-provisioning';

const TRIAL_DAYS = 14;

export interface CreateTenantInput {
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
  adminEmail: string;
  adminFirstName: string;
  adminLastName: string;
}

@Injectable()
export class PlatformService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly billing: BillingService,
    private readonly storage: StorageService,
  ) {}

  async metrics() {
    const since30 = new Date(Date.now() - 30 * 86_400_000);
    const since14 = new Date(Date.now() - 13 * 86_400_000);
    since14.setUTCHours(0, 0, 0, 0);
    const [byStatus, totalVehicles, totalUsers, submissionsLast30d, daily] = await Promise.all([
      this.prisma.tenant.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.vehicle.count({ where: { archivedAt: null } }),
      this.prisma.user.count({ where: { isActive: true, tenantId: { not: null } } }),
      this.prisma.checklistSubmission.count({ where: { syncedAt: { gte: since30 } } }),
      this.prisma.$queryRaw<{ date: string; count: bigint }[]>`
        SELECT to_char(date_trunc('day', synced_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS date, count(*) AS count
        FROM checklist_submissions WHERE synced_at >= ${since14}
        GROUP BY 1 ORDER BY 1`,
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
    const [vehicles, users, submissions, plans] = await Promise.all([
      this.prisma.vehicle.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, archivedAt: null }, _count: { _all: true } }),
      this.prisma.user.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, isActive: true }, _count: { _all: true } }),
      this.prisma.checklistSubmission.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, syncedAt: { gte: since } }, _count: { _all: true } }),
      this.prisma.plan.findMany({ where: { code: { in: [...new Set(tenants.map((t) => t.plan))] } } }),
    ]);
    const get = (rows: { tenantId: string | null; _count: { _all: number } }[], id: string) => rows.find((r) => r.tenantId === id)?._count._all ?? 0;
    return tenants.map((t) => {
      const vehicleCount = get(vehicles, t.id);
      const plan = plans.find((p) => p.code === t.plan)!;
      return {
      ...serializeTenant(t, { monthlyFee: Number(this.billing.price(plan, vehicleCount).subtotal), currency: plan.currency }),
      vehicleCount,
      userCount: get(users, t.id),
      submissionsLast30d: get(submissions, t.id),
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

    const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * 86_400_000);
    const passwordHash = await unusablePasswordHash();

    const { tenant, admin } = await this.prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({
        data: {
          name: input.name,
          slug,
          legalName: input.legalName,
          taxId: input.taxId,
          countryCode: input.countryCode.toUpperCase(),
          status: 'TRIAL',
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
          locale: input.defaultLocale,
        },
      });
      await cloneGlobalTemplates(tx, tenant.id, createdBy);
      return { tenant, admin };
    });

    await this.auth.sendInvitation(admin);
    return this.one(tenant.id);
  }

  async updateTenant(id: string, patch: { name?: string; plan?: string; maxVehicles?: number; maxUsers?: number; currentPeriodEndsAt?: string | null }) {
    await this.one(id);
    if (patch.plan) {
      const plan = await this.prisma.plan.findUnique({ where: { code: patch.plan } });
      if (!plan) throw new ApiError('unknown_plan', 422);
    }
    await this.prisma.tenant.update({
      where: { id },
      data: {
        ...patch,
        currentPeriodEndsAt: patch.currentPeriodEndsAt === undefined ? undefined : patch.currentPeriodEndsAt ? new Date(patch.currentPeriodEndsAt) : null,
      },
    });
    return this.one(id);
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
