/**
 * Evaluación de conductores en el modo demo: mismas reglas que la API (apps/api/src/driver-scoring).
 * El puntaje usa el mismo archivo que la API (@scoring/scoring). Los eventos de manejo y las
 * multas de ejemplo se generan una vez, a partir de las rutas demo de vehículos con GPS.
 */
import type { AuditAction } from '@audit/audit-actions';
import {
  computeDriverScore,
  driverScoringRulesOf,
  HARSH_EVENT_TYPES,
  SCORING_FEATURE,
  scoringRulesProblems,
  speedingLevel,
  speedThreshold,
  tripKm,
  type DriverPeriodData,
  type DriverScoringRules,
  type DrivingEventType,
  type FineSeverity,
} from '@scoring/scoring';
import { SEED_IDS } from '@seed/ids';
import { ApiError, type ApiClient } from '../client';
import type { DriverScoreRow, DrivingEvent, TrafficFine } from '../scoring-types';
import { effectiveFeatures, type AuditLogEntry, type EffectiveAccess, type Tenant, type UserRole } from '../types';
import type { MockDb, MockUser } from './seed-data';
import { DEMO_IDS } from './seed-data';

type MockEvent = DrivingEvent & { tenantId: string };
type MockFine = TrafficFine & { tenantId: string };
type DbWithScoring = MockDb & { drivingEvents?: MockEvent[]; trafficFines?: MockFine[] };

interface Ctx {
  me(...roles: UserRole[]): Promise<{ db: MockDb; user: MockUser }>;
  persist(): Promise<void>;
  access(db: MockDb, user: MockUser): EffectiveAccess;
  audit(db: MockDb, user: MockUser, entry: Pick<AuditLogEntry, 'entityType' | 'entityId' | 'data'> & { action: AuditAction }): void;
}

const DAY = 86_400_000;
const clone = <T>(v: T): T => structuredClone(v);
const uuid = () => crypto.randomUUID();
const nameOf = (db: MockDb, id: string | null) => {
  const u = id ? db.users.find((x) => x.id === id) : undefined;
  return u ? `${u.firstName} ${u.lastName}` : null;
};

/** Perfil de manejo demo por conductor: episodios por ruta [leves, medios, graves] y eventos bruscos. */
const PROFILES: Record<string, { light: number; medium: number; severe: number; harsh: number }> = {
  [SEED_IDS.users.worker2]: { light: 1, medium: 1, severe: 0, harsh: 1 },
  [DEMO_IDS.worker3]: { light: 0, medium: 0, severe: 0, harsh: 0.25 },
  [DEMO_IDS.worker4]: { light: 0, medium: 2, severe: 1, harsh: 1 },
  [DEMO_IDS.worker5]: { light: 0, medium: 2, severe: 4, harsh: 4 },
};

