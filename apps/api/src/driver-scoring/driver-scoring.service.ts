import { Injectable } from '@nestjs/common';
import { effectiveFeatures } from '../common/features';
import { Prisma, type DrivingEventType, type TrafficFineCategory, type TrafficFineSeverity, type TrafficFineStatus } from '@prisma/client';
import { ApiError, forbidden, notFound, unprocessable } from '../common/api-error';
import { localDateKey, startOfLocalDay } from '../common/geo';
import { canSeeDriver, canSeeVehicle, driverFilter, vehicleFilter, type TenantPrincipal } from '../common/principal';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { DrivingEventsDetector } from './driving-events.detector';
import {
  computeDriverScore,
  driverScoringRulesOf,
  HARSH_EVENT_TYPES,
  SCORING_FEATURE,
  scoringRulesProblems,
  speedingLevel,
  tripKm,
  type DriverPeriodData,
  type DriverScoringRules,
  type DriverScoreResult,
} from './scoring';

const DAY_MS = 86_400_000;
const TREND_MONTHS = 6;

export interface PeriodInput {
  /** YYYY-MM-DD en la zona horaria de la empresa (ambos inclusive). */
  from?: string;
  to?: string;
}

export interface FineInput {
  vehicleId: string;
  /** null = atribuir al conductor de la ruta de ese momento. */
  driverId: string | null;
  occurredAt: string;
  category: TrafficFineCategory;
  severity: TrafficFineSeverity;
  status?: TrafficFineStatus;
  ticketNumber: string | null;
  authority: string | null;
  location: string | null;
  amount: number | null;
  description: string | null;
}

export type FinePatch = Partial<Omit<FineInput, 'vehicleId'>>;

export interface EventsFilter extends PeriodInput {
  driverId?: string;
  vehicleId?: string;
  type?: DrivingEventType;
  /** Solo eventos sin conductor atribuido. */
  unattributed?: boolean;
  limit: number;
}

export interface FinesFilter extends PeriodInput {
  driverId?: string;
  vehicleId?: string;
  status?: TrafficFineStatus;
  limit: number;
}

const name = (u: { firstName: string; lastName: string } | null | undefined) => (u ? `${u.firstName} ${u.lastName}`.trim() : null);

const eventInclude = {
  vehicle: { select: { identifier: true } },
  driver: { select: { firstName: true, lastName: true } },
  dismissedBy: { select: { firstName: true, lastName: true } },
} satisfies Prisma.DrivingEventInclude;
type EventRow = Prisma.DrivingEventGetPayload<{ include: typeof eventInclude }>;

const fineInclude = {
  vehicle: { select: { identifier: true } },
  driver: { select: { firstName: true, lastName: true } },
  createdBy: { select: { firstName: true, lastName: true } },
} satisfies Prisma.TrafficFineInclude;
type FineRow = Prisma.TrafficFineGetPayload<{ include: typeof fineInclude }>;

export function serializeEvent(e: EventRow, rules: DriverScoringRules) {
  return {
    id: e.id,
    type: e.type,
    source: e.source,
    vehicleId: e.vehicleId,
    vehicleIdentifier: e.vehicle.identifier,
    driverId: e.driverId,
    driverName: name(e.driver),
    tripId: e.tripId,
    startedAt: e.startedAt.toISOString(),
    endedAt: e.endedAt.toISOString(),
    durationSeconds: Math.round((e.endedAt.getTime() - e.startedAt.getTime()) / 1000),
    latitude: e.latitude,
    longitude: e.longitude,
    maxSpeedKph: e.maxSpeedKph,
    limitKph: e.limitKph,
    /** Gravedad con los umbrales actuales (solo excesos de velocidad). */
    level: e.type === 'SPEEDING' ? speedingLevel(rules, e.maxSpeedKph, e.limitKph) : null,
    dismissedAt: e.dismissedAt?.toISOString() ?? null,
    dismissedByName: name(e.dismissedBy),
    dismissReason: e.dismissReason,
  };
}

export function serializeFine(f: FineRow) {
  return {
    id: f.id,
    vehicleId: f.vehicleId,
    vehicleIdentifier: f.vehicle.identifier,
    driverId: f.driverId,
    driverName: name(f.driver),
    driverAutoAssigned: f.driverAutoAssigned,
    occurredAt: f.occurredAt.toISOString(),
    category: f.category,
    severity: f.severity,
    status: f.status,
    ticketNumber: f.ticketNumber,
    authority: f.authority,
    location: f.location,
    amount: f.amount === null ? null : Number(f.amount),
    currency: f.currency,
    description: f.description,
    createdByName: name(f.createdBy),
    createdAt: f.createdAt.toISOString(),
  };
}

