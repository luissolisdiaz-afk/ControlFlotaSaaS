/**
 * Claves de la API de reportes (Power BI) en el modo demo: mismas reglas que la API
 * (apps/api/src/reporting). El catálogo de tablas es el mismo archivo que usa la API.
 * En modo demo no hay feed OData real: la URL es solo ilustrativa.
 */
import { DATASETS } from '@reporting/datasets';
import { ApiError, type ApiClient } from '../client';
import type { ApiKey } from '../reporting-types';
import { effectiveFeatures, type UserRole } from '../types';
import type { MockDb, MockUser } from './seed-data';

type MockApiKey = ApiKey & { tenantId: string; createdById?: string };
type DbWithKeys = MockDb & { apiKeys?: MockApiKey[] };

interface Ctx {
  me(...roles: UserRole[]): Promise<{ db: MockDb; user: MockUser }>;
  persist(): Promise<void>;
  /** Permisos efectivos del supervisor (para "reporting.connect"). */
  permissions(db: MockDb, user: MockUser): readonly string[];
}

const MAX_ACTIVE_KEYS = 10;
/** Planes demo que incluyen Power BI si los datos guardados son anteriores al campo `features`. */
const DEFAULT_FEATURES: Record<string, string[]> = { professional: ['powerbi'], enterprise: ['powerbi'] };

const DATASET_NAMES = DATASETS.map((d) => d.name);
const clone = <T>(v: T): T => structuredClone(v);

function random(len: number, alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'): string {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
}

export class MockReporting {
  constructor(private readonly ctx: Ctx) {}

  /** Admin: todas las claves. Supervisor: solo con "reporting.connect" (lo autoriza el gerente) y solo las suyas. */
  private async session() {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN');
    if (user.role === 'SUBADMIN' && !this.ctx.permissions(db, user).includes('reporting.connect')) throw new ApiError('forbidden', 403);
    const own = (k: MockApiKey) => k.tenantId === user.tenantId && (user.role === 'ADMIN' || k.createdById === user.id);
    return { db, user, own };
  }

  private enabled(db: MockDb, tenantId: string): boolean {
    const tenant = db.tenants.find((t) => t.id === tenantId);
    const plan = db.plans.find((p) => p.code === tenant?.plan);
    if (!plan || !tenant) return false;
    return effectiveFeatures(plan.features ?? DEFAULT_FEATURES[plan.code], tenant.featureOverrides).includes('powerbi');
  }

  private keys(db: MockDb): MockApiKey[] {
    const d = db as DbWithKeys;
    d.apiKeys ??= [];
    return d.apiKeys;
  }

  private strip({ tenantId: _t, createdById: _c, ...k }: MockApiKey): ApiKey {
    return clone(k);
  }

  overview: ApiClient['getReporting'] = async () => {
    const { db, user, own } = await this.session();
    const tenantId = user.tenantId!;
    return {
      enabled: this.enabled(db, tenantId),
      feature: 'powerbi',
      odataUrl: `${window.location.origin}/api/v1/odata`,
      maxActiveKeys: MAX_ACTIVE_KEYS,
      scoped: user.role !== 'ADMIN',
      datasets: DATASETS.filter((d) => user.role === 'ADMIN' || !!d.scope).map((d) => ({
        name: d.name,
        title: d.title,
        description: d.description,
        incrementalColumn: d.incrementalColumn,
        columns: d.columns.map((c) => ({ name: c.name, type: c.type, description: c.description })),
      })),
      keys: this.keys(db)
        .filter(own)
        .sort((a, b) => Number(!!a.revokedAt) - Number(!!b.revokedAt) || b.createdAt.localeCompare(a.createdAt))
        .map((k) => this.strip(k)),
    };
  };

  create: ApiClient['createApiKey'] = async (input) => {
    const { db, user } = await this.session();
    const tenantId = user.tenantId!;
    if (!this.enabled(db, tenantId)) throw new ApiError('feature_not_in_plan', 403);
    const name = input.name.trim();
    if (name.length < 2 || name.length > 80) throw new ApiError('validation_failed', 422);
    if (input.expiresAt && Date.parse(input.expiresAt) <= Date.now()) throw new ApiError('validation_failed', 422, 'La fecha de vencimiento debe ser futura');
    const keys = this.keys(db);
    if (keys.filter((k) => k.tenantId === tenantId && !k.revokedAt).length >= MAX_ACTIVE_KEYS) throw new ApiError('too_many_api_keys', 409);
    const key: MockApiKey = {
      id: crypto.randomUUID(),
      tenantId,
      name,
      keyId: `cfk_${random(16)}`,
      datasets: [...new Set(input.datasets)].filter((d) => DATASET_NAMES.includes(d)),
      createdAt: new Date().toISOString(),
      createdById: user.id,
      createdByName: `${user.firstName} ${user.lastName}`.trim(),
      expiresAt: input.expiresAt,
      lastUsedAt: null,
      revokedAt: null,
    };
    keys.push(key);
    await this.ctx.persist();
    const secret = random(32, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_');
    return { key: this.strip(key), secret, token: `${key.keyId}.${secret}` };
  };

  revoke: ApiClient['revokeApiKey'] = async (id) => {
    const { db, own } = await this.session();
    const key = this.keys(db).find((k) => k.id === id && own(k));
    if (!key) throw new ApiError('not_found', 404);
    key.revokedAt ??= new Date().toISOString();
    await this.ctx.persist();
    return this.strip(key);
  };
}