function seedScoring(db: MockDb, tenantId: string): { events: MockEvent[]; fines: MockFine[] } {
  const tenant = db.tenants.find((t) => t.id === tenantId);
  const rules = driverScoringRulesOf(tenant?.settings);
  const events: MockEvent[] = [];
  const vehicleOf = (id: string) => db.vehicles.find((v) => v.id === id)!;
  const event = (e: Omit<MockEvent, 'id' | 'tenantId' | 'vehicleIdentifier' | 'driverName' | 'durationSeconds' | 'level' | 'dismissedAt' | 'dismissedByName' | 'dismissReason'>): MockEvent => ({
    ...e,
    id: uuid(),
    tenantId,
    vehicleIdentifier: vehicleOf(e.vehicleId).identifier,
    driverName: nameOf(db, e.driverId),
    durationSeconds: Math.round((Date.parse(e.endedAt) - Date.parse(e.startedAt)) / 1000),
    level: null,
    dismissedAt: null,
    dismissedByName: null,
    dismissReason: null,
  });
  const trips = db.trips.filter((t) => t.status === 'COMPLETED' && t.endedAt && vehicleOf(t.vehicleId).tenantId === tenantId && vehicleOf(t.vehicleId).externalGpsId);
  for (const trip of trips) {
    const profile = PROFILES[trip.driverId];
    if (!profile) continue;
    const v = vehicleOf(trip.vehicleId);
    const { limitKph } = speedThreshold(rules, v.type);
    const span = Date.parse(trip.endedAt!) - Date.parse(trip.startedAt);
    const at = (k: number, n: number) => new Date(Date.parse(trip.startedAt) + (span * (k + 1)) / (n + 1)).toISOString();
    const speeds = [...Array(profile.light).fill(limitKph + 8), ...Array(profile.medium).fill(limitKph + 14), ...Array(profile.severe).fill(limitKph + 27)];
    speeds.forEach((speed, k) => {
      const startedAt = at(k, speeds.length);
      events.push(event({ type: 'SPEEDING', source: 'GPS_SPEED', vehicleId: v.id, driverId: trip.driverId, tripId: trip.id, startedAt, endedAt: new Date(Date.parse(startedAt) + (2 + k) * 60_000).toISOString(), latitude: trip.startLatitude + 0.02 * k, longitude: trip.startLongitude - 0.03 * k, maxSpeedKph: speed, limitKph }));
    });
    // Eventos bruscos (fracciones: uno cada varias rutas).
    const seq = trips.filter((t) => t.driverId === trip.driverId).indexOf(trip);
    const harsh = Math.floor((seq + 1) * profile.harsh) - Math.floor(seq * profile.harsh);
    for (let k = 0; k < harsh; k++) {
      const startedAt = at(k, harsh + 1);
      const type: DrivingEventType = HARSH_EVENT_TYPES[(seq + k) % HARSH_EVENT_TYPES.length]!;
      events.push(event({ type, source: 'PROVIDER_ALARM', vehicleId: v.id, driverId: trip.driverId, tripId: trip.id, startedAt, endedAt: startedAt, latitude: trip.startLatitude - 0.01 * k, longitude: trip.startLongitude + 0.01 * k, maxSpeedKph: 40 + 5 * k, limitKph: null }));
    }
  }
  // Un exceso sin ruta: el Volvo se movió sin checklist y comparte conductor → sin atribuir.
  const volvo = vehicleOf(SEED_IDS.vehicles.volvo);
  if (volvo) {
    const startedAt = new Date(Date.now() - 2 * DAY - 5 * 3_600_000).toISOString();
    events.push(event({ type: 'SPEEDING', source: 'GPS_SPEED', vehicleId: volvo.id, driverId: null, tripId: null, startedAt, endedAt: new Date(Date.parse(startedAt) + 4 * 60_000).toISOString(), latitude: -33.52, longitude: -70.71, maxSpeedKph: 104, limitKph: speedThreshold(rules, volvo.type).limitKph }));
  }

  const admin = nameOf(db, SEED_IDS.users.admin);
  const fine = (f: Omit<MockFine, 'id' | 'tenantId' | 'vehicleIdentifier' | 'driverName' | 'currency' | 'createdByName' | 'createdAt'>): MockFine => ({
    ...f,
    id: uuid(),
    tenantId,
    vehicleIdentifier: vehicleOf(f.vehicleId).identifier,
    driverName: nameOf(db, f.driverId),
    currency: 'CLP',
    createdByName: admin,
    createdAt: new Date(Date.parse(f.occurredAt) + 12 * DAY).toISOString(),
  });
  const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
  const fines: MockFine[] = [
    fine({ vehicleId: DEMO_IDS.scania, driverId: DEMO_IDS.worker5, driverAutoAssigned: true, occurredAt: ago(20), category: 'RED_LIGHT', severity: 'GRAVISIMA', status: 'PENDING', ticketNumber: 'ROL 18.442-2026', authority: '2° JPL de Maipú', location: 'Av. Pajaritos con Camino a Melipilla', amount: 210_000, description: 'Cruce con luz roja (cámara de semáforo).' }),
    fine({ vehicleId: SEED_IDS.vehicles.volvo, driverId: SEED_IDS.users.worker2, driverAutoAssigned: true, occurredAt: ago(45), category: 'SPEEDING', severity: 'GRAVE', status: 'PAID', ticketNumber: 'ROL 9.120-2026', authority: 'JPL de Rancagua', location: 'Ruta 5 Sur km 82', amount: 105_000, description: 'Exceso de velocidad (fotorradar).' }),
    fine({ vehicleId: DEMO_IDS.hino, driverId: DEMO_IDS.worker4, driverAutoAssigned: false, occurredAt: ago(70), category: 'TOLL', severity: 'MENOS_GRAVE', status: 'APPEALED', ticketNumber: 'TAG-559102', authority: 'JPL de Pudahuel', location: 'Autopista Costanera Norte', amount: 54_000, description: 'Pasada sin TAG habilitado.' }),
    fine({ vehicleId: SEED_IDS.vehicles.navara, driverId: SEED_IDS.users.worker1, driverAutoAssigned: false, occurredAt: ago(9), category: 'PARKING', severity: 'LEVE', status: 'PAID', ticketNumber: 'PM-77811', authority: 'Municipalidad de Santiago', location: 'Calle Huérfanos 1100', amount: 35_000, description: null }),
  ];
  return { events, fines };
}

