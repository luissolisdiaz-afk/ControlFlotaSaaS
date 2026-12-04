import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type Tenant, type User } from '@prisma/client';
import { ApiError } from '../common/api-error';
import { normalizeOverrides } from '../common/features';
import { env } from '../config/env';
import type { ClientMeta } from '../legal/legal.service';
import { cloneGlobalTemplates, slugify } from '../platform/tenant-provisioning';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService, unusablePasswordHash } from './auth.service';
import {
  TRACCAR_COMPANY_ATTRIBUTE,
  TRACCAR_LINK_ATTRIBUTE,
  attributeText,
  hasAnyModule,
  modulesOf,
  parseTraccarUser,
  readSessionCookie,
  splitName,
  type TraccarUser,
} from './traccar-sso';

const TRACCAR_TIMEOUT_MS = 8_000;

type UserWithTenant = User & { tenant: Tenant | null };

/**
 * Entrada sin contraseña desde Roadsafe GPS (Traccar), servido en el mismo dominio.
 *
 * 1. El navegador manda la cookie de sesión de Traccar (JSESSIONID) a POST /auth/traccar.
 * 2. La API pregunta a Traccar quién es (GET /api/session con esa cookie). Traccar es quien
 *    valida la sesión: aquí nunca se confía en datos enviados por el navegador.
 * 3. Se busca la cuenta vinculada a ese usuario de Traccar. Si no hay:
 *    - con `modulo.cuenta` (lo pone solo un administrador de Traccar) se vincula esa cuenta;
 *    - si tiene algún módulo activo, se crea su empresa y él queda como Admin (gerente).
 *    Nunca se vincula por coincidir el correo: en Traccar el correo no está verificado.
 * 4. Para el Admin de la empresa, los módulos de Traccar mandan sobre las funciones de su empresa.
 */
@Injectable()
export class TraccarSsoService {
  private readonly logger = new Logger(TraccarSsoService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
  ) {}

  async login(cookieHeader: string | undefined, meta: ClientMeta) {
    const base = env().TRACCAR_SSO_URL;
    if (!base) throw new ApiError('traccar_sso_disabled', 404, 'La entrada desde Roadsafe GPS no está activada');
    const sessionId = readSessionCookie(cookieHeader);
    if (!sessionId) throw new ApiError('traccar_session_invalid', 401, 'Sin sesión de Roadsafe GPS');
    const traccarUser = await this.fetchTraccarUser(base, sessionId);
    if (!traccarUser || traccarUser.disabled) throw new ApiError('traccar_session_invalid', 401, 'Sin sesión de Roadsafe GPS');

    const user = await this.resolveUser(traccarUser);
    if (user.role === 'ADMIN' && user.tenantId) await this.syncModules(user.tenantId, traccarUser);
    return this.auth.signIn(user, meta);
  }

  private async fetchTraccarUser(base: string, sessionId: string): Promise<TraccarUser | null> {
    try {
      const res = await fetch(`${base.replace(/\/+$/, '')}/api/session`, {
        headers: { Accept: 'application/json', Cookie: `JSESSIONID=${sessionId}` },
        redirect: 'manual',
        signal: AbortSignal.timeout(TRACCAR_TIMEOUT_MS),
      });
      if (res.status === 404 || res.status === 401 || res.status === 403) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return parseTraccarUser(await res.json());
    } catch (e) {
      this.logger.warn(`No se pudo consultar la sesión en Traccar: ${(e as Error).message}`);
      throw new ApiError('traccar_unavailable', 503, 'Roadsafe GPS no responde, inténtalo en un momento');
    }
  }

