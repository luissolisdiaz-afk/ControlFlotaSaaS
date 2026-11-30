import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { UserRole } from '@prisma/client';
import { ApiError } from '../common/api-error';
import {
  ALLOW_SUSPENDED,
  FEATURE,
  IS_PUBLIC,
  PERMISSION,
  PLATFORM_PERMISSION,
  ROLES,
  SKIP_LEGAL,
  type RequestWithPrincipal,
} from '../common/decorators';
import { effectiveFeatures, FEATURE_LABEL, type ProFeature } from '../common/features';
import { platformPermissionsFor, type PlatformPermission } from '../common/platform-permissions';
import type { Permission, Principal } from '../common/principal';
import { ScopeService } from '../supervisors/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import { LegalService } from '../legal/legal.service';
import { TokenService } from './token.service';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Guard global. En cada petición:
 * 1. Verifica el access token (JWT HS256) del header `Authorization: Bearer`.
 * 2. Carga el usuario y su empresa desde la BD: desactivar un usuario o suspender una
 *    empresa tiene efecto inmediato, sin esperar a que caduque el token.
 * 3. Aplica el estado de la empresa (SUSPENDED bloquea salvo al Admin en las rutas
 *    @AllowSuspendedTenant: sesión y portal de pago; CANCELLED deja al Admin solo lectura).
 * 4. Exige haber aceptado los documentos legales vigentes (salvo rutas @SkipLegalCheck).
 * 5. Comprueba @Roles y @RequirePermission.
 *
 * El aislamiento por empresa se completa en cada servicio: toda consulta filtra por
 * `principal.tenantId`, y las FK compuestas (id, tenant_id) de la BD impiden mezclar datos.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly prisma: PrismaService,
    private readonly legal: LegalService,
    private readonly scope: ScopeService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    const req = context.switchToHttp().getRequest<RequestWithPrincipal>();
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets);

    const header = req.headers.authorization;
    const bearer = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7).trim() : null;

    if (isPublic) {
      // Rutas públicas: si viene un token válido se adjunta (p. ej. consentimiento de cookies con sesión).
      if (bearer) req.principal = (await this.loadPrincipal(bearer).catch(() => null)) ?? undefined;
      return true;
    }
    if (!bearer) throw new ApiError('unauthorized', 401);

    const principal = await this.loadPrincipal(bearer);
    req.principal = principal;

    if (principal.tenantStatus === 'SUSPENDED') {
      const allow = this.reflector.getAllAndOverride<boolean>(ALLOW_SUSPENDED, targets);
      if (!allow || principal.role !== 'ADMIN') throw new ApiError('tenant_suspended', 403);
    }
    if (principal.tenantStatus === 'CANCELLED') {
      if (principal.role !== 'ADMIN') throw new ApiError('tenant_cancelled', 403);
      if (!READ_METHODS.has(req.method) && !req.path.endsWith('/auth/logout')) throw new ApiError('tenant_read_only', 403);
    }

    const roles = this.reflector.getAllAndOverride<UserRole[] | undefined>(ROLES, targets);
    if (roles?.length && !roles.includes(principal.role)) throw new ApiError('forbidden', 403);

    if (principal.role === 'STAFF') {
      const needed = this.reflector.getAllAndOverride<PlatformPermission | undefined>(PLATFORM_PERMISSION, targets);
      // Cerrado por defecto: el staff solo entra a rutas que declaran el privilegio que exigen
      // (o a las de su propia cuenta, que no listan roles).
      if (roles?.length && (!needed || !principal.platformPermissions?.has(needed))) {
        throw new ApiError('missing_permission', 403, undefined, needed ? { permission: needed } : undefined);
      }
    }

    const feature = this.reflector.getAllAndOverride<ProFeature | undefined>(FEATURE, targets);
    if (feature && principal.tenantId && !principal.features?.has(feature)) {
      throw new ApiError('feature_not_in_plan', 403, `Tu plan no incluye ${FEATURE_LABEL[feature]}`, { feature });
    }

    const permission = this.reflector.getAllAndOverride<Permission | undefined>(PERMISSION, targets);
    if (permission && (principal.role === 'ADMIN' || principal.role === 'SUBADMIN') && !principal.permissions.has(permission)) {
      throw new ApiError('missing_permission', 403, undefined, { permission });
    }

    const skipLegal = this.reflector.getAllAndOverride<boolean>(SKIP_LEGAL, targets);
    if (!skipLegal && (await this.legal.pendingFor(principal.userId)).length > 0) {
      throw new ApiError('legal_acceptance_required', 403);
    }
    return true;
  }

  private async loadPrincipal(token: string): Promise<Principal> {
    const claims = await this.tokens.verifyAccess(token);
    const user = await this.prisma.user.findUnique({
      where: { id: claims.sub },
      select: {
        id: true,
        role: true,
        tenantId: true,
        isActive: true,
        permissions: true,
        vehicleScope: true,
        driverScope: true,
        groupScope: true,
        tenant: { select: { status: true, settings: true, timezone: true, trialEndsAt: true, featureOverrides: true, planRef: { select: { features: true } } } },
      },
    });
    if (!user || !user.isActive) throw new ApiError('unauthorized', 401);
    // Demo vencida: bloquea al instante, aunque el proceso que la suspende aún no haya pasado.
    if (user.tenant?.status === 'TRIAL' && user.tenant.trialEndsAt && user.tenant.trialEndsAt <= new Date()) throw new ApiError('demo_expired', 403);
    return {
      userId: user.id,
      role: user.role,
      tenantId: user.tenantId,
      tenantStatus: user.tenant?.status ?? null,
      features: new Set(user.tenant ? effectiveFeatures(user.tenant.planRef.features, user.tenant.featureOverrides) : []),
      platformPermissions: platformPermissionsFor(user.role, user.permissions),
      ...(await this.scope.resolve(user)),
    };
  }
}
