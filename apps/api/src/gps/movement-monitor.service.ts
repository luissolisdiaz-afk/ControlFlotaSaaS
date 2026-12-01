import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { effectiveFeatures } from '../common/features';
import { Prisma, type AlertSeverity } from '@prisma/client';
import type { AlertNotifier } from '../alerts/alert-notifier.service';
import { gpsRulesOf, type GpsRules } from '../common/serialize';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { firstMovementAt, type MovementThresholds, type Reading } from './movement';

const TICK_MS = 60_000;
const MIN = 60_000;
/** Se buscan lecturas desde un poco antes del inicio para tener el punto de referencia. */
const REFERENCE_LOOKBACK_MS = 15 * MIN;
/** Rutas más antiguas no se evalúan (p. ej. al vincular hoy un GPS a un vehículo con ruta vieja). */
const TRIP_MAX_AGE_MS = 12 * 60 * MIN;
/** Las revisiones del inicio (sin señal, conductor lejos) solo valen para rutas recientes. */
const START_CHECK_MAX_AGE_MS = 2 * 60 * MIN;
/** Margen para que lleguen las primeras posiciones tras iniciar la ruta. */
const START_GRACE_MS = 2 * MIN;
/** Ventana máxima hacia atrás para detectar movimiento sin ruta. */
const MOVING_LOOKBACK_MS = 6 * 60 * MIN;
const MAX_READINGS = 2000;

const KEY = {
  still: (tripId: string) => `gps:trip-still:${tripId}`,
  silent: (tripId: string) => `gps:silent-start:${tripId}`,
  far: (tripId: string) => `gps:far:${tripId}`,
  moving: (vehicleId: string, since: Date) => `gps:moving-no-trip:${vehicleId}:${since.getTime()}`,
};

/**
 * Cruza las rutas (checklist de inicio) con la telemetría GPS, igual para todos los proveedores
 * porque trabaja sobre `telemetry_readings` ya normalizadas:
 *
 * 1. Ruta iniciada y el vehículo no se mueve en `tripNoMovementMinutes`. Se cierra sola si después se mueve.
 * 2. Vehículo en movimiento sin ruta iniciada durante `movementWithoutTripMinutes`. Se cierra sola si luego se inicia ruta.
 * 3. GPS sin señal al iniciar ruta (sin lecturas en los `gpsSilentMinutes` previos).
 * 4. Teléfono del conductor a más de `phoneToVehicleMaxM` del GPS del vehículo al iniciar.
 *
 * Nunca bloquea al conductor: solo genera alertas (panel, correo, webhook). Idempotente por dedupe_key.
 */
