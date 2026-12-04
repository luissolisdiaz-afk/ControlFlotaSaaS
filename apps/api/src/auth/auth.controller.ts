import { Body, Controller, Get, HttpCode, Patch, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { z } from 'zod';
import { AllowSuspendedTenant, CurrentUser, Public, SkipLegalCheck } from '../common/decorators';
import type { Principal } from '../common/principal';
import { requestMeta } from '../common/request-meta';
import { parse } from '../common/zod';
import { AuthService } from './auth.service';
import { newPasswordSchema } from './password-policy';
import { TokenService } from './token.service';
import { TraccarSsoService } from './traccar-sso.service';

const password = newPasswordSchema;

const loginSchema = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(128) });
const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200) });

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
    private readonly traccarSso: TraccarSsoService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  login(@Body() body: unknown, @Req() req: Request) {
    const { email, password: pwd } = parse(loginSchema, body);
    return this.auth.login(email, pwd, requestMeta(req));
  }

  /**
   * Entrada desde Roadsafe GPS (Traccar) en el mismo dominio: usa la cookie de sesión de
   * Traccar, que el navegador manda sola. Ver traccar-sso.service.ts.
   */
  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('traccar')
  @HttpCode(200)
  traccar(@Req() req: Request) {
    return this.traccarSso.login(req.headers.cookie, requestMeta(req));
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(200)
  refresh(@Body() body: unknown, @Req() req: Request) {
    const { refreshToken } = parse(refreshSchema, body);
    return this.tokens.rotate(refreshToken, requestMeta(req));
  }

  /** Cierra la sesión del dispositivo: revoca la familia del refresh token. */
  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Body() body: unknown) {
    const parsed = refreshSchema.safeParse(body);
    if (parsed.success) await this.tokens.revokeByToken(parsed.data.refreshToken);
  }

  @SkipLegalCheck()
  @AllowSuspendedTenant()
  @Get('me')
  me(@CurrentUser() user: Principal) {
    return this.auth.sessionOf(user.userId);
  }

  /**
   * Ajustes de la propia cuenta. Todos cambian su teléfono; el correo solo lo cambian el
   * dueño de la plataforma y el gerente (Admin de empresa), confirmando su contraseña.
   */
  @SkipLegalCheck()
  @Patch('me')
  updateMe(@CurrentUser() user: Principal, @Body() body: unknown) {
    const input = parse(
      z
        .object({
          phone: z.string().trim().max(32).regex(/^[+0-9 ()-]*$/, 'Teléfono inválido').nullish().transform((v) => (v ? v : v === undefined ? undefined : null)),
          email: z.string().email().max(254).optional(),
          currentPassword: z.string().min(1).max(128).optional(),
        })
        .strict(),
      body,
    );
    return this.auth.updateOwnAccount(user, input);
  }

  @SkipLegalCheck()
  @AllowSuspendedTenant()
  @Post('password/change')
  @HttpCode(204)
  async change(@CurrentUser() user: Principal, @Body() body: unknown) {
    const input = parse(z.object({ currentPassword: z.string().min(1).max(128), newPassword: password }), body);
    await this.auth.changePassword(user.userId, input.currentPassword, input.newPassword);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('password/forgot')
  @HttpCode(204)
  async forgot(@Body() body: unknown) {
    await this.auth.requestPasswordReset(parse(z.object({ email: z.string().email().max(254) }), body).email);
  }

  /** Define la contraseña con el enlace de invitación o de recuperación. */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('password/reset')
  @HttpCode(204)
  async reset(@Body() body: unknown) {
    const input = parse(z.object({ token: z.string().min(10).max(300), password }), body);
    await this.auth.resetPassword(input.token, input.password);
  }
}
