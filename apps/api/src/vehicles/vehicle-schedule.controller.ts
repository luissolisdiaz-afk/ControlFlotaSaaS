import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import type { OperatingDateSource, Prisma, VehicleScheduleMode } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { localDateIn } from '../checklists/daily-requirement';
import { addDays, MAX_CALENDAR_DATES, MAX_FUTURE_DAYS, MAX_IMPORT_ROWS, planImport, type ImportRowStatus } from '../checklists/operating-dates';
import { unprocessable, notFound } from '../common/api-error';
import { RequirePermission, Roles, TenantUser } from '../common/decorators';
import { canSeeVehicle, vehicleFilter, type TenantPrincipal } from '../common/principal';
import { parse } from '../common/zod';
import { PrismaService } from '../prisma/prisma.service';

const day = (d: string) => new Date(`${d}T00:00:00Z`);
const key = (d: Date) => d.toISOString().slice(0, 10);

const importSchema = z
  .object({
    rows: z
      .array(
        z.object({
          row: z.number().int().min(1).max(1_000_000),
          date: z.union([z.string().max(40), z.number()]).nullable(),
          plate: z.string().max(60).nullable(),
        }),
      )
      .min(1)
      .max(MAX_IMPORT_ROWS),
    /** true = solo valida y devuelve la vista previa, sin guardar. */
    dryRun: z.boolean().default(true),
    /**
     * true (por defecto): para cada móvil de la planilla, sus fechas de planilla dentro del rango
     * de la planilla se reemplazan por las nuevas (volver a subir la semana corregida la corrige).
     * false: solo se agregan.
     */
    replace: z.boolean().default(true),
    /** Libro de Excel con fechas del sistema 1904 (Mac antiguo). */
    date1904: z.boolean().default(false),
  })
  .strict();

/** Fecha válida para el calendario: hoy o después y dentro del horizonte. */
export async function tenantToday(prisma: PrismaService, tenantId: string): Promise<string> {
  const t = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } });
  return localDateIn(t.timezone);
}

/**
 * Reemplaza las fechas futuras del calendario personalizado de un vehículo (las pasadas se
 * conservan como historial). Lo usa el formulario del móvil al guardar.
 */
export async function replaceCalendarDates(tx: Prisma.TransactionClient, tenantId: string, vehicleId: string, dates: string[], today: string, actorId: string | null) {
  const limit = addDays(today, MAX_FUTURE_DAYS);
  const valid = [...new Set(dates)].filter((d) => d >= today && d <= limit).sort();
  if (valid.length > MAX_CALENDAR_DATES) throw unprocessable('too_many_dates', undefined, `Máximo ${MAX_CALENDAR_DATES} fechas`);
  await tx.vehicleOperatingDate.deleteMany({ where: { tenantId, vehicleId, source: 'CALENDAR', date: { gte: day(today) } } });
  if (valid.length) {
    await tx.vehicleOperatingDate.createMany({ data: valid.map((d) => ({ tenantId, vehicleId, source: 'CALENDAR' as const, date: day(d), createdById: actorId })), skipDuplicates: true });
  }
}

