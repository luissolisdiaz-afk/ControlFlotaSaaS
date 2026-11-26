import type { Prisma, UserRole } from '@prisma/client';
import { localDateKey } from '../common/geo';
import { mergeScopes, permissionsFor, scopeFor, type CoveringFor, type Permission } from '../common/principal';

/** Día local de hoy en la empresa como fecha @db.Date (medianoche UTC). */
export function todayIn(timeZone: string, now = new Date()): Date {
  return new Date(`${localDateKey(now, timeZone)}T00:00:00Z`);
}

/** Reemplazo vigente "hoy": no cancelado y con hoy entre starts_on y ends_on (inclusive). */
export function activeSubstitutionWhere(tenantId: string, today: Date): Prisma.SupervisorSubstitutionWhereInput {
  return { tenantId, cancelledAt: null, startsOn: { lte: today }, endsOn: { gte: today } };
}

export type SubstitutionStatus = 'SCHEDULED' | 'ACTIVE' | 'FINISHED' | 'CANCELLED';

export function substitutionStatus(s: { startsOn: Date; endsOn: Date; cancelledAt: Date | null }, today: Date): SubstitutionStatus {
  if (s.cancelledAt) return 'CANCELLED';
  if (s.startsOn > today) return 'SCHEDULED';
  if (s.endsOn < today) return 'FINISHED';
  return 'ACTIVE';
}

interface ScopeOwner {
  role: UserRole;
  permissions: unknown;
  vehicleScope: unknown;
  driverScope: unknown;
}

export interface CoveredSupervisor extends Omit<ScopeOwner, 'role'> {
  substitutionId: string;
  kind: 'VACATION' | 'MEDICAL_LEAVE';
  userId: string;
  firstName: string;
  lastName: string;
  endsOn: Date;
}

/**
 * Alcance efectivo de un usuario: el propio y, si es un supervisor que hoy reemplaza a
 * otro (modo vacaciones), también el del titular. Se calcula en cada petición, por eso
 * al terminar el periodo el reemplazante vuelve solo a su alcance original.
 */
export function effectiveScope(user: ScopeOwner, tenantSettings: unknown, covering: readonly CoveredSupervisor[]) {
  const own = {
    permissions: permissionsFor(user.role, tenantSettings, user.permissions),
    vehicleScope: scopeFor(user.role, user.vehicleScope),
    driverScope: scopeFor(user.role, user.driverScope),
  };
  if (user.role !== 'SUBADMIN' || covering.length === 0) return { ...own, coveringFor: [] as CoveringFor[] };
  const permissions = new Set<Permission>(own.permissions);
  for (const c of covering) for (const p of permissionsFor('SUBADMIN', tenantSettings, c.permissions)) permissions.add(p);
  return {
    permissions: permissions as ReadonlySet<Permission>,
    vehicleScope: mergeScopes([own.vehicleScope, ...covering.map((c) => scopeFor('SUBADMIN', c.vehicleScope))]),
    driverScope: mergeScopes([own.driverScope, ...covering.map((c) => scopeFor('SUBADMIN', c.driverScope))]),
    coveringFor: covering.map((c) => ({
      substitutionId: c.substitutionId,
      kind: c.kind,
      userId: c.userId,
      name: `${c.firstName} ${c.lastName}`,
      endsOn: c.endsOn.toISOString().slice(0, 10),
    })),
  };
}
