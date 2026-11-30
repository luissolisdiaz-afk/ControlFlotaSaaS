import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { env } from '../config/env';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { demoDaysLeft } from './platform.service';

const TICK_MS = 60 * 60_000;
/** Días restantes en que se avisa por correo (el banner de la web lo muestra todos los días). */
export const DEMO_NOTICE_DAYS = [7, 3, 1] as const;

/** Siguiente umbral a avisar, o null si ya se avisó ese (o uno menor). */
export function demoNoticeDue(daysLeft: number, lastNotice: number | null): number | null {
  const due = [...DEMO_NOTICE_DAYS].filter((d) => daysLeft <= d).pop();
  if (due === undefined) return null;
  return lastNotice !== null && lastNotice <= due ? null : due;
}

/**
 * Demos: avisa al cliente (sus Admin) y al dueño de la plataforma cuántos días quedan (7, 3 y 1)
 * y, al vencer, suspende la empresa (motivo "Demo vencida"). El dueño puede extenderla o pasarla
 * a un plan desde Empresas; al reactivarla vuelve con todos sus datos.
 */
@Injectable()
export class DemoNoticeService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(DemoNoticeService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  onModuleInit(): void {
    if (env().DISABLE_JOBS) return;
    this.timer = setInterval(() => void this.sweep().catch((e) => this.logger.error(e)), TICK_MS);
    this.timer.unref();
    void this.sweep().catch((e) => this.logger.error(e));
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async sweep(now = new Date()): Promise<{ notified: number; expired: number }> {
    const demos = await this.prisma.tenant.findMany({ where: { status: 'TRIAL', trialEndsAt: { not: null } }, select: { id: true, name: true, trialEndsAt: true, trialNoticeDays: true } });
    let notified = 0;
    let expired = 0;
    for (const t of demos) {
      const left = demoDaysLeft(t.trialEndsAt, now)!;
      if (t.trialEndsAt! <= now) {
        await this.expire(t.id, t.name);
        expired++;
        continue;
      }
      const due = demoNoticeDue(left, t.trialNoticeDays);
      if (due === null) continue;
      // Se marca antes de enviar: si el correo falla no se reintenta en bucle cada hora.
      await this.prisma.tenant.update({ where: { id: t.id }, data: { trialNoticeDays: due } });
      const when = left === 1 ? 'mañana' : `en ${left} días`;
      await this.notify(t.id, `Tu demo de ControlFlota vence ${when}`, `La demo de ${t.name} vence ${when} (${fmt(t.trialEndsAt!)}). Para seguir usando la plataforma sin perder tus datos, contáctanos para activar tu plan.`, `La demo de ${t.name} vence ${when} (${fmt(t.trialEndsAt!)}).`);
      notified++;
    }
    return { notified, expired };
  }

  private async expire(tenantId: string, name: string) {
    const res = await this.prisma.tenant.updateMany({
      where: { id: tenantId, status: 'TRIAL' },
      data: { status: 'SUSPENDED', suspendedAt: new Date(), suspendedReason: 'Demo vencida', trialNoticeDays: 0 },
    });
    if (res.count === 0) return;
    await this.prisma.refreshToken.updateMany({ where: { user: { tenantId }, revokedAt: null }, data: { revokedAt: new Date() } });
    this.logger.log(`Demo vencida: empresa ${tenantId} suspendida`);
    await this.notify(tenantId, 'Tu demo de ControlFlota terminó', `La demo de ${name} terminó. Tus datos se conservan: contáctanos para activar tu plan y seguir donde quedaste.`, `La demo de ${name} terminó y la empresa quedó suspendida. Puedes extenderla o pasarla a un plan desde Empresas.`);
  }

  /** Correo a los Admin activos del cliente y a los administradores de la plataforma. */
  private async notify(tenantId: string, subject: string, customerText: string, ownerText: string) {
    const [admins, owners] = await Promise.all([
      this.prisma.user.findMany({ where: { tenantId, role: 'ADMIN', isActive: true }, select: { email: true } }),
      this.prisma.user.findMany({ where: { role: 'SUPERADMIN', isActive: true }, select: { email: true } }),
    ]);
    for (const a of admins) await this.mail.send({ to: a.email, subject, template: 'demo_notice', text: customerText, link: `${env().APP_PUBLIC_URL}/support` });
    for (const o of owners) await this.mail.send({ to: o.email, subject: `[Demo] ${ownerText.slice(0, 120)}`, template: 'demo_notice', text: ownerText, link: `${env().APP_PUBLIC_URL}/platform/tenants` });
  }
}

const fmt = (d: Date) => d.toISOString().slice(0, 10).split('-').reverse().join('-');
