import type { TenantStatus, UserRole } from '@prisma/client';

/** Permisos que el Admin puede delegar al Subadmin (tenant.settings.subadminPermissions). */
export const SUBADMIN_PERMISSIONS = [
  'dashboard.view',
  'trips.view',
  'submissions.view',
  'submissions.review',
  'alerts.manage',
  'maintenance.close',
  'assignments.write',
  'vehicles.write',
  'users.write',
  'templates.write',
] as const;
export type Permission = (typeof SUBADMIN_PERMISSIONS)[number];

/** Usuario autenticado de la petición, cargado de la BD en cada request por el guard. */
export interface Principal {
  userId: string;
  role: UserRole;
  /** NULL solo para SUPERADMIN. */
  tenantId: string | null;
  tenantStatus: TenantStatus | null;
  /** Permisos efectivos: ADMIN tiene todos; SUBADMIN los propios o, si no tiene, los de la empresa. */
  permissions: ReadonlySet<Permission>;
  /** Solo SUBADMIN: vehículos que puede ver. NULL = todos los de la empresa. */
  vehicleScope: readonly string[] | null;
}

/** Principal de un usuario de empresa (tenantId garantizado). */
export interface TenantPrincipal extends Principal {
  tenantId: string;
}

export function tenantSubadminPermissions(settings: unknown): Permission[] {
  const list = (settings as { subadminPermissions?: unknown } | null)?.subadminPermissions;
  if (!Array.isArray(list)) return [];
  return list.filter((p): p is Permission => (SUBADMIN_PERMISSIONS as readonly string[]).includes(p));
}

export function permissionsFor(role: UserRole, settings: unknown, userPermissions?: unknown): ReadonlySet<Permission> {
  if (role === 'ADMIN') return new Set(SUBADMIN_PERMISSIONS);
  if (role === 'SUBADMIN') {
    // Permisos propios del supervisor (si el Admin los definió) o los de la empresa.
    if (Array.isArray(userPermissions)) return new Set(tenantSubadminPermissions({ subadminPermissions: userPermissions }));
    return new Set(tenantSubadminPermissions(settings));
  }
  return new Set();
}

export function vehicleScopeFor(role: UserRole, scope: unknown): string[] | null {
  if (role !== 'SUBADMIN' || !Array.isArray(scope)) return null;
  return scope.filter((v): v is string => typeof v === 'string');
}

/**
 * Filtro Prisma por vehículo según el alcance del supervisor (`undefined` = sin filtro).
 * Úsalo en toda consulta de vehículos, checklists, alertas, rutas y KPIs.
 */
export function vehicleFilter(p: Pick<Principal, 'vehicleScope'>): { in: string[] } | undefined {
  return p.vehicleScope ? { in: [...p.vehicleScope] } : undefined;
}

export function canSeeVehicle(p: Pick<Principal, 'vehicleScope'>, vehicleId: string): boolean {
  return !p.vehicleScope || p.vehicleScope.includes(vehicleId);
}
