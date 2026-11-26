import { createHmac } from 'node:crypto';
import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { assertPublicUrl } from '../common/safe-url';
import { DEFAULT_NOTIFICATIONS, serializeAlert } from '../common/serialize';
import { env } from '../config/env';
import { MailService } from '../mail/mail.service';
import { WhatsappService } from '../messaging/whatsapp.service';
import { PrismaService } from '../prisma/prisma.service';

const MAX_ATTEMPTS = 6;
const RETRY_SWEEP_MS = 60_000;

/**
 * Notifica las alertas nuevas:
 * - Webhook del cliente (n8n, Zapier o endpoint propio → Push / WhatsApp / correo), con
 *   firma `X-ControlFlota-Signature: sha256=<HMAC(secret, timestamp.body)>`.
 * - Correo a los Admin (y destinatarios extra) si la alerta es crítica y está activado.
 * El estado de entrega queda en la alerta (webhook_status/attempts/last_error) y un barrido
 * reintenta con espera exponencial. La alerta ya está guardada: notificar nunca la bloquea.
 */
@Injectable()
export class AlertNotifier implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AlertNotifier.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly whatsapp: WhatsappService,
  ) {}

  onModuleInit(): void {
    if (env().DISABLE_JOBS) return;
    this.timer = setInterval(() => void this.retryPending().catch((e) => this.logger.error(e)), RETRY_SWEEP_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Dispara la notificación sin esperar (se llama después de confirmar la transacción). */
  notify(alertId: string): void {
    void this.deliver(alertId, true).catch((e) => this.logger.error(`Notificación de alerta ${alertId}: ${(e as Error).message}`));
  }

  async deliver(alertId: string, firstTime = false): Promise<void> {
    const alert = await this.prisma.maintenanceAlert.findUnique({
      where: { id: alertId },
      include: { tenant: true, vehicle: { select: { identifier: true } } },
    });
    if (!alert) return;

    if (firstTime && (alert.severity === 'CRITICAL' || alert.blocksVehicle)) {
      await Promise.all([
        this.emailAdmins(alert.tenantId, alert.title, alert.description),
        this.whatsappCritical(alert.tenant.settings, alert.vehicle.identifier, alert.title, alert.description, alert.tenant.timezone),
      ]);
    }

    const { alertWebhookUrl: url, alertWebhookSecret: secret } = alert.tenant;
    if (!url) {
      await this.prisma.maintenanceAlert.update({ where: { id: alertId }, data: { webhookStatus: 'SKIPPED' } });
      return;
    }
    const body = JSON.stringify({
      event: 'alert.created',
      tenantId: alert.tenantId,
      vehicleIdentifier: alert.vehicle.identifier,
      alert: serializeAlert(alert),
    });
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'User-Agent': 'ControlFlota-Webhooks/1.0', 'X-ControlFlota-Timestamp': timestamp };
    if (secret) headers['X-ControlFlota-Signature'] = `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

    let error: string | null = null;
    try {
      await assertPublicUrl(url);
      const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10_000), redirect: 'error' });
      if (!res.ok) error = `HTTP ${res.status}`;
    } catch (e) {
      error = (e as Error).message.slice(0, 300);
    }
    await this.prisma.maintenanceAlert.update({
      where: { id: alertId },
      data: {
        webhookStatus: error ? 'FAILED' : 'DELIVERED',
        webhookAttempts: { increment: 1 },
        webhookLastAttemptAt: new Date(),
        webhookLastError: error,
      },
    });
  }

  private async emailAdmins(tenantId: string, title: string, description: string | null): Promise<void> {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } });
    const prefs = { ...DEFAULT_NOTIFICATIONS, ...((tenant?.settings as { notifications?: object } | null)?.notifications ?? {}) };
    if (!prefs.criticalEmail) return;
    const admins = await this.prisma.user.findMany({ where: { tenantId, role: 'ADMIN', isActive: true }, select: { email: true } });
    const to = [...new Set([...admins.map((a) => a.email), ...prefs.recipients])];
    await Promise.all(
      to.map((email) => this.mail.send({ to: email, template: 'critical_alert', subject: title, text: description ?? undefined, link: `${env().APP_PUBLIC_URL}/company/alerts` })),
    );
  }

  /** WhatsApp desde el número central "Control Flota" a los números que definió la empresa. */
  private async whatsappCritical(settings: unknown, identifier: string, title: string, description: string | null, timeZone: string): Promise<void> {
    const prefs = { ...DEFAULT_NOTIFICATIONS, ...((settings as { notifications?: object } | null)?.notifications ?? {}) };
    if (!prefs.whatsappCritical || !prefs.whatsappNumbers.length) return;
    const when = new Intl.DateTimeFormat('es-CL', { timeZone, dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' }).format(new Date());
    const text = [`🚨 *Alerta crítica · ${identifier}*`, title, description?.slice(0, 600), `🕒 ${when}`, `${env().APP_PUBLIC_URL}/company/alerts`].filter(Boolean).join('\n');
    await this.whatsapp.sendToMany(prefs.whatsappNumbers, text);
  }

  /** Reintenta entregas fallidas: 1, 2, 4, 8, 16 minutos… hasta MAX_ATTEMPTS. */
  async retryPending(): Promise<void> {
    const candidates = await this.prisma.maintenanceAlert.findMany({
      where: { webhookStatus: { in: ['PENDING', 'FAILED'] }, webhookAttempts: { lt: MAX_ATTEMPTS }, createdAt: { gte: new Date(Date.now() - 2 * 86_400_000) } },
      select: { id: true, webhookAttempts: true, webhookLastAttemptAt: true, createdAt: true },
      take: 100,
      orderBy: { createdAt: 'asc' },
    });
    const now = Date.now();
    for (const a of candidates) {
      const last = (a.webhookLastAttemptAt ?? a.createdAt).getTime();
      const wait = a.webhookAttempts === 0 ? 30_000 : 60_000 * 2 ** (a.webhookAttempts - 1);
      if (now - last >= wait) await this.deliver(a.id);
    }
  }
}
