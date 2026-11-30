import { Controller, Injectable, Logger, Module, OnApplicationShutdown, OnModuleInit, Post, Body } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { forbidden } from '../common/api-error';
import { localDateKey } from '../common/geo';
import { Roles, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { DEFAULT_NOTIFICATIONS } from '../common/serialize';
import { parse } from '../common/zod';
import { env } from '../config/env';
import { BREAKDOWN_DIMENSIONS, type BreakdownDimension } from '../kpis/kpi-rules';
import { KpisModule } from '../kpis/kpis.controller';
import { KpisService, type KpiScope, type TenantCtx } from '../kpis/kpis.service';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { dueSummary, localHour, previousPeriod, summaryPrefsOf, type SummaryPeriod } from './summary-rules';
import { renderSummaryText, type SummaryBreakdown, type SummaryData } from './summary-text';

const SWEEP_MS = 15 * 60_000;
const sha256 = (s: string) => createHash('sha256').update(s.trim().toLowerCase(), 'utf8').digest('hex');

interface Recipient {
  email: string;
  userId: string | null;
  role: 'ADMIN' | 'SUBADMIN';
  name: string | null;
}

/**
 * Resumen periódico por correo (diario, semanal o mensual, lo elige cada empresa). Los Admin
 * (y los destinatarios extra de Notificaciones) reciben el de toda la empresa; si la empresa lo
 * activa, cada supervisor recibe el de su propio alcance. Usa el SMTP del panel del dueño.
 */
@Injectable()
export class SummaryService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('Resumen');
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly kpis: KpisService,
    private readonly mail: MailService,
  ) {}

  onModuleInit(): void {
    if (env().DISABLE_JOBS) return;
    this.timer = setInterval(() => void this.sweep(), SWEEP_MS);
    this.timer.unref();
    // Primer barrido al minuto de arrancar (no compite con el arranque).
    setTimeout(() => void this.sweep(), 60_000).unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Revisa todas las empresas activas y envía los resúmenes que tocan. */
  async sweep(now = new Date()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let sent = 0;
    try {
      const tenants = await this.prisma.tenant.findMany({ where: { status: { in: ['TRIAL', 'ACTIVE'] } }, select: { id: true, settings: true, timezone: true } });
      for (const t of tenants) {
        const prefs = summaryPrefsOf(t.settings);
        const period = dueSummary(prefs, localDateKey(now, t.timezone), localHour(now, t.timezone));
        if (!period) continue;
        try {
          sent += await this.sendForTenant(t.id, period, prefs.toSupervisors);
        } catch (e) {
          this.logger.error(`Resumen de la empresa ${t.id}: ${(e as Error).message}`);
        }
      }
    } finally {
      this.running = false;
    }
    return sent;
  }

  private async recipients(tenantId: string, settings: unknown, toSupervisors: boolean): Promise<Recipient[]> {
    const prefs = { ...DEFAULT_NOTIFICATIONS, ...((settings as { notifications?: object } | null)?.notifications ?? {}) };
    const users = await this.prisma.user.findMany({
      where: { tenantId, isActive: true, role: { in: toSupervisors ? ['ADMIN', 'SUBADMIN'] : ['ADMIN'] } },
      select: { id: true, email: true, role: true, firstName: true, lastName: true },
    });
    const list: Recipient[] = users.map((u) => ({ email: u.email, userId: u.id, role: u.role as 'ADMIN' | 'SUBADMIN', name: `${u.firstName} ${u.lastName}`.trim() }));
    const known = new Set(list.map((r) => r.email.toLowerCase()));
    for (const email of prefs.recipients) if (!known.has(email.toLowerCase())) list.push({ email, userId: null, role: 'ADMIN', name: null });
    return list;
  }

  /** Envía el resumen del período a cada destinatario que aún no lo recibió. */
  async sendForTenant(tenantId: string, period: SummaryPeriod, toSupervisors: boolean): Promise<number> {
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true, settings: true } });
    const ctx = await this.kpis.tenantCtx(tenantId);
    let sent = 0;
    for (const r of await this.recipients(tenantId, tenant.settings, toSupervisors)) {
      // Se reserva el envío antes de mandarlo: si dos procesos coinciden, solo uno lo envía.
      const claimed = await this.prisma.summaryDelivery.createMany({ data: [{ tenantId, recipientHash: sha256(r.email), periodKey: period.deliveryKey }], skipDuplicates: true });
      if (!claimed.count) continue;
      try {
        const msg = await this.build(tenantId, tenant.name, ctx, period, r);
        await this.mail.send({ to: r.email, template: 'periodic_summary', subject: msg.subject, text: msg.text });
        sent += 1;
      } catch (e) {
        // Sin enviar: se libera para reintentar en el próximo barrido.
        await this.prisma.summaryDelivery.deleteMany({ where: { tenantId, recipientHash: sha256(r.email), periodKey: period.deliveryKey } });
        throw e;
      }
    }
    if (sent) this.logger.log(`Empresa ${tenantId}: ${sent} resumen(es) ${period.deliveryKey}`);
    return sent;
  }

  /** Arma el resumen para un destinatario (supervisor = solo su alcance). */
  async build(tenantId: string, companyName: string, ctx: TenantCtx, period: SummaryPeriod, r: Pick<Recipient, 'userId' | 'role' | 'name'>) {
    const today = localDateKey(new Date(), ctx.timeZone);
    const supervisor = r.role === 'SUBADMIN' && r.userId;
    const scope: KpiScope = supervisor
      ? await this.kpis.scopeForPrincipal({ tenantId, userId: r.userId!, role: 'SUBADMIN' })
      : { supervisorId: r.userId ?? '', vehicleIds: null, groupIds: null, driverIds: null, groupId: null };
    const dims = BREAKDOWN_DIMENSIONS.filter((d) => d !== 'EXPENSE_BY_VEHICLE' && d !== 'ALERTS_BY_SOURCE' && (!supervisor || d !== 'EXPENSE_BY_GROUP'));
    const breakdowns: Partial<Record<BreakdownDimension, SummaryBreakdown>> = {};
    for (const d of dims) breakdowns[d] = await this.kpis.breakdownFor(tenantId, ctx, d, scope, period, today);
    const numbers = await this.kpis.summaryNumbers(tenantId, ctx, scope, period, today);

    // KPI: los del supervisor o, para el gerente, los de todos (estado del período que cierra).
    const principal = { tenantId, userId: r.userId ?? '', role: supervisor ? 'SUBADMIN' : 'ADMIN' } as TenantPrincipal;
    const { results } = await this.kpis.results(principal, { date: period.to });
    const count = (s: string) => results.filter((x) => x.status === s).length;
    const data: SummaryData = {
      companyName,
      scopeName: supervisor ? r.name : null,
      period,
      currency: ctx.currency,
      breakdowns,
      ...numbers,
      kpis: {
        met: count('MET'),
        atRisk: count('AT_RISK'),
        missed: count('MISSED'),
        noData: count('NO_DATA'),
        missedNames: results.filter((x) => x.status === 'MISSED').map((x) => (supervisor ? x.definitionName : `${x.definitionName} — ${x.supervisorName}${x.groupName ? ` (${x.groupName})` : ''}`)),
      },
      appUrl: `${env().APP_PUBLIC_URL.replace(/\/+$/, '')}/company/kpis`,
    };
    return renderSummaryText(data);
  }
}