  private async resolveUser(tu: TraccarUser): Promise<UserWithTenant> {
    const linked = await this.prisma.user.findUnique({ where: { traccarUserId: tu.id }, include: { tenant: true } });
    if (linked) {
      if (linked.role === 'ADMIN' && !hasAnyModule(tu.attributes)) throw noModules();
      return linked;
    }

    const linkEmail = attributeText(tu.attributes, TRACCAR_LINK_ATTRIBUTE, 254)?.toLowerCase();
    if (linkEmail) {
      const existing = await this.prisma.user.findUnique({ where: { email: linkEmail }, include: { tenant: true } });
      if (!existing || existing.traccarUserId != null) throw new ApiError('traccar_link_conflict', 409, 'La cuenta indicada no existe o ya está vinculada');
      if (existing.role === 'ADMIN' && !hasAnyModule(tu.attributes)) throw noModules();
      await this.prisma.user.update({ where: { id: existing.id }, data: { traccarUserId: tu.id } });
      this.logger.log(`Usuario de Traccar ${tu.id} vinculado a la cuenta ${existing.id}`);
      return { ...existing, traccarUserId: tu.id };
    }

    // Los administradores de Traccar solo entran a una cuenta indicada con modulo.cuenta.
    if (tu.administrator || !hasAnyModule(tu.attributes)) throw noModules();
    try {
      return await this.provisionCompany(tu);
    } catch (e) {
      // Dos pestañas a la vez: la otra ya creó la empresa.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const again = await this.prisma.user.findUnique({ where: { traccarUserId: tu.id }, include: { tenant: true } });
        if (again) return again;
        throw new ApiError('traccar_link_conflict', 409, 'Ya existe una cuenta con ese correo');
      }
      throw e;
    }
  }

  /** Crea la empresa con el usuario de Traccar como su Admin (gerente). */
  private async provisionCompany(tu: TraccarUser): Promise<UserWithTenant> {
    if (!tu.email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(tu.email)) {
      throw new ApiError('traccar_link_conflict', 409, 'El usuario de Roadsafe GPS necesita un correo válido');
    }
    if (await this.prisma.user.findUnique({ where: { email: tu.email }, select: { id: true } })) {
      throw new ApiError('traccar_link_conflict', 409, 'Ya existe una cuenta con ese correo');
    }
    const wanted = env().TRACCAR_SSO_PLAN;
    const plan = wanted
      ? await this.prisma.plan.findFirst({ where: { code: wanted, isActive: true } })
      : await this.prisma.plan.findFirst({ where: { isActive: true }, orderBy: [{ monthlyPrice: 'asc' }, { code: 'asc' }] });
    if (!plan) throw new ApiError('unknown_plan', 422, 'No hay un plan activo para crear la empresa');

    const companyName = attributeText(tu.attributes, TRACCAR_COMPANY_ATTRIBUTE) ?? (tu.name || tu.email);
    const base = slugify(companyName);
    const taken = new Set((await this.prisma.tenant.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } })).map((t) => t.slug));
    let slug = base;
    for (let i = 2; taken.has(slug); i++) slug = `${base}-${i}`;
    const passwordHash = await unusablePasswordHash();
    const { firstName, lastName } = splitName(tu.name || companyName);

    const admin = await this.prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({
        data: {
          name: companyName.slice(0, 160),
          slug,
          countryCode: 'CL',
          status: 'ACTIVE',
          plan: plan.code,
          maxVehicles: plan.maxVehicles,
          maxUsers: plan.maxUsers,
          defaultLocale: 'es',
          timezone: 'America/Santiago',
          settings: { subadminPermissions: ['dashboard.view', 'trips.view', 'submissions.view', 'alerts.manage', 'assignments.write', 'documents.review'] },
          featureOverrides: normalizeOverrides(plan.features, modulesOf(tu.attributes)),
        },
      });
      const user = await tx.user.create({
        data: { tenantId: tenant.id, role: 'ADMIN', email: tu.email, passwordHash, firstName, lastName, locale: 'es', traccarUserId: tu.id },
      });
      await cloneGlobalTemplates(tx, tenant.id, null);
      return { ...user, tenant };
    });
    this.logger.log(`Empresa ${admin.tenantId} creada desde el usuario de Traccar ${tu.id}`);
    return admin;
  }

  /** Los módulos activos en Traccar pasan a ser las funciones de la empresa. */
  private async syncModules(tenantId: string, tu: TraccarUser): Promise<void> {
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { featureOverrides: true, planRef: { select: { features: true } } } });
    const overrides = normalizeOverrides(tenant.planRef.features, modulesOf(tu.attributes));
    if (JSON.stringify(overrides) !== JSON.stringify(tenant.featureOverrides ?? {})) {
      await this.prisma.tenant.update({ where: { id: tenantId }, data: { featureOverrides: overrides } });
    }
  }
}

const noModules = () => new ApiError('traccar_no_modules', 403, 'Tu cuenta no tiene módulos de Operación activos');
