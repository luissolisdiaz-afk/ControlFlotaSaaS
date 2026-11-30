import { Body, Controller, Get, HttpCode, Post, Put, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { EmailPreferenceSource, LegalAcceptanceMethod, LegalDocumentType } from '@prisma/client';
import type { Request } from 'express';
import { z } from 'zod';
import { AllowSuspendedTenant, CurrentUser, Public, SkipLegalCheck, type RequestWithPrincipal } from '../common/decorators';
import type { Principal } from '../common/principal';
import { requestMeta } from '../common/request-meta';
import { isoDateTime, parse, uuid } from '../common/zod';
import { LegalService } from './legal.service';
import { EMAIL_CATEGORIES } from './unsubscribe-token';

const acceptSchema = z.object({
  documents: z
    .array(z.object({ type: z.nativeEnum(LegalDocumentType), version: z.string().min(1).max(20) }))
    .min(1)
    .max(10),
  method: z.nativeEnum(LegalAcceptanceMethod),
});

const cookieSchema = z.object({
  visitorId: uuid,
  policyVersion: z.string().min(1).max(20),
  analytics: z.boolean(),
  marketing: z.boolean(),
  decidedAt: isoDateTime.optional(),
});

const prefsSchema = z.object(Object.fromEntries(EMAIL_CATEGORIES.map((c) => [c, z.boolean()]))).partial().strict();

@Controller()
export class LegalController {
  constructor(private readonly legal: LegalService) {}

  /** Documentos que hay que aceptar para usar la app (público: se muestran en el registro). */
  @Public()
  @Get('legal/documents/current')
  current() {
    return this.legal.requiredDocuments();
  }

  @SkipLegalCheck()
  @AllowSuspendedTenant()
  @Post('legal/acceptances')
  async accept(@CurrentUser() user: Principal, @Body() body: unknown, @Req() req: Request) {
    const input = parse(acceptSchema, body);
    return this.legal.accept(user, input.documents, input.method, requestMeta(req));
  }

  @SkipLegalCheck()
  @AllowSuspendedTenant()
  @Get('legal/acceptances/me')
  mine(@CurrentUser() user: Principal) {
    return this.legal.acceptancesOf(user.userId);
  }

  /** Prueba del consentimiento de cookies (público; si hay sesión se asocia al usuario). */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('cookie-consents')
  @HttpCode(204)
  async cookieConsent(@Body() body: unknown, @Req() req: RequestWithPrincipal) {
    const input = parse(cookieSchema, body);
    await this.legal.recordCookieConsent(input, req.principal?.userId ?? null, requestMeta(req));
  }

  @SkipLegalCheck()
  @Get('me/email-preferences')
  prefs(@CurrentUser() user: Principal) {
    return this.legal.emailPreferences(user.userId);
  }

  @SkipLegalCheck()
  @Put('me/email-preferences')
  setPrefs(@CurrentUser() user: Principal, @Body() body: unknown) {
    return this.legal.setEmailPreferences(user.userId, parse(prefsSchema, body), EmailPreferenceSource.SETTINGS);
  }

  /** Muestra a quién afecta el enlace. NO da de baja: los antivirus de correo abren los enlaces. */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('email/unsubscribe')
  async inspect(@Query('token') token: string) {
    const { maskedEmail, category } = await this.legal.inspectUnsubscribe(String(token ?? ''));
    return { maskedEmail, category };
  }

  /**
   * Baja en un clic. Acepta el token en el cuerpo JSON (`{ token }`, botón de la web) o en la
   * URL con cuerpo `List-Unsubscribe=One-Click` (RFC 8058, botón del cliente de correo).
   */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('email/unsubscribe')
  @HttpCode(200)
  unsubscribe(@Query('token') queryToken: string | undefined, @Body() body: Record<string, unknown> | undefined) {
    const bodyToken = typeof body?.token === 'string' ? body.token : undefined;
    const oneClick = body?.['List-Unsubscribe'] === 'One-Click';
    const token = bodyToken ?? queryToken ?? '';
    return this.legal.unsubscribe(token, oneClick ? EmailPreferenceSource.ONE_CLICK_HEADER : EmailPreferenceSource.UNSUBSCRIBE_LINK);
  }
}
