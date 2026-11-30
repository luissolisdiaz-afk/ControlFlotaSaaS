import { Body, Controller, Get, HttpCode, Module, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { ApiError } from '../common/api-error';
import { CurrentUser, Roles } from '../common/decorators';
import type { Principal } from '../common/principal';
import { parse } from '../common/zod';
import { MailService } from '../mail/mail.service';
import { PlatformSettingsService } from './platform-settings.service';
import { WHATSAPP_NUMBER, WhatsappService } from './whatsapp.service';

const smtpSchema = z
  .object({
    enabled: z.boolean(),
    host: z.string().trim().min(1).max(253).regex(/^[a-zA-Z0-9.-]+$/, 'host inválido'),
    port: z.number().int().min(1).max(65_535),
    security: z.enum(['TLS', 'STARTTLS', 'NONE']),
    username: z.string().trim().max(254).nullish().transform((v) => v || null),
    /** Se omite para conservar la actual; null la borra. Nunca se devuelve. */
    password: z.string().max(500).nullish(),
    fromEmail: z.string().email().max(254),
    fromName: z.string().trim().min(1).max(80),
    replyTo: z.string().email().max(254).nullish().transform((v) => v || null),
  })
  .strict();

const whatsappSchema = z
  .object({
    enabled: z.boolean(),
    baseUrl: z.string().url().max(300),
    instance: z.string().trim().min(1).max(80),
    apiKey: z.string().max(500).nullish(),
  })
  .strict();

/**
 * Configuración de mensajería de la plataforma (panel del dueño): servidor SMTP para todos los
 * correos y el WhatsApp central "Control Flota" (Evolution API) para las alertas críticas.
 */
@Roles('SUPERADMIN')
@Controller('platform/settings')
export class PlatformSettingsController {
  constructor(
    private readonly settings: PlatformSettingsService,
    private readonly mail: MailService,
    private readonly whatsapp: WhatsappService,
  ) {}

  @Get('branding')
  branding() {
    return this.settings.branding();
  }

  /** Marca blanca: nombre con que se presenta la plataforma. */
  @Put('branding')
  saveBranding(@CurrentUser() user: Principal, @Body() body: unknown) {
    return this.settings.saveBranding(parse(z.object({ name: z.string().trim().min(2).max(60) }).strict(), body), user.userId);
  }

  @Get('smtp')
  smtp() {
    return this.settings.smtpPublic();
  }

  @Put('smtp')
  saveSmtp(@CurrentUser() user: Principal, @Body() body: unknown) {
    const input = parse(smtpSchema, body);
    return this.settings.saveSmtp({ ...input, password: input.password }, user.userId);
  }

  /** Envía un correo de prueba con la configuración guardada. */
  @Post('smtp/test')
  @HttpCode(200)
  async testSmtp(@Body() body: unknown) {
    const { to } = parse(z.object({ to: z.string().email().max(254) }).strict(), body);
    const config = await this.settings.smtp();
    if (!config) throw new ApiError('smtp_not_configured', 409, 'Primero guarda la configuración SMTP');
    try {
      await this.mail.sendTest(config, to);
    } catch (e) {
      throw new ApiError('smtp_error', 502, `El servidor SMTP respondió: ${(e as Error).message.slice(0, 300)}`);
    }
    return { ok: true };
  }

  @Get('whatsapp')
  whatsappConfig() {
    return this.settings.whatsappPublic();
  }

  @Put('whatsapp')
  saveWhatsapp(@CurrentUser() user: Principal, @Body() body: unknown) {
    const input = parse(whatsappSchema, body);
    return this.settings.saveWhatsapp({ ...input, apiKey: input.apiKey }, user.userId);
  }

  /** Revisa que la instancia esté conectada y, si se indica `to`, envía un mensaje de prueba. */
  @Post('whatsapp/test')
  @HttpCode(200)
  async testWhatsapp(@Body() body: unknown) {
    const { to } = parse(z.object({ to: z.string().regex(WHATSAPP_NUMBER, 'número inválido').optional() }).strict(), body ?? {});
    const config = await this.settings.whatsapp();
    if (!config) throw new ApiError('whatsapp_not_configured', 409, 'Primero guarda la configuración de WhatsApp');
    try {
      const state = await this.whatsapp.connectionState(config);
      if (to) await this.whatsapp.sendText(config, to, 'Mensaje de prueba de ControlFlota: las alertas críticas llegarán por este número.');
      return { ok: true, state };
    } catch (e) {
      throw new ApiError('whatsapp_error', 502, `Evolution API respondió: ${(e as Error).message.slice(0, 300)}`);
    }
  }
}

@Module({ controllers: [PlatformSettingsController], providers: [WhatsappService], exports: [WhatsappService] })
export class MessagingModule {}
