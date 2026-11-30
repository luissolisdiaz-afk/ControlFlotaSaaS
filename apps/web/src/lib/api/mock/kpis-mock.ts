/**
 * KPI de supervisores en el modo demo: mismas reglas que la API (apps/api/src/kpis). El
 * catálogo, los períodos y la evaluación vienen del mismo archivo (@kpis/kpi-rules); aquí solo
 * se miden los datos demo (gastos, rutas, checklists, alertas, documentos y multas).
 */
import type { AuditAction } from '@audit/audit-actions';
import {
  addDays,
  BREAKDOWN_INFO,
  topSlices,
  type BreakdownSlice,
  complianceScore,
  computeKpi,
  DEFAULT_WORK_DAYS,
  defaultKpiDashboard,
  isoWeekday,
  KPI_CATALOG,
  KPI_METRICS,
  KPI_PRESETS,
  kpiDefinitionProblems,
  lastPeriods,
  periodContaining,
  type KpiFilters,
  type KpiPeriodRange,
  type KpiStatus,
  type KpiWidget,
} from '@kpis/kpi-rules';
import { SEED_IDS } from '@seed/ids';
import { ApiError, type ApiClient } from '../client';
import type { KpiDefinition, KpiDefinitionInput, KpiResult } from '../kpi-types';
import type { AuditLogEntry, UserRole } from '../types';
import { createDemoExpenses, type MockExpense } from './expenses-mock';
import type { MockDb, MockUser } from './seed-data';
import { DEMO_IDS } from './seed-data';

interface MockDefinition extends Omit<KpiDefinition, 'assignments' | 'unit'> {
  tenantId: string;
  archivedAt: string | null;
}
interface MockDashboard {
  widgets: KpiWidget[] | null;
  customWidgets: KpiWidget[] | null;
  allowCustom: boolean;
}
interface MockAssignment {
  id: string;
  tenantId: string;
  definitionId: string;
  supervisorId: string;
  groupId: string | null;
  target: number;
  createdAt: string;
}
interface MockFineLike {
  tenantId: string;
  vehicleId: string;
  occurredAt: string;
  status: string;
  severity: string;
  amount: number | null;
  currency: string;
}
interface MockEventLike {
  tenantId: string;
  vehicleId: string;
  startedAt: string;
  dismissedAt: string | null;
  type: string;
}
type DbWithKpis = MockDb & {
  kpiDefinitions?: MockDefinition[];
  kpiAssignments?: MockAssignment[];
  kpiDashboards?: Record<string, MockDashboard>;
  expenses?: MockExpense[];
  trafficFines?: MockFineLike[];
  drivingEvents?: MockEventLike[];
};

interface Ctx {
  me(...roles: UserRole[]): Promise<{ db: MockDb; user: MockUser }>;
  persist(): Promise<void>;
  audit(db: MockDb, user: MockUser, entry: Pick<AuditLogEntry, 'entityType' | 'entityId' | 'data'> & { action: AuditAction }): void;
}

interface Scope {
  supervisorId: string;
  vehicleIds: string[] | null;
  groupIds: string[] | null;
  driverIds: string[] | null;
  groupId: string | null;
}

const uuid = () => crypto.randomUUID();
const clone = <T>(v: T): T => structuredClone(v);
const fullName = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.trim();
const CLOSED = ['RESOLVED', 'DISMISSED'];

export class MockKpis {
  constructor(private readonly ctx: Ctx) {}