/**
 * Evaluación de conductores (función premium del plan): puntaje 1-100 por conductor, detalle
 * con tendencia mensual, eventos de manejo (con descarte justificado) y multas de tránsito.
 * Admin: todo. Supervisor: con el permiso "drivers.scoring", solo los conductores (y vehículos)
 * de su alcance. El conductor no accede (por ahora).
 */
@Injectable()
export class DriverScoringService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly detector: DrivingEventsDetector,
  ) {}

  // --- Plan y configuración ----------------------------------------------------------------

  private async tenant(tenantId: string) {
    const t = await this.prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { timezone: true, settings: true, featureOverrides: true, planRef: { select: { features: true, name: true } } },
    });
    return { timeZone: t.timezone, settings: t.settings, rules: driverScoringRulesOf(t.settings), enabled: effectiveFeatures(t.planRef.features, t.featureOverrides).includes(SCORING_FEATURE), planName: t.planRef.name };
  }

  /** Empresa con la función en su plan; si no, 403 `feature_not_in_plan`. */
  private async enabledTenant(tenantId: string) {
    const t = await this.tenant(tenantId);
    if (!t.enabled) throw new ApiError('feature_not_in_plan', 403, 'Tu plan no incluye la evaluación de conductores');
    return t;
  }

  async settings(p: TenantPrincipal) {
    const t = await this.tenant(p.tenantId);
    return { enabled: t.enabled, feature: SCORING_FEATURE, planName: t.planName, rules: t.rules };
  }

  async updateSettings(p: TenantPrincipal, rules: DriverScoringRules) {
    await this.enabledTenant(p.tenantId);
    const problems = scoringRulesProblems(rules);
    if (problems.length) throw unprocessable(problems[0]!, problems);
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.tenant.findUniqueOrThrow({ where: { id: p.tenantId }, select: { settings: true } });
      const settings = { ...((current.settings ?? {}) as Record<string, unknown>), driverScoring: rules };
      await tx.tenant.update({ where: { id: p.tenantId }, data: { settings: settings as unknown as Prisma.InputJsonObject } });
      await this.audit.log({ tenantId: p.tenantId, actorId: p.userId, action: 'driver_scoring.settings_changed', entityType: 'tenant', entityId: p.tenantId, data: { weights: rules.weights } }, tx);
    });
    this.detector.invalidate(p.tenantId);
    return this.settings(p);
  }

  // --- Períodos ----------------------------------------------------------------------------

  private period(input: PeriodInput, rules: DriverScoringRules, timeZone: string) {
    const now = new Date();
    const to = input.to ? new Date(startOfLocalDay(new Date(`${input.to}T12:00:00Z`), timeZone).getTime() + DAY_MS) : now;
    const from = input.from ? startOfLocalDay(new Date(`${input.from}T12:00:00Z`), timeZone) : new Date(to.getTime() - rules.periodDays * DAY_MS);
    if (from >= to) throw unprocessable('invalid_period');
    if (to.getTime() - from.getTime() > 400 * DAY_MS) throw unprocessable('period_too_long');
    return { from, to, finesFrom: new Date(to.getTime() - rules.finesLookbackDays * DAY_MS) };
  }

  private periodDto(range: { from: Date; to: Date; finesFrom: Date }, timeZone: string) {
    return {
      from: localDateKey(range.from, timeZone),
      to: localDateKey(new Date(range.to.getTime() - 1), timeZone),
      finesFrom: localDateKey(range.finesFrom, timeZone),
    };
  }

  /** Datos por conductor en un período (km de rutas terminadas, eventos no descartados, multas no anuladas). */
  private async load(tenantId: string, driverIds: readonly string[], range: { from: Date; to: Date; finesFrom: Date }): Promise<Map<string, DriverPeriodData & { maxSpeedKph: number | null; lastEventAt: Date | null }>> {
    const ids = [...driverIds];
    const [trips, events, fines] = await Promise.all([
      this.prisma.trip.findMany({
        where: { tenantId, driverId: { in: ids }, status: 'COMPLETED', endedAt: { gte: range.from, lt: range.to } },
        select: { driverId: true, startOdometerKm: true, endOdometerKm: true, vehicle: { select: { externalGpsId: true } } },
      }),
      this.prisma.drivingEvent.findMany({
        where: { tenantId, driverId: { in: ids }, dismissedAt: null, startedAt: { gte: range.from, lt: range.to } },
        select: { driverId: true, type: true, maxSpeedKph: true, limitKph: true, startedAt: true },
      }),
      this.prisma.trafficFine.findMany({
        where: { tenantId, driverId: { in: ids }, status: { not: 'ANNULLED' }, occurredAt: { gte: range.finesFrom, lt: range.to } },
        select: { driverId: true, severity: true },
      }),
    ]);
    const out = new Map(ids.map((id) => [id, { gpsKm: 0, totalKm: 0, speeding: [] as { maxSpeedKph: number | null; limitKph: number | null }[], harshCount: 0, fines: [] as { severity: TrafficFineSeverity }[], maxSpeedKph: null as number | null, lastEventAt: null as Date | null }]));
    for (const t of trips) {
      const d = out.get(t.driverId)!;
      const km = tripKm(t.startOdometerKm, t.endOdometerKm);
      d.totalKm += km;
      if (t.vehicle.externalGpsId) d.gpsKm += km;
    }
    const harsh = new Set<string>(HARSH_EVENT_TYPES);
    for (const e of events) {
      const d = out.get(e.driverId!)!;
      if (e.type === 'SPEEDING') {
        d.speeding.push({ maxSpeedKph: e.maxSpeedKph, limitKph: e.limitKph });
        if (e.maxSpeedKph !== null && (d.maxSpeedKph === null || e.maxSpeedKph > d.maxSpeedKph)) d.maxSpeedKph = e.maxSpeedKph;
      } else if (harsh.has(e.type)) d.harshCount++;
      if (!d.lastEventAt || e.startedAt > d.lastEventAt) d.lastEventAt = e.startedAt;
    }
    for (const f of fines) out.get(f.driverId!)!.fines.push({ severity: f.severity });
    return out;
  }

  private canUse(p: TenantPrincipal) {
    if (p.role === 'ADMIN') return;
    if (p.role === 'SUBADMIN' && p.permissions.has('drivers.scoring')) return;
    throw forbidden('missing_permission');
  }

  private driversWhere(p: TenantPrincipal): Prisma.UserWhereInput {
    return { tenantId: p.tenantId, role: 'WORKER', id: driverFilter(p) };
  }

  // --- Ranking -----------------------------------------------------------------------------

  async ranking(p: TenantPrincipal, input: PeriodInput & { includeInactive?: boolean }) {
    this.canUse(p);
    const t = await this.tenant(p.tenantId);
    if (!t.enabled) return { enabled: false as const, feature: SCORING_FEATURE, planName: t.planName };
    const range = this.period(input, t.rules, t.timeZone);
    const span = range.to.getTime() - range.from.getTime();
    const previous = { from: new Date(range.from.getTime() - span), to: range.from, finesFrom: new Date(range.from.getTime() - t.rules.finesLookbackDays * DAY_MS) };

    const drivers = await this.prisma.user.findMany({
      where: { ...this.driversWhere(p), ...(input.includeInactive ? {} : { isActive: true }) },
      select: { id: true, firstName: true, lastName: true, nationalId: true, isActive: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });
    const ids = drivers.map((d) => d.id);
    const [now, before, unattributed] = await Promise.all([
      this.load(p.tenantId, ids, range),
      this.load(p.tenantId, ids, previous),
      this.prisma.drivingEvent.count({ where: { tenantId: p.tenantId, driverId: null, dismissedAt: null, startedAt: { gte: range.from, lt: range.to }, vehicleId: vehicleFilter(p) } }),
    ]);

    const rows = drivers.map((d) => {
      const data = now.get(d.id)!;
      const result = computeDriverScore(data, t.rules);
      const prev = computeDriverScore(before.get(d.id)!, t.rules).score;
      return {
        driverId: d.id,
        name: `${d.firstName} ${d.lastName}`.trim(),
        nationalId: d.nationalId,
        isActive: d.isActive,
        ...result,
        previousScore: prev,
        delta: result.score !== null && prev !== null ? result.score - prev : null,
        maxSpeedKph: data.maxSpeedKph,
        lastEventAt: data.lastEventAt?.toISOString() ?? null,
      };
    });
    // Mejor puntaje primero; "sin datos" al final.
    rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.name.localeCompare(b.name, 'es'));
    const scored = rows.filter((r) => r.score !== null);
    const count = (band: string) => scored.filter((r) => r.band === band).length;
    return {
      enabled: true as const,
      feature: SCORING_FEATURE,
      period: this.periodDto(range, t.timeZone),
      rules: t.rules,
      summary: {
        drivers: rows.length,
        average: scored.length ? Math.round(scored.reduce((s, r) => s + (r.score as number), 0) / scored.length) : null,
        excellent: count('EXCELLENT'),
        good: count('GOOD'),
        fair: count('FAIR'),
        risk: count('RISK'),
        noData: rows.length - scored.length,
        unattributedEvents: unattributed,
      },
      drivers: rows,
    };
  }

  // --- Detalle de un conductor -------------------------------------------------------------

  async driver(p: TenantPrincipal, driverId: string, input: PeriodInput) {
    this.canUse(p);
    const t = await this.enabledTenant(p.tenantId);
    if (!canSeeDriver(p, driverId)) throw notFound();
    const d = await this.prisma.user.findFirst({ where: { id: driverId, tenantId: p.tenantId, role: 'WORKER' }, select: { id: true, firstName: true, lastName: true, nationalId: true, isActive: true, driverLicenseClass: true, driverLicenseExpiresAt: true } });
    if (!d) throw notFound();
    const range = this.period(input, t.rules, t.timeZone);
    const data = (await this.load(p.tenantId, [driverId], range)).get(driverId)!;
    const score: DriverScoreResult = computeDriverScore(data, t.rules);

    // Tendencia: últimos meses calendario en la zona horaria de la empresa.
    const trend: { month: string; score: number | null; gpsKm: number; events: number; fines: number }[] = [];
    const [y, m] = localDateKey(new Date(), t.timeZone).split('-').map(Number) as [number, number];
    for (let i = TREND_MONTHS - 1; i >= 0; i--) {
      const start = monthStart(y, m - i, t.timeZone);
      const end = i === 0 ? new Date() : monthStart(y, m - i + 1, t.timeZone);
      const r = { from: start, to: end, finesFrom: new Date(end.getTime() - t.rules.finesLookbackDays * DAY_MS) };
      const md = (await this.load(p.tenantId, [driverId], r)).get(driverId)!;
      trend.push({ month: localDateKey(new Date(start.getTime() + DAY_MS), t.timeZone).slice(0, 7), score: computeDriverScore(md, t.rules).score, gpsKm: Math.round(md.gpsKm), events: md.speeding.length + md.harshCount, fines: md.fines.length });
    }

    const [events, fines] = await Promise.all([
      this.prisma.drivingEvent.findMany({ where: { tenantId: p.tenantId, driverId, startedAt: { gte: range.from, lt: range.to } }, include: eventInclude, orderBy: { startedAt: 'desc' }, take: 300 }),
      this.prisma.trafficFine.findMany({ where: { tenantId: p.tenantId, driverId, occurredAt: { gte: range.finesFrom, lt: range.to } }, include: fineInclude, orderBy: { occurredAt: 'desc' }, take: 200 }),
    ]);

    return {
      driver: { id: d.id, name: `${d.firstName} ${d.lastName}`.trim(), nationalId: d.nationalId, isActive: d.isActive, licenseClass: d.driverLicenseClass, licenseExpiresAt: d.driverLicenseExpiresAt?.toISOString().slice(0, 10) ?? null },
      period: this.periodDto(range, t.timeZone),
      rules: t.rules,
      score: { ...score, maxSpeedKph: data.maxSpeedKph },
      trend,
      events: events.map((e) => serializeEvent(e, t.rules)),
      fines: fines.map(serializeFine),
    };
  }

  // --- Eventos de manejo -------------------------------------------------------------------

  private eventsWhere(p: TenantPrincipal): Prisma.DrivingEventWhereInput {
    if (!p.driverScope && !p.vehicleScope) return { tenantId: p.tenantId };
    // Supervisor: eventos de sus conductores, o sin conductor en vehículos de su alcance.
    return {
      tenantId: p.tenantId,
      OR: [{ driverId: driverFilter(p) ?? { not: null } }, { driverId: null, vehicleId: vehicleFilter(p) }],
    };
  }

  async events(p: TenantPrincipal, f: EventsFilter) {
    this.canUse(p);
    const t = await this.enabledTenant(p.tenantId);
    const range = this.period(f, t.rules, t.timeZone);
    const rows = await this.prisma.drivingEvent.findMany({
      where: {
        AND: [
          this.eventsWhere(p),
          {
            startedAt: { gte: range.from, lt: range.to },
            ...(f.unattributed ? { driverId: null } : f.driverId ? { driverId: f.driverId } : {}),
            ...(f.vehicleId ? { vehicleId: f.vehicleId } : {}),
            ...(f.type ? { type: f.type } : {}),
          },
        ],
      },
      include: eventInclude,
      orderBy: { startedAt: 'desc' },
      take: f.limit,
    });
    return rows.map((e) => serializeEvent(e, t.rules));
  }

  /** Descartar (con motivo) o restaurar un evento, y atribuir a mano los que no tienen conductor. */
  async updateEvent(p: TenantPrincipal, id: string, patch: { dismissed?: boolean; reason?: string | null; driverId?: string | null }) {
    this.canUse(p);
    const t = await this.enabledTenant(p.tenantId);
    const current = await this.prisma.drivingEvent.findFirst({ where: { AND: [{ id }, this.eventsWhere(p)] } });
    if (!current) throw notFound();
    const data: Prisma.DrivingEventUncheckedUpdateInput = {};
    if (patch.dismissed === true) {
      if (!patch.reason) throw unprocessable('dismiss_reason_required');
      Object.assign(data, { dismissedAt: new Date(), dismissedById: p.userId, dismissReason: patch.reason });
    } else if (patch.dismissed === false) {
      Object.assign(data, { dismissedAt: null, dismissedById: null, dismissReason: null });
    }
    if (patch.driverId !== undefined) {
      if (patch.driverId) await this.assertDriver(p, patch.driverId);
      data.driverId = patch.driverId;
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.drivingEvent.update({ where: { id }, data, include: eventInclude });
      await this.audit.log(
        {
          tenantId: p.tenantId,
          actorId: p.userId,
          action: patch.dismissed === true ? 'driving_event.dismissed' : patch.dismissed === false ? 'driving_event.restored' : 'driving_event.driver_changed',
          entityType: 'driving_event',
          entityId: id,
          data: { reason: patch.reason ?? null, driverId: patch.driverId ?? current.driverId },
        },
        tx,
      );
      return row;
    });
    return serializeEvent(updated, t.rules);
  }

  // --- Multas ------------------------------------------------------------------------------

  private finesWhere(p: TenantPrincipal): Prisma.TrafficFineWhereInput {
    if (!p.driverScope && !p.vehicleScope) return { tenantId: p.tenantId };
    return { tenantId: p.tenantId, OR: [{ driverId: driverFilter(p) ?? { not: null } }, { driverId: null, vehicleId: vehicleFilter(p) }] };
  }

  private async assertDriver(p: TenantPrincipal, driverId: string) {
    if (!canSeeDriver(p, driverId)) throw forbidden('driver_out_of_scope');
    const ok = await this.prisma.user.count({ where: { id: driverId, tenantId: p.tenantId, role: 'WORKER' } });
    if (!ok) throw unprocessable('driver_not_found');
  }

  private async assertVehicle(p: TenantPrincipal, vehicleId: string) {
    if (!canSeeVehicle(p, vehicleId)) throw forbidden('vehicle_out_of_scope');
    const ok = await this.prisma.vehicle.count({ where: { id: vehicleId, tenantId: p.tenantId } });
    if (!ok) throw unprocessable('vehicle_not_found');
  }

  async fines(p: TenantPrincipal, f: FinesFilter) {
    this.canUse(p);
    const t = await this.enabledTenant(p.tenantId);
    const range = f.from || f.to ? this.period(f, t.rules, t.timeZone) : null;
    const rows = await this.prisma.trafficFine.findMany({
      where: {
        AND: [
          this.finesWhere(p),
          {
            ...(range ? { occurredAt: { gte: range.from, lt: range.to } } : {}),
            ...(f.driverId ? { driverId: f.driverId } : {}),
            ...(f.vehicleId ? { vehicleId: f.vehicleId } : {}),
            ...(f.status ? { status: f.status } : {}),
          },
        ],
      },
      include: fineInclude,
      orderBy: { occurredAt: 'desc' },
      take: f.limit,
    });
    return rows.map(serializeFine);
  }

  /** Conductor que manejaba el vehículo en ese momento (para proponerlo al registrar una multa). */
  async suggestDriver(p: TenantPrincipal, vehicleId: string, at: Date) {
    this.canUse(p);
    await this.enabledTenant(p.tenantId);
    await this.assertVehicle(p, vehicleId);
    const who = await this.detector.driverAt(p.tenantId, vehicleId, at);
    if (!who.driverId) return { driverId: null, driverName: null, tripId: null, source: null };
    const u = await this.prisma.user.findUnique({ where: { id: who.driverId }, select: { firstName: true, lastName: true } });
    return { driverId: who.driverId, driverName: name(u), tripId: who.tripId, source: who.tripId ? ('trip' as const) : ('assignment' as const) };
  }

  async createFine(p: TenantPrincipal, input: FineInput) {
    this.canUse(p);
    await this.enabledTenant(p.tenantId);
    await this.assertVehicle(p, input.vehicleId);
    const occurredAt = new Date(input.occurredAt);
    if (occurredAt.getTime() > Date.now() + 3_600_000) throw unprocessable('fine_in_future');
    let driverId = input.driverId;
    let auto = false;
    if (driverId) await this.assertDriver(p, driverId);
    else {
      driverId = (await this.detector.driverAt(p.tenantId, input.vehicleId, occurredAt)).driverId;
      auto = !!driverId;
      // Un supervisor no puede dejar la multa a nombre de alguien fuera de su alcance.
      if (driverId && !canSeeDriver(p, driverId)) throw forbidden('driver_out_of_scope');
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.trafficFine.create({
        data: {
          tenantId: p.tenantId,
          vehicleId: input.vehicleId,
          driverId,
          driverAutoAssigned: auto,
          occurredAt,
          category: input.category,
          severity: input.severity,
          status: input.status ?? 'PENDING',
          ticketNumber: input.ticketNumber,
          authority: input.authority,
          location: input.location,
          amount: input.amount === null ? null : new Prisma.Decimal(input.amount),
          description: input.description,
          createdById: p.userId,
        },
        include: fineInclude,
      });
      await this.audit.log({ tenantId: p.tenantId, actorId: p.userId, action: 'traffic_fine.created', entityType: 'traffic_fine', entityId: created.id, data: { vehicleId: input.vehicleId, driverId, severity: input.severity } }, tx);
      return created;
    });
    return serializeFine(row);
  }

  async updateFine(p: TenantPrincipal, id: string, patch: FinePatch) {
    this.canUse(p);
    await this.enabledTenant(p.tenantId);
    const current = await this.prisma.trafficFine.findFirst({ where: { AND: [{ id }, this.finesWhere(p)] } });
    if (!current) throw notFound();
    if (patch.driverId) await this.assertDriver(p, patch.driverId);
    if (patch.occurredAt && new Date(patch.occurredAt).getTime() > Date.now() + 3_600_000) throw unprocessable('fine_in_future');
    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.trafficFine.update({
        where: { id },
        data: {
          ...(patch.driverId !== undefined ? { driverId: patch.driverId, driverAutoAssigned: false } : {}),
          ...(patch.occurredAt ? { occurredAt: new Date(patch.occurredAt) } : {}),
          ...(patch.category ? { category: patch.category } : {}),
          ...(patch.severity ? { severity: patch.severity } : {}),
          ...(patch.status ? { status: patch.status } : {}),
          ...(patch.ticketNumber !== undefined ? { ticketNumber: patch.ticketNumber } : {}),
          ...(patch.authority !== undefined ? { authority: patch.authority } : {}),
          ...(patch.location !== undefined ? { location: patch.location } : {}),
          ...(patch.amount !== undefined ? { amount: patch.amount === null ? null : new Prisma.Decimal(patch.amount) } : {}),
          ...(patch.description !== undefined ? { description: patch.description } : {}),
        },
        include: fineInclude,
      });
      await this.audit.log({ tenantId: p.tenantId, actorId: p.userId, action: 'traffic_fine.updated', entityType: 'traffic_fine', entityId: id, data: { fields: Object.keys(patch), status: updated.status } }, tx);
      return updated;
    });
    return serializeFine(row);
  }
}

/** Inicio (UTC) del mes local `month` (1-12, puede salirse del rango) de `year`. */
function monthStart(year: number, month: number, timeZone: string): Date {
  const d = new Date(Date.UTC(year, month - 1, 1, 12));
  return startOfLocalDay(d, timeZone);
}
