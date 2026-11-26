import { Injectable } from '@nestjs/common';
import type { ApiKey } from '@prisma/client';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ApiError, notFound } from '../common/api-error';
import { PrismaService } from '../prisma/prisma.service';
import { DATASET_NAMES } from './datasets';

/** Código de la función premium en `plans.features`. */
export const POWERBI_FEATURE = 'powerbi';
export const MAX_ACTIVE_KEYS = 10;

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
function randomId(len: number): string {
  const bytes = randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += ALPHABET[bytes[i] % ALPHABET.length];
  return s;
}

export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** Empresa y permisos de una clave válida (lo que adjunta el guard a la petición). */
export interface ApiKeyPrincipal {
  keyId: string;
  apiKeyId: string;
  tenantId: string;
  /** Conjuntos permitidos (todos si la clave no restringe). */
  datasets: readonly string[];
}

export function serializeApiKey(k: ApiKey & { createdBy?: { firstName: string; lastName: string } | null }) {
  return {
    id: k.id,
    name: k.name,
    keyId: k.keyId,
    datasets: k.datasets,
    createdAt: k.createdAt.toISOString(),
    createdByName: k.createdBy ? `${k.createdBy.firstName} ${k.createdBy.lastName}`.trim() : null,
    expiresAt: k.expiresAt?.toISOString() ?? null,
    lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
    revokedAt: k.revokedAt?.toISOString() ?? null,
  };
}

@Injectable()
export class ApiKeysService {
  constructor(private readonly prisma: PrismaService) {}

  /** ¿El plan de la empresa incluye la API de reportes? */
  async featureEnabled(tenantId: string): Promise<boolean> {
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { planRef: { select: { features: true } } } });
    return !!t?.planRef.features.includes(POWERBI_FEATURE);
  }

  async list(tenantId: string) {
    const keys = await this.prisma.apiKey.findMany({
      where: { tenantId },
      orderBy: [{ revokedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
      include: { createdBy: { select: { firstName: true, lastName: true } } },
      take: 100,
    });
    return keys.map(serializeApiKey);
  }

  /**
   * Crea una clave. El secreto se devuelve UNA vez; en la BD solo queda su SHA-256 (el
   * secreto es aleatorio de 192 bits, así que no hace falta un hash lento como bcrypt).
   */
  async create(tenantId: string, userId: string, input: { name: string; datasets: string[]; expiresAt: string | null }) {
    if (!(await this.featureEnabled(tenantId))) throw new ApiError('feature_not_in_plan', 403, 'Tu plan no incluye la conexión con Power BI');
    const datasets = [...new Set(input.datasets)].filter((d) => DATASET_NAMES.includes(d));
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
    if (expiresAt && expiresAt.getTime() <= Date.now()) throw new ApiError('validation_failed', 422, 'La fecha de vencimiento debe ser futura');

    const keyId = `cfk_${randomId(16)}`;
    const secret = randomBytes(24).toString('base64url');
    const key = await this.prisma.$transaction(async (tx) => {
      const active = await tx.apiKey.count({ where: { tenantId, revokedAt: null } });
      if (active >= MAX_ACTIVE_KEYS) throw new ApiError('too_many_api_keys', 409, `Máximo ${MAX_ACTIVE_KEYS} claves activas: revoca una que no uses`);
      return tx.apiKey.create({
        data: { tenantId, name: input.name, keyId, secretHash: sha256(secret), datasets, createdById: userId, expiresAt },
        include: { createdBy: { select: { firstName: true, lastName: true } } },
      });
    });
    return { key: serializeApiKey(key), secret, token: `${keyId}.${secret}` };
  }

  async revoke(tenantId: string, userId: string, id: string) {
    const key = await this.prisma.apiKey.findFirst({ where: { id, tenantId } });
    if (!key) throw notFound();
    if (key.revokedAt) return serializeApiKey(key);
    return serializeApiKey(await this.prisma.apiKey.update({ where: { id }, data: { revokedAt: new Date(), revokedById: userId } }));
  }

  /**
   * Valida `keyId` + secreto. Devuelve null si no corresponde a una clave vigente; lanza 403
   * si la clave es válida pero la empresa no puede usarla (suspendida o plan sin la función).
   */
  async authenticate(keyId: string, secret: string, ip: string | undefined): Promise<ApiKeyPrincipal | null> {
    if (!/^cfk_[a-z0-9]{12,28}$/.test(keyId) || secret.length < 16 || secret.length > 128) return null;
    const key = await this.prisma.apiKey.findUnique({
      where: { keyId },
      include: { tenant: { select: { status: true, planRef: { select: { features: true } } } } },
    });
    const expected = Buffer.from(key?.secretHash ?? '0'.repeat(64), 'hex');
    const ok = timingSafeEqual(expected, Buffer.from(sha256(secret), 'hex'));
    if (!key || !ok || key.revokedAt || (key.expiresAt && key.expiresAt.getTime() <= Date.now())) return null;

    if (key.tenant.status === 'SUSPENDED') throw new ApiError('tenant_suspended', 403, 'La cuenta de la empresa está suspendida');
    if (!key.tenant.planRef.features.includes(POWERBI_FEATURE)) throw new ApiError('feature_not_in_plan', 403, 'El plan de la empresa no incluye la conexión con Power BI');

    // Último uso: como mucho una escritura por minuto y clave (Power BI pide muchas páginas seguidas).
    if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > 60_000) {
      await this.prisma.apiKey
        .updateMany({ where: { id: key.id, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(Date.now() - 60_000) } }] }, data: { lastUsedAt: new Date(), lastUsedIp: ip?.slice(0, 64) ?? null } })
        .catch(() => undefined);
    }
    return { keyId: key.keyId, apiKeyId: key.id, tenantId: key.tenantId, datasets: key.datasets.length ? key.datasets : DATASET_NAMES };
  }
}
