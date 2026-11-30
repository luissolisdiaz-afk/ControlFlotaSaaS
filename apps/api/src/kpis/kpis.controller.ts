import { Body, Controller, Delete, Get, HttpCode, Module, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Roles, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { dateOnly, optionalText, parse, uuid } from '../common/zod';
import {
  BREAKDOWN_DIMENSIONS,
  KPI_ALERT_SEVERITIES,
  KPI_ALERT_SOURCES,
  KPI_CATALOG,
  KPI_CHART_KINDS,
  KPI_DASHBOARD_LIMITS as DL,
  KPI_DIRECTIONS,
  KPI_DOCUMENT_TYPES,
  KPI_DRIVING_EVENT_TYPES,
  KPI_EXPENSE_CATEGORIES,
  KPI_FINE_SEVERITIES,
  KPI_METRICS,
  KPI_NORMALIZERS,
  KPI_PERIODS,
  KPI_PRESETS,
  KPI_WIDGET_TYPES,
  KPI_WIDGET_WIDTHS,
} from './kpi-rules';
import { KpisService } from './kpis.service';

const list = <T extends readonly [string, ...string[]]>(values: T) => z.array(z.enum(values)).min(1).max(values.length).transform((v) => [...new Set(v)]);

const filtersSchema = z
  .object({
    expenseCategories: list(KPI_EXPENSE_CATEGORIES).optional(),
    alertSeverities: list(KPI_ALERT_SEVERITIES).optional(),
    alertSources: list(KPI_ALERT_SOURCES).optional(),
    documentTypes: list(KPI_DOCUMENT_TYPES).optional(),
    includeLicenses: z.boolean().optional(),
    fineSeverities: list(KPI_FINE_SEVERITIES).optional(),
    drivingEventTypes: list(KPI_DRIVING_EVENT_TYPES).optional(),
    workDays: z.array(z.number().int().min(1).max(7)).min(1).max(7).transform((v) => [...new Set(v)].sort()).optional(),
    criticalOnly: z.boolean().optional(),
  })
  .strict();

const amount = z.number().min(0).max(999_999_999_999);

const definitionFields = {
  name: z.string().trim().min(2).max(80),
  description: optionalText(500),
  metric: z.enum(KPI_METRICS),
  filters: filtersSchema.default({}),
  normalizer: z.enum(KPI_NORMALIZERS).default('NONE'),
  direction: z.enum(KPI_DIRECTIONS).optional(),
  period: z.enum(KPI_PERIODS).default('MONTHLY'),
  tolerancePct: z.number().int().min(0).max(100).default(10),
  defaultTarget: amount.nullish().transform((v) => v ?? null),
};

const createSchema = z
  .object(definitionFields)
  .strict()
  // Si no se elige, la dirección es la natural de la métrica (gasto: menos es mejor).
  .transform((v) => ({ ...v, direction: v.direction ?? KPI_CATALOG[v.metric].defaultDirection }));

const updateSchema = z
  .object({
    name: definitionFields.name,
    description: definitionFields.description,
    metric: definitionFields.metric,
    filters: filtersSchema,
    normalizer: z.enum(KPI_NORMALIZERS),
    direction: z.enum(KPI_DIRECTIONS),
    period: z.enum(KPI_PERIODS),
    tolerancePct: z.number().int().min(0).max(100),
    defaultTarget: amount.nullable(),
  })
  .partial()
  .strict();

const assignSchema = z
  .object({ supervisorId: uuid, groupId: uuid.nullish().transform((v) => v ?? null), target: amount })
  .strict();

const assignmentPatchSchema = z
  .object({ target: amount.optional(), groupId: uuid.nullable().optional() })
  .strict()
  .refine((v) => v.target !== undefined || v.groupId !== undefined, 'Nada que cambiar');

const resultsSchema = z.object({ date: dateOnly.optional(), supervisorId: uuid.optional() });
const historySchema = z.object({ periods: z.coerce.number().int().min(DL.periods.min).max(DL.periods.max).default(6), date: dateOnly.optional() });

const widgetSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/),
    type: z.enum(KPI_WIDGET_TYPES),
    title: optionalText(80),
    width: z.enum(KPI_WIDGET_WIDTHS).default('FULL'),
    definitionIds: z.array(uuid).max(DL.ids).default([]),
    supervisorIds: z.array(uuid).max(DL.ids).default([]),
    periods: z.number().int().min(DL.periods.min).max(DL.periods.max).default(6),
    chart: z.enum(KPI_CHART_KINDS).default('DONUT'),
    dimension: z.enum(BREAKDOWN_DIMENSIONS).nullish().transform((v) => v ?? null),
    period: z.enum(KPI_PERIODS).default('MONTHLY'),
  })
  .strict();
