import type { SummaryFrequency } from '../summaries/summary-rules';
import { randomBytes } from 'node:crypto';
import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { notFound } from '../common/api-error';
import { assertPublicUrl } from '../common/safe-url';
import type { Permission } from '../common/principal';
import { gpsRulesOf, serializeTenant, type GpsRules } from '../common/serialize';
import { checklistRulesOf, type ChecklistRules } from '../checklists/daily-requirement';
import { documentRulesOf, type DocumentRules } from '../documents/prt-rules';
import { MailService } from '../mail/mail.service';
import { BillingService } from '../platform/billing.service';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';

export interface TenantSettingsInput {
  name?: string;
  legalName?: string | null;
  taxId?: string | null;
  defaultLocale?: 'es' | 'en' | 'pt';
  timezone?: string;
  distanceUnit?: 'KM' | 'MI';
  volumeUnit?: 'LITERS' | 'GALLONS';
  vehicleIdentifierLabel?: string;
  subadminPermissions?: Permission[];
  notifications?: { criticalEmail: boolean; recipients: string[]; documentExpiryDays: number; dailyDigest: boolean; summaryFrequency?: SummaryFrequency; summaryHour: number; summaryToSupervisors: boolean; whatsappCritical: boolean; whatsappNumbers: string[] };
  gpsRules?: Partial<GpsRules>;
  documentRules?: { renewalWindowDays?: number; technicalByType?: Partial<DocumentRules['technicalByType']>; emissionsByType?: Partial<DocumentRules['emissionsByType']> };
  checklistRules?: Partial<ChecklistRules>;
  erutEnabled?: boolean;
  alertWebhookUrl?: string | null;
}

const SWEEP_MS = 10 * 60_000;

@Injectable()
export class TenantService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(TenantService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly billing: BillingService,
  ) {}

  onModuleInit(): void {
    if (env().DISABLE_JOBS) return;
    this.timer = setInterval(() => void this.applyDueCancellations().catch((e) => this.logger.error(e)), SWEEP_MS);
    this.timer.unref();
    void this.applyDueCancellations().catch((e) => this.logger.error(e));
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async get(tenantId: string) {
    const { tenant, subtotal, currency } = await this.billing.quote(tenantId).catch(() => {
      throw notFound();
    });
    return serializeTenant(tenant, { monthlyFee: Number(subtotal), currency }, tenant.planRef.features);
  }

  async update(tenantId: string, { subadminPermissions, notifications, gpsRules, documentRules, checklistRules, erutEnabled, ...input }: TenantSettingsInput) {
    const current = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { settings: true } });
    const data: Prisma.TenantUpdateInput = { ...input };
    if (input.alertWebhookUrl) await assertPublicUrl(input.alertWebhookUrl);
    if (subadminPermissions || notifications || gpsRules || documentRules || checklistRules || erutEnabled !== undefined) {
      data.settings = {
        ...((current.settings as object) ?? {}),
        ...(erutEnabled !== undefined ? { erutEnabled } : {}),
        ...(subadminPermissions ? { subadminPermissions: [...new Set(subadminPermissions)] } : {}),
        // Sin frecuencia explícita se respeta el antiguo "resumen diario".
        ...(notifications ? { notifications: { ...notifications, summaryFrequency: notifications.summaryFrequency ?? (notifications.dailyDigest ? 'DAILY' : 'OFF'), dailyDigest: (notifications.summaryFrequency ?? (notifications.dailyDigest ? 'DAILY' : 'OFF')) === 'DAILY' } } : {}),
        ...(gpsRules ? { gpsRules: { ...gpsRulesOf(current.settings), ...gpsRules } } : {}),
        ...(checklistRules ? { checklistRules: checklistRulesOf({ checklistRules: { ...checklistRulesOf(current.settings), ...checklistRules } }) } : {}),
        ...(documentRules ? { documentRules: (() => {
          const cur = documentRulesOf(current.settings);
          return {
            renewalWindowDays: documentRules.renewalWindowDays ?? cur.renewalWindowDays,
            technicalByType: { ...cur.technicalByType, ...(documentRules.technicalByType ?? {}) },
            emissionsByType: { ...cur.emissionsByType, ...(documentRules.emissionsByType ?? {}) },
          };
        })() } : {}),
      };
    }
    await this.prisma.tenant.update({ where: { id: tenantId }, data });
    return this.get(tenantId);
  }

  /** Genera (o rota) el secreto HMAC del webhook de alertas. Se muestra UNA vez. */
  async rotateWebhookSecret(tenantId: string) {
    const secret = `whsec_${randomBytes(24).toString('base64url')}`;
    await this.prisma.tenant.update({ where: { id: tenantId }, data: { alertWebhookSecret: secret } });
    return { secret };
  }

  /**
   * Cancelación en un paso (docs/compliance/cancelacion-y-baja-de-correos.md). Efectiva al
   * fin del período pagado; idempotente (repetirla no cambia la fecha ni el motivo).
   */
  async cancel(tenantId: string, userId: string, reason: string | null) {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    if (t.cancelRequestedAt) return this.get(tenantId);
    const now = new Date();
    const end = t.currentPeriodEndsAt ?? t.trialEndsAt;
    const effective = end && end > now ? end : now;
    const updated = await this.prisma.tenant.update({
      where: { id: tenantId },
      data: { cancelRequestedAt: now, cancelRequestedById: userId, cancelEffectiveAt: effective, cancellationReason: reason },
    });
    const admin = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (admin) {
      await this.mail.send({
        to: admin.email,
        template: 'cancellation_confirmed',
        subject: 'Confirmamos la cancelación de tu plan ControlFlota',
        text: `Tu acceso sigue hasta ${effective.toISOString().slice(0, 10)}. Puedes reanudar el plan antes de esa fecha.`,
      });
    }
    if (effective <= now) await this.applyDueCancellations();
    return this.get(tenantId);
  }

  async resume(tenantId: string) {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    if (t.status === 'CANCELLED' || !t.cancelRequestedAt) return this.get(tenantId);
    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: { cancelRequestedAt: null, cancelRequestedById: null, cancelEffectiveAt: null, cancellationReason: null },
    });
    return this.get(tenantId);
  }

  /** Job: pasa a CANCELLED las empresas cuya fecha efectiva de cancelación ya llegó. */
  async applyDueCancellations(): Promise<number> {
    const now = new Date();
    const { count } = await this.prisma.tenant.updateMany({
      where: { cancelEffectiveAt: { lte: now }, status: { not: 'CANCELLED' } },
      data: { status: 'CANCELLED', cancelledAt: now },
    });
    if (count) this.logger.log(`${count} empresa(s) pasaron a CANCELLED`);
    return count;
  }
}
