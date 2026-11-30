import { Injectable } from '@nestjs/common';
import { effectiveFeatures } from '../common/features';
import type { ApiKey } from '@prisma/client';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ApiError, notFound } from '../common/api-error';
import { permissionsFor, scopeFor } from '../common/principal';
import { PrismaService } from '../prisma/prisma.service';
import { expandVehicleScope } from '../supervisors/effective-scope';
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
  /** Clave creada por un supervisor: solo ve su alcance. NULL = toda la empresa (clave del Admin). */
  scope: ReportScope | null;
}

/** Alcance propio del supervisor dueño de la clave (NULL en cada lista = sin restricción). */
export interface ReportScope {
  userId: string;
  vehicleIds: string[] | null;
  driverIds: string[] | null;
  groupIds: string[] | null;
}

/** Quién gestiona claves: el Admin todas; el supervisor (con permiso "reporting.connect") solo las suyas. */
export interface KeyOwner {
  tenantId: string;
  userId: string;
  role: string;
}
const ownWhere = (o: KeyOwner) => (o.role === 'ADMIN' ? {} : { createdById: o.userId });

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
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { featureOverrides: true, planRef: { select: { features: true } } } });
    return !!t && effectiveFeatures(t.planRef.features, t.featureOverrides).includes(POWERBI_FEATURE);
  }

  async list(owner: KeyOwner) {
    const keys = await this.prisma.apiKey.findMany({
      where: { tenantId: owner.tenantId, ...ownWhere(owner) },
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

  async revoke(owner: KeyOwner, id: string) {
    const { tenantId, userId } = owner;
    const key = await this.prisma.apiKey.findFirst({ where: { id, tenantId, ...ownWhere(owner) } });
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
      include: {
        tenant: { select: { status: true, settings: true, featureOverrides: true, planRef: { select: { features: true } } } },
        createdBy: { select: { id: true, role: true, isActive: true, permissions: true, vehicleScope: true, driverScope: true, groupScope: true } },
      },
    });
    const expected = Buffer.from(key?.secretHash ?? '0'.repeat(64), 'hex');
    const ok = timingSafeEqual(expected, Buffer.from(sha256(secret), 'hex'));
    if (!key || !ok || key.revokedAt || (key.expiresAt && key.expiresAt.getTime() <= Date.now())) return null;

    if (key.tenant.status === 'SUSPENDED') throw new ApiError('tenant_suspended', 403, 'La cuenta de la empresa está suspendida');
    if (!effectiveFeatures(key.tenant.planRef.features, key.tenant.featureOverrides).includes(POWERBI_FEATURE)) throw new ApiError('feature_not_in_plan', 403, 'El plan de la empresa no incluye la conexión con Power BI');

    // Clave de un supervisor: sigue valiendo solo mientras esté activo y el gerente le mantenga el permiso.
    let scope: ReportScope | null = null;
    const owner = key.createdBy;
    if (owner.role !== 'ADMIN') {
      if (owner.role !== 'SUBADMIN' || !owner.isActive || !permissionsFor(owner.role, key.tenant.settings, owner.permissions).has('reporting.connect')) {
        throw new ApiError('reporting_not_allowed', 403, 'El gerente quitó el permiso para conectar Power BI / Excel a quien creó esta clave');
      }
      const groupIds = scopeFor('SUBADMIN', owner.groupScope);
      const map = new Map<string, string[]>();
      if (groupIds?.length) {
        for (const v of await this.prisma.vehicle.findMany({ where: { tenantId: key.tenantId, groupId: { in: groupIds } }, select: { id: true, groupId: true } })) map.set(v.groupId!, [...(map.get(v.groupId!) ?? []), v.id]);
      }
      scope = { userId: owner.id, vehicleIds: expandVehicleScope('SUBADMIN', owner.vehicleScope, owner.groupScope, map), driverIds: scopeFor('SUBADMIN', owner.driverScope), groupIds };
    }

    // Último uso: como mucho una escritura por minuto y clave (Power BI pide muchas páginas seguidas).
    if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > 60_000) {
      await this.prisma.apiKey
        .updateMany({ where: { id: key.id, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(Date.now() - 60_000) } }] }, data: { lastUsedAt: new Date(), lastUsedIp: ip?.slice(0, 64) ?? null } })
        .catch(() => undefined);
    }
    return { keyId: key.keyId, apiKeyId: key.id, tenantId: key.tenantId, datasets: key.datasets.length ? key.datasets : DATASET_NAMES, scope };
  }
}
