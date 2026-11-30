import { Injectable, Logger } from '@nestjs/common';
import { effectiveFeatures } from '../common/features';
import type { DrivingEventType, Prisma } from '@prisma/client';
import type { GpsPosition } from '../gps/adapters/types';
import { PrismaService } from '../prisma/prisma.service';
import { driverScoringRulesOf, foldSpeeding, SCORING_FEATURE, SPEEDING_MERGE_GAP_SECONDS, speedThreshold, type SpeedingEpisode } from './scoring';

/** Posiciones recién recibidas de un vehículo (ya validadas por la ingesta GPS). */
export interface VehiclePositions {
  vehicleId: string;
  positions: readonly GpsPosition[];
}

const FEATURE_CACHE_MS = 60_000;

/**
 * Detecta episodios de manejo riesgoso al recibir posiciones GPS y los guarda en
 * driving_events, atribuidos al conductor de la ruta en curso:
 * - Exceso de velocidad: lecturas consecutivas sobre el límite de la empresa para el tipo de
 *   vehículo (+ tolerancia), agrupadas en un episodio con la velocidad máxima.
 * - Alarmas del proveedor: frenada, aceleración o giro brusco y exceso de velocidad (si la
 *   plataforma lo calcula con los límites de la vía y ControlFlota no lo detectó ya).
 *
 * Solo trabaja para empresas cuyo plan incluye la evaluación de conductores. Es idempotente:
 * un reenvío de las mismas posiciones no duplica ni infla episodios.
 */
@Injectable()
export class DrivingEventsDetector {
  private readonly logger = new Logger(DrivingEventsDetector.name);
  private readonly featureCache = new Map<string, { enabled: boolean; settings: unknown; at: number }>();

  constructor(private readonly prisma: PrismaService) {}

  /** Nunca lanza: un error aquí no debe frenar la ingesta de posiciones. */
  async process(tenantId: string, batches: readonly VehiclePositions[]): Promise<void> {
    try {
      const tenant = await this.tenantConfig(tenantId);
      if (!tenant.enabled) return;
      const rules = driverScoringRulesOf(tenant.settings);
      const vehicles = await this.prisma.vehicle.findMany({ where: { tenantId, id: { in: batches.map((b) => b.vehicleId) } }, select: { id: true, type: true } });
      const typeOf = new Map(vehicles.map((v) => [v.id, v.type]));
      for (const batch of batches) {
        const type = typeOf.get(batch.vehicleId);
        if (!type || batch.positions.length === 0) continue;
        const { limitKph, thresholdKph } = speedThreshold(rules, type);
        const episodes = await this.speeding(tenantId, batch, limitKph, thresholdKph);
        await this.alarms(tenantId, batch, episodes);
      }
    } catch (e) {
      this.logger.error(`Detección de eventos de manejo (${tenantId}): ${(e as Error).message}`);
    }
  }

  /** Olvida la caché del plan (al cambiar la configuración o el plan). */
  invalidate(tenantId: string): void {
    this.featureCache.delete(tenantId);
  }

