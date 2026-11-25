import { Global, Injectable, Logger, Module } from '@nestjs/common';

export interface MailMessage {
  to: string;
  subject: string;
  template: 'invitation' | 'password_reset' | 'critical_alert' | 'cancellation_confirmed';
  link?: string;
  text?: string;
}

/**
 * Envío de correos transaccionales. Por ahora el driver `log` solo los escribe en el log
 * (desarrollo y pruebas). En producción se conecta un proveedor SMTP/API aquí sin tocar
 * a quienes llaman.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger('Mail');
  async send(message: MailMessage): Promise<void> {
    // No se registra el destinatario completo para no llenar los logs de datos personales.
    const masked = message.to.replace(/^(.{2}).*@/, '$1•••@');
    // El enlace lleva un token de un solo uso: nunca se escribe en los logs de producción.
    const link = message.link && process.env.NODE_ENV !== 'production' ? ` — ${message.link}` : '';
    this.logger.log(`[${message.template}] para ${masked}: ${message.subject}${link}`);
  }
}

@Global()
@Module({ providers: [MailService], exports: [MailService] })
export class MailModule {}
