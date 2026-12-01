import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import { env } from '../config/env';
import { PlatformSettingsService, type SmtpConfig } from '../messaging/platform-settings.service';

export interface MailMessage {
  to: string;
  subject: string;
  template:
    | 'invitation'
    | 'password_reset'
    | 'critical_alert'
    | 'cancellation_confirmed'
    | 'smtp_test'
    | 'data_export_ready'
    | 'payment_proof_submitted'
    | 'payment_proof_confirmed'
    | 'payment_proof_rejected'
    | 'demo_notice'
    | 'ticket_update'
    | 'leave_requested'
    | 'leave_decided'
    | 'maintenance_change_requested'
    | 'maintenance_change_decided'
    | 'periodic_summary';
  link?: string;
  text?: string;
}

const INTRO: Record<MailMessage['template'], string> = {
  invitation: 'Te invitaron a ControlFlota. Define tu contraseña para activar tu cuenta (el enlace vence en 7 días):',
  password_reset: 'Recibimos una solicitud para cambiar tu contraseña. Si no fuiste tú, ignora este correo. Enlace (vence en 1 hora):',
  critical_alert: 'Se registró una alerta crítica en tu flota:',
  cancellation_confirmed: 'Confirmamos la cancelación de tu suscripción a ControlFlota.',
  data_export_ready: 'Tu información en ControlFlota está lista para descargar.',
  payment_proof_submitted: 'Una empresa subió un comprobante de pago. Revísalo y confírmalo en Facturación:',
  payment_proof_confirmed: 'Confirmamos tu pago. ¡Gracias!',
  payment_proof_rejected: 'No pudimos confirmar el comprobante de pago que subiste.',
  demo_notice: 'Aviso sobre la demo de ControlFlota:',
  ticket_update: 'Hay novedades en un ticket de soporte de ControlFlota:',
  leave_requested: 'Hay una solicitud de vacaciones o licencia médica esperando tu aprobación:',
  leave_decided: 'Se revisó tu solicitud de vacaciones o licencia médica:',
  maintenance_change_requested: 'Un supervisor pidió modificar una mantención ya registrada. Solo tú puedes autorizarlo:',
  maintenance_change_decided: 'Se revisó el cambio que pediste en una mantención:',
  periodic_summary: '',
  smtp_test: 'Este es un correo de prueba de ControlFlota. Si lo recibiste, el servidor SMTP está bien configurado.',
};

/**
 * Correos transaccionales. Usa el servidor SMTP que el SUPERADMIN configura en su panel
 * (`platform_settings.smtp`). Si no hay SMTP activo, el correo solo se escribe en el log
 * (desarrollo); en producción el enlace con token nunca se escribe en el log.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger('Mail');
  private transport: { key: string; t: Transporter } | null = null;

  constructor(private readonly settings: PlatformSettingsService) {}

  /** Envía sin lanzar errores: un correo fallido nunca rompe la operación que lo pidió. */
  async send(message: MailMessage): Promise<void> {
    const smtp = await this.settings.smtp().catch(() => null);
    if (!smtp?.enabled) {
      this.logOnly(message);
      return;
    }
    try {
      await this.deliver(smtp, await this.branded(message));
    } catch (e) {
      this.logger.error(`No se pudo enviar [${message.template}] a ${mask(message.to)}: ${(e as Error).message}`);
    }
  }

  /** Correo de prueba desde el panel: verifica la conexión y lanza el error tal cual. */
  async sendTest(config: SmtpConfig, to: string): Promise<void> {
    const t = this.build(config);
    try {
      await t.verify();
      await t.sendMail(this.compose(config, { to, subject: 'Correo de prueba de ControlFlota', template: 'smtp_test' }));
    } finally {
      t.close();
    }
  }

  /** Marca blanca: los correos llevan el nombre que el dueño eligió para la plataforma. */
  private async branded(m: MailMessage): Promise<MailMessage & { brand: string }> {
    const brand = (await this.settings.branding().catch(() => null))?.name ?? 'ControlFlota';
    const swap = (t?: string) => t?.replaceAll('ControlFlota', brand);
    return { ...m, brand, subject: swap(m.subject)!, text: swap(m.text) };
  }

  private async deliver(smtp: SmtpConfig, message: MailMessage) {
    const key = JSON.stringify(smtp);
    if (this.transport?.key !== key) {
      this.transport?.t.close();
      this.transport = { key, t: this.build(smtp) };
    }
    await this.transport.t.sendMail(this.compose(smtp, message));
  }

  private build(c: SmtpConfig): Transporter {
    return createTransport({
      host: c.host,
      port: c.port,
      secure: c.security === 'TLS',
      requireTLS: c.security === 'STARTTLS',
      ignoreTLS: c.security === 'NONE',
      auth: c.username ? { user: c.username, pass: c.password ?? '' } : undefined,
      pool: true,
      maxConnections: 3,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
  }

  private compose(c: SmtpConfig, m: MailMessage & { brand?: string }) {
    const brand = m.brand ?? 'ControlFlota';
    const body = [INTRO[m.template].replaceAll('ControlFlota', brand), m.text, m.link].filter(Boolean).join('\n\n');
    return {
      from: { name: c.fromName, address: c.fromEmail },
      replyTo: c.replyTo ?? undefined,
      to: m.to,
      subject: m.subject,
      text: `${body}\n\n—\n${brand}`,
    };
  }

  private logOnly(message: MailMessage) {
    const link = message.link && env().NODE_ENV !== 'production' ? ` — ${message.link}` : '';
    this.logger.log(`[${message.template}] para ${mask(message.to)}: ${message.subject}${link}`);
  }
}

/** No se registra el destinatario completo para no llenar los logs de datos personales. */
function mask(email: string): string {
  return email.replace(/^(.{2}).*@/, '$1•••@');
}

@Global()
@Module({ providers: [PlatformSettingsService, MailService], exports: [PlatformSettingsService, MailService] })
export class MailModule {}
