import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { UserRole } from '@prisma/client';
import type { Request } from 'express';
import { ApiError } from './api-error';
import type { ProFeature } from './features';
import type { PlatformPermission } from './platform-permissions';
import type { Permission, Principal, TenantPrincipal } from './principal';

export const IS_PUBLIC = 'cf:isPublic';
export const ROLES = 'cf:roles';
export const PERMISSION = 'cf:permission';
export const SKIP_LEGAL = 'cf:skipLegal';
export const PLATFORM_PERMISSION = 'cf:platformPermission';
export const ALLOW_READ_ONLY_TENANT = 'cf:allowReadOnly';
export const ALLOW_SUSPENDED = 'cf:allowSuspended';
export const FEATURE = 'cf:feature';

/** Ruta sin autenticación (login, textos legales, baja de correos…). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Roles que pueden llamar a la ruta. Sin este decorador basta con estar autenticado. */
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES, roles);

/**
 * Permiso delegable requerido. ADMIN siempre lo tiene; SUBADMIN solo si el Admin se lo dio;
 * otros roles listados en @Roles no se ven afectados (p. ej. SUPERADMIN en plantillas).
 */
export const RequirePermission = (permission: Permission) => SetMetadata(PERMISSION, permission);

/**
 * Privilegio de plataforma requerido. El SUPERADMIN siempre lo tiene; el STAFF solo si se lo
 * otorgaron. Una ruta que acepta STAFF sin este decorador lo rechaza (cerrado por defecto).
 */
export const RequirePlatformPermission = (permission: PlatformPermission) => SetMetadata(PLATFORM_PERMISSION, permission);

/**
 * Función Pro requerida: la empresa del usuario debe tenerla (por su plan o porque el dueño se
 * la activó). Si no, 403 `feature_not_in_plan`. No afecta a los usuarios de la plataforma.
 */
export const RequireFeature = (feature: ProFeature) => SetMetadata(FEATURE, feature);

/**
 * La ruta funciona aunque el usuario tenga documentos legales pendientes de aceptar
 * (auth, aceptar términos, preferencias) o porque sincroniza datos capturados antes
 * (checklists offline).
 */
export const SkipLegalCheck = () => SetMetadata(SKIP_LEGAL, true);

/**
 * La ruta funciona aunque la empresa esté SUSPENDIDA (normalmente por no pago), pero solo
 * para su ADMIN: sesión, términos y portal de pago, para que pueda ver lo que debe y pagar.
 */
export const AllowSuspendedTenant = () => SetMetadata(ALLOW_SUSPENDED, true);

export type RequestWithPrincipal = Request & { principal?: Principal };

/** Usuario autenticado. */
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => {
  const req = ctx.switchToHttp().getRequest<RequestWithPrincipal>();
  if (!req.principal) throw new ApiError('unauthorized', 401);
  return req.principal;
});

/** Usuario autenticado que pertenece a una empresa (rechaza al SUPERADMIN y al STAFF). */
export const TenantUser = createParamDecorator((_: unknown, ctx: ExecutionContext): TenantPrincipal => {
  const req = ctx.switchToHttp().getRequest<RequestWithPrincipal>();
  const p = req.principal;
  if (!p) throw new ApiError('unauthorized', 401);
  if (!p.tenantId) throw new ApiError('tenant_required', 403);
  return p as TenantPrincipal;
});
