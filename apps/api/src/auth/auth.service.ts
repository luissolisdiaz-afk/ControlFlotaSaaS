import { randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { Tenant, User } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { ApiError } from '../common/api-error';
import { serializeTenant, serializeUser } from '../common/serialize';
import { platformPermissionsFor } from '../common/platform-permissions';
import { env } from '../config/env';
import { LegalService, type ClientMeta } from '../legal/legal.service';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { ScopeService } from '../supervisors/scope.service';
import { createPasswordToken, peekPasswordTokenUser, verifyPasswordToken } from './password-token';
import { TokenService } from './token.service';

export const BCRYPT_ROUNDS = 12;
/** Hash de una contraseña inexistente: iguala el tiempo de respuesta cuando el correo no existe. */
const DUMMY_HASH = bcrypt.hashSync('cuenta-inexistente', BCRYPT_ROUNDS);
const INVITE_TTL_SECONDS = 7 * 86_400;
const RESET_TTL_SECONDS = 60 * 60;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly legal: LegalService,
    private readonly mail: MailService,
    private readonly scope: ScopeService,
  ) {}

  async login(email: string, password: string, meta: ClientMeta) {
    const user = await this.prisma.user.findUnique({ where: { email: email.trim().toLowerCase() }, include: { tenant: true } });
    const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok || !user.isActive) throw new ApiError('invalid_credentials', 401);
    return this.signIn(user, meta);
  }

  /**
   * Revisa el estado de la empresa y entrega los tokens. Lo usan el login con contraseña y la
   * entrada desde Roadsafe GPS (Traccar), con el usuario ya identificado.
   */
  async signIn(user: User & { tenant: Tenant | null }, meta: ClientMeta) {
    if (!user.isActive) throw new ApiError('invalid_credentials', 401);
    if (user.tenant?.status === 'SUSPENDED') {
      if (user.tenant.suspendedReason === 'Demo vencida') throw new ApiError('demo_expired', 403);
      // Empresa suspendida: solo su Admin entra, y solo al portal de pago (ver AllowSuspendedTenant).
      if (user.role !== 'ADMIN') throw new ApiError('tenant_suspended', 403);
    }
    if (user.tenant?.status === 'TRIAL' && user.tenant.trialEndsAt && user.tenant.trialEndsAt <= new Date()) throw new ApiError('demo_expired', 403);
    if (user.tenant?.status === 'CANCELLED' && user.role !== 'ADMIN') throw new ApiError('tenant_cancelled', 403);

    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    const pair = await this.tokens.issue(user, meta);
    return { ...pair, ...(await this.sessionOf(user.id)) };
  }

  /** Usuario, empresa y documentos legales pendientes (cuerpo de GET /auth/me). */
  async sessionOf(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { tenant: { include: { planRef: { select: { features: true } } } } } });
    const access = await this.scope.resolve(user);
    return {
      user: serializeUser(user),
      tenant: user.tenant ? serializeTenant(user.tenant, undefined, user.tenant.planRef.features) : null,
      pendingLegal: await this.legal.pendingFor(user.id),
      // Privilegios de plataforma (SUPERADMIN todos; STAFF los otorgados). Vacío para usuarios de empresa.
      platformPermissions: [...platformPermissionsFor(user.role, user.permissions)],
      // Permisos y alcance efectivos (incluye lo heredado en modo vacaciones).
      access: {
        permissions: [...access.permissions],
        vehicleScope: access.vehicleScope,
        driverScope: access.driverScope,
        groupScope: access.groupScope,
        coveringFor: access.coveringFor,
      },
    };
  }

  /** Teléfono (todos) y correo (solo SUPERADMIN y ADMIN, con su contraseña actual). */
  async updateOwnAccount(actor: { userId: string; role: User['role'] }, input: { phone?: string | null; email?: string; currentPassword?: string }) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: actor.userId } });
    const email = input.email?.trim().toLowerCase();
    const changingEmail = email !== undefined && email !== user.email;
    if (changingEmail) {
      if (actor.role !== 'SUPERADMIN' && actor.role !== 'ADMIN') throw new ApiError('email_change_not_allowed', 403, 'Solo el administrador puede cambiar el correo');
      if (!input.currentPassword || !(await bcrypt.compare(input.currentPassword, user.passwordHash))) throw new ApiError('invalid_credentials', 401);
      if (await this.prisma.user.findUnique({ where: { email }, select: { id: true } })) throw new ApiError('email_taken', 409);
    }
    await this.prisma.user.update({
      where: { id: user.id },
      data: { phone: input.phone, ...(changingEmail ? { email } : {}) },
    });
    return this.sessionOf(user.id);
  }

  async changePassword(userId: string, current: string, next: string): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await bcrypt.compare(current, user.passwordHash))) throw new ApiError('invalid_credentials', 401);
    await this.setPassword(user, next);
  }

  /** Envía el enlace de recuperación. Responde igual exista o no el correo (no revela cuentas). */
  async requestPasswordReset(email: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
    if (!user || !user.isActive) return;
    const token = createPasswordToken(user.id, user.passwordHash, RESET_TTL_SECONDS, env().PASSWORD_TOKEN_SECRET);
    await this.mail.send({
      to: user.email,
      template: 'password_reset',
      subject: 'Restablece tu contraseña de ControlFlota',
      link: `${env().APP_PUBLIC_URL}/reset-password?token=${encodeURIComponent(token)}`,
    });
  }

  /** Invitación de un usuario nuevo: el enlace sirve 7 días y deja de servir al usarse. */
  async sendInvitation(user: Pick<User, 'id' | 'email' | 'passwordHash' | 'firstName'>): Promise<void> {
    const token = createPasswordToken(user.id, user.passwordHash, INVITE_TTL_SECONDS, env().PASSWORD_TOKEN_SECRET);
    await this.mail.send({
      to: user.email,
      template: 'invitation',
      subject: `${user.firstName}, te invitaron a ControlFlota`,
      link: `${env().APP_PUBLIC_URL}/reset-password?token=${encodeURIComponent(token)}&invite=1`,
    });
  }

  async resetPassword(token: string, password: string): Promise<void> {
    const userId = peekPasswordTokenUser(token);
    const user = userId ? await this.prisma.user.findUnique({ where: { id: userId } }) : null;
    if (!user || !user.isActive || !verifyPasswordToken(token, user.passwordHash, env().PASSWORD_TOKEN_SECRET)) {
      throw new ApiError('invalid_token', 400);
    }
    await this.setPassword(user, password);
  }

  private async setPassword(user: User, password: string): Promise<void> {
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    await this.prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
    // Cambiar la contraseña cierra todas las sesiones abiertas en otros dispositivos.
    await this.tokens.revokeAllForUser(user.id);
    this.logger.log(`Contraseña actualizada para el usuario ${user.id}`);
  }
}

/** Contraseña inicial imposible de adivinar para cuentas invitadas (se define con el enlace). */
export function unusablePasswordHash(): Promise<string> {
  return bcrypt.hash(randomBytes(32).toString('base64url'), BCRYPT_ROUNDS);
}
