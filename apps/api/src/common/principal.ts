import type { TenantStatus, UserRole } from '@prisma/client';
import type { ProFeature } from './features';
import type { PlatformPermission } from './platform-permissions';

/**
 * Permisos que el Admin puede delegar al Subadmin (tenant.settings.subadminPermissions).
 * Crear vehículos y conductores NO es delegable: es exclusivo del Admin. `vehicles.write`
 * y `users.write` solo permiten editar los vehículos y conductores del alcance del supervisor.
 */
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
  /** Revisar y aprobar las renovaciones de documentos que suben los conductores. */
  'documents.review',
  /** Ver la evaluación de conductores de su alcance, registrar multas y descartar eventos. */
  'drivers.scoring',
  /** Conectar Power BI o Excel (feed OData) con los datos de su alcance. Requiere el plan con Power BI. */
  'reporting.connect',
] as const;
export type Permission = (typeof SUBADMIN_PERMISSIONS)[number];

/** Usuario autenticado de la petición, cargado de la BD en cada request por el guard. */
export interface Principal {
  userId: string;
  role: UserRole;
  /** NULL solo para usuarios de la plataforma (SUPERADMIN y STAFF). */
  tenantId: string | null;
  /** Privilegios de plataforma: SUPERADMIN todos; STAFF los que le otorgó el Superadmin. */
  platformPermissions?: ReadonlySet<PlatformPermission>;
  tenantStatus: TenantStatus | null;
  /** Funciones Pro efectivas de su empresa (vacío para usuarios de la plataforma). */
  features?: ReadonlySet<ProFeature>;
  /** Permisos efectivos: ADMIN tiene todos; SUBADMIN los propios o, si no tiene, los de la empresa. */
  permissions: ReadonlySet<Permission>;
  /** Solo SUBADMIN: vehículos que puede ver. NULL = todos los de la empresa. */
  vehicleScope: readonly string[] | null;
  /** Solo SUBADMIN: conductores que maneja. NULL = todos los de la empresa. */
  driverScope: readonly string[] | null;
  /**
   * Solo SUBADMIN: grupos (cliente final / zona) que maneja. NULL = sin restricción por grupo.
   * Sus vehículos ya vienen sumados en `vehicleScope`; esto sirve para filtrar el gasto y los listados por grupo.
   */
  groupScope: readonly string[] | null;
  /** Solo SUBADMIN: titulares a los que reemplaza hoy (modo vacaciones). */
  coveringFor: readonly CoveringFor[];
}

export interface CoveringFor {
  substitutionId: string;
  kind: 'VACATION' | 'MEDICAL_LEAVE';
  userId: string;
  name: string;
  endsOn: string;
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

/** Lee un alcance guardado (JSON) del supervisor. NULL = todos. Sirve para vehículos y conductores. */
export function scopeFor(role: UserRole, scope: unknown): string[] | null {
  if (role !== 'SUBADMIN' || !Array.isArray(scope)) return null;
  return scope.filter((v): v is string => typeof v === 'string');
}
/** Une alcances: si alguno es "todos" (NULL) el resultado es "todos". */
export function mergeScopes(scopes: readonly (readonly string[] | null)[]): string[] | null {
  if (scopes.some((s) => s === null)) return null;
  return [...new Set(scopes.flatMap((s) => s as string[]))];
}

/** Filtro Prisma por conductor según el alcance del supervisor (`undefined` = sin filtro). */
export function driverFilter(p: Pick<Principal, 'driverScope'>): { in: string[] } | undefined {
  return p.driverScope ? { in: [...p.driverScope] } : undefined;
}

export function canSeeDriver(p: Pick<Principal, 'driverScope'>, driverId: string): boolean {
  return !p.driverScope || p.driverScope.includes(driverId);
}

/**
 * Filtro Prisma por vehículo según el alcance del supervisor (`undefined` = sin filtro).
 * Úsalo en toda consulta de vehículos, checklists, alertas, rutas y KPIs.
 */
export function vehicleFilter(p: Pick<Principal, 'vehicleScope'>): { in: string[] } | undefined {
  return p.vehicleScope ? { in: [...p.vehicleScope] } : undefined;
}

/** El supervisor con grupos solo ve esos grupos; el resto, todos los de la empresa. */
export function canSeeGroup(p: Pick<Principal, 'groupScope'>, groupId: string): boolean {
  return !p.groupScope || p.groupScope.includes(groupId);
}

export function canSeeVehicle(p: Pick<Principal, 'vehicleScope'>, vehicleId: string): boolean {
  return !p.vehicleScope || p.vehicleScope.includes(vehicleId);
}
