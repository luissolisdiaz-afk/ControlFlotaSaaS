import { Injectable } from '@nestjs/common';
import type { UserRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { scopeFor } from '../common/principal';
import { activeSubstitutionWhere, effectiveScope, todayIn, type CoveredSupervisor } from './effective-scope';

export interface ScopeSubject {
  id: string;
  role: UserRole;
  tenantId: string | null;
  permissions: unknown;
  vehicleScope: unknown;
  driverScope: unknown;
  groupScope: unknown;
  tenant: { settings: unknown; timezone: string } | null;
}

/** Calcula permisos y alcance efectivos (incluye el modo vacaciones). */
@Injectable()
export class ScopeService {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(user: ScopeSubject) {
    const covering = user.role === 'SUBADMIN' && user.tenantId && user.tenant ? await this.coveredBy(user.id, user.tenantId, user.tenant.timezone) : [];
    return effectiveScope(user, user.tenant?.settings, covering, await this.groupVehicles(user, covering));
  }

  /** Vehículos de los grupos que manejan el supervisor y sus titulares (se leen en cada petición). */
  private async groupVehicles(user: ScopeSubject, covering: readonly CoveredSupervisor[]): Promise<Map<string, string[]>> {
    const map = new Map<string, string[]>();
    if (user.role !== 'SUBADMIN' || !user.tenantId) return map;
    const ids = [...new Set([user, ...covering].flatMap((o) => scopeFor('SUBADMIN', o.groupScope) ?? []))];
    if (!ids.length) return map;
    const rows = await this.prisma.vehicle.findMany({ where: { tenantId: user.tenantId, groupId: { in: ids } }, select: { id: true, groupId: true } });
    for (const r of rows) map.set(r.groupId!, [...(map.get(r.groupId!) ?? []), r.id]);
    return map;
  }

  /** Titulares (supervisores activos) a los que este supervisor reemplaza hoy. */
  private async coveredBy(userId: string, tenantId: string, timeZone: string): Promise<CoveredSupervisor[]> {
    const rows = await this.prisma.supervisorSubstitution.findMany({
      where: { ...activeSubstitutionWhere(tenantId, todayIn(timeZone)), substituteId: userId, absent: { isActive: true, role: 'SUBADMIN' } },
      select: {
        id: true,
        kind: true,
        endsOn: true,
        absent: { select: { id: true, firstName: true, lastName: true, permissions: true, vehicleScope: true, driverScope: true, groupScope: true } },
      },
      orderBy: { endsOn: 'asc' },
    });
    return rows.map(({ id, kind, endsOn, absent: { id: absentId, ...a } }) => ({ substitutionId: id, kind, userId: absentId, endsOn, ...a }));
  }
}