export class MockScoring {
  constructor(private readonly ctx: Ctx) {}

  private data(db: MockDb) {
    const d = db as DbWithScoring;
    if (!d.drivingEvents || !d.trafficFines) {
      const seeded = db.tenants.some((t) => t.id === SEED_IDS.tenant) ? seedScoring(db, SEED_IDS.tenant) : { events: [], fines: [] };
      d.drivingEvents ??= seeded.events;
      d.trafficFines ??= seeded.fines;
    }
    return { events: d.drivingEvents, fines: d.trafficFines };
  }

  private tenant(db: MockDb, user: MockUser): Tenant {
    return db.tenants.find((t) => t.id === user.tenantId)!;
  }

  private enabled(db: MockDb, tenant: Tenant): boolean {
    return effectiveFeatures(db.plans.find((p) => p.code === tenant.plan)?.features, tenant.featureOverrides).includes(SCORING_FEATURE);
  }

  private rules(tenant: Tenant): DriverScoringRules {
    return driverScoringRulesOf(tenant.settings);
  }

  /** Admin, o supervisor con "drivers.scoring". Devuelve contexto con el alcance. */
  private async session(...roles: UserRole[]) {
    const { db, user } = await this.ctx.me(...(roles.length ? roles : (['ADMIN', 'SUBADMIN'] as UserRole[])));
    const access = this.ctx.access(db, user);
    if (user.role === 'SUBADMIN' && !access.permissions.includes('drivers.scoring')) throw new ApiError('missing_permission', 403);
    const tenant = this.tenant(db, user);
    return { db, user, tenant, access, rules: this.rules(tenant), ...this.data(db) };
  }

  private async enabledSession(...roles: UserRole[]) {
    const s = await this.session(...roles);
    if (!this.enabled(s.db, s.tenant)) throw new ApiError('feature_not_in_plan', 403);
    return s;
  }

  private seesDriver(s: { access: EffectiveAccess }, id: string | null) {
    return !id || !s.access.driverScope || s.access.driverScope.includes(id);
  }
  private seesVehicle(s: { access: EffectiveAccess }, id: string) {
    return !s.access.vehicleScope || s.access.vehicleScope.includes(id);
  }
  /** Igual que la API: eventos/multas de sus conductores, o sin conductor en vehículos de su alcance. */
  private visible(s: { access: EffectiveAccess }, r: { driverId: string | null; vehicleId: string }) {
    return r.driverId ? this.seesDriver(s, r.driverId) : this.seesVehicle(s, r.vehicleId);
  }

