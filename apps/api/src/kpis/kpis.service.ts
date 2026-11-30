import { Injectable } from '@nestjs/common';
import { Prisma, type KpiDefinition, type KpiAssignment } from '@prisma/client';
import { conflict, forbidden, notFound, unprocessable } from '../common/api-error';
import { localDateKey, startOfLocalDay } from '../common/geo';
import type { TenantPrincipal } from '../common/principal';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { expandVehicleScope } from '../supervisors/effective-scope';
import { scopeFor } from '../common/principal';
import {
  addDays,
  BREAKDOWN_INFO,
  topSlices,
  type BreakdownDimension,
  type BreakdownSlice,
  complianceScore,
  computeKpi,
  DEFAULT_WORK_DAYS,
  defaultKpiDashboard,
  isoWeekday,
  KPI_CATALOG,
  kpiDefinitionProblems,
  lastPeriods,
  periodContaining,
  type KpiDenominators,
  type KpiDirection,
  type KpiFilters,
  type KpiMetric,
  type KpiNormalizer,
  type KpiPeriod,
  type KpiPeriodRange,
  type KpiStatus,
  type KpiWidget,
} from './kpi-rules';

export interface DefinitionInput {
  name: string;
  description: string | null;
  metric: KpiMetric;
  filters: KpiFilters;
  normalizer: KpiNormalizer;
  direction: KpiDirection;
  period: KpiPeriod;
  tolerancePct: number;
  defaultTarget: number | null;
}

export interface AssignmentInput {
  supervisorId: string;
  groupId: string | null;
  target: number;
}

/** Alcance de un supervisor para medir sus KPI (NULL = toda la empresa). */
export interface KpiScope {
  supervisorId: string;
  vehicleIds: string[] | null;
  groupIds: string[] | null;
  driverIds: string[] | null;
  /** KPI limitado a un grupo (p. ej. "Zona Norte"). */
  groupId: string | null;
}

export interface TenantCtx {
  timeZone: string;
  currency: string;
}

type DefinitionRow = KpiDefinition & { assignments: (KpiAssignment & { supervisor: { firstName: string; lastName: string }; group: { name: string } | null })[] };

const CLOSED_ALERTS = ['RESOLVED', 'DISMISSED'] as const;
const name = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.trim();
const num = (d: Prisma.Decimal | null | undefined) => (d === null || d === undefined ? null : Number(d));

function filtersOf(json: unknown): KpiFilters {
  return json && typeof json === 'object' && !Array.isArray(json) ? (json as KpiFilters) : {};
}

function serializeDefinition(d: DefinitionRow) {
  return {
    id: d.id,
    name: d.name,
    description: d.description,
    metric: d.metric,
    unit: KPI_CATALOG[d.metric].unit,
    filters: filtersOf(d.filters),
    normalizer: d.normalizer,
    direction: d.direction,
    period: d.period,
    tolerancePct: d.tolerancePct,
    defaultTarget: num(d.defaultTarget),
    createdAt: d.createdAt.toISOString(),
    assignments: d.assignments.map((a) => ({
      id: a.id,
      supervisorId: a.supervisorId,
      supervisorName: name(a.supervisor),
      groupId: a.groupId,
      groupName: a.group?.name ?? null,
      target: Number(a.target),
    })),
  };
}

const definitionInclude = {
  assignments: {
    include: { supervisor: { select: { firstName: true, lastName: true } }, group: { select: { name: true } } },
    orderBy: { createdAt: 'asc' },
  },
} satisfies Prisma.KpiDefinitionInclude;

/**
 * KPI de supervisores. El gerente (Admin) crea KPI a su medida, los asigna a cada supervisor
 * con una meta y ve un dashboard general que arma a su gusto. Cada supervisor ve solo sus KPI.
 * Los valores se calculan en vivo sobre el alcance del supervisor (sus vehículos, grupos y
 * conductores) o sobre el grupo al que se limitó el KPI.
 */
