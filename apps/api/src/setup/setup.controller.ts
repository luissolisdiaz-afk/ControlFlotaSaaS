import { timingSafeEqual } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Injectable, Module, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import bcrypt from 'bcryptjs';
import type { Request } from 'express';
import { z } from 'zod';
import { ApiError } from '../common/api-error';
import { Public } from '../common/decorators';
import { requestMeta } from '../common/request-meta';
import { parse } from '../common/zod';
import { env } from '../config/env';
import { AuthService, BCRYPT_ROUNDS } from '../auth/auth.service';
import { TokenService } from '../auth/token.service';
import type { ClientMeta } from '../legal/legal.service';
import { PlatformSettingsService } from '../messaging/platform-settings.service';
import { PrismaService } from '../prisma/prisma.service';
import { newPasswordSchema } from '../auth/password-policy';

const setupSchema = z
  .object({
    /** Código que muestra deploy/preparar.sh al terminar (SETUP_CODE en deploy/.env). */
    setupCode: z.string().trim().max(128).optional(),
    platformName: z.string().trim().min(2).max(60),
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    email: z.string().email().max(254),
    phone: z.string().trim().max(32).optional(),
    password: newPasswordSchema,
  })
  .strict();

/** Clave de bloqueo de Postgres para que dos navegadores no creen dos administradores a la vez. */
const SETUP_LOCK = 42_000_001;

/**
 * Primera instalación (producto de marca blanca): mientras no exista ningún administrador de la
 * plataforma, la web muestra un asistente que lo crea con el correo y la contraseña que elija el
 * dueño. Después estas rutas quedan cerradas para siempre (409).
 */
@Injectable()
export class SetupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: PlatformSettingsService,
    private readonly tokens: TokenService,
    private readonly auth: AuthService,
  ) {}

  async status() {
    const needsSetup = (await this.prisma.user.count({ where: { role: 'SUPERADMIN' } })) === 0;
    return { needsSetup, requiresCode: needsSetup && env().SETUP_CODE.length > 0, branding: await this.settings.branding() };
  }

  async run(input: z.infer<typeof setupSchema>, meta: ClientMeta) {
    const expected = env().SETUP_CODE;
    if (expected && !sameText(input.setupCode ?? '', expected)) throw new ApiError('invalid_setup_code', 403, 'El código de instalación no coincide');
    const email = input.email.trim().toLowerCase();
    const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);

    const user = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SETUP_LOCK})`;
      if ((await tx.user.count({ where: { role: 'SUPERADMIN' } })) > 0) throw new ApiError('setup_done', 409, 'La plataforma ya tiene administrador');
      if (await tx.user.findUnique({ where: { email }, select: { id: true } })) throw new ApiError('email_taken', 409);
      return tx.user.create({
        data: {
          role: 'SUPERADMIN',
          tenantId: null,
          email,
          passwordHash,
          firstName: input.firstName,
          lastName: input.lastName,
          phone: input.phone || null,
          lastLoginAt: new Date(),
        },
      });
    });
    await this.settings.saveBranding({ name: input.platformName }, user.id);
    // Entra directo: el asistente termina con la sesión abierta en el panel del dueño.
    const pair = await this.tokens.issue(user, meta);
    return { ...pair, ...(await this.auth.sessionOf(user.id)) };
  }
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

@Controller('setup')
export class SetupController {
  constructor(private readonly setup: SetupService) {}

  /** Público: si hay que mostrar el asistente de instalación y el nombre de la plataforma. */
  @Public()
  @Get('status')
  status() {
    return this.setup.status();
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post()
  @HttpCode(201)
  run(@Body() body: unknown, @Req() req: Request) {
    return this.setup.run(parse(setupSchema, body), requestMeta(req));
  }
}

@Module({
  controllers: [SetupController],
  providers: [SetupService],
})
export class SetupModule {}