  private period(input: { from?: string; to?: string }, rules: DriverScoringRules) {
    const to = input.to ? Date.parse(`${input.to}T00:00:00Z`) + DAY : Date.now();
    const from = input.from ? Date.parse(`${input.from}T00:00:00Z`) : to - rules.periodDays * DAY;
    if (from >= to) throw new ApiError('invalid_period', 422);
    return { from, to, finesFrom: to - rules.finesLookbackDays * DAY };
  }
  private periodDto(r: { from: number; to: number; finesFrom: number }) {
    const d = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    return { from: d(r.from), to: d(r.to - 1), finesFrom: d(r.finesFrom) };
  }

  private load(db: MockDb, events: MockEvent[], fines: MockFine[], driverId: string, r: { from: number; to: number; finesFrom: number }) {
    const speeding: { maxSpeedKph: number | null; limitKph: number | null }[] = [];
    const fineList: { severity: FineSeverity }[] = [];
    const data: DriverPeriodData & { maxSpeedKph: number | null; lastEventAt: string | null } = { gpsKm: 0, totalKm: 0, speeding, harshCount: 0, fines: fineList, maxSpeedKph: null, lastEventAt: null };
    for (const t of db.trips) {
      if (t.driverId !== driverId || t.status !== 'COMPLETED' || !t.endedAt) continue;
      const end = Date.parse(t.endedAt);
      if (end < r.from || end >= r.to) continue;
      const km = tripKm(t.startOdometerKm, t.endOdometerKm);
      data.totalKm += km;
      if (db.vehicles.find((v) => v.id === t.vehicleId)?.externalGpsId) data.gpsKm += km;
    }
    for (const e of events) {
      const at = Date.parse(e.startedAt);
      if (e.driverId !== driverId || e.dismissedAt || at < r.from || at >= r.to) continue;
      if (e.type === 'SPEEDING') {
        speeding.push({ maxSpeedKph: e.maxSpeedKph, limitKph: e.limitKph });
        if (e.maxSpeedKph !== null && (data.maxSpeedKph === null || e.maxSpeedKph > data.maxSpeedKph)) data.maxSpeedKph = e.maxSpeedKph;
      } else data.harshCount++;
      if (!data.lastEventAt || e.startedAt > data.lastEventAt) data.lastEventAt = e.startedAt;
    }
    for (const f of fines) {
      const at = Date.parse(f.occurredAt);
      if (f.driverId === driverId && f.status !== 'ANNULLED' && at >= r.finesFrom && at < r.to) fineList.push({ severity: f.severity });
    }
    return data;
  }

  private publicEvent({ tenantId: _t, ...e }: MockEvent, rules: DriverScoringRules): DrivingEvent {
    return clone({ ...e, level: e.type === 'SPEEDING' ? speedingLevel(rules, e.maxSpeedKph, e.limitKph) : null });
  }
  private publicFine({ tenantId: _t, ...f }: MockFine): TrafficFine {
    return clone(f);
  }

  /** Conductor de la ruta en curso en ese momento o el único asignado al vehículo. */
  private driverAt(db: MockDb, vehicleId: string, at: number): { driverId: string | null; tripId: string | null } {
    const trip = db.trips
      .filter((t) => t.vehicleId === vehicleId && t.status !== 'CANCELLED' && Date.parse(t.startedAt) <= at && (!t.endedAt || Date.parse(t.endedAt) >= at))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
    if (trip) return { driverId: trip.driverId, tripId: trip.id };
    const drivers = [...new Set(db.assignments.filter((a) => a.vehicleId === vehicleId && Date.parse(a.assignedAt) <= at && (!a.unassignedAt || Date.parse(a.unassignedAt) > at)).map((a) => a.driverId))];
    return { driverId: drivers.length === 1 ? drivers[0]! : null, tripId: null };
  }