const testSchema = z.object({ frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']) }).strict();

/** El Admin se envía a sí mismo un resumen de prueba (no cuenta como enviado). */
@Controller('tenant/summary')
@Roles('ADMIN')
export class SummaryController {
  constructor(
    private readonly summaries: SummaryService,
    private readonly prisma: PrismaService,
    private readonly kpis: KpisService,
    private readonly mail: MailService,
  ) {}

  @Post('test')
  async test(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    const { frequency } = parse(testSchema, body);
    const me = await this.prisma.user.findFirst({ where: { id: user.userId, tenantId: user.tenantId }, select: { email: true, firstName: true, lastName: true, tenant: { select: { name: true } } } });
    if (!me?.tenant) throw forbidden();
    const ctx = await this.kpis.tenantCtx(user.tenantId);
    const period = previousPeriod(frequency, localDateKey(new Date(), ctx.timeZone));
    const msg = await this.summaries.build(user.tenantId, me.tenant.name, ctx, period, { userId: user.userId, role: 'ADMIN', name: null });
    await this.mail.send({ to: me.email, template: 'periodic_summary', subject: `[Prueba] ${msg.subject}`, text: msg.text });
    return { sentTo: me.email, subject: msg.subject, text: msg.text };
  }
}

@Module({ imports: [KpisModule], controllers: [SummaryController], providers: [SummaryService] })
export class SummaryModule {}
