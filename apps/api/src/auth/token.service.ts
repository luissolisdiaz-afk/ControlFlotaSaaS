import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { UserRole } from '@prisma/client';
import { ApiError } from '../common/api-error';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';

export interface AccessClaims {
  sub: string;
  role: UserRole;
  tid: string | null;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  /** Segundos de vida del access token. */
  expiresIn: number;
}

interface ClientMeta {
  ip: string | null;
  userAgent: string | null;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/**
 * Access token: JWT HS256 de vida corta (15 min por defecto) con `sub`, `role` y `tid`.
 * Refresh token: valor opaco aleatorio (256 bits); en la BD solo se guarda su SHA-256.
 * Rotación: cada uso entrega un refresh nuevo y revoca el anterior. Reusar un refresh ya
 * revocado (robo probable) revoca toda la familia y obliga a iniciar sesión de nuevo.
 */
@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async issue(user: { id: string; role: UserRole; tenantId: string | null }, meta: ClientMeta, familyId: string = randomUUID()): Promise<TokenPair> {
    const { JWT_ACCESS_TTL_SECONDS, JWT_REFRESH_TTL_DAYS } = env();
    const claims: AccessClaims = { sub: user.id, role: user.role, tid: user.tenantId };
    const accessToken = await this.jwt.signAsync(claims, { expiresIn: JWT_ACCESS_TTL_SECONDS });
    const refreshToken = randomBytes(32).toString('base64url');
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: sha256(refreshToken),
        familyId,
        expiresAt: new Date(Date.now() + JWT_REFRESH_TTL_DAYS * 86_400_000),
        ipAddress: meta.ip,
        userAgent: meta.userAgent,
      },
    });
    return { accessToken, refreshToken, expiresIn: JWT_ACCESS_TTL_SECONDS };
  }

  async verifyAccess(token: string): Promise<AccessClaims> {
    try {
      return await this.jwt.verifyAsync<AccessClaims>(token, { algorithms: ['HS256'] });
    } catch {
      throw new ApiError('unauthorized', 401);
    }
  }

  /** Canjea un refresh token por un par nuevo (rotación con detección de reuso). */
  async rotate(refreshToken: string, meta: ClientMeta): Promise<TokenPair> {
    const now = new Date();
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: sha256(refreshToken) },
      include: { user: { select: { id: true, role: true, tenantId: true, isActive: true, tenant: { select: { status: true } } } } },
    });
    if (!stored) throw new ApiError('invalid_refresh_token', 401);

    if (stored.revokedAt) {
      await this.revokeFamily(stored.familyId);
      throw new ApiError('invalid_refresh_token', 401);
    }
    if (stored.expiresAt <= now) throw new ApiError('invalid_refresh_token', 401);
    const { user } = stored;
    if (!user.isActive) throw new ApiError('invalid_refresh_token', 401);
    if (user.tenant?.status === 'SUSPENDED' && user.role !== 'ADMIN') throw new ApiError('tenant_suspended', 403);

    // Revocación condicional: si dos peticiones usan el mismo token a la vez, solo una gana.
    const { count } = await this.prisma.refreshToken.updateMany({
      where: { id: stored.id, revokedAt: null },
      data: { revokedAt: now },
    });
    if (count === 0) {
      await this.revokeFamily(stored.familyId);
      throw new ApiError('invalid_refresh_token', 401);
    }
    return this.issue(user, meta, stored.familyId);
  }

  async revokeByToken(refreshToken: string): Promise<void> {
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash: sha256(refreshToken) }, select: { familyId: true } });
    if (stored) await this.revokeFamily(stored.familyId);
  }

  async revokeFamily(familyId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
  }
}