@Injectable()
export class VehicleScheduleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Fechas del calendario y de la planilla de un vehículo (desde hace 2 meses en adelante). */
  async dates(p: TenantPrincipal, vehicleId: string) {
    if (!canSeeVehicle(p, vehicleId)) throw notFound();
    const v = await this.prisma.vehicle.findFirst({ where: { id: vehicleId, tenantId: p.tenantId }, select: { id: true, scheduleMode: true } });
    if (!v) throw notFound();
    const today = await tenantToday(this.prisma, p.tenantId);
    const rows = await this.prisma.vehicleOperatingDate.findMany({
      where: { tenantId: p.tenantId, vehicleId, date: { gte: day(addDays(today, -62)) } },
      select: { source: true, date: true },
      orderBy: { date: 'asc' },
    });
    const of = (s: OperatingDateSource) => rows.filter((r) => r.source === s).map((r) => key(r.date));
    return { vehicleId, scheduleMode: v.scheduleMode, today, calendar: of('CALENDAR'), import: of('IMPORT') };
  }

  /** Planilla de fechas + patentes: valida, muestra la vista previa y (sin dryRun) guarda. */
  async import(p: TenantPrincipal, body: z.infer<typeof importSchema>) {
    const today = await tenantToday(this.prisma, p.tenantId);
    const vehicles = await this.prisma.vehicle.findMany({
      where: { tenantId: p.tenantId, archivedAt: null, id: vehicleFilter(p) },
      select: { id: true, identifier: true, scheduleMode: true },
    });
    const plan = planImport(body.rows, vehicles, today, { date1904: body.date1904 });
    const counts = Object.fromEntries(['OK', 'DUPLICATE', 'INVALID_DATE', 'MISSING_PLATE', 'UNKNOWN_PLATE', 'PAST_DATE', 'TOO_FAR'].map((s) => [s, 0])) as Record<ImportRowStatus, number>;
    for (const r of plan.rows) counts[r.status]++;
    const modeOf = new Map(vehicles.map((v) => [v.id, v.scheduleMode]));
    const summary = [...plan.byVehicle.entries()]
      .map(([vehicleId, dates]) => {
        const v = vehicles.find((x) => x.id === vehicleId)!;
        return { vehicleId, identifier: v.identifier, dates: [...dates].sort(), previousMode: modeOf.get(vehicleId) as VehicleScheduleMode };
      })
      .sort((a, b) => a.identifier.localeCompare(b.identifier));

    const result = {
      dryRun: body.dryRun,
      today,
      from: plan.from,
      to: plan.to,
      counts,
      vehicles: summary,
      /** Solo las filas con problema (las buenas ya están resumidas por móvil). */
      problems: plan.rows.filter((r) => r.status !== 'OK').slice(0, 1000),
    };
    if (body.dryRun || !summary.length) return { ...result, applied: false };

    await this.prisma.$transaction(
      async (tx) => {
        for (const v of summary) {
          if (body.replace) {
            await tx.vehicleOperatingDate.deleteMany({ where: { tenantId: p.tenantId, vehicleId: v.vehicleId, source: 'IMPORT', date: { gte: day(plan.from!), lte: day(plan.to!) } } });
          }
          await tx.vehicleOperatingDate.createMany({
            data: v.dates.map((d) => ({ tenantId: p.tenantId, vehicleId: v.vehicleId, source: 'IMPORT' as const, date: day(d), createdById: p.userId })),
            skipDuplicates: true,
          });
        }
        // Un modo por móvil: los que vienen en la planilla quedan en "por planilla".
        await tx.vehicle.updateMany({ where: { tenantId: p.tenantId, id: { in: summary.map((v) => v.vehicleId) } }, data: { scheduleMode: 'IMPORT' } });
        await this.audit.log(
          {
            tenantId: p.tenantId,
            actorId: p.userId,
            action: 'vehicle.operating_dates_imported',
            entityType: 'vehicle',
            entityId: summary.length === 1 ? summary[0]!.vehicleId : null,
            data: { vehicles: summary.length, dates: counts.OK, from: plan.from, to: plan.to, rejected: plan.rows.length - counts.OK - counts.DUPLICATE, replace: body.replace },
          },
          tx,
        );
      },
      { timeout: 30_000 },
    );
    return { ...result, applied: true };
  }
}

/**
 * Días de operación por fechas concretas: calendario personalizado (se guarda con el formulario
 * del móvil) y carga por planilla Excel/CSV con dos columnas, fecha y patente.
 */
@Roles('ADMIN', 'SUBADMIN')
@Controller('vehicles')
export class VehicleScheduleController {
  constructor(private readonly schedule: VehicleScheduleService) {}

  @Get(':id/operating-dates')
  dates(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.schedule.dates(user, id);
  }

  /** El supervisor con `vehicles.write` solo carga patentes de su alcance (las demás salen como desconocidas). */
  @RequirePermission('vehicles.write')
  @Post('operating-dates/import')
  @HttpCode(200)
  import(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.schedule.import(user, parse(importSchema, body));
  }
}