@Injectable()
export class MovementMonitor implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(MovementMonitor.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: Pick<AlertNotifier, 'notify'>,
  ) {}

  onModuleInit(): void {
    if (env().DISABLE_JOBS) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.runOnce();
    } catch (e) {
      this.logger.error(e);
    } finally {
      this.running = false;
    }
  }

  /** Evalúa todas las empresas activas. `now` permite simular la hora en pruebas. */
  async runOnce(now = new Date(), onlyTenantId?: string): Promise<{ created: number; resolved: number }> {
    const tenants = await this.prisma.tenant.findMany({
      where: { status: { in: ['ACTIVE', 'TRIAL'] }, ...(onlyTenantId ? { id: onlyTenantId } : {}) },
      select: { id: true, settings: true, timezone: true, featureOverrides: true, planRef: { select: { features: true } } },
    }).then((rows) => rows.filter((t) => effectiveFeatures(t.planRef.features, t.featureOverrides).includes('gps')));
    const totals = { created: 0, resolved: 0 };
    for (const t of tenants) {
      try {
        const r = await this.runTenant(t.id, gpsRulesOf(t.settings), t.timezone, now);
        totals.created += r.created;
        totals.resolved += r.resolved;
      } catch (e) {
        this.logger.error(`Monitor GPS falló para la empresa ${t.id}: ${e instanceof Error ? e.message : e}`);
      }
    }
    return totals;
  }

  private async runTenant(tenantId: string, rules: GpsRules, timeZone: string, now: Date) {
    const movement: MovementThresholds = {
      distanceM: rules.movementDistanceM,
      odometerKm: rules.movementOdometerKm,
      speedKph: rules.movementSpeedKph,
      consecutiveReadings: rules.movementConsecutiveReadings,
    };
    const ctx: Ctx = { tenantId, timeZone, now, movement, created: 0, resolved: 0 };
    await this.resolveRecovered(ctx);
    if (rules.gpsSilentMinutes > 0 || rules.phoneToVehicleMaxM > 0) await this.checkTripStarts(ctx, rules);
    if (rules.tripNoMovementMinutes > 0) await this.checkTripsWithoutMovement(ctx, rules.tripNoMovementMinutes);
    if (rules.movementWithoutTripMinutes > 0) await this.checkMovementWithoutTrip(ctx, rules.movementWithoutTripMinutes);
    return { created: ctx.created, resolved: ctx.resolved };
  }

  // --- Reglas -------------------------------------------------------------------------------

  /** Reglas 3 y 4: revisiones al momento de iniciar la ruta. */
  private async checkTripStarts(ctx: Ctx, rules: GpsRules) {
    const trips = await this.prisma.trip.findMany({
      where: {
        tenantId: ctx.tenantId,
        status: { not: 'CANCELLED' },
        startedAt: { gte: new Date(ctx.now.getTime() - START_CHECK_MAX_AGE_MS), lte: new Date(ctx.now.getTime() - START_GRACE_MS) },
        vehicle: { externalGpsId: { not: null }, archivedAt: null },
      },
      include: { vehicle: { select: { identifier: true, lastKnownAt: true } }, driver: { select: { firstName: true, lastName: true } } },
    });
    if (!trips.length) return;
    const existing = await this.existingKeys(ctx.tenantId, trips.flatMap((t) => [KEY.silent(t.id), KEY.far(t.id)]));

    for (const trip of trips) {
      const who = `${trip.driver.firstName} ${trip.driver.lastName}`;
      if (rules.gpsSilentMinutes > 0 && !existing.has(KEY.silent(trip.id))) {
        const from = new Date(trip.startedAt.getTime() - rules.gpsSilentMinutes * MIN);
        const to = new Date(trip.startedAt.getTime() + START_GRACE_MS);
        const readings = await this.prisma.telemetryReading.count({ where: { vehicleId: trip.vehicleId, recordedAt: { gte: from, lte: to } } });
        if (readings === 0) {
          const last = trip.vehicle.lastKnownAt ? `Último reporte: ${this.fmt(trip.vehicle.lastKnownAt, ctx.timeZone, true)}.` : 'El equipo nunca ha reportado.';
          await this.create(ctx, {
            vehicleId: trip.vehicleId,
            tripId: trip.id,
            severity: 'MEDIUM',
            title: `GPS sin señal al iniciar ruta (${trip.vehicle.identifier})`,
            description: `${who} inició ruta a las ${this.fmt(trip.startedAt, ctx.timeZone)} y el GPS del vehículo no reportó en los ${rules.gpsSilentMinutes} minutos previos. ${last}`,
            dedupeKey: KEY.silent(trip.id),
          });
        }
      }
      if (rules.phoneToVehicleMaxM > 0 && !existing.has(KEY.far(trip.id))) {
        const sub = await this.prisma.checklistSubmission.findFirst({
          where: { id: trip.preTripSubmissionId, tenantId: ctx.tenantId },
          select: { phoneToVehicleDistanceM: true },
        });
        const d = sub?.phoneToVehicleDistanceM;
        if (d !== null && d !== undefined && d > rules.phoneToVehicleMaxM) {
          await this.create(ctx, {
            vehicleId: trip.vehicleId,
            tripId: trip.id,
            severity: 'MEDIUM',
            title: `Conductor lejos del vehículo al iniciar ruta (${trip.vehicle.identifier})`,
            description: `Al hacer el checklist de inicio, el teléfono de ${who} estaba a ${formatDistance(d)} del GPS del vehículo (máximo configurado: ${formatDistance(rules.phoneToVehicleMaxM)}).`,
            dedupeKey: KEY.far(trip.id),
          });
        }
      }
    }
  }

  /** Regla 1: ruta en curso sin movimiento tras el plazo. */
  private async checkTripsWithoutMovement(ctx: Ctx, minutes: number) {
    const trips = await this.prisma.trip.findMany({
      where: {
        tenantId: ctx.tenantId,
        status: 'IN_PROGRESS',
        startedAt: { gte: new Date(ctx.now.getTime() - TRIP_MAX_AGE_MS), lte: new Date(ctx.now.getTime() - minutes * MIN) },
        vehicle: { externalGpsId: { not: null }, archivedAt: null },
      },
      include: { vehicle: { select: { identifier: true } }, driver: { select: { firstName: true, lastName: true } } },
    });
    if (!trips.length) return;
    const existing = await this.existingKeys(ctx.tenantId, trips.flatMap((t) => [KEY.still(t.id), KEY.silent(t.id)]));

    for (const trip of trips) {
      if (existing.has(KEY.still(trip.id))) continue;
      const { moved, hasDataAfterStart } = await this.movedSince(ctx, trip.vehicleId, trip.startedAt);
      if (moved) continue;
      // Sin datos y ya avisamos "sin señal al iniciar": no repetir.
      if (!hasDataAfterStart && existing.has(KEY.silent(trip.id))) continue;
      await this.create(ctx, {
        vehicleId: trip.vehicleId,
        tripId: trip.id,
        severity: 'MEDIUM',
        title: `Ruta iniciada y el vehículo no se mueve (${trip.vehicle.identifier})`,
        description:
          `${trip.driver.firstName} ${trip.driver.lastName} inició ruta a las ${this.fmt(trip.startedAt, ctx.timeZone)} ` +
          `y el GPS no registra movimiento en ${minutes} minutos.` +
          (hasDataAfterStart ? '' : ' El equipo GPS no ha enviado datos desde el inicio.'),
        dedupeKey: KEY.still(trip.id),
      });
    }
  }

  /** Regla 2: el vehículo se mueve y no hay ruta iniciada. */
  private async checkMovementWithoutTrip(ctx: Ctx, minutes: number) {
    const lookbackStart = new Date(ctx.now.getTime() - MOVING_LOOKBACK_MS);
    const vehicles = await this.prisma.vehicle.findMany({
      where: {
        tenantId: ctx.tenantId,
        archivedAt: null,
        externalGpsId: { not: null },
        lastKnownAt: { gte: lookbackStart },
        // En taller lo mueve el mecánico (pruebas de ruta): no es uso sin ruta.
        status: { not: 'IN_MAINTENANCE' },
        trips: { none: { status: 'IN_PROGRESS' } },
      },
      select: { id: true, identifier: true },
    });
    for (const v of vehicles) {
      const [openAlert, lastTrip, lastClosed] = await Promise.all([
        this.prisma.maintenanceAlert.findFirst({
          where: { tenantId: ctx.tenantId, vehicleId: v.id, dedupeKey: { startsWith: 'gps:moving-no-trip:' }, status: { in: ['OPEN', 'ACKNOWLEDGED', 'IN_PROGRESS'] } },
          select: { id: true },
        }),
        this.prisma.trip.findFirst({ where: { tenantId: ctx.tenantId, vehicleId: v.id }, orderBy: { startedAt: 'desc' }, select: { startedAt: true, endedAt: true } }),
        this.prisma.maintenanceAlert.findFirst({
          where: { tenantId: ctx.tenantId, vehicleId: v.id, dedupeKey: { startsWith: 'gps:moving-no-trip:' } },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true, resolvedAt: true, updatedAt: true },
        }),
      ]);
      if (openAlert) continue; // Un aviso por episodio: mientras siga abierto no se repite.
      const floor = maxDate(lookbackStart, lastTrip ? (lastTrip.endedAt ?? lastTrip.startedAt) : null, lastClosed ? (lastClosed.resolvedAt ?? lastClosed.updatedAt) : null);
      const readings = await this.readings(v.id, floor, ctx.now);
      const since = firstMovementAt(readings, ctx.movement);
      if (!since || since.getTime() > ctx.now.getTime() - minutes * MIN) continue;
      await this.create(ctx, {
        vehicleId: v.id,
        tripId: null,
        severity: 'HIGH',
        title: `Vehículo en movimiento sin ruta iniciada (${v.identifier})`,
        description: `El GPS detecta movimiento desde las ${this.fmt(since, ctx.timeZone)} y nadie ha hecho el checklist de inicio de ruta (plazo: ${minutes} minutos).`,
        dedupeKey: KEY.moving(v.id, since),
      });
    }
  }

  /** Cierra solas las alertas cuya causa desapareció (el vehículo se movió o se inició ruta). */
  private async resolveRecovered(ctx: Ctx) {
    const open = await this.prisma.maintenanceAlert.findMany({
      where: {
        tenantId: ctx.tenantId,
        status: { in: ['OPEN', 'ACKNOWLEDGED'] },
        OR: [{ dedupeKey: { startsWith: 'gps:trip-still:' } }, { dedupeKey: { startsWith: 'gps:moving-no-trip:' } }],
      },
      select: { id: true, dedupeKey: true, vehicleId: true, tripId: true },
    });
    for (const a of open) {
      let notes: string | null = null;
      if (a.dedupeKey!.startsWith('gps:trip-still:') && a.tripId) {
        const trip = await this.prisma.trip.findFirst({ where: { id: a.tripId, tenantId: ctx.tenantId }, select: { startedAt: true } });
        if (!trip) continue;
        const { moved } = await this.movedSince(ctx, a.vehicleId, trip.startedAt);
        if (moved) notes = `Cerrada automáticamente: el GPS detectó movimiento a las ${this.fmt(moved, ctx.timeZone)}.`;
      } else if (a.dedupeKey!.startsWith('gps:moving-no-trip:')) {
        const since = new Date(Number(a.dedupeKey!.split(':').pop()));
        // Ruta iniciada después de comenzar el movimiento (o poco antes, por desfase del reloj del teléfono).
        const trip = await this.prisma.trip.findFirst({
          where: { tenantId: ctx.tenantId, vehicleId: a.vehicleId, startedAt: { gte: new Date(since.getTime() - REFERENCE_LOOKBACK_MS) } },
          orderBy: { startedAt: 'asc' },
          select: { startedAt: true },
        });
        if (trip) notes = `Cerrada automáticamente: se inició ruta a las ${this.fmt(trip.startedAt, ctx.timeZone)}.`;
      }
      if (!notes) continue;
      const r = await this.prisma.maintenanceAlert.updateMany({
        where: { id: a.id, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
        data: { status: 'RESOLVED', resolvedAt: ctx.now, resolutionNotes: notes },
      });
      ctx.resolved += r.count;
    }
  }

  // --- Apoyo --------------------------------------------------------------------------------

  /** ¿Se movió el vehículo desde `start`? La referencia es la última lectura previa al inicio. */
  private async movedSince(ctx: Ctx, vehicleId: string, start: Date): Promise<{ moved: Date | null; hasDataAfterStart: boolean }> {
    const readings = await this.readings(vehicleId, new Date(start.getTime() - REFERENCE_LOOKBACK_MS), ctx.now);
    let refIdx = 0;
    for (let i = 0; i < readings.length; i++) if (readings[i]!.recordedAt <= start) refIdx = i;
    const fromRef = readings.slice(refIdx);
    return { moved: firstMovementAt(fromRef, ctx.movement), hasDataAfterStart: readings.some((r) => r.recordedAt > start) };
  }

  private async readings(vehicleId: string, from: Date, to: Date): Promise<Reading[]> {
    return this.prisma.telemetryReading.findMany({
      where: { vehicleId, recordedAt: { gte: from, lte: to } },
      orderBy: { recordedAt: 'asc' },
      take: MAX_READINGS,
      select: { latitude: true, longitude: true, recordedAt: true, speedKph: true, odometerKm: true },
    }).then((rows) => rows.map((r) => ({ ...r, speedKph: r.speedKph === null ? null : Number(r.speedKph), odometerKm: r.odometerKm === null ? null : Number(r.odometerKm) })));
  }

  private async existingKeys(tenantId: string, keys: string[]): Promise<Set<string>> {
    const rows = await this.prisma.maintenanceAlert.findMany({ where: { tenantId, dedupeKey: { in: keys } }, select: { dedupeKey: true } });
    return new Set(rows.map((r) => r.dedupeKey!));
  }

  private async create(ctx: Ctx, a: { vehicleId: string; tripId: string | null; severity: AlertSeverity; title: string; description: string; dedupeKey: string }) {
    try {
      const alert = await this.prisma.maintenanceAlert.create({
        data: { tenantId: ctx.tenantId, source: 'TELEMETRY', blocksVehicle: false, ...a },
      });
      ctx.created++;
      this.notifier.notify(alert.id);
    } catch (e) {
      // Otra instancia la creó primero: idempotente.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return;
      throw e;
    }
  }

  private fmt(d: Date, timeZone: string, withDate = false): string {
    return new Intl.DateTimeFormat('es-CL', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(withDate ? { day: '2-digit', month: '2-digit' } : {}) }).format(d);
  }
}

interface Ctx {
  tenantId: string;
  timeZone: string;
  now: Date;
  movement: MovementThresholds;
  created: number;
  resolved: number;
}

function maxDate(...dates: (Date | null)[]): Date {
  return new Date(Math.max(...dates.filter((d): d is Date => d !== null).map((d) => d.getTime())));
}

function formatDistance(m: number): string {
  return m >= 1000 ? `${(m / 1000).toLocaleString('es-CL', { maximumFractionDigits: 1 })} km` : `${Math.round(m)} m`;
}
