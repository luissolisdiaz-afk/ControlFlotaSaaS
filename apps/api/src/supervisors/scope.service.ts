import { Injectable } from '@nestjs/common';
import type { UserRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { activeSubstitutionWhere, effectiveScope, todayIn, type CoveredSupervisor } from './effective-scope';

export interface ScopeSubject {
  id: string;
  role: UserRole;
  tenantId: string | null;
  permissions: unknown;
  vehicleScope: unknown;
  driverScope: unknown;
  tenant: { settings: unknown; timezone: string } | null;
}

/** Calcula permisos y alcance efectivos (incluye el modo vacaciones). */
@Injectable()
export class ScopeService {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(user: ScopeSubject) {
    const covering = user.role === 'SUBADMIN' && user.tenantId && user.tenant ? await this.coveredBy(user.id, user.tenantId, user.tenant.timezone) : [];
    return effectiveScope(user, user.tenant?.settings, covering);
  }

  /** Titulares (supervisores activos) a los que este supervisor reemplaza hoy. */
  private async coveredBy(userId: string, tenantId: string, timeZone: string): Promise<CoveredSupervisor[]> {
    const rows = await this.prisma.supervisorSubstitution.findMany({
      where: { ...activeSubstitutionWhere(tenantId, todayIn(timeZone)), substituteId: userId, absent: { isActive: true, role: 'SUBADMIN' } },
      select: {
        id: true,
        kind: true,
        endsOn: true,
        absent: { select: { id: true, firstName: true, lastName: true, permissions: true, vehicleScope: true, driverScope: true } },
      },
      orderBy: { endsOn: 'asc' },
    });
    return rows.map(({ id, kind, endsOn, absent: { id: absentId, ...a } }) => ({ substitutionId: id, kind, userId: absentId, endsOn, ...a }));
  }
}