  private async session(...roles: UserRole[]) {
    const { db, user } = await this.ctx.me(...(roles.length ? roles : (['ADMIN', 'SUBADMIN'] as UserRole[])));
    const d = db as DbWithKpis;
    if (!d.expenses) d.expenses = await createDemoExpenses(db);
    if (!d.kpiDefinitions) this.seed(d, user.tenantId!);
    d.kpiAssignments ??= [];
    d.kpiDashboards ??= {};
    const tenant = db.tenants.find((t) => t.id === user.tenantId)!;
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: tenant.timezone }).format(new Date());
    const currency = tenant.countryCode === 'CL' ? 'CLP' : tenant.currency;
    return { db: d, user, tenant, today, currency };
  }

  // --- Datos demo ----------------------------------------------------------------------------

  /** KPI de ejemplo para la flota demo; las metas se fijan según el mes pasado para que haya de todo. */
  private seed(d: DbWithKpis, tenantId: string) {
    d.kpiDefinitions = [];
    d.kpiAssignments = [];
    if (tenantId !== SEED_IDS.tenant) return;
    const def = (name: string, preset: string, extra: Partial<MockDefinition> = {}): MockDefinition => {
      const p = KPI_PRESETS.find((x) => x.key === preset)!;
      return {
        id: uuid(), tenantId, name, description: null, metric: p.metric, filters: clone(p.filters), normalizer: p.normalizer,
        direction: KPI_CATALOG[p.metric].defaultDirection, period: p.period, tolerancePct: 10, defaultTarget: p.target,
        createdAt: new Date().toISOString(), archivedAt: null, ...extra,
      };
    };
    const budget = def('Presupuesto mensual de gasto', 'monthly_budget');
    const fuel = def('Combustible por vehículo', 'fuel_per_vehicle');
    const checklists = def('Checklists al día', 'checklist_compliance', { tolerancePct: 5 });
    const critical = def('Alertas críticas abiertas', 'critical_alerts_open');
    const resolution = def('Tiempo de resolución de alertas', 'resolution_time', { tolerancePct: 25 });
    d.kpiDefinitions.push(budget, fuel, checklists, critical, resolution);
    const now = new Date().toISOString();
    const add = (definitionId: string, supervisorId: string, target: number, groupId: string | null = null) =>
      d.kpiAssignments!.push({ id: uuid(), tenantId, definitionId, supervisorId, groupId, target, createdAt: now });
    // Andrés (camiones de la minera) y Valentina (toda la flota, con un KPI solo para Verduras Pedrito).
    add(budget.id, SEED_IDS.users.subadmin, 2_500_000);
    add(fuel.id, SEED_IDS.users.subadmin, 450_000);
    add(checklists.id, SEED_IDS.users.subadmin, 95);
    add(critical.id, SEED_IDS.users.subadmin, 0);
    add(budget.id, DEMO_IDS.subadmin2, 6_000_000);
    add(budget.id, DEMO_IDS.subadmin2, 1_200_000, SEED_IDS.groups.pedrito);
    add(checklists.id, DEMO_IDS.subadmin2, 90);
    add(resolution.id, DEMO_IDS.subadmin2, 48);
  }

  // --- Definiciones --------------------------------------------------------------------------

  private publicDefinition(db: DbWithKpis, d: MockDefinition, onlySupervisor?: string): KpiDefinition {
    const { tenantId: _t, archivedAt: _a, ...rest } = d;
    return {
      ...clone(rest),
      unit: KPI_CATALOG[d.metric].unit,
      assignments: db.kpiAssignments!
        .filter((a) => a.definitionId === d.id && (!onlySupervisor || a.supervisorId === onlySupervisor))
        .map((a) => ({
          id: a.id,
          supervisorId: a.supervisorId,
          supervisorName: fullName(db.users.find((u) => u.id === a.supervisorId) ?? { firstName: '—', lastName: '' }),
          groupId: a.groupId,
          groupName: a.groupId ? (db.vehicleGroups?.find((g) => g.id === a.groupId)?.name ?? null) : null,
          target: a.target,
        })),
    };
  }

  private findDefinition(db: DbWithKpis, tenantId: string, id: string) {
    const d = db.kpiDefinitions!.find((x) => x.id === id && x.tenantId === tenantId && !x.archivedAt);
    if (!d) throw new ApiError('kpi_not_found', 404);
    return d;
  }

  private validate(input: Pick<MockDefinition, 'metric' | 'filters' | 'normalizer' | 'tolerancePct' | 'name'>, db: DbWithKpis, tenantId: string, exceptId?: string) {
    const problems = kpiDefinitionProblems(input);
    if (problems.length) throw new ApiError('invalid_kpi', 422, problems[0], problems);
    const taken = db.kpiDefinitions!.some((d) => d.tenantId === tenantId && !d.archivedAt && d.id !== exceptId && d.name.trim().toLowerCase() === input.name.trim().toLowerCase());
    if (taken) throw new ApiError('kpi_name_taken', 409);
  }

  catalog: ApiClient['getKpiCatalog'] = async () => {
    await this.session();
    return { metrics: KPI_METRICS.map((metric) => ({ metric, ...KPI_CATALOG[metric] })), presets: KPI_PRESETS };
  };

  list: ApiClient['listKpiDefinitions'] = async () => {
    const { db, user } = await this.session();
    const own = user.role === 'SUBADMIN' ? user.id : undefined;
    return db.kpiDefinitions!
      .filter((d) => d.tenantId === user.tenantId && !d.archivedAt && (!own || db.kpiAssignments!.some((a) => a.definitionId === d.id && a.supervisorId === own)))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((d) => this.publicDefinition(db, d, own));
  };

  private normalizeInput(input: KpiDefinitionInput): Omit<MockDefinition, 'id' | 'tenantId' | 'archivedAt' | 'createdAt'> {
    return {
      name: input.name.trim(),
      description: input.description?.trim() || null,
      metric: input.metric,
      filters: input.filters ?? {},
      normalizer: input.normalizer ?? 'NONE',
      direction: input.direction ?? KPI_CATALOG[input.metric].defaultDirection,
      period: input.period ?? 'MONTHLY',
      tolerancePct: input.tolerancePct ?? 10,
      defaultTarget: input.defaultTarget ?? null,
    };
  }

  create: ApiClient['createKpiDefinition'] = async (input) => {
    const { db, user } = await this.session('ADMIN');
    if (input.name.trim().length < 2) throw new ApiError('validation_failed', 422);
    const d: MockDefinition = { ...this.normalizeInput(input), id: uuid(), tenantId: user.tenantId!, createdAt: new Date().toISOString(), archivedAt: null };
    this.validate(d, db, user.tenantId!);
    db.kpiDefinitions!.push(d);
    this.ctx.audit(db, user, { action: 'kpi.created', entityType: 'kpi_definition', entityId: d.id, data: { name: d.name, metric: d.metric } });
    await this.ctx.persist();
    return this.publicDefinition(db, d);
  };

  update: ApiClient['updateKpiDefinition'] = async (id, patch) => {
    const { db, user } = await this.session('ADMIN');
    const d = this.findDefinition(db, user.tenantId!, id);
    const next = { ...d, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as MockDefinition;
    next.name = next.name.trim();
    this.validate(next, db, user.tenantId!, id);
    Object.assign(d, next);
    this.ctx.audit(db, user, { action: 'kpi.updated', entityType: 'kpi_definition', entityId: id, data: { fields: Object.keys(patch) } });
    await this.ctx.persist();
    return this.publicDefinition(db, d);
  };

  archive: ApiClient['archiveKpiDefinition'] = async (id) => {
    const { db, user } = await this.session('ADMIN');
    const d = this.findDefinition(db, user.tenantId!, id);
    d.archivedAt = new Date().toISOString();
    db.kpiAssignments = db.kpiAssignments!.filter((a) => a.definitionId !== id);
    this.ctx.audit(db, user, { action: 'kpi.archived', entityType: 'kpi_definition', entityId: id, data: { name: d.name } });
    await this.ctx.persist();
  };

  // --- Asignaciones --------------------------------------------------------------------------

  private assertAssignee(db: DbWithKpis, tenantId: string, supervisorId: string, groupId: string | null) {
    if (!db.users.some((u) => u.id === supervisorId && u.tenantId === tenantId && u.role === 'SUBADMIN' && u.isActive)) throw new ApiError('supervisor_not_found', 422);
    if (groupId && !db.vehicleGroups?.some((g) => g.id === groupId && g.tenantId === tenantId && !g.archivedAt)) throw new ApiError('group_not_found', 404);
  }

  assign: ApiClient['assignKpi'] = async (definitionId, input) => {
    const { db, user } = await this.session('ADMIN');
    const d = this.findDefinition(db, user.tenantId!, definitionId);
    const groupId = input.groupId ?? null;
    this.assertAssignee(db, user.tenantId!, input.supervisorId, groupId);
    if (!(input.target >= 0)) throw new ApiError('validation_failed', 422);
    const existing = db.kpiAssignments!.find((a) => a.definitionId === definitionId && a.supervisorId === input.supervisorId && a.groupId === groupId);
    if (existing) existing.target = input.target;
    else db.kpiAssignments!.push({ id: uuid(), tenantId: user.tenantId!, definitionId, supervisorId: input.supervisorId, groupId, target: input.target, createdAt: new Date().toISOString() });
    this.ctx.audit(db, user, { action: 'kpi.assigned', entityType: 'kpi_assignment', entityId: existing?.id ?? null, data: { definitionId, supervisorId: input.supervisorId, groupId, target: input.target } });
    await this.ctx.persist();
    return this.publicDefinition(db, d);
  };

  updateAssignment: ApiClient['updateKpiAssignment'] = async (id, patch) => {
    const { db, user } = await this.session('ADMIN');
    const a = db.kpiAssignments!.find((x) => x.id === id && x.tenantId === user.tenantId);
    if (!a) throw new ApiError('kpi_assignment_not_found', 404);
    if (patch.groupId !== undefined) {
      this.assertAssignee(db, user.tenantId!, a.supervisorId, patch.groupId);
      if (db.kpiAssignments!.some((x) => x.id !== id && x.definitionId === a.definitionId && x.supervisorId === a.supervisorId && x.groupId === patch.groupId)) throw new ApiError('kpi_already_assigned', 409);
      a.groupId = patch.groupId;
    }
    if (patch.target !== undefined) a.target = patch.target;
    this.ctx.audit(db, user, { action: 'kpi.assignment_updated', entityType: 'kpi_assignment', entityId: id, data: patch });
    await this.ctx.persist();
    return this.publicDefinition(db, this.findDefinition(db, user.tenantId!, a.definitionId));
  };

  unassign: ApiClient['unassignKpi'] = async (id) => {
    const { db, user } = await this.session('ADMIN');
    const a = db.kpiAssignments!.find((x) => x.id === id && x.tenantId === user.tenantId);
    if (!a) throw new ApiError('kpi_assignment_not_found', 404);
    db.kpiAssignments = db.kpiAssignments!.filter((x) => x.id !== id);
    this.ctx.audit(db, user, { action: 'kpi.unassigned', entityType: 'kpi_assignment', entityId: id, data: { definitionId: a.definitionId, supervisorId: a.supervisorId } });
    await this.ctx.persist();
  };

  // --- Resultados ----------------------------------------------------------------------------

  /** Alcance propio del supervisor (sin reemplazos), igual que la API. */
  private scopeOf(db: DbWithKpis, a: MockAssignment): Scope {
    const u = db.users.find((x) => x.id === a.supervisorId);
    const vehiclesOfGroups = (groups: string[]) => db.vehicles.filter((v) => v.tenantId === a.tenantId && v.groupId && groups.includes(v.groupId)).map((v) => v.id);
    const groupScope = u?.groupScope ?? null;
    const own = !u ? [] : groupScope ? [...new Set([...(u.vehicleScope ?? []), ...vehiclesOfGroups(groupScope)])] : u.vehicleScope;
    const base = { supervisorId: a.supervisorId, groupIds: groupScope, driverIds: u?.driverScope ?? null };
    if (!a.groupId) return { ...base, vehicleIds: own, groupId: null };
    const inGroup = vehiclesOfGroups([a.groupId]);
    return { ...base, vehicleIds: own ? inGroup.filter((v) => own.includes(v)) : inGroup, groupIds: [a.groupId], groupId: a.groupId };
  }

  private evaluate(s: Awaited<ReturnType<MockKpis['session']>>, a: MockAssignment, period: KpiPeriodRange) {
    const { db, today, tenant } = s;
    const d = db.kpiDefinitions!.find((x) => x.id === a.definitionId)!;
    const scope = this.scopeOf(db, a);
    const tz = tenant.timezone;
    const dayOf = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(iso));
    const inPeriod = (iso: string | null | undefined) => !!iso && dayOf(iso) >= period.from && dayOf(iso) <= period.to;
    const inScope = (vehicleId: string | null | undefined) => !!vehicleId && (!scope.vehicleIds || scope.vehicleIds.includes(vehicleId));
    const tenantVehicles = new Set(db.vehicles.filter((v) => v.tenantId === a.tenantId).map((v) => v.id));
    const mine = (vehicleId: string) => tenantVehicles.has(vehicleId) && inScope(vehicleId);
    const future = period.from > today;
    const km = () =>
      db.trips
        .filter((t) => mine(t.vehicleId) && t.status === 'COMPLETED' && inPeriod(t.endedAt) && t.endOdometerKm !== null)
        .reduce((n, t) => n + Math.max(0, (t.endOdometerKm ?? 0) - t.startOdometerKm), 0);
    const drivers = () => {
      if (scope.driverIds && !scope.groupId) return scope.driverIds.length;
      if (!scope.vehicleIds) return db.users.filter((u) => u.tenantId === a.tenantId && u.role === 'WORKER' && u.isActive).length;
      return new Set(db.assignments.filter((x) => scope.vehicleIds!.includes(x.vehicleId) && (!x.unassignedAt || dayOf(x.unassignedAt) >= period.from) && dayOf(x.assignedAt) <= period.to).map((x) => x.driverId)).size;
    };
    const f: KpiFilters = d.filters;
    const alertOk = (al: { severity: string; source: string }) => (!f.alertSeverities || f.alertSeverities.includes(al.severity as never)) && (!f.alertSources || f.alertSources.includes(al.source as never));
    const alerts = () => db.alerts.filter((al) => mine(al.vehicleId) && alertOk(al));

    const expense = () =>
      (db.expenses ?? [])
        .filter((e) => e.tenantId === a.tenantId && e.reviewStatus === 'CONFIRMED' && e.currency === s.currency && e.issueDate && e.issueDate >= period.from && e.issueDate <= period.to)
        .filter((e) => !f.expenseCategories || f.expenseCategories.includes(e.category as never))
        .filter((e) => {
          if (scope.groupId) return e.groupId === scope.groupId;
          if (!scope.vehicleIds) return true;
          if (e.vehicleId) return scope.vehicleIds.includes(e.vehicleId);
          if (e.groupId) return !!scope.groupIds?.includes(e.groupId);
          return e.uploadedById === scope.supervisorId;
        })
        .reduce((n, e) => n + (e.documentType === 'NOTA_CREDITO' ? -1 : 1) * (e.totalAmount ?? 0), 0);

    const raw = (): number | null => {
      switch (d.metric) {
        case 'EXPENSE_TOTAL':
          return expense();
        case 'COST_PER_KM': {
          const k = km();
          return k > 0 ? expense() / k : null;
        }
        case 'KM_DRIVEN':
          return km();
        case 'TRIPS_COMPLETED':
          return db.trips.filter((t) => mine(t.vehicleId) && t.status === 'COMPLETED' && inPeriod(t.endedAt)).length;
        case 'CHECKLIST_COMPLIANCE': {
          const workDays = new Set(f.workDays ?? DEFAULT_WORK_DAYS);
          const done = new Set(db.submissions.filter((x) => x.kind === 'PRE_TRIP' && mine(x.vehicleId)).map((x) => `${x.vehicleId}|${dayOf(x.start.timestampUtc)}`));
          const last = period.to < today ? period.to : today;
          let expected = 0;
          let met = 0;
          for (let day = period.from; day <= last; day = addDays(day, 1)) {
            if (!workDays.has(isoWeekday(day))) continue;
            const vehicles = new Set(db.assignments.filter((x) => mine(x.vehicleId) && dayOf(x.assignedAt) <= day && (!x.unassignedAt || dayOf(x.unassignedAt) > day)).map((x) => x.vehicleId));
            for (const v of vehicles) {
              if (db.vehicles.find((x) => x.id === v)?.archivedAt) continue;
              expected += 1;
              if (done.has(`${v}|${day}`)) met += 1;
            }
          }
          return expected ? (met / expected) * 100 : null;
        }
        case 'CHECKLIST_FAILURE_RATE': {
          const subs = db.submissions.filter((x) => mine(x.vehicleId) && inPeriod(x.end.timestampUtc));
          if (!subs.length) return null;
          return (subs.filter((x) => (f.criticalOnly ? x.status === 'REJECTED_CRITICAL' : x.status !== 'APPROVED')).length / subs.length) * 100;
        }
        case 'ALERTS_CREATED':
          return alerts().filter((al) => inPeriod(al.createdAt)).length;
        case 'ALERTS_OPEN': {
          const at = period.to < today ? period.to : today;
          return alerts().filter((al) => dayOf(al.createdAt) <= at && !(CLOSED.includes(al.status) && al.resolvedAt && dayOf(al.resolvedAt) <= at)).length;
        }
        case 'ALERT_RESOLUTION_HOURS': {
          const done = alerts().filter((al) => al.status === 'RESOLVED' && inPeriod(al.resolvedAt));
          if (!done.length) return null;
          return done.reduce((n, al) => n + (Date.parse(al.resolvedAt!) - Date.parse(al.createdAt)), 0) / done.length / 3_600_000;
        }
        case 'EXPIRED_DOCUMENTS': {
          if (period.to < today) return null;
          const docs = db.vehicles
            .filter((v) => mine(v.id) && !v.archivedAt)
            .flatMap((v) => v.documents)
            .filter((doc) => doc.expiresAt < today && (!f.documentTypes || f.documentTypes.includes(doc.type as never))).length;
          if (!f.includeLicenses) return docs;
          const driverIds = scope.driverIds ?? db.users.filter((u) => u.tenantId === a.tenantId && u.role === 'WORKER').map((u) => u.id);
          return docs + db.users.filter((u) => driverIds.includes(u.id) && u.isActive && u.driverLicenseExpiresAt && u.driverLicenseExpiresAt < today).length;
        }
        case 'FINES_COUNT':
        case 'FINES_AMOUNT': {
          const fines = (db.trafficFines ?? []).filter((x) => mine(x.vehicleId) && x.status !== 'ANNULLED' && inPeriod(x.occurredAt) && (!f.fineSeverities || f.fineSeverities.includes(x.severity as never)));
          return d.metric === 'FINES_COUNT' ? fines.length : fines.filter((x) => x.currency === s.currency).reduce((n, x) => n + (x.amount ?? 0), 0);
        }
        case 'DRIVING_EVENTS':
          return (db.drivingEvents ?? []).filter((x) => mine(x.vehicleId) && !x.dismissedAt && inPeriod(x.startedAt) && (!f.drivingEventTypes || f.drivingEventTypes.includes(x.type as never))).length;
      }
    };

    const needsKm = d.metric === 'COST_PER_KM' || d.normalizer === 'PER_100_KM';
    const den = future
      ? { vehicles: 0, drivers: 0, km: 0 }
      : {
          vehicles: d.normalizer === 'PER_VEHICLE' ? db.vehicles.filter((v) => mine(v.id) && !v.archivedAt).length : 0,
          drivers: d.normalizer === 'PER_DRIVER' ? drivers() : 0,
          km: needsKm ? km() : 0,
        };
    const value = future ? null : raw();
    const r = computeKpi({ metric: d.metric, direction: d.direction, normalizer: d.normalizer, tolerancePct: d.tolerancePct, target: a.target, period, today, raw: value, denominators: den });
    const result: Omit<KpiResult, 'supervisorName' | 'groupName'> = {
      assignmentId: a.id,
      definitionId: d.id,
      definitionName: d.name,
      metric: d.metric,
      unit: KPI_CATALOG[d.metric].unit,
      normalizer: d.normalizer,
      direction: d.direction,
      tolerancePct: d.tolerancePct,
      supervisorId: a.supervisorId,
      groupId: a.groupId,
      period: { ...period, current: period.from <= today && today <= period.to },
      target: a.target,
      ...r,
      noDataReason: r.status !== 'NO_DATA' ? null : future ? 'future_period' : KPI_CATALOG[d.metric].currentOnly && period.to < today ? 'no_history' : 'no_activity',
    };
    return result;
  }

  private visibleAssignments(s: Awaited<ReturnType<MockKpis['session']>>, supervisorId?: string) {
    const { db, user } = s;
    return db.kpiAssignments!.filter((a) => {
      if (a.tenantId !== user.tenantId) return false;
      const d = db.kpiDefinitions!.find((x) => x.id === a.definitionId);
      const sup = db.users.find((u) => u.id === a.supervisorId);
      if (!d || d.archivedAt || !sup?.isActive || sup.role !== 'SUBADMIN') return false;
      if (user.role === 'SUBADMIN') return a.supervisorId === user.id;
      return !supervisorId || a.supervisorId === supervisorId;
    });
  }

  results: ApiClient['getKpiResults'] = async (filter = {}) => {
    const s = await this.session();
    const { db, user, today } = s;
    const date = filter.date ?? today;
    const groupName = (id: string | null) => (id ? (db.vehicleGroups?.find((g) => g.id === id)?.name ?? null) : null);
    const supName = (id: string) => fullName(db.users.find((u) => u.id === id) ?? { firstName: '—', lastName: '' });
    const results: KpiResult[] = this.visibleAssignments(s, filter.supervisorId)
      .map((a) => ({ ...this.evaluate(s, a, periodContaining(db.kpiDefinitions!.find((d) => d.id === a.definitionId)!.period, date)), supervisorName: supName(a.supervisorId), groupName: groupName(a.groupId) }))
      .sort((x, y) => x.supervisorName.localeCompare(y.supervisorName) || x.definitionName.localeCompare(y.definitionName));
    const sups = user.role === 'SUBADMIN' ? [user] : db.users.filter((u) => u.tenantId === user.tenantId && u.role === 'SUBADMIN' && u.isActive && (!filter.supervisorId || u.id === filter.supervisorId));
    const supervisors = sups
      .sort((a, b) => a.firstName.localeCompare(b.firstName))
      .map((u) => {
        const mine = results.filter((r) => r.supervisorId === u.id);
        const count = (st: KpiStatus) => mine.filter((r) => r.status === st).length;
        return {
          supervisorId: u.id,
          name: fullName(u),
          groups: (u.groupScope ?? []).map((g) => groupName(g)).filter((n): n is string => !!n),
          total: mine.length,
          met: count('MET'),
          atRisk: count('AT_RISK'),
          missed: count('MISSED'),
          noData: count('NO_DATA'),
          score: complianceScore(mine.map((r) => r.status)),
        };
      });
    return { date, today, currency: s.currency, supervisors, results };
  };

  history: ApiClient['getKpiHistory'] = async (id, filter = {}) => {
    const s = await this.session();
    const a = this.visibleAssignments(s).find((x) => x.id === id);
    if (!a) throw new ApiError('kpi_assignment_not_found', 404);
    const d = s.db.kpiDefinitions!.find((x) => x.id === a.definitionId)!;
    const points = lastPeriods(d.period, filter.date ?? s.today, filter.periods ?? 6).map((p) => {
      const r = this.evaluate(s, a, p);
      return { period: r.period, value: r.value, projected: r.projected, target: r.target, status: r.status };
    });
    const sup = s.db.users.find((u) => u.id === a.supervisorId);
    return {
      assignmentId: a.id,
      definitionId: d.id,
      definitionName: d.name,
      supervisorId: a.supervisorId,
      supervisorName: sup ? fullName(sup) : '—',
      groupName: a.groupId ? (s.db.vehicleGroups?.find((g) => g.id === a.groupId)?.name ?? null) : null,
      unit: KPI_CATALOG[d.metric].unit,
      currency: s.currency,
      points,
    };
  };

  // --- Reparto (tortas) ----------------------------------------------------------------------

  breakdown: ApiClient['getKpiBreakdown'] = async (filter) => {
    const s = await this.session();
    const { db, user, today, tenant } = s;
    const target = user.role === 'SUBADMIN' ? user.id : filter.supervisorId;
    if (target && user.role !== 'SUBADMIN') this.assertSupervisor(db, user.tenantId!, target);
    const scope: Scope = target
      ? this.scopeOf(db, { id: '', tenantId: user.tenantId!, definitionId: '', supervisorId: target, groupId: null, target: 0, createdAt: '' })
      : { supervisorId: user.id, vehicleIds: null, groupIds: null, driverIds: null, groupId: null };
    const period = periodContaining(filter.period ?? 'MONTHLY', filter.date ?? today);
    const info = BREAKDOWN_INFO[filter.dimension];
    const dayOf = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tenant.timezone }).format(new Date(iso));
    const inPeriod = (iso: string | null | undefined) => !!iso && dayOf(iso) >= period.from && dayOf(iso) <= period.to;
    const tenantVehicles = new Set(db.vehicles.filter((v) => v.tenantId === user.tenantId).map((v) => v.id));
    const mine = (vehicleId: string | null | undefined) => !!vehicleId && tenantVehicles.has(vehicleId) && (!scope.vehicleIds || scope.vehicleIds.includes(vehicleId));
    const tally = (keys: (string | null | undefined)[], weights?: number[]) => {
      const map = new Map<string, number>();
      keys.forEach((k, i) => map.set(k ?? 'NONE', (map.get(k ?? 'NONE') ?? 0) + (weights ? weights[i]! : 1)));
      return map;
    };
    const expenses = (db.expenses ?? []).filter(
      (e) =>
        e.tenantId === user.tenantId && e.reviewStatus === 'CONFIRMED' && e.currency === s.currency && !!e.issueDate && e.issueDate >= period.from && e.issueDate <= period.to &&
        (!scope.vehicleIds || (e.vehicleId ? scope.vehicleIds.includes(e.vehicleId) : e.groupId ? !!scope.groupIds?.includes(e.groupId) : e.uploadedById === scope.supervisorId)),
    );
    const sign = (e: (typeof expenses)[number]) => (e.documentType === 'NOTA_CREDITO' ? -1 : 1) * (e.totalAmount ?? 0);
    let map: Map<string, number>;
    const names = new Map<string, string>();
    switch (filter.dimension) {
      case 'EXPENSE_BY_CATEGORY':
        map = tally(expenses.map((e) => e.category), expenses.map(sign));
        break;
      case 'EXPENSE_BY_GROUP':
        map = tally(expenses.map((e) => e.groupId ?? null), expenses.map(sign));
        for (const g of db.vehicleGroups ?? []) names.set(g.id, g.name);
        break;
      case 'EXPENSE_BY_VEHICLE':
        map = tally(expenses.map((e) => e.vehicleId), expenses.map(sign));
        for (const v of db.vehicles) names.set(v.id, v.unitLabel ? `${v.unitLabel} · ${v.identifier}` : v.identifier);
        break;
      case 'ALERTS_BY_SEVERITY':
      case 'ALERTS_BY_SOURCE': {
        const rows = db.alerts.filter((a) => mine(a.vehicleId) && inPeriod(a.createdAt));
        map = tally(rows.map((a) => (filter.dimension === 'ALERTS_BY_SEVERITY' ? a.severity : a.source)));
        break;
      }
      case 'CHECKLISTS_BY_RESULT':
        map = tally(db.submissions.filter((x) => mine(x.vehicleId) && inPeriod(x.end.timestampUtc)).map((x) => x.status));
        break;
      case 'VEHICLES_BY_STATUS':
        map = tally(db.vehicles.filter((v) => mine(v.id) && !v.archivedAt).map((v) => v.status));
        break;
      case 'FINES_BY_SEVERITY':
        map = tally((db.trafficFines ?? []).filter((x) => mine(x.vehicleId) && x.status !== 'ANNULLED' && inPeriod(x.occurredAt)).map((x) => x.severity));
        break;
      case 'DRIVING_EVENTS_BY_TYPE':
        map = tally((db.drivingEvents ?? []).filter((x) => mine(x.vehicleId) && !x.dismissedAt && inPeriod(x.startedAt)).map((x) => x.type));
        break;
    }
    const all: BreakdownSlice[] = period.from > today && !info.snapshot ? [] : [...map].map(([key, value]) => ({ key, label: names.get(key) ?? null, value: Math.round(value * 100) / 100 }));
    return {
      dimension: filter.dimension,
      unit: info.unit,
      currency: s.currency,
      snapshot: info.snapshot,
      period: { ...period, current: period.from <= today && today <= period.to },
      total: Math.round(all.reduce((n, x) => n + Math.max(0, x.value), 0) * 100) / 100,
      slices: topSlices(all),
    };
  };

  /** Modo demo: no hay correo, devuelve el asunto de lo que se habría enviado. */
  summaryTest: ApiClient['sendSummaryTest'] = async (frequency) => {
    const { user } = await this.session('ADMIN');
    const subject = { DAILY: 'Resumen diario', WEEKLY: 'Resumen semanal', MONTHLY: 'Resumen mensual' }[frequency];
    return { sentTo: user.email, subject, text: '' };
  };

  // --- Dashboard -----------------------------------------------------------------------------

  private layoutOf(row: MockDashboard | KpiWidget[] | undefined, role: 'ADMIN' | 'SUBADMIN') {
    // Demos guardadas con la versión anterior (solo la lista de bloques).
    const r: MockDashboard | undefined = Array.isArray(row) ? { widgets: row, customWidgets: null, allowCustom: false } : row;
    const sup = role === 'SUBADMIN';
    return {
      widgets: clone(r?.widgets ?? defaultKpiDashboard(role)),
      custom: !!r?.widgets,
      updatedAt: null,
      allowCustom: sup && !!r?.allowCustom,
      customWidgets: sup && r?.allowCustom ? clone(r.customWidgets ?? defaultKpiDashboard('SUBADMIN')) : null,
    };
  }

  private validateWidgets(widgets: KpiWidget[], forSupervisor: boolean): KpiWidget[] {
    const ids = new Set<string>();
    for (const w of widgets) {
      if (ids.has(w.id)) throw new ApiError('duplicate_widget_id', 422);
      ids.add(w.id);
      if ((w.type === 'BAR' || w.type === 'TREND') && !w.definitionIds.length) throw new ApiError('widget_needs_kpi', 422);
      if (w.type === 'BREAKDOWN' && !w.dimension) throw new ApiError('widget_needs_dimension', 422);
      if (forSupervisor && w.type === 'SUPERVISOR_TABLE') throw new ApiError('widget_not_for_supervisor', 422);
    }
    return clone(forSupervisor ? widgets.map((w) => ({ ...w, supervisorIds: [] })) : widgets);
  }

  private rowOf(db: DbWithKpis, userId: string): MockDashboard {
    const r = db.kpiDashboards![userId] as MockDashboard | KpiWidget[] | undefined;
    const row = Array.isArray(r) ? { widgets: r, customWidgets: null, allowCustom: false } : (r ?? { widgets: null, customWidgets: null, allowCustom: false });
    db.kpiDashboards![userId] = row;
    return row;
  }

  dashboard: ApiClient['getKpiDashboard'] = async () => {
    const { db, user } = await this.session();
    return this.layoutOf(db.kpiDashboards![user.id], user.role === 'ADMIN' ? 'ADMIN' : 'SUBADMIN');
  };

  saveDashboard: ApiClient['saveKpiDashboard'] = async (widgets) => {
    const { db, user } = await this.session();
    const row = this.rowOf(db, user.id);
    if (user.role === 'SUBADMIN') {
      if (!row.allowCustom) throw new ApiError('custom_dashboard_not_allowed', 403);
      row.customWidgets = this.validateWidgets(widgets, true);
    } else {
      row.widgets = this.validateWidgets(widgets, false);
    }
    await this.ctx.persist();
    return this.dashboard();
  };

  resetDashboard: ApiClient['resetKpiDashboard'] = async () => {
    const { db, user } = await this.session();
    const row = this.rowOf(db, user.id);
    if (user.role === 'SUBADMIN') row.customWidgets = null;
    else row.widgets = null;
    await this.ctx.persist();
    return this.dashboard();
  };

  private assertSupervisor(db: DbWithKpis, tenantId: string, id: string) {
    if (!db.users.some((u) => u.id === id && u.tenantId === tenantId && u.role === 'SUBADMIN' && u.isActive)) throw new ApiError('supervisor_not_found', 404);
  }

  supervisorDashboard: ApiClient['getSupervisorKpiDashboard'] = async (supervisorId) => {
    const { db, user } = await this.session('ADMIN');
    this.assertSupervisor(db, user.tenantId!, supervisorId);
    return { supervisorId, ...this.layoutOf(db.kpiDashboards![supervisorId], 'SUBADMIN') };
  };

  saveSupervisorDashboard: ApiClient['saveSupervisorKpiDashboard'] = async (supervisorId, input) => {
    const { db, user } = await this.session('ADMIN');
    this.assertSupervisor(db, user.tenantId!, supervisorId);
    const row = this.rowOf(db, supervisorId);
    if (input.widgets !== undefined) row.widgets = input.widgets === null ? null : this.validateWidgets(input.widgets, true);
    if (input.allowCustom !== undefined) row.allowCustom = input.allowCustom;
    this.ctx.audit(db, user, { action: 'kpi.dashboard_delivered', entityType: 'user', entityId: supervisorId, data: { allowCustom: input.allowCustom } });
    await this.ctx.persist();
    return this.supervisorDashboard(supervisorId);
  };
}
