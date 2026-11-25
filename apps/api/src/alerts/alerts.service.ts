import { Injectable } from '@nestjs/common';
import { Prisma, type AlertSeverity, type AlertStatus } from '@prisma/client';
import { conflict, forbidden, notFound } from '../common/api-error';
import { canSeeVehicle, vehicleFilter, type TenantPrincipal } from '../common/principal';
import { serializeAlert } from '../common/serialize';
import type { GeoFixInput } from '../common/zod';
import { GeoService } from '../geo/geo.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../uploads/storage.service';
import { recomputeVehicleStatus } from '../vehicles/vehicle-status';
import { AlertNotifier } from './alert-notifier.service';

export interface IncidentInput {
  clientIncidentId: string;
  vehicleId: string;
  tripId: string | null;
  title: string;
  description: string;
  severity: AlertSeverity;
  blocksVehicle: boolean;
  photoKeys: string[];
  location: GeoFixInput | null;
}

const CLOSED: AlertStatus[] = ['RESOLVED', 'DISMISSED'];

@Injectable()
export class AlertsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: AlertNotifier,
    private readonly geo: GeoService,
  ) {}

  async list(user: TenantPrincipal, filter: { status?: AlertStatus[]; vehicleId?: string; limit: number }) {
    if (filter.vehicleId && !canSeeVehicle(user, filter.vehicleId)) return [];
    const rows = await this.prisma.maintenanceAlert.findMany({
      where: {
        tenantId: user.tenantId,
        vehicleId: filter.vehicleId ?? vehicleFilter(user),
        ...(filter.status?.length ? { status: { in: filter.status } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: filter.limit,
    });
    return rows.map(serializeAlert);
  }

  /**
   * Cambia el estado de una alerta. Cerrar (RESOLVED/DISMISSED) es definitivo. Al cerrar una
   * falla que bloquea, el vehículo vuelve a OPERATIONAL si no le quedan otras abiertas.
   * El Subadmin necesita `maintenance.close` para cerrar una falla que bloquea el vehículo.
   */
  async update(user: TenantPrincipal, id: string, input: { status: AlertStatus; resolutionNotes?: string | null; assignedToId?: string | null }) {
    const alert = await this.prisma.maintenanceAlert.findFirst({ where: { id, tenantId: user.tenantId, vehicleId: vehicleFilter(user) } });
    if (!alert) throw notFound();
    if (CLOSED.includes(alert.status)) throw conflict('alert_closed');
    const closing = CLOSED.includes(input.status);
    if (closing && alert.blocksVehicle && !user.permissions.has('maintenance.close')) throw forbidden('missing_permission');
    if (input.assignedToId) {
      const assignee = await this.prisma.user.findFirst({ where: { id: input.assignedToId, tenantId: user.tenantId, isActive: true, role: { in: ['ADMIN', 'SUBADMIN'] } } });
      if (!assignee) throw notFound('assignee_not_found');
    }
    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const a = await tx.maintenanceAlert.update({
        where: { id },
        data: {
          status: input.status,
          ...(input.assignedToId !== undefined ? { assignedToId: input.assignedToId } : {}),
          ...(input.status === 'ACKNOWLEDGED' && !alert.acknowledgedAt ? { acknowledgedAt: now, acknowledgedById: user.userId } : {}),
          ...(closing ? { resolvedAt: now, resolvedById: user.userId, resolutionNotes: input.resolutionNotes ?? null } : {}),
        },
      });
      await recomputeVehicleStatus(tx, user.tenantId, alert.vehicleId);
      return a;
    });
    return serializeAlert(updated);
  }

  /** Incidente en ruta reportado por el conductor. Idempotente por clientIncidentId (cola offline). */
  async reportIncident(user: TenantPrincipal, input: IncidentInput) {
    const dedupeKey = `incident:${input.clientIncidentId}`;
    const dup = await this.prisma.maintenanceAlert.findUnique({ where: { tenantId_dedupeKey: { tenantId: user.tenantId, dedupeKey } } });
    if (dup) return serializeAlert(dup);

    const assigned = await this.prisma.vehicleAssignment.findFirst({
      where: { tenantId: user.tenantId, vehicleId: input.vehicleId, driverId: user.userId, unassignedAt: null, vehicle: { archivedAt: null } },
      select: { vehicle: { select: { identifier: true } } },
    });
    if (!assigned) throw forbidden('vehicle_not_assigned');
    if (input.tripId) {
      const trip = await this.prisma.trip.count({ where: { id: input.tripId, tenantId: user.tenantId, driverId: user.userId } });
      if (!trip) throw notFound('trip_not_found');
    }
    const keys = [...new Set(input.photoKeys)];
    if (keys.some((k) => !StorageService.isSafeKey(k)) || (keys.length && (await this.prisma.attachment.count({ where: { tenantId: user.tenantId, storageKey: { in: keys } } })) !== keys.length)) {
      throw conflict('evidence_not_uploaded');
    }
    const address = input.location ? (input.location.address ?? (await this.geo.reverse(input.location.latitude, input.location.longitude))) : null;
    const location = input.location ? `\n📍 ${address ?? `${input.location.latitude.toFixed(5)}, ${input.location.longitude.toFixed(5)}`}` : '';

    try {
      const alert = await this.prisma.$transaction(async (tx) => {
        const a = await tx.maintenanceAlert.create({
          data: {
            tenantId: user.tenantId,
            vehicleId: input.vehicleId,
            tripId: input.tripId,
            source: 'ROUTE_INCIDENT',
            severity: input.severity,
            title: input.title,
            description: `${input.description}${location}`.slice(0, 5000),
            blocksVehicle: input.blocksVehicle,
            dedupeKey,
            reportedById: user.userId,
          },
        });
        if (keys.length) await tx.attachment.updateMany({ where: { tenantId: user.tenantId, storageKey: { in: keys } }, data: { alertId: a.id } });
        await recomputeVehicleStatus(tx, user.tenantId, input.vehicleId);
        return a;
      });
      this.notifier.notify(alert.id);
      return serializeAlert(alert);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const winner = await this.prisma.maintenanceAlert.findUnique({ where: { tenantId_dedupeKey: { tenantId: user.tenantId, dedupeKey } } });
        if (winner) return serializeAlert(winner);
      }
      throw e;
    }
  }
}