  private async tenantConfig(tenantId: string) {
    const cached = this.featureCache.get(tenantId);
    if (cached && Date.now() - cached.at < FEATURE_CACHE_MS) return cached;
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { settings: true, featureOverrides: true, planRef: { select: { features: true } } } });
    const entry = { enabled: !!t && effectiveFeatures(t.planRef.features, t.featureOverrides).includes(SCORING_FEATURE), settings: t?.settings ?? {}, at: Date.now() };
    this.featureCache.set(tenantId, entry);
    return entry;
  }

  /** Devuelve los episodios de velocidad del lote (para no duplicar alarmas de exceso del proveedor). */
  private async speeding(tenantId: string, batch: VehiclePositions, limitKph: number, thresholdKph: number): Promise<SpeedingEpisode[]> {
    const withSpeed = batch.positions.filter((p) => typeof p.speedKph === 'number');
    if (!withSpeed.some((p) => (p.speedKph as number) > thresholdKph)) return [];
    const first = withSpeed.reduce((a, b) => (b.recordedAt < a ? b.recordedAt : a), withSpeed[0]!.recordedAt);
    // Último episodio que podría continuar con este lote.
    const open = await this.prisma.drivingEvent.findFirst({
      where: { vehicleId: batch.vehicleId, type: 'SPEEDING', source: 'GPS_SPEED', endedAt: { gte: new Date(first.getTime() - SPEEDING_MERGE_GAP_SECONDS * 1000) } },
      orderBy: { startedAt: 'desc' },
    });
    const openEpisode = open ? { startedAt: open.startedAt, endedAt: open.endedAt, maxSpeedKph: open.maxSpeedKph ?? 0, readings: open.readings } : null;
    const { updated, created } = foldSpeeding(withSpeed.map((p) => ({ recordedAt: p.recordedAt, speedKph: p.speedKph ?? null })), thresholdKph, openEpisode);

    if (open && updated) {
      await this.prisma.drivingEvent.update({ where: { id: open.id }, data: { endedAt: updated.endedAt, maxSpeedKph: updated.maxSpeedKph, readings: updated.readings } });
    }
    if (created.length) {
      const rows: Prisma.DrivingEventCreateManyInput[] = [];
      for (const ep of created) {
        // Ubicación: la lectura de velocidad máxima del episodio.
        const peak = withSpeed.find((p) => p.recordedAt >= ep.startedAt && p.recordedAt <= ep.endedAt && p.speedKph === ep.maxSpeedKph) ?? withSpeed[0]!;
        const who = await this.driverAt(tenantId, batch.vehicleId, ep.startedAt);
        rows.push({
          tenantId,
          vehicleId: batch.vehicleId,
          driverId: who.driverId,
          tripId: who.tripId,
          type: 'SPEEDING',
          source: 'GPS_SPEED',
          startedAt: ep.startedAt,
          endedAt: ep.endedAt,
          latitude: peak.latitude,
          longitude: peak.longitude,
          maxSpeedKph: ep.maxSpeedKph,
          limitKph,
          readings: ep.readings,
        });
      }
      await this.prisma.drivingEvent.createMany({ data: rows, skipDuplicates: true });
    }
    return [...(updated ? [updated] : []), ...created];
  }

  private async alarms(tenantId: string, batch: VehiclePositions, speedingEpisodes: readonly SpeedingEpisode[]): Promise<void> {
    const rows: Prisma.DrivingEventCreateManyInput[] = [];
    for (const p of batch.positions) {
      for (const alarm of p.alarms ?? []) {
        const type: DrivingEventType = alarm;
        if (type === 'SPEEDING') {
          const t = p.recordedAt.getTime();
          const covered = speedingEpisodes.some((e) => t >= e.startedAt.getTime() - 60_000 && t <= e.endedAt.getTime() + 60_000);
          if (covered) continue;
          const existing = await this.prisma.drivingEvent.count({
            where: { vehicleId: batch.vehicleId, type: 'SPEEDING', startedAt: { lte: new Date(t + 60_000) }, endedAt: { gte: new Date(t - 60_000) } },
          });
          if (existing) continue;
        }
        const who = await this.driverAt(tenantId, batch.vehicleId, p.recordedAt);
        rows.push({
          tenantId,
          vehicleId: batch.vehicleId,
          driverId: who.driverId,
          tripId: who.tripId,
          type,
          source: 'PROVIDER_ALARM',
          startedAt: p.recordedAt,
          endedAt: p.recordedAt,
          latitude: p.latitude,
          longitude: p.longitude,
          maxSpeedKph: typeof p.speedKph === 'number' ? p.speedKph : null,
        });
      }
    }
    if (rows.length) await this.prisma.drivingEvent.createMany({ data: rows, skipDuplicates: true });
  }

  /**
   * Conductor del vehículo en un instante: el de la ruta (iniciada con checklist) que estaba en
   * curso; si no había ruta, el único conductor asignado al vehículo en ese momento.
   */
  async driverAt(tenantId: string, vehicleId: string, at: Date): Promise<{ driverId: string | null; tripId: string | null }> {
    const trip = await this.prisma.trip.findFirst({
      where: { tenantId, vehicleId, status: { not: 'CANCELLED' }, startedAt: { lte: at }, OR: [{ endedAt: null }, { endedAt: { gte: at } }] },
      orderBy: { startedAt: 'desc' },
      select: { id: true, driverId: true },
    });
    if (trip) return { driverId: trip.driverId, tripId: trip.id };
    const assigned = await this.prisma.vehicleAssignment.findMany({
      where: { tenantId, vehicleId, assignedAt: { lte: at }, OR: [{ unassignedAt: null }, { unassignedAt: { gt: at } }] },
      select: { driverId: true },
      take: 5,
    });
    const drivers = [...new Set(assigned.map((a) => a.driverId))];
    return { driverId: drivers.length === 1 ? drivers[0]! : null, tripId: null };
  }
}