  overview: ApiClient['getDriverScoring'] = async (filter = {}) => {
    const s = await this.session();
    if (!this.enabled(s.db, s.tenant)) {
      return { enabled: false, feature: SCORING_FEATURE, planName: s.db.plans.find((p) => p.code === s.tenant.plan)?.name ?? s.tenant.plan };
    }
    const r = this.period(filter, s.rules);
    const span = r.to - r.from;
    const prev = { from: r.from - span, to: r.from, finesFrom: r.from - s.rules.finesLookbackDays * DAY };
    const drivers = s.db.users.filter((u) => u.tenantId === s.user.tenantId && u.role === 'WORKER' && (filter.includeInactive || u.isActive) && this.seesDriver(s, u.id));
    const rows: DriverScoreRow[] = drivers.map((d) => {
      const data = this.load(s.db, s.events, s.fines, d.id, r);
      const result = computeDriverScore(data, s.rules);
      const previousScore = computeDriverScore(this.load(s.db, s.events, s.fines, d.id, prev), s.rules).score;
      return {
        driverId: d.id,
        name: `${d.firstName} ${d.lastName}`,
        nationalId: d.nationalId ?? null,
        isActive: d.isActive,
        ...result,
        previousScore,
        delta: result.score !== null && previousScore !== null ? result.score - previousScore : null,
        maxSpeedKph: data.maxSpeedKph,
        lastEventAt: data.lastEventAt,
      };
    });
    rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.name.localeCompare(b.name, 'es'));
    const scored = rows.filter((x) => x.score !== null);
    const count = (band: string) => scored.filter((x) => x.band === band).length;
    const unattributed = s.events.filter((e) => e.tenantId === s.user.tenantId && !e.driverId && !e.dismissedAt && Date.parse(e.startedAt) >= r.from && Date.parse(e.startedAt) < r.to && this.seesVehicle(s, e.vehicleId)).length;
    await this.ctx.persist();
    return {
      enabled: true,
      feature: SCORING_FEATURE,
      period: this.periodDto(r),
      rules: clone(s.rules),
      summary: {
        drivers: rows.length,
        average: scored.length ? Math.round(scored.reduce((sum, x) => sum + (x.score as number), 0) / scored.length) : null,
        excellent: count('EXCELLENT'),
        good: count('GOOD'),
        fair: count('FAIR'),
        risk: count('RISK'),
        noData: rows.length - scored.length,
        unattributedEvents: unattributed,
      },
      drivers: rows,
    };
  };

  settings: ApiClient['getDriverScoringSettings'] = async () => {
    const s = await this.session();
    return { enabled: this.enabled(s.db, s.tenant), feature: SCORING_FEATURE, planName: s.db.plans.find((p) => p.code === s.tenant.plan)?.name ?? s.tenant.plan, rules: clone(s.rules) };
  };

  updateSettings: ApiClient['updateDriverScoringSettings'] = async (rules) => {
    const s = await this.enabledSession('ADMIN');
    const problems = scoringRulesProblems(rules);
    if (problems.length) throw new ApiError(problems[0]!, 422);
    (s.tenant.settings as unknown as Record<string, unknown>).driverScoring = clone(rules);
    this.ctx.audit(s.db, s.user, { action: 'driver_scoring.settings_changed', entityType: 'tenant', entityId: s.tenant.id, data: { weights: rules.weights } });
    await this.ctx.persist();
    return this.settings();
  };

  driver: ApiClient['getDriverScore'] = async (driverId, filter = {}) => {
    const s = await this.enabledSession();
    const d = s.db.users.find((u) => u.id === driverId && u.tenantId === s.user.tenantId && u.role === 'WORKER');
    if (!d || !this.seesDriver(s, driverId)) throw new ApiError('not_found', 404);
    const r = this.period(filter, s.rules);
    const data = this.load(s.db, s.events, s.fines, driverId, r);
    const now = new Date();
    const trend = [];
    for (let i = 5; i >= 0; i--) {
      const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1);
      const end = i === 0 ? now.getTime() : Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i + 1, 1);
      const md = this.load(s.db, s.events, s.fines, driverId, { from: start, to: end, finesFrom: end - s.rules.finesLookbackDays * DAY });
      trend.push({ month: new Date(start).toISOString().slice(0, 7), score: computeDriverScore(md, s.rules).score, gpsKm: Math.round(md.gpsKm), events: md.speeding.length + md.harshCount, fines: md.fines.length });
    }
    await this.ctx.persist();
    return {
      driver: { id: d.id, name: `${d.firstName} ${d.lastName}`, nationalId: d.nationalId ?? null, isActive: d.isActive, licenseClass: d.driverLicenseClass ?? null, licenseExpiresAt: d.driverLicenseExpiresAt ?? null },
      period: this.periodDto(r),
      rules: clone(s.rules),
      score: { ...computeDriverScore(data, s.rules), maxSpeedKph: data.maxSpeedKph },
      trend,
      events: s.events
        .filter((e) => e.driverId === driverId && Date.parse(e.startedAt) >= r.from && Date.parse(e.startedAt) < r.to)
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
        .map((e) => this.publicEvent(e, s.rules)),
      fines: s.fines
        .filter((f) => f.driverId === driverId && Date.parse(f.occurredAt) >= r.finesFrom && Date.parse(f.occurredAt) < r.to)
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
        .map((f) => this.publicFine(f)),
    };
  };

  events: ApiClient['listDrivingEvents'] = async (filter = {}) => {
    const s = await this.enabledSession();
    const r = this.period(filter, s.rules);
    const list = s.events
      .filter((e) => e.tenantId === s.user.tenantId && this.visible(s, e))
      .filter((e) => Date.parse(e.startedAt) >= r.from && Date.parse(e.startedAt) < r.to)
      .filter((e) => (filter.unattributed ? !e.driverId : !filter.driverId || e.driverId === filter.driverId))
      .filter((e) => (!filter.vehicleId || e.vehicleId === filter.vehicleId) && (!filter.type || e.type === filter.type))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, filter.limit ?? 200);
    await this.ctx.persist();
    return list.map((e) => this.publicEvent(e, s.rules));
  };

  updateEvent: ApiClient['updateDrivingEvent'] = async (id, patch) => {
    const s = await this.enabledSession();
    const e = s.events.find((x) => x.id === id && x.tenantId === s.user.tenantId && this.visible(s, x));
    if (!e) throw new ApiError('not_found', 404);
    if (patch.dismissed === true) {
      if (!patch.reason?.trim()) throw new ApiError('dismiss_reason_required', 422);
      Object.assign(e, { dismissedAt: new Date().toISOString(), dismissedByName: `${s.user.firstName} ${s.user.lastName}`, dismissReason: patch.reason.trim() });
    } else if (patch.dismissed === false) {
      Object.assign(e, { dismissedAt: null, dismissedByName: null, dismissReason: null });
    }
    if (patch.driverId !== undefined) {
      if (patch.driverId && !this.seesDriver(s, patch.driverId)) throw new ApiError('driver_out_of_scope', 403);
      e.driverId = patch.driverId;
      e.driverName = nameOf(s.db, patch.driverId);
    }
    this.ctx.audit(s.db, s.user, { action: patch.dismissed === true ? 'driving_event.dismissed' : patch.dismissed === false ? 'driving_event.restored' : 'driving_event.driver_changed', entityType: 'driving_event', entityId: id, data: { reason: patch.reason ?? null } });
    await this.ctx.persist();
    return this.publicEvent(e, s.rules);
  };

  fines: ApiClient['listFines'] = async (filter = {}) => {
    const s = await this.enabledSession();
    const r = filter.from || filter.to ? this.period(filter, s.rules) : null;
    const list = s.fines
      .filter((f) => f.tenantId === s.user.tenantId && this.visible(s, f))
      .filter((f) => !r || (Date.parse(f.occurredAt) >= r.from && Date.parse(f.occurredAt) < r.to))
      .filter((f) => (!filter.driverId || f.driverId === filter.driverId) && (!filter.vehicleId || f.vehicleId === filter.vehicleId) && (!filter.status || f.status === filter.status))
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
      .slice(0, filter.limit ?? 200);
    await this.ctx.persist();
    return list.map((f) => this.publicFine(f));
  };

  suggestDriver: ApiClient['suggestFineDriver'] = async (vehicleId, at) => {
    const s = await this.enabledSession();
    if (!this.seesVehicle(s, vehicleId)) throw new ApiError('vehicle_out_of_scope', 403);
    const who = this.driverAt(s.db, vehicleId, Date.parse(at));
    return { driverId: who.driverId, driverName: nameOf(s.db, who.driverId), tripId: who.tripId, source: who.driverId ? (who.tripId ? 'trip' : 'assignment') : null };
  };

  createFine: ApiClient['createFine'] = async (input) => {
    const s = await this.enabledSession();
    const v = s.db.vehicles.find((x) => x.id === input.vehicleId && x.tenantId === s.user.tenantId);
    if (!v) throw new ApiError('vehicle_not_found', 422);
    if (!this.seesVehicle(s, v.id)) throw new ApiError('vehicle_out_of_scope', 403);
    const occurredAt = Date.parse(input.occurredAt);
    if (occurredAt > Date.now() + 3_600_000) throw new ApiError('fine_in_future', 422);
    let driverId = input.driverId;
    let auto = false;
    if (driverId) {
      if (!this.seesDriver(s, driverId)) throw new ApiError('driver_out_of_scope', 403);
    } else {
      driverId = this.driverAt(s.db, v.id, occurredAt).driverId;
      auto = !!driverId;
      if (driverId && !this.seesDriver(s, driverId)) throw new ApiError('driver_out_of_scope', 403);
    }
    const f: MockFine = {
      id: uuid(),
      tenantId: s.user.tenantId!,
      vehicleId: v.id,
      vehicleIdentifier: v.identifier,
      driverId,
      driverName: nameOf(s.db, driverId),
      driverAutoAssigned: auto,
      occurredAt: new Date(occurredAt).toISOString(),
      category: input.category,
      severity: input.severity,
      status: input.status ?? 'PENDING',
      ticketNumber: input.ticketNumber,
      authority: input.authority,
      location: input.location,
      amount: input.amount,
      currency: 'CLP',
      description: input.description,
      createdByName: `${s.user.firstName} ${s.user.lastName}`,
      createdAt: new Date().toISOString(),
    };
    s.fines.unshift(f);
    this.ctx.audit(s.db, s.user, { action: 'traffic_fine.created', entityType: 'traffic_fine', entityId: f.id, data: { vehicleId: v.id, driverId, severity: f.severity } });
    await this.ctx.persist();
    return this.publicFine(f);
  };

  updateFine: ApiClient['updateFine'] = async (id, patch) => {
    const s = await this.enabledSession();
    const f = s.fines.find((x) => x.id === id && x.tenantId === s.user.tenantId && this.visible(s, x));
    if (!f) throw new ApiError('not_found', 404);
    if (patch.driverId && !this.seesDriver(s, patch.driverId)) throw new ApiError('driver_out_of_scope', 403);
    if (patch.occurredAt && Date.parse(patch.occurredAt) > Date.now() + 3_600_000) throw new ApiError('fine_in_future', 422);
    const { driverId, ...rest } = patch;
    for (const [k, v] of Object.entries(rest)) if (v !== undefined) (f as unknown as Record<string, unknown>)[k] = v;
    if (driverId !== undefined) Object.assign(f, { driverId, driverName: nameOf(s.db, driverId), driverAutoAssigned: false });
    this.ctx.audit(s.db, s.user, { action: 'traffic_fine.updated', entityType: 'traffic_fine', entityId: id, data: { fields: Object.keys(patch), status: f.status } });
    await this.ctx.persist();
    return this.publicFine(f);
  };
}

