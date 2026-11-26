import { Body, Controller, Get, Injectable, Module, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { conflict, notFound, unprocessable } from '../common/api-error';
import { Roles, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { dateOnly, optionalText, parse } from '../common/zod';
import { PrismaService } from '../prisma/prisma.service';
import { substitutionStatus, todayIn } from './effective-scope';

const createSchema = z
  .object({
    absentId: z.string().uuid(),
    substituteId: z.string().uuid(),
    startsOn: dateOnly,
    endsOn: dateOnly,
    reason: optionalText(200),
  })
  .strict();

const asDate = (d: string) => new Date(`${d}T00:00:00Z`);
const day = (d: Date) => d.toISOString().slice(0, 10);
const MAX_DAYS = 366;

const include = {
  absent: { select: { firstName: true, lastName: true } },
  substitute: { select: { firstName: true, lastName: true } },
  createdBy: { select: { firstName: true, lastName: true } },
  cancelledBy: { select: { firstName: true, lastName: true } },
} as const;
const name = (u: { firstName: string; lastName: string } | null) => (u ? `${u.firstName} ${u.lastName}` : null);

/**
 * Modo vacaciones: el Admin designa a un supervisor que reemplaza temporalmente a otro.
 * Durante el periodo el reemplazante hereda el alcance y los permisos del titular
 * (ver ScopeService); al terminar vuelve solo a lo suyo. Todo queda en audit_logs.
 */
@Injectable()
export class SubstitutionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async today(tenantId: string) {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } });
    return todayIn(t.timezone);
  }

  private serialize(s: Awaited<ReturnType<typeof this.find>>, today: Date) {
    return {
      id: s.id,
      absentId: s.absentId,
      absentName: name(s.absent)!,
      substituteId: s.substituteId,
      substituteName: name(s.substitute)!,
      startsOn: day(s.startsOn),
      endsOn: day(s.endsOn),
      reason: s.reason,
      status: substitutionStatus(s, today),
      createdByName: name(s.createdBy),
      createdAt: s.createdAt.toISOString(),
      cancelledAt: s.cancelledAt?.toISOString() ?? null,
      cancelledByName: name(s.cancelledBy),
    };
  }

  private find(tenantId: string, id: string) {
    return this.prisma.supervisorSubstitution.findFirstOrThrow({ where: { id, tenantId }, include });
  }

  async list(tenantId: string) {
    const [today, rows] = await Promise.all([
      this.today(tenantId),
      this.prisma.supervisorSubstitution.findMany({ where: { tenantId }, include, orderBy: [{ startsOn: 'desc' }, { createdAt: 'desc' }], take: 200 }),
    ]);
    return rows.map((r) => this.serialize(r, today));
  }

  async create(actor: TenantPrincipal, input: z.infer<typeof createSchema>) {
    if (input.absentId === input.substituteId) throw unprocessable('substitute_same_as_absent');
    const startsOn = asDate(input.startsOn);
    const endsOn = asDate(input.endsOn);
    if (endsOn < startsOn) throw unprocessable('substitution_invalid_dates');
    if ((endsOn.getTime() - startsOn.getTime()) / 86_400_000 > MAX_DAYS) throw unprocessable('substitution_too_long');
    const today = await this.today(actor.tenantId);
    if (endsOn < today) throw unprocessable('substitution_in_past');

    const created = await this.prisma.$transaction(async (tx) => {
      // Bloquea a ambos supervisores: dos altas simultáneas no pueden solaparse.
      const locked = await tx.$queryRaw<{ id: string; role: string; is_active: boolean }[]>`
        SELECT id, role::text AS role, is_active FROM users
        WHERE tenant_id = ${actor.tenantId}::uuid AND id IN (${input.absentId}::uuid, ${input.substituteId}::uuid)
        ORDER BY id FOR UPDATE`;
      if (locked.length !== 2) throw notFound();
      if (locked.some((u) => u.role !== 'SUBADMIN' || !u.is_active)) throw unprocessable('substitution_requires_supervisors');

      const overlapping = { cancelledAt: null, startsOn: { lte: endsOn }, endsOn: { gte: startsOn } };
      // El titular ya tiene a alguien cubriéndolo esos días.
      if (await tx.supervisorSubstitution.count({ where: { tenantId: actor.tenantId, absentId: input.absentId, ...overlapping } })) {
        throw conflict('substitution_overlap');
      }
      // El reemplazante está de vacaciones en ese periodo.
      if (await tx.supervisorSubstitution.count({ where: { tenantId: actor.tenantId, absentId: input.substituteId, ...overlapping } })) {
        throw conflict('substitute_on_vacation');
      }
      const s = await tx.supervisorSubstitution.create({
        data: { tenantId: actor.tenantId, absentId: input.absentId, substituteId: input.substituteId, startsOn, endsOn, reason: input.reason, createdById: actor.userId },
        include,
      });
      await this.audit.log(
        {
          tenantId: actor.tenantId,
          actorId: actor.userId,
          action: 'substitution.created',
          entityType: 'substitution',
          entityId: s.id,
          data: { absentId: s.absentId, absentName: name(s.absent), substituteId: s.substituteId, substituteName: name(s.substitute), startsOn: input.startsOn, endsOn: input.endsOn, reason: input.reason },
        },
        tx,
      );
      return s;
    });
    return this.serialize(created, today);
  }

  /** Cancela un reemplazo programado o lo termina antes si está en curso (efecto inmediato). */
  async cancel(actor: TenantPrincipal, id: string) {
    const today = await this.today(actor.tenantId);
    const existing = await this.prisma.supervisorSubstitution.findFirst({ where: { id, tenantId: actor.tenantId } });
    if (!existing) throw notFound();
    const status = substitutionStatus(existing, today);
    if (status === 'CANCELLED' || status === 'FINISHED') throw conflict('substitution_closed');
    const updated = await this.prisma.$transaction(async (tx) => {
      const s = await tx.supervisorSubstitution.update({ where: { id }, data: { cancelledAt: new Date(), cancelledById: actor.userId }, include });
      await this.audit.log(
        {
          tenantId: actor.tenantId,
          actorId: actor.userId,
          action: status === 'ACTIVE' ? 'substitution.ended_early' : 'substitution.cancelled',
          entityType: 'substitution',
          entityId: id,
          data: { absentName: name(s.absent), substituteName: name(s.substitute), startsOn: day(s.startsOn), endsOn: day(s.endsOn) },
        },
        tx,
      );
      return s;
    });
    return this.serialize(updated, today);
  }
}

@Roles('ADMIN')
@Controller('substitutions')
export class SubstitutionsController {
  constructor(private readonly substitutions: SubstitutionsService) {}

  @Get()
  list(@TenantUser() user: TenantPrincipal) {
    return this.substitutions.list(user.tenantId);
  }

  @Post()
  create(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    return this.substitutions.create(user, parse(createSchema, body));
  }

  @Post(':id/cancel')
  cancel(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.substitutions.cancel(user, id);
  }
}

@Module({ controllers: [SubstitutionsController], providers: [SubstitutionsService] })
export class SubstitutionsModule {}