const breakdownSchema = z.object({ dimension: z.enum(BREAKDOWN_DIMENSIONS), period: z.enum(KPI_PERIODS).default('MONTHLY'), date: dateOnly.optional(), supervisorId: uuid.optional() });
const dashboardSchema = z.object({ widgets: z.array(widgetSchema).max(DL.widgets) }).strict();
const supervisorDashboardSchema = z
  .object({ widgets: z.array(widgetSchema).max(DL.widgets).nullable().optional(), allowCustom: z.boolean().optional() })
  .strict()
  .refine((v) => v.widgets !== undefined || v.allowCustom !== undefined, 'Nada que cambiar');

/**
 * KPI de supervisores. El Admin (gerente de flota) crea los KPI, los asigna con su meta y ve
 * el dashboard general; cada supervisor ve solo sus KPI. Cada uno arma su propio dashboard.
 */
@Controller('kpis')
@Roles('ADMIN', 'SUBADMIN')
export class KpisController {
  constructor(private readonly kpis: KpisService) {}

  /** Qué se puede medir: métricas, filtros, divisores y ejemplos para el constructor. */
  @Get('catalog')
  catalog() {
    return { metrics: KPI_METRICS.map((metric) => ({ metric, ...KPI_CATALOG[metric] })), presets: KPI_PRESETS };
  }

  @Get('definitions')
  definitions(@TenantUser() user: TenantPrincipal) {
    return this.kpis.listDefinitions(user);
  }

  @Roles('ADMIN')
  @Post('definitions')
  create(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.kpis.createDefinition(user, parse(createSchema, body));
  }

  @Roles('ADMIN')
  @Patch('definitions/:id')
  update(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.kpis.updateDefinition(user, id, parse(updateSchema, body));
  }

  @Roles('ADMIN')
  @Delete('definitions/:id')
  @HttpCode(204)
  async archive(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    await this.kpis.archiveDefinition(user, id);
  }

  /** Asigna el KPI a un supervisor con su meta (opcionalmente solo para uno de sus grupos). */
  @Roles('ADMIN')
  @Post('definitions/:id/assignments')
  assign(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.kpis.assign(user, id, parse(assignSchema, body));
  }

  @Roles('ADMIN')
  @Patch('assignments/:id')
  updateAssignment(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.kpis.updateAssignment(user, id, parse(assignmentPatchSchema, body));
  }

  @Roles('ADMIN')
  @Delete('assignments/:id')
  @HttpCode(204)
  async unassign(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    await this.kpis.unassign(user, id);
  }

  /** Cumplimiento del período que contiene `date` (hoy por defecto). */
  @Get('results')
  results(@TenantUser() user: TenantPrincipal, @Query() q: unknown) {
    return this.kpis.results(user, parse(resultsSchema, q));
  }

  /**
   * Reparto de un dato de la flota para los gráficos de torta / dona: gasto por categoría o
   * por cliente, alertas por gravedad, vehículos por estado… Admin: toda la empresa o la zona
   * de un supervisor; supervisor: solo su alcance.
   */
  @Get('breakdown')
  breakdown(@TenantUser() user: TenantPrincipal, @Query() q: unknown) {
    return this.kpis.breakdown(user, parse(breakdownSchema, q));
  }

  @Get('assignments/:id/history')
  history(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) {
    const { periods, date } = parse(historySchema, q);
    return this.kpis.history(user, id, periods, date);
  }

  @Get('dashboard')
  dashboard(@TenantUser() user: TenantPrincipal) {
    return this.kpis.dashboard(user);
  }

  @Put('dashboard')
  saveDashboard(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.kpis.saveDashboard(user, parse(dashboardSchema, body).widgets);
  }

  @Delete('dashboard')
  resetDashboard(@TenantUser() user: TenantPrincipal) {
    return this.kpis.resetDashboard(user);
  }

  /** Dashboard que el gerente le entrega a un supervisor (y si él puede armar el suyo). */
  @Roles('ADMIN')
  @Get('dashboards/:supervisorId')
  supervisorDashboard(@TenantUser() user: TenantPrincipal, @Param('supervisorId', ParseUUIDPipe) id: string) {
    return this.kpis.supervisorDashboard(user, id);
  }

  /** `{ widgets }` arma su dashboard (null = el inicial), `{ allowCustom }` le permite armar el suyo propio. */
  @Roles('ADMIN')
  @Put('dashboards/:supervisorId')
  saveSupervisorDashboard(@TenantUser() user: TenantPrincipal, @Param('supervisorId', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.kpis.saveSupervisorDashboard(user, id, parse(supervisorDashboardSchema, body));
  }
}

@Module({ controllers: [KpisController], providers: [KpisService], exports: [KpisService] })
export class KpisModule {}