@Injectable()
export class KpisService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async tenantCtx(tenantId: string): Promise<TenantCtx> {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true, countryCode: true, planRef: { select: { currency: true } } } });
    return { timeZone: t.timezone, currency: t.countryCode === 'CL' ? 'CLP' : t.planRef.currency };
  }

  // --- Definiciones ------------------------------------------------------------------------

  /** Admin: todos los KPI activos. Supervisor: solo los que tiene asignados (con sus metas). */
  async listDefinitions(p: TenantPrincipal) {
    const own = p.role === 'SUBADMIN';
    const rows = await this.prisma.kpiDefinition.findMany({
      where: { tenantId: p.tenantId, archivedAt: null, ...(own ? { assignments: { some: { supervisorId: p.userId } } } : {}) },
      include: own ? { ...definitionInclude, assignments: { ...definitionInclude.assignments, where: { supervisorId: p.userId } } } : definitionInclude,
      orderBy: { name: 'asc' },
    });
    return rows.map(serializeDefinition);
  }

  private async findDefinition(tenantId: string, id: string) {
    const d = await this.prisma.kpiDefinition.findFirst({ where: { id, tenantId, archivedAt: null }, include: definitionInclude });
    if (!d) throw notFound('kpi_not_found');
    return d;
  }

  private validateDefinition(input: Pick<DefinitionInput, 'metric' | 'filters' | 'normalizer' | 'tolerancePct'>) {
    const problems = kpiDefinitionProblems(input);
    if (problems.length) throw unprocessable('invalid_kpi', problems, problems[0]);
  }

  private uniqueName(e: unknown): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('kpi_name_taken', 'Ya existe un KPI con ese nombre');
    throw e;
  }

  async createDefinition(p: TenantPrincipal, input: DefinitionInput) {
    this.validateDefinition(input);
    const created = await this.prisma
      .$transaction(async (tx) => {
        const d = await tx.kpiDefinition.create({
          data: {
            tenantId: p.tenantId,
            createdById: p.userId,
            name: input.name,
            description: input.description,
            metric: input.metric,
            filters: input.filters as Prisma.InputJsonObject,
            normalizer: input.normalizer,
            direction: input.direction,
            period: input.period,
            tolerancePct: input.tolerancePct,
            defaultTarget: input.defaultTarget,
          },
        });
        await this.audit.log({ tenantId: p.tenantId, actorId: p.userId, action: 'kpi.created', entityType: 'kpi_definition', entityId: d.id, data: { name: d.name, metric: d.metric } }, tx);
        return d;
      })
      .catch((e) => this.uniqueName(e));
    return serializeDefinition(await this.findDefinition(p.tenantId, created.id));
  }

  async updateDefinition(p: TenantPrincipal, id: string, patch: Partial<DefinitionInput>) {
    const current = await this.findDefinition(p.tenantId, id);
    const merged = {
      metric: patch.metric ?? current.metric,
      filters: patch.filters ?? filtersOf(current.filters),
      normalizer: patch.normalizer ?? current.normalizer,
      tolerancePct: patch.tolerancePct ?? current.tolerancePct,
    };
    this.validateDefinition(merged);
    await this.prisma
      .$transaction(async (tx) => {
        await tx.kpiDefinition.update({
          where: { id },
          data: {
            ...patch,
            filters: patch.filters === undefined ? undefined : (patch.filters as Prisma.InputJsonObject),
          },
        });
        await this.audit.log({ tenantId: p.tenantId, actorId: p.userId, action: 'kpi.updated', entityType: 'kpi_definition', entityId: id, data: { fields: Object.keys(patch) } }, tx);
      })
      .catch((e) => this.uniqueName(e));
    return serializeDefinition(await this.findDefinition(p.tenantId, id));
  }

  /** Archiva el KPI: deja de verse en los dashboards (sus metas se borran). */
  async archiveDefinition(p: TenantPrincipal, id: string) {
    await this.findDefinition(p.tenantId, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.kpiAssignment.deleteMany({ where: { tenantId: p.tenantId, definitionId: id } });
      await tx.kpiDefinition.update({ where: { id }, data: { archivedAt: new Date() } });
      await this.audit.log({ tenantId: p.tenantId, actorId: p.userId, action: 'kpi.archived', entityType: 'kpi_definition', entityId: id }, tx);
    });
  }

  // --- Asignaciones ------------------------------------------------------------------------

  private async assertAssignee(tenantId: string, supervisorId: string, groupId: string | null) {
    const sup = await this.prisma.user.findFirst({ where: { id: supervisorId, tenantId, role: 'SUBADMIN', isActive: true }, select: { id: true } });
    if (!sup) throw unprocessable('supervisor_not_found');
    if (groupId) {
      const g = await this.prisma.vehicleGroup.findFirst({ where: { id: groupId, tenantId, archivedAt: null }, select: { id: true } });
      if (!g) throw notFound('group_not_found');
    }
  }

  /** Asigna el KPI a un supervisor con su meta (si ya lo tenía para ese grupo, cambia la meta). */
  async assign(p: TenantPrincipal, definitionId: string, input: AssignmentInput) {
    await this.findDefinition(p.tenantId, definitionId);
    await this.assertAssignee(p.tenantId, input.supervisorId, input.groupId);
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.kpiAssignment.findFirst({ where: { tenantId: p.tenantId, definitionId, supervisorId: input.supervisorId, groupId: input.groupId } });
      const a = existing
        ? await tx.kpiAssignment.update({ where: { id: existing.id }, data: { target: input.target } })
        : await tx.kpiAssignment.create({ data: { tenantId: p.tenantId, definitionId, supervisorId: input.supervisorId, groupId: input.groupId, target: input.target, createdById: p.userId } });
      await this.audit.log({ tenantId: p.tenantId, actorId: p.userId, action: 'kpi.assigned', entityType: 'kpi_assignment', entityId: a.id, data: { definitionId, supervisorId: input.supervisorId, groupId: input.groupId, target: input.target } }, tx);
    });
    return serializeDefinition(await this.findDefinition(p.tenantId, definitionId));
  }

  async updateAssignment(p: TenantPrincipal, id: string, patch: { target?: number; groupId?: string | null }) {
    const a = await this.prisma.kpiAssignment.findFirst({ where: { id, tenantId: p.tenantId, definition: { archivedAt: null } } });
    if (!a) throw notFound('kpi_assignment_not_found');
    if (patch.groupId !== undefined) await this.assertAssignee(p.tenantId, a.supervisorId, patch.groupId);
    await this.prisma
      .$transaction(async (tx) => {
        await tx.kpiAssignment.update({ where: { id }, data: patch });
        await this.audit.log({ tenantId: p.tenantId, actorId: p.userId, action: 'kpi.assignment_updated', entityType: 'kpi_assignment', entityId: id, data: patch }, tx);
      })
      .catch((e) => {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('kpi_already_assigned');
        throw e;
      });
    return serializeDefinition(await this.findDefinition(p.tenantId, a.definitionId));
  }

  async unassign(p: TenantPrincipal, id: string) {
    const a = await this.prisma.kpiAssignment.findFirst({ where: { id, tenantId: p.tenantId } });
    if (!a) throw notFound('kpi_assignment_not_found');
    await this.prisma.$transaction(async (tx) => {
      await tx.kpiAssignment.delete({ where: { id } });
      await this.audit.log({ tenantId: p.tenantId, actorId: p.userId, action: 'kpi.unassigned', entityType: 'kpi_assignment', entityId: id, data: { definitionId: a.definitionId, supervisorId: a.supervisorId } }, tx);
    });
  }

  // --- Resultados --------------------------------------------------------------------------

  /** Alcance propio de cada supervisor (sin reemplazos de vacaciones: cada uno responde por lo suyo). */
  private async scopes(tenantId: string, supervisorIds: readonly string[]) {
    const users = await this.prisma.user.findMany({
      where: { tenantId, id: { in: [...supervisorIds] } },
      select: { id: true, role: true, vehicleScope: true, groupScope: true, driverScope: true },
    });
    const groupIds = [...new Set(users.flatMap((u) => scopeFor(u.role, u.groupScope) ?? []))];
    const groupVehicles = await this.groupVehicles(tenantId, groupIds);
    return new Map(
      users.map((u) => [
        u.id,
        {
          vehicleIds: expandVehicleScope(u.role, u.vehicleScope, u.groupScope, groupVehicles),
          groupIds: scopeFor(u.role, u.groupScope),
          driverIds: scopeFor(u.role, u.driverScope),
        },
      ]),
    );
  }

  private async groupVehicles(tenantId: string, groupIds: readonly string[]) {
    const map = new Map<string, string[]>();
    if (!groupIds.length) return map;
    const rows = await this.prisma.vehicle.findMany({ where: { tenantId, groupId: { in: [...groupIds] } }, select: { id: true, groupId: true } });
    for (const r of rows) map.set(r.groupId!, [...(map.get(r.groupId!) ?? []), r.id]);
    return map;
  }

  private assignmentWhere(p: TenantPrincipal, supervisorId?: string): Prisma.KpiAssignmentWhereInput {
    return {
      tenantId: p.tenantId,
      definition: { archivedAt: null },
      supervisor: { isActive: true, role: 'SUBADMIN' },
      ...(p.role === 'SUBADMIN' ? { supervisorId: p.userId } : supervisorId ? { supervisorId } : {}),
    };
  }

  /**
   * Resultado de cada KPI asignado en el período que contiene `date` (hoy por defecto).
   * Admin: todos los supervisores (o uno). Supervisor: solo los suyos.
   */
  async results(p: TenantPrincipal, opts: { date?: string; supervisorId?: string }) {
    const ctx = await this.tenantCtx(p.tenantId);
    const today = localDateKey(new Date(), ctx.timeZone);
    const date = opts.date ?? today;
    const assignments = await this.prisma.kpiAssignment.findMany({
      where: this.assignmentWhere(p, opts.supervisorId),
      include: { definition: true, supervisor: { select: { firstName: true, lastName: true } }, group: { select: { name: true } } },
      orderBy: [{ supervisor: { firstName: 'asc' } }, { definition: { name: 'asc' } }],
    });
    const supervisors = p.role === 'SUBADMIN'
      ? await this.prisma.user.findMany({ where: { id: p.userId }, select: { id: true, firstName: true, lastName: true, groupScope: true, role: true } })
      : await this.prisma.user.findMany({
          where: { tenantId: p.tenantId, role: 'SUBADMIN', isActive: true, ...(opts.supervisorId ? { id: opts.supervisorId } : {}) },
          select: { id: true, firstName: true, lastName: true, groupScope: true, role: true },
          orderBy: { firstName: 'asc' },
        });
    const scopes = await this.scopes(p.tenantId, supervisors.map((s) => s.id));
    const groupVehicles = await this.groupVehicles(p.tenantId, [...new Set(assignments.map((a) => a.groupId).filter((g): g is string => !!g))]);

    const results = await Promise.all(
      assignments.map(async (a) => {
        const scope = this.kpiScope(a, scopes, groupVehicles);
        const period = periodContaining(a.definition.period, date);
        return { ...(await this.evaluate(p.tenantId, ctx, a, scope, period, today)), supervisorName: name(a.supervisor), groupName: a.group?.name ?? null };
      }),
    );

    const groupNames = new Map((await this.prisma.vehicleGroup.findMany({ where: { tenantId: p.tenantId }, select: { id: true, name: true } })).map((g) => [g.id, g.name]));
    const summary = supervisors.map((s) => {
      const mine = results.filter((r) => r.supervisorId === s.id);
      const count = (st: KpiStatus) => mine.filter((r) => r.status === st).length;
      return {
        supervisorId: s.id,
        name: name(s),
        groups: (scopeFor(s.role, s.groupScope) ?? []).map((g) => groupNames.get(g)).filter((n): n is string => !!n),
        total: mine.length,
        met: count('MET'),
        atRisk: count('AT_RISK'),
        missed: count('MISSED'),
        noData: count('NO_DATA'),
        score: complianceScore(mine.map((r) => r.status)),
      };
    });
    return { date, today, currency: ctx.currency, supervisors: summary, results };
  }

  /** Últimos períodos de un KPI asignado (tendencia). */
  async history(p: TenantPrincipal, assignmentId: string, periods: number, date?: string) {
    const ctx = await this.tenantCtx(p.tenantId);
    const today = localDateKey(new Date(), ctx.timeZone);
    const a = await this.prisma.kpiAssignment.findFirst({
      where: { ...this.assignmentWhere(p), id: assignmentId },
      include: { definition: true, supervisor: { select: { firstName: true, lastName: true } }, group: { select: { name: true } } },
    });
    if (!a) throw notFound('kpi_assignment_not_found');
    const scopes = await this.scopes(p.tenantId, [a.supervisorId]);
    const groupVehicles = await this.groupVehicles(p.tenantId, a.groupId ? [a.groupId] : []);
    const scope = this.kpiScope(a, scopes, groupVehicles);
    const points = [];
    for (const period of lastPeriods(a.definition.period, date ?? today, periods)) {
      const r = await this.evaluate(p.tenantId, ctx, a, scope, period, today);
      points.push({ period: r.period, value: r.value, projected: r.projected, target: r.target, status: r.status });
    }
    return { assignmentId: a.id, definitionId: a.definitionId, definitionName: a.definition.name, supervisorId: a.supervisorId, supervisorName: name(a.supervisor), groupName: a.group?.name ?? null, unit: KPI_CATALOG[a.definition.metric].unit, currency: ctx.currency, points };
  }

  private kpiScope(a: KpiAssignment, scopes: Map<string, { vehicleIds: string[] | null; groupIds: string[] | null; driverIds: string[] | null }>, groupVehicles: Map<string, string[]>): KpiScope {
    const own = scopes.get(a.supervisorId) ?? { vehicleIds: [], groupIds: [], driverIds: [] };
    if (!a.groupId) return { supervisorId: a.supervisorId, ...own, groupId: null };
    // Limitado a un grupo: sus vehículos (dentro del alcance del supervisor, si lo tiene acotado).
    const inGroup = groupVehicles.get(a.groupId) ?? [];
    const vehicleIds = own.vehicleIds ? inGroup.filter((v) => own.vehicleIds!.includes(v)) : inGroup;
    return { supervisorId: a.supervisorId, vehicleIds, groupIds: [a.groupId], driverIds: own.driverIds, groupId: a.groupId };
  }

  private async evaluate(tenantId: string, ctx: TenantCtx, a: KpiAssignment & { definition: KpiDefinition }, scope: KpiScope, period: KpiPeriodRange, today: string) {
    const d = a.definition;
    const filters = filtersOf(d.filters);
    const range = this.instantRange(period, ctx.timeZone);
    const future = period.from > today;
    const needsKm = d.metric === 'COST_PER_KM' || d.normalizer === 'PER_100_KM';
    const [raw, km, vehicles, drivers] = future
      ? [null, 0, 0, 0]
      : await Promise.all([
          this.raw(tenantId, ctx, d.metric, filters, scope, period, range, today),
          needsKm ? this.kmDriven(tenantId, scope, range) : Promise.resolve(0),
          d.normalizer === 'PER_VEHICLE' ? this.vehicleCount(tenantId, scope) : Promise.resolve(0),
          d.normalizer === 'PER_DRIVER' ? this.driverIds(tenantId, scope, range).then((s) => s.length) : Promise.resolve(0),
        ]);
    const target = Number(a.target);
    const value = d.metric === 'COST_PER_KM' ? (raw === null || km <= 0 ? null : raw / km) : raw;
    const den: KpiDenominators = { vehicles, drivers, km };
    const r = computeKpi({ metric: d.metric, direction: d.direction, normalizer: d.normalizer, tolerancePct: d.tolerancePct, target, period, today, raw: value, denominators: den });
    return {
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
      target,
      ...r,
      /** Motivo cuando no hay dato (para explicarlo en pantalla). */
      noDataReason: r.status !== 'NO_DATA' ? null : future ? 'future_period' : KPI_CATALOG[d.metric].currentOnly && period.to < today ? 'no_history' : 'no_activity',
    };
  }

  /** Instantes UTC [desde, hasta) del período en la zona horaria de la empresa. */
  private instantRange(p: KpiPeriodRange, timeZone: string) {
    const from = startOfLocalDay(new Date(`${p.from}T12:00:00Z`), timeZone);
    const to = startOfLocalDay(new Date(`${addDays(p.to, 1)}T12:00:00Z`), timeZone);
    return { from, to, at: new Date(Math.min(to.getTime(), Date.now())) };
  }

  private vehicleWhere(tenantId: string, scope: KpiScope): Prisma.VehicleWhereInput {
    return { tenantId, archivedAt: null, ...(scope.vehicleIds ? { id: { in: scope.vehicleIds } } : {}) };
  }

  private vehicleIn(scope: KpiScope) {
    return scope.vehicleIds ? { in: scope.vehicleIds } : undefined;
  }

  private async vehicleCount(tenantId: string, scope: KpiScope) {
    return this.prisma.vehicle.count({ where: this.vehicleWhere(tenantId, scope) });
  }

  /**
   * Conductores del supervisor: los de su alcance de conductores; si no lo tiene acotado, los
   * que manejaron (estuvieron asignados a) sus vehículos en el período; con toda la flota, todos.
   */
  private async driverIds(tenantId: string, scope: KpiScope, range: { from: Date; to: Date }): Promise<string[]> {
    if (scope.driverIds && !scope.groupId) return scope.driverIds;
    if (!scope.vehicleIds) {
      return (await this.prisma.user.findMany({ where: { tenantId, role: 'WORKER', isActive: true }, select: { id: true } })).map((u) => u.id);
    }
    const rows = await this.prisma.vehicleAssignment.findMany({
      where: { tenantId, vehicleId: { in: scope.vehicleIds }, assignedAt: { lt: range.to }, OR: [{ unassignedAt: null }, { unassignedAt: { gt: range.from } }] },
      select: { driverId: true },
      distinct: ['driverId'],
    });
    return rows.map((r) => r.driverId);
  }

  private async kmDriven(tenantId: string, scope: KpiScope, range: { from: Date; to: Date }) {
    const trips = await this.prisma.trip.findMany({
      where: { tenantId, vehicleId: this.vehicleIn(scope), status: 'COMPLETED', endedAt: { gte: range.from, lt: range.to }, endOdometerKm: { not: null } },
      select: { startOdometerKm: true, endOdometerKm: true },
    });
    return trips.reduce((sum, t) => sum + Math.max(0, (t.endOdometerKm ?? 0) - t.startOdometerKm), 0);
  }

  /** Gasto del supervisor: facturas de sus vehículos, de sus grupos y las generales que él subió. */
  private expenseScope(scope: KpiScope): Prisma.ExpenseInvoiceWhereInput {
    if (scope.groupId) return { groupId: scope.groupId };
    if (!scope.vehicleIds) return {};
    return {
      OR: [
        { vehicleId: { in: scope.vehicleIds } },
        ...(scope.groupIds?.length ? [{ vehicleId: null, groupId: { in: scope.groupIds } }] : []),
        { vehicleId: null, groupId: null, uploadedById: scope.supervisorId },
      ],
    };
  }

  private async raw(tenantId: string, ctx: TenantCtx, metric: KpiMetric, f: KpiFilters, scope: KpiScope, period: KpiPeriodRange, range: { from: Date; to: Date; at: Date }, today: string): Promise<number | null> {
    const vehicleId = this.vehicleIn(scope);
    switch (metric) {
      case 'EXPENSE_TOTAL':
      case 'COST_PER_KM': {
        const rows = await this.prisma.expenseInvoice.groupBy({
          by: ['documentType'],
          where: {
            tenantId,
            reviewStatus: 'CONFIRMED',
            currency: ctx.currency,
            issueDate: { gte: new Date(`${period.from}T00:00:00Z`), lte: new Date(`${period.to}T00:00:00Z`) },
            ...(f.expenseCategories ? { category: { in: f.expenseCategories } } : {}),
            ...this.expenseScope(scope),
          },
          _sum: { totalAmount: true },
        });
        // Las notas de crédito restan.
        return rows.reduce((sum, r) => sum + (r.documentType === 'NOTA_CREDITO' ? -1 : 1) * Number(r._sum.totalAmount ?? 0), 0);
      }
      case 'KM_DRIVEN':
        return this.kmDriven(tenantId, scope, range);
      case 'TRIPS_COMPLETED':
        return this.prisma.trip.count({ where: { tenantId, vehicleId, status: 'COMPLETED', endedAt: { gte: range.from, lt: range.to } } });
      case 'CHECKLIST_COMPLIANCE':
        return this.checklistCompliance(tenantId, ctx, f, scope, period, range, today);
      case 'CHECKLIST_FAILURE_RATE': {
        const where: Prisma.ChecklistSubmissionWhereInput = { tenantId, vehicleId, completedAt: { gte: range.from, lt: range.to } };
        const [total, failing] = await Promise.all([
          this.prisma.checklistSubmission.count({ where }),
          this.prisma.checklistSubmission.count({ where: { ...where, status: f.criticalOnly ? 'REJECTED_CRITICAL' : { not: 'APPROVED' } } }),
        ]);
        return total === 0 ? null : (failing / total) * 100;
      }
      case 'ALERTS_CREATED':
        return this.prisma.maintenanceAlert.count({ where: { ...this.alertFilter(tenantId, f, scope), createdAt: { gte: range.from, lt: range.to } } });
      case 'ALERTS_OPEN':
        // Abiertas al cierre del período (o ahora, si está en curso).
        return this.prisma.maintenanceAlert.count({
          where: {
            ...this.alertFilter(tenantId, f, scope),
            createdAt: { lt: range.at },
            OR: [{ status: { notIn: [...CLOSED_ALERTS] } }, { resolvedAt: null }, { resolvedAt: { gt: range.at } }],
          },
        });
      case 'ALERT_RESOLUTION_HOURS': {
        const rows = await this.prisma.maintenanceAlert.findMany({
          where: { ...this.alertFilter(tenantId, f, scope), status: 'RESOLVED', resolvedAt: { gte: range.from, lt: range.to } },
          select: { createdAt: true, resolvedAt: true },
          take: 10_000,
        });
        if (!rows.length) return null;
        return rows.reduce((s, r) => s + (r.resolvedAt!.getTime() - r.createdAt.getTime()), 0) / rows.length / 3_600_000;
      }
      case 'EXPIRED_DOCUMENTS': {
        // Los documentos guardan solo su vencimiento vigente: sin historial para períodos pasados.
        if (period.to < today) return null;
        const todayDate = new Date(`${today}T00:00:00Z`);
        const docs = await this.prisma.vehicleDocument.count({
          where: { tenantId, expiresAt: { lt: todayDate }, vehicle: this.vehicleWhere(tenantId, scope), ...(f.documentTypes ? { type: { in: f.documentTypes } } : {}) },
        });
        if (!f.includeLicenses) return docs;
        const drivers = await this.driverIds(tenantId, scope, range);
        const licenses = await this.prisma.user.count({ where: { tenantId, id: { in: drivers }, isActive: true, driverLicenseExpiresAt: { lt: todayDate } } });
        return docs + licenses;
      }
      case 'FINES_COUNT':
      case 'FINES_AMOUNT': {
        const where: Prisma.TrafficFineWhereInput = {
          tenantId,
          vehicleId,
          status: { not: 'ANNULLED' },
          occurredAt: { gte: range.from, lt: range.to },
          ...(f.fineSeverities ? { severity: { in: f.fineSeverities } } : {}),
        };
        if (metric === 'FINES_COUNT') return this.prisma.trafficFine.count({ where });
        const agg = await this.prisma.trafficFine.aggregate({ where: { ...where, currency: ctx.currency }, _sum: { amount: true } });
        return Number(agg._sum.amount ?? 0);
      }
      case 'DRIVING_EVENTS':
        return this.prisma.drivingEvent.count({
          where: { tenantId, vehicleId, dismissedAt: null, startedAt: { gte: range.from, lt: range.to }, ...(f.drivingEventTypes ? { type: { in: f.drivingEventTypes } } : {}) },
        });
    }
  }

  private alertFilter(tenantId: string, f: KpiFilters, scope: KpiScope): Prisma.MaintenanceAlertWhereInput {
    return {
      tenantId,
      vehicleId: this.vehicleIn(scope),
      ...(f.alertSeverities ? { severity: { in: f.alertSeverities } } : {}),
      ...(f.alertSources ? { source: { in: f.alertSources } } : {}),
    };
  }

  /**
   * % de días-vehículo con checklist pre-operacional: cada día laboral del período (hasta hoy),
   * cada vehículo del alcance que tenía conductor asignado ese día debía tener su checklist.
   */
  private async checklistCompliance(tenantId: string, ctx: TenantCtx, f: KpiFilters, scope: KpiScope, period: KpiPeriodRange, range: { from: Date; to: Date }, today: string): Promise<number | null> {
    const workDays = new Set(f.workDays ?? DEFAULT_WORK_DAYS);
    const vehicleId = this.vehicleIn(scope);
    const [assignments, submissions] = await Promise.all([
      this.prisma.vehicleAssignment.findMany({
        where: { tenantId, vehicleId, vehicle: { archivedAt: null }, assignedAt: { lt: range.to }, OR: [{ unassignedAt: null }, { unassignedAt: { gt: range.from } }] },
        select: { vehicleId: true, assignedAt: true, unassignedAt: true },
      }),
      this.prisma.checklistSubmission.findMany({
        where: { tenantId, vehicleId, kind: 'PRE_TRIP', startedAt: { gte: range.from, lt: range.to } },
        select: { vehicleId: true, startedAt: true },
      }),
    ]);
    const done = new Set(submissions.map((s) => `${s.vehicleId}|${localDateKey(s.startedAt, ctx.timeZone)}`));
    const last = period.to < today ? period.to : today;
    let expected = 0;
    let met = 0;
    for (let day = period.from; day <= last; day = addDays(day, 1)) {
      if (!workDays.has(isoWeekday(day))) continue;
      const start = startOfLocalDay(new Date(`${day}T12:00:00Z`), ctx.timeZone);
      const end = startOfLocalDay(new Date(`${addDays(day, 1)}T12:00:00Z`), ctx.timeZone);
      const vehicles = new Set(assignments.filter((a) => a.assignedAt < end && (!a.unassignedAt || a.unassignedAt > start)).map((a) => a.vehicleId));
      for (const v of vehicles) {
        expected += 1;
        if (done.has(`${v}|${day}`)) met += 1;
      }
    }
    return expected === 0 ? null : (met / expected) * 100;
  }

  // --- Reparto (gráficos de torta / dona) ----------------------------------------------------

  /** Alcance para un reparto: supervisor = el suyo; admin = toda la empresa o la zona del supervisor elegido. */
  async scopeForPrincipal(p: Pick<TenantPrincipal, 'tenantId' | 'userId' | 'role'>, supervisorId?: string): Promise<KpiScope> {
    const whole: KpiScope = { supervisorId: p.userId, vehicleIds: null, groupIds: null, driverIds: null, groupId: null };
    const target = p.role === 'SUBADMIN' ? p.userId : supervisorId;
    if (!target) return whole;
    if (p.role !== 'SUBADMIN') await this.assertSupervisor(p.tenantId, target);
    const own = (await this.scopes(p.tenantId, [target])).get(target);
    return own ? { supervisorId: target, ...own, groupId: null } : { ...whole, supervisorId: target, vehicleIds: [] };
  }

  async breakdown(p: TenantPrincipal, opts: { dimension: BreakdownDimension; period: KpiPeriod; date?: string; supervisorId?: string }) {
    const ctx = await this.tenantCtx(p.tenantId);
    const today = localDateKey(new Date(), ctx.timeZone);
    const period = periodContaining(opts.period, opts.date ?? today);
    const scope = await this.scopeForPrincipal(p, opts.supervisorId);
    return this.breakdownFor(p.tenantId, ctx, opts.dimension, scope, period, today);
  }

  /** Reparto ya calculado para un alcance y período (lo usa también el resumen por correo). */
  async breakdownFor(tenantId: string, ctx: TenantCtx, dimension: BreakdownDimension, scope: KpiScope, period: KpiPeriodRange, today: string) {
    const info = BREAKDOWN_INFO[dimension];
    const range = this.instantRange(period, ctx.timeZone);
    const all = period.from > today && !info.snapshot ? [] : await this.rawSlices(tenantId, ctx, dimension, scope, period, range);
    const total = Math.round(all.reduce((n, s) => n + Math.max(0, s.value), 0) * 100) / 100;
    return {
      dimension,
      unit: info.unit,
      currency: ctx.currency,
      snapshot: info.snapshot,
      period: { ...period, current: period.from <= today && today <= period.to },
      total,
      slices: topSlices(all),
    };
  }

  /** Cifras sueltas para el resumen por correo: rutas, km, alertas críticas abiertas y documentos por vencer. */
  async summaryNumbers(tenantId: string, ctx: TenantCtx, scope: KpiScope, period: KpiPeriodRange, today: string) {
    const range = this.instantRange(period, ctx.timeZone);
    const vehicleId = this.vehicleIn(scope);
    const horizon = new Date(`${addDays(today, 30)}T00:00:00Z`);
    const [tripsCompleted, kmDriven, criticalAlertsOpen, expiringDocuments] = await Promise.all([
      this.prisma.trip.count({ where: { tenantId, vehicleId, status: 'COMPLETED', endedAt: { gte: range.from, lt: range.to } } }),
      this.kmDriven(tenantId, scope, range),
      this.prisma.maintenanceAlert.count({ where: { tenantId, vehicleId, status: { notIn: [...CLOSED_ALERTS] }, OR: [{ severity: 'CRITICAL' }, { blocksVehicle: true }] } }),
      this.prisma.vehicleDocument.count({ where: { tenantId, expiresAt: { lte: horizon }, vehicle: this.vehicleWhere(tenantId, scope) } }),
    ]);
    return { tripsCompleted, kmDriven, criticalAlertsOpen, expiringDocuments };
  }

  private async rawSlices(tenantId: string, ctx: TenantCtx, dimension: BreakdownDimension, scope: KpiScope, period: KpiPeriodRange, range: { from: Date; to: Date }): Promise<BreakdownSlice[]> {
    const vehicleId = this.vehicleIn(scope);
    const slice = (key: string | null, value: number, label: string | null = null): BreakdownSlice => ({ key: key ?? 'NONE', label, value: Math.round(value * 100) / 100 });
    const sumBy = <K extends string>(rows: { key: K | null; documentType: string; total: Prisma.Decimal | null }[]) => {
      const map = new Map<string, number>();
      for (const r of rows) map.set(r.key ?? 'NONE', (map.get(r.key ?? 'NONE') ?? 0) + (r.documentType === 'NOTA_CREDITO' ? -1 : 1) * Number(r.total ?? 0));
      return map;
    };
    const expenseWhere: Prisma.ExpenseInvoiceWhereInput = {
      tenantId,
      reviewStatus: 'CONFIRMED',
      currency: ctx.currency,
      issueDate: { gte: new Date(`${period.from}T00:00:00Z`), lte: new Date(`${period.to}T00:00:00Z`) },
      ...this.expenseScope(scope),
    };
    switch (dimension) {
      case 'EXPENSE_BY_CATEGORY': {
        const rows = await this.prisma.expenseInvoice.groupBy({ by: ['category', 'documentType'], where: expenseWhere, _sum: { totalAmount: true } });
        return [...sumBy(rows.map((r) => ({ key: r.category, documentType: r.documentType, total: r._sum.totalAmount })))].map(([k, v]) => slice(k, v));
      }
      case 'EXPENSE_BY_GROUP': {
        const rows = await this.prisma.expenseInvoice.groupBy({ by: ['groupId', 'documentType'], where: expenseWhere, _sum: { totalAmount: true } });
        const map = sumBy(rows.map((r) => ({ key: r.groupId, documentType: r.documentType, total: r._sum.totalAmount })));
        const names = new Map((await this.prisma.vehicleGroup.findMany({ where: { tenantId, id: { in: [...map.keys()].filter((k) => k !== 'NONE') } }, select: { id: true, name: true } })).map((g) => [g.id, g.name]));
        return [...map].map(([k, v]) => slice(k, v, names.get(k) ?? null));
      }
      case 'EXPENSE_BY_VEHICLE': {
        const rows = await this.prisma.expenseInvoice.groupBy({ by: ['vehicleId', 'documentType'], where: expenseWhere, _sum: { totalAmount: true } });
        const map = sumBy(rows.map((r) => ({ key: r.vehicleId, documentType: r.documentType, total: r._sum.totalAmount })));
        const names = new Map((await this.prisma.vehicle.findMany({ where: { tenantId, id: { in: [...map.keys()].filter((k) => k !== 'NONE') } }, select: { id: true, identifier: true, unitLabel: true } })).map((v) => [v.id, v.unitLabel ? `${v.unitLabel} · ${v.identifier}` : v.identifier]));
        return [...map].map(([k, v]) => slice(k, v, names.get(k) ?? null));
      }
      case 'ALERTS_BY_SEVERITY':
      case 'ALERTS_BY_SOURCE': {
        const by = dimension === 'ALERTS_BY_SEVERITY' ? 'severity' : 'source';
        const rows = await this.prisma.maintenanceAlert.groupBy({ by: [by], where: { tenantId, vehicleId, createdAt: { gte: range.from, lt: range.to } }, _count: { _all: true } });
        return rows.map((r) => slice(String((r as Record<string, unknown>)[by]), r._count._all));
      }
      case 'CHECKLISTS_BY_RESULT': {
        const rows = await this.prisma.checklistSubmission.groupBy({ by: ['status'], where: { tenantId, vehicleId, completedAt: { gte: range.from, lt: range.to } }, _count: { _all: true } });
        return rows.map((r) => slice(r.status, r._count._all));
      }
      case 'VEHICLES_BY_STATUS': {
        const rows = await this.prisma.vehicle.groupBy({ by: ['status'], where: this.vehicleWhere(tenantId, scope), _count: { _all: true } });
        return rows.map((r) => slice(r.status, r._count._all));
      }
      case 'FINES_BY_SEVERITY': {
        const rows = await this.prisma.trafficFine.groupBy({ by: ['severity'], where: { tenantId, vehicleId, status: { not: 'ANNULLED' }, occurredAt: { gte: range.from, lt: range.to } }, _count: { _all: true } });
        return rows.map((r) => slice(r.severity, r._count._all));
      }
      case 'DRIVING_EVENTS_BY_TYPE': {
        const rows = await this.prisma.drivingEvent.groupBy({ by: ['type'], where: { tenantId, vehicleId, dismissedAt: null, startedAt: { gte: range.from, lt: range.to } }, _count: { _all: true } });
        return rows.map((r) => slice(r.type, r._count._all));
      }
    }
  }

  // --- Dashboard configurable --------------------------------------------------------------

  private dashboardRow(tenantId: string, ownerId: string) {
    return this.prisma.kpiDashboard.findUnique({ where: { ownerId_tenantId: { ownerId, tenantId } } });
  }

  private validateWidgets(widgets: KpiWidget[], forSupervisor: boolean) {
    const ids = new Set<string>();
    for (const w of widgets) {
      if (ids.has(w.id)) throw unprocessable('duplicate_widget_id');
      ids.add(w.id);
      if ((w.type === 'BAR' || w.type === 'TREND') && w.definitionIds.length === 0) throw unprocessable('widget_needs_kpi', { widgetId: w.id });
      if (w.type === 'BREAKDOWN' && !w.dimension) throw unprocessable('widget_needs_dimension', { widgetId: w.id });
      // El dashboard de un supervisor muestra solo sus KPI: la tabla de supervisores no aplica.
      if (forSupervisor && w.type === 'SUPERVISOR_TABLE') throw unprocessable('widget_not_for_supervisor', { widgetId: w.id });
    }
    return (forSupervisor ? widgets.map((w) => ({ ...w, supervisorIds: [] })) : widgets) as unknown as Prisma.InputJsonArray;
  }

  private layoutOf(row: Awaited<ReturnType<KpisService['dashboardRow']>>, role: 'ADMIN' | 'SUBADMIN') {
    return {
      widgets: (row?.widgets as unknown as KpiWidget[] | null) ?? defaultKpiDashboard(role),
      /** false = dashboard inicial (nadie lo armó todavía). */
      custom: !!row?.widgets,
      updatedAt: row?.updatedAt.toISOString() ?? null,
      /** Solo supervisores: el gerente le permite armar su propio sub-dashboard. */
      allowCustom: role === 'SUBADMIN' && !!row?.allowCustom,
      customWidgets: role === 'SUBADMIN' && row?.allowCustom ? ((row.customWidgets as unknown as KpiWidget[] | null) ?? defaultKpiDashboard('SUBADMIN')) : null,
    };
  }

  /**
   * Gerente: su dashboard. Supervisor: el dashboard que le armó el gerente y, si se lo
   * habilitó, su propio sub-dashboard.
   */
  async dashboard(p: TenantPrincipal) {
    return this.layoutOf(await this.dashboardRow(p.tenantId, p.userId), p.role === 'ADMIN' ? 'ADMIN' : 'SUBADMIN');
  }

  /** Gerente: guarda su dashboard. Supervisor: guarda su sub-dashboard, solo si el gerente lo habilitó. */
  async saveDashboard(p: TenantPrincipal, widgets: KpiWidget[]) {
    if (p.role === 'SUBADMIN') {
      const row = await this.dashboardRow(p.tenantId, p.userId);
      if (!row?.allowCustom) throw forbidden('custom_dashboard_not_allowed');
      await this.prisma.kpiDashboard.update({ where: { id: row.id }, data: { customWidgets: this.validateWidgets(widgets, true) } });
      return this.dashboard(p);
    }
    const json = this.validateWidgets(widgets, false);
    await this.prisma.kpiDashboard.upsert({
      where: { ownerId_tenantId: { ownerId: p.userId, tenantId: p.tenantId } },
      create: { tenantId: p.tenantId, ownerId: p.userId, widgets: json },
      update: { widgets: json },
    });
    return this.dashboard(p);
  }

  /** Vuelve al dashboard inicial (el supervisor, solo su sub-dashboard). */
  async resetDashboard(p: TenantPrincipal) {
    if (p.role === 'SUBADMIN') {
      await this.prisma.kpiDashboard.updateMany({ where: { ownerId: p.userId, tenantId: p.tenantId }, data: { customWidgets: Prisma.DbNull } });
    } else {
      await this.prisma.kpiDashboard.deleteMany({ where: { ownerId: p.userId, tenantId: p.tenantId } });
    }
    return this.dashboard(p);
  }

  // --- Dashboards que el gerente entrega a cada supervisor --------------------------------

  private async assertSupervisor(tenantId: string, supervisorId: string) {
    const sup = await this.prisma.user.findFirst({ where: { id: supervisorId, tenantId, role: 'SUBADMIN', isActive: true }, select: { id: true } });
    if (!sup) throw notFound('supervisor_not_found');
  }

  async supervisorDashboard(p: TenantPrincipal, supervisorId: string) {
    await this.assertSupervisor(p.tenantId, supervisorId);
    return { supervisorId, ...this.layoutOf(await this.dashboardRow(p.tenantId, supervisorId), 'SUBADMIN') };
  }

  /** El gerente arma el dashboard del supervisor y decide si él puede armar el suyo propio. */
  async saveSupervisorDashboard(p: TenantPrincipal, supervisorId: string, input: { widgets?: KpiWidget[] | null; allowCustom?: boolean }) {
    await this.assertSupervisor(p.tenantId, supervisorId);
    const widgets = input.widgets === undefined ? undefined : input.widgets === null ? Prisma.DbNull : this.validateWidgets(input.widgets, true);
    await this.prisma.$transaction(async (tx) => {
      await tx.kpiDashboard.upsert({
        where: { ownerId_tenantId: { ownerId: supervisorId, tenantId: p.tenantId } },
        create: { tenantId: p.tenantId, ownerId: supervisorId, widgets: widgets ?? Prisma.DbNull, allowCustom: input.allowCustom ?? false },
        update: { ...(widgets !== undefined ? { widgets } : {}), ...(input.allowCustom !== undefined ? { allowCustom: input.allowCustom } : {}) },
      });
      await this.audit.log(
        { tenantId: p.tenantId, actorId: p.userId, action: 'kpi.dashboard_delivered', entityType: 'user', entityId: supervisorId, data: { widgets: input.widgets === undefined ? undefined : (input.widgets?.length ?? 0), allowCustom: input.allowCustom } },
        tx,
      );
    });
    return this.supervisorDashboard(p, supervisorId);
  }
}
