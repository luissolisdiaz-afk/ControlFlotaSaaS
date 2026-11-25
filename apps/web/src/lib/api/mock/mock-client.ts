import { iterateQuestions, templateSchema } from '@/lib/checklist/types';
import { evaluateSubmission, validateAnswers } from '@/lib/checklist/rules';
import { kv } from '@/lib/storage';
import { ApiError, NetworkError, type ApiClient } from '../client';
import type {
  AuthSession,
  ChecklistTemplate,
  EmailCategory,
  LegalDocumentRef,
  MaintenanceAlert,
  Tenant,
  TenantWithUsage,
  Trip,
  User,
  UserRole,
  Vehicle,
} from '../types';
import { CURRENT_LEGAL_VERSION, MOCK_PASSWORD, createSeedDb, type MockDb, type MockUser } from './seed-data';

const DB_KEY = 'cf_mock_db';
const SESSION_KEY = 'cf_mock_session';
const LATENCY_MS = 180;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();
const clone = <T>(v: T): T => structuredClone(v);

const LEGAL_REQUIRED: LegalDocumentRef[] = [
  { type: 'TERMS_OF_SERVICE', version: CURRENT_LEGAL_VERSION },
  { type: 'PRIVACY_POLICY', version: CURRENT_LEGAL_VERSION },
];

function publicUser(u: MockUser): User {
  const { password: _password, ...rest } = u;
  return clone(rest);
}

/**
 * Implementación en memoria (persistida en el almacenamiento local) que imita a la API:
 * mismas reglas de roles/tenant, validaciones del checklist, bloqueo por falla crítica,
 * alertas, rutas e idempotencia offline. Útil para demos y desarrollo del frontend.
 */
export class MockApiClient implements ApiClient {
  readonly mode = 'mock' as const;
  private db: MockDb | null = null;
  private sessionUserId: string | null = null;

  // --- Infraestructura -----------------------------------------------------------------
  private async load(): Promise<MockDb> {
    if (!this.db) {
      const stored = await kv.get<MockDb>(DB_KEY);
      this.db = stored?.version === 3 ? stored : createSeedDb();
      if (!stored || stored.version !== 3) await this.persist();
    }
    return this.db;
  }
  private async persist(): Promise<void> {
    if (this.db) await kv.set(DB_KEY, this.db);
  }
  /** Simula latencia de red y respeta el modo sin conexión del navegador. */
  private async tick(): Promise<MockDb> {
    await sleep(LATENCY_MS);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      throw new NetworkError();
    }
    return this.load();
  }
  private async me(...roles: UserRole[]): Promise<{ db: MockDb; user: MockUser }> {
    const db = await this.tick();
    if (!this.sessionUserId) this.sessionUserId = await kv.get<string>(SESSION_KEY);
    const user = db.users.find((u) => u.id === this.sessionUserId && u.isActive);
    if (!user) throw new ApiError('unauthorized', 401);
    if (roles.length && !roles.includes(user.role)) throw new ApiError('forbidden', 403);
    if (user.tenantId) {
      const tenant = db.tenants.find((t) => t.id === user.tenantId);
      if (!tenant || tenant.status === 'SUSPENDED' || tenant.status === 'CANCELLED') throw new ApiError('tenant_suspended', 403);
    }
    return { db, user };
  }
  private tenantOf(db: MockDb, user: MockUser): Tenant {
    const t = db.tenants.find((x) => x.id === user.tenantId);
    if (!t) throw new ApiError('forbidden', 403);
    return t;
  }
  private pendingLegal(db: MockDb, userId: string): LegalDocumentRef[] {
    return LEGAL_REQUIRED.filter(
      (doc) => !db.legalAcceptances.some((a) => a.userId === userId && a.documentType === doc.type && a.version === doc.version),
    );
  }
  private session(db: MockDb, user: MockUser): AuthSession {
    return {
      accessToken: `mock.${user.id}`,
      refreshToken: `mock-refresh.${user.id}`,
      user: publicUser(user),
      tenant: user.tenantId ? clone(this.tenantOf(db, user)) : null,
      pendingLegal: this.pendingLegal(db, user.id),
    };
  }
  private usage(db: MockDb, t: Tenant): TenantWithUsage {
    const since = Date.now() - 30 * 86_400_000;
    return {
      ...clone(t),
      vehicleCount: db.vehicles.filter((v) => v.tenantId === t.id && !v.archivedAt).length,
      userCount: db.users.filter((u) => u.tenantId === t.id && u.isActive).length,
      submissionsLast30d: db.submissions.filter((s) => {
        const v = db.vehicles.find((x) => x.id === s.vehicleId);
        return v?.tenantId === t.id && Date.parse(s.syncedAt) >= since;
      }).length,
    };
  }
  private vehicleOf(db: MockDb, user: MockUser, id: string): Vehicle {
    const v = db.vehicles.find((x) => x.id === id && x.tenantId === user.tenantId);
    if (!v) throw new ApiError('not_found', 404);
    return v;
  }
  private templateVisible(user: MockUser, t: ChecklistTemplate): boolean {
    return user.role === 'SUPERADMIN' ? t.tenantId === null : t.tenantId === null || t.tenantId === user.tenantId;
  }
  private recomputeVehicleStatus(db: MockDb, vehicle: Vehicle): void {
    const blocked = db.alerts.some(
      (a) => a.vehicleId === vehicle.id && a.blocksVehicle && a.status !== 'RESOLVED' && a.status !== 'DISMISSED',
    );
    const inRoute = db.trips.some((t) => t.vehicleId === vehicle.id && t.status === 'IN_PROGRESS');
    if (blocked) vehicle.status = 'MAINTENANCE_REQUIRED';
    else if (inRoute) vehicle.status = 'IN_ROUTE';
    else if (vehicle.status === 'MAINTENANCE_REQUIRED' || vehicle.status === 'IN_ROUTE') vehicle.status = 'OPERATIONAL';
  }

  // --- Auth -------------------------------------------------------------------------------
  login: ApiClient['login'] = async ({ email, password }) => {
    const db = await this.tick();
    const user = db.users.find((u) => u.email === email.trim().toLowerCase());
    if (!user || user.password !== password || !user.isActive) throw new ApiError('invalid_credentials', 401);
    if (user.tenantId) {
      const t = this.tenantOf(db, user);
      if (t.status === 'SUSPENDED') throw new ApiError('tenant_suspended', 403);
      if (t.status === 'CANCELLED') throw new ApiError('tenant_cancelled', 403);
    }
    user.lastLoginAt = now();
    this.sessionUserId = user.id;
    await kv.set(SESSION_KEY, user.id);
    await this.persist();
    return this.session(db, user);
  };
  logout: ApiClient['logout'] = async () => {
    this.sessionUserId = null;
    await kv.remove(SESSION_KEY);
  };
  restoreSession: ApiClient['restoreSession'] = async () => {
    try {
      const { db, user } = await this.me();
      return this.session(db, user);
    } catch {
      return null;
    }
  };

  // --- Cumplimiento ----------------------------------------------------------------------------
  currentLegalDocuments: ApiClient['currentLegalDocuments'] = async () => clone(LEGAL_REQUIRED);
  acceptLegalDocuments: ApiClient['acceptLegalDocuments'] = async (docs, method) => {
    const { db, user } = await this.me();
    const acceptedAt = now();
    const records = docs.map((d) => ({ userId: user.id, documentType: d.type, version: d.version, method, acceptedAt }));
    db.legalAcceptances.push(...records); // solo inserción: el historial no se edita
    await this.persist();
    return records.map(({ userId: _u, ...r }) => r);
  };
  myLegalAcceptances: ApiClient['myLegalAcceptances'] = async () => {
    const { db, user } = await this.me();
    return db.legalAcceptances.filter((a) => a.userId === user.id).map(({ userId: _u, ...r }) => r);
  };
  recordCookieConsent: ApiClient['recordCookieConsent'] = async (choice) => {
    const db = await this.load();
    db.cookieConsents.push(clone(choice));
    await this.persist();
  };
  getEmailPreferences: ApiClient['getEmailPreferences'] = async () => {
    const { db, user } = await this.me();
    return clone(db.emailPreferences[user.id] ?? { PRODUCT_UPDATES: true, MARKETING: false, ACTIVITY_DIGEST: true });
  };
  updateEmailPreferences: ApiClient['updateEmailPreferences'] = async (prefs) => {
    const { db, user } = await this.me();
    db.emailPreferences[user.id] = clone(prefs);
    await this.persist();
    return clone(prefs);
  };
  /** En el mock el token es base64url("<userId>:<categoría|ALL>"); la API real usa HMAC. */
  private decodeUnsubscribe(db: MockDb, token: string) {
    try {
      const [userId, category] = atob(token.replace(/-/g, '+').replace(/_/g, '/')).split(':');
      const user = db.users.find((u) => u.id === userId);
      if (!user || !category) throw new Error();
      const [name, domain] = user.email.split('@');
      return { user, info: { maskedEmail: `${name!.slice(0, 2)}•••@${domain}`, category: category as EmailCategory | 'ALL' } };
    } catch {
      throw new ApiError('invalid_token', 400);
    }
  }
  inspectUnsubscribeToken: ApiClient['inspectUnsubscribeToken'] = async (token) => {
    const db = await this.tick();
    return this.decodeUnsubscribe(db, token).info;
  };
  unsubscribe: ApiClient['unsubscribe'] = async (token) => {
    const db = await this.tick();
    const { user, info } = this.decodeUnsubscribe(db, token);
    const prefs = db.emailPreferences[user.id] ?? { PRODUCT_UPDATES: true, MARKETING: false, ACTIVITY_DIGEST: true };
    if (info.category === 'ALL') {
      prefs.PRODUCT_UPDATES = false;
      prefs.MARKETING = false;
      prefs.ACTIVITY_DIGEST = false;
    } else prefs[info.category] = false;
    db.emailPreferences[user.id] = prefs;
    await this.persist();
    return info;
  };

  // --- Superadmin ----------------------------------------------------------------------------
  getPlatformMetrics: ApiClient['getPlatformMetrics'] = async () => {
    const { db } = await this.me('SUPERADMIN');
    const days: { date: string; count: number }[] = [];
    for (let i = 13; i >= 0; i--) {
      const date = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
      days.push({ date, count: db.submissions.filter((s) => s.syncedAt.slice(0, 10) === date).length });
    }
    return {
      activeTenants: db.tenants.filter((t) => t.status === 'ACTIVE').length,
      trialTenants: db.tenants.filter((t) => t.status === 'TRIAL').length,
      suspendedTenants: db.tenants.filter((t) => t.status === 'SUSPENDED').length,
      totalVehicles: db.vehicles.filter((v) => !v.archivedAt).length,
      totalUsers: db.users.filter((u) => u.isActive && u.tenantId).length,
      submissionsLast30d: db.submissions.length,
      submissionsByDay: days,
    };
  };
  listTenants: ApiClient['listTenants'] = async () => {
    const { db } = await this.me('SUPERADMIN');
    return db.tenants.map((t) => this.usage(db, t));
  };
  createTenant: ApiClient['createTenant'] = async (input) => {
    const { db } = await this.me('SUPERADMIN');
    const email = input.adminEmail.trim().toLowerCase();
    if (db.users.some((u) => u.email === email)) throw new ApiError('email_taken', 409);
    const slug = input.name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (db.tenants.some((t) => t.slug === slug)) throw new ApiError('slug_taken', 409);
    const tenant: Tenant = {
      id: uuid(),
      slug,
      name: input.name,
      legalName: input.legalName ?? null,
      taxId: input.taxId ?? null,
      countryCode: input.countryCode.toUpperCase(),
      status: 'TRIAL',
      plan: input.plan,
      maxVehicles: input.maxVehicles,
      maxUsers: input.maxUsers,
      defaultLocale: input.defaultLocale,
      timezone: input.timezone,
      distanceUnit: input.distanceUnit,
      volumeUnit: input.volumeUnit,
      vehicleIdentifierLabel: input.vehicleIdentifierLabel,
      settings: {},
      suspendedAt: null,
      suspendedReason: null,
      trialEndsAt: new Date(Date.now() + 14 * 86_400_000).toISOString(),
      currentPeriodEndsAt: null,
      cancelRequestedAt: null,
      cancelEffectiveAt: null,
      cancellationReason: null,
      cancelledAt: null,
      createdAt: now(),
    };
    db.tenants.push(tenant);
    // La empresa nueva hereda las plantillas globales publicadas (copia propia editable)
    for (const g of db.templates.filter((t) => t.tenantId === null && t.status === 'PUBLISHED')) {
      db.templates.push({ ...clone(g), id: uuid(), tenantId: tenant.id, sourceTemplateId: g.id, updatedAt: now() });
    }
    db.users.push({
      id: uuid(),
      tenantId: tenant.id,
      role: 'ADMIN',
      email,
      firstName: input.adminFirstName,
      lastName: input.adminLastName,
      phone: null,
      nationalId: null,
      locale: input.defaultLocale,
      driverLicenseNumber: null,
      driverLicenseClass: null,
      driverLicenseExpiresAt: null,
      isActive: true,
      lastLoginAt: null,
      createdAt: now(),
      password: MOCK_PASSWORD,
    });
    await this.persist();
    return this.usage(db, tenant);
  };
  updateTenant: ApiClient['updateTenant'] = async (id, patch) => {
    const { db } = await this.me('SUPERADMIN');
    const t = db.tenants.find((x) => x.id === id);
    if (!t) throw new ApiError('not_found', 404);
    Object.assign(t, patch);
    await this.persist();
    return this.usage(db, t);
  };
  setTenantStatus: ApiClient['setTenantStatus'] = async (id, status, reason) => {
    const { db } = await this.me('SUPERADMIN');
    const t = db.tenants.find((x) => x.id === id);
    if (!t) throw new ApiError('not_found', 404);
    t.status = status;
    t.suspendedAt = status === 'SUSPENDED' ? now() : null;
    t.suspendedReason = status === 'SUSPENDED' ? (reason ?? null) : null;
    await this.persist();
    return this.usage(db, t);
  };

  // --- Empresa --------------------------------------------------------------------------------
  getTenant: ApiClient['getTenant'] = async () => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN', 'WORKER');
    return clone(this.tenantOf(db, user));
  };
  updateTenantSettings: ApiClient['updateTenantSettings'] = async ({ subadminPermissions, ...input }) => {
    const { db, user } = await this.me('ADMIN');
    const t = this.tenantOf(db, user);
    Object.assign(t, input);
    if (subadminPermissions) t.settings = { ...t.settings, subadminPermissions };
    await this.persist();
    return clone(t);
  };
  cancelSubscription: ApiClient['cancelSubscription'] = async (reason) => {
    const { db, user } = await this.me('ADMIN');
    const t = this.tenantOf(db, user);
    t.cancelRequestedAt = now();
    t.cancelEffectiveAt = t.currentPeriodEndsAt ?? now();
    t.cancellationReason = reason?.trim() || null;
    await this.persist();
    return clone(t);
  };
  resumeSubscription: ApiClient['resumeSubscription'] = async () => {
    const { db, user } = await this.me('ADMIN');
    const t = this.tenantOf(db, user);
    t.cancelRequestedAt = null;
    t.cancelEffectiveAt = null;
    t.cancellationReason = null;
    await this.persist();
    return clone(t);
  };

  listUsers: ApiClient['listUsers'] = async () => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    return db.users.filter((u) => u.tenantId === user.tenantId).map(publicUser);
  };
  createUser: ApiClient['createUser'] = async (input) => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    if (user.role === 'SUBADMIN' && input.role !== 'WORKER') throw new ApiError('forbidden', 403);
    const tenant = this.tenantOf(db, user);
    const email = input.email.trim().toLowerCase();
    if (db.users.some((u) => u.email === email)) throw new ApiError('email_taken', 409);
    if (db.users.filter((u) => u.tenantId === tenant.id && u.isActive).length >= tenant.maxUsers) throw new ApiError('user_limit_reached', 409);
    const created: MockUser = {
      id: uuid(),
      tenantId: tenant.id,
      role: input.role,
      email,
      firstName: input.firstName,
      lastName: input.lastName,
      phone: input.phone ?? null,
      nationalId: input.nationalId ?? null,
      locale: input.locale,
      driverLicenseNumber: input.driverLicenseNumber ?? null,
      driverLicenseClass: input.driverLicenseClass ?? null,
      driverLicenseExpiresAt: input.driverLicenseExpiresAt ?? null,
      isActive: true,
      lastLoginAt: null,
      createdAt: now(),
      password: MOCK_PASSWORD,
    };
    db.users.push(created);
    db.emailPreferences[created.id] = { PRODUCT_UPDATES: true, MARKETING: false, ACTIVITY_DIGEST: true };
    await this.persist();
    return publicUser(created);
  };
  updateUser: ApiClient['updateUser'] = async (id, patch) => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    const target = db.users.find((u) => u.id === id && u.tenantId === user.tenantId);
    if (!target) throw new ApiError('not_found', 404);
    if (target.role === 'ADMIN' || (user.role === 'SUBADMIN' && target.role !== 'WORKER')) throw new ApiError('forbidden', 403);
    Object.assign(target, patch, patch.email ? { email: patch.email.trim().toLowerCase() } : {});
    await this.persist();
    return publicUser(target);
  };

  listVehicles: ApiClient['listVehicles'] = async () => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    return clone(db.vehicles.filter((v) => v.tenantId === user.tenantId && !v.archivedAt));
  };
  createVehicle: ApiClient['createVehicle'] = async ({ documents = [], ...input }) => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    const tenant = this.tenantOf(db, user);
    const identifier = input.identifier.trim().toUpperCase();
    if (db.vehicles.some((v) => v.tenantId === tenant.id && v.identifier === identifier && !v.archivedAt)) throw new ApiError('identifier_taken', 409);
    if (input.externalGpsId && db.vehicles.some((v) => v.externalGpsId === input.externalGpsId)) throw new ApiError('gps_id_taken', 409);
    if (db.vehicles.filter((v) => v.tenantId === tenant.id && !v.archivedAt).length >= tenant.maxVehicles) throw new ApiError('vehicle_limit_reached', 409);
    const id = uuid();
    const v: Vehicle = {
      id,
      tenantId: tenant.id,
      identifier,
      vin: input.vin ?? null,
      brand: input.brand,
      model: input.model,
      year: input.year,
      type: input.type,
      status: 'OPERATIONAL',
      color: input.color ?? null,
      currentOdometerKm: input.currentOdometerKm,
      odometerUpdatedAt: now(),
      fuelCapacityLiters: input.fuelCapacityLiters ?? null,
      externalGpsProvider: input.externalGpsProvider ?? null,
      externalGpsId: input.externalGpsId ?? null,
      lastKnownLatitude: null,
      lastKnownLongitude: null,
      lastKnownAt: null,
      defaultTemplateId: input.defaultTemplateId ?? null,
      notes: input.notes ?? null,
      archivedAt: null,
      documents: documents.map((d) => ({ ...d, id: uuid(), vehicleId: id })),
    };
    db.vehicles.push(v);
    await this.persist();
    return clone(v);
  };
  updateVehicle: ApiClient['updateVehicle'] = async (id, { documents, ...patch }) => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    const v = this.vehicleOf(db, user, id);
    if (patch.identifier) patch.identifier = patch.identifier.trim().toUpperCase();
    Object.assign(v, patch);
    if (documents) v.documents = documents.map((d) => ({ ...d, id: uuid(), vehicleId: id }));
    await this.persist();
    return clone(v);
  };
  archiveVehicle: ApiClient['archiveVehicle'] = async (id) => {
    const { db, user } = await this.me('ADMIN');
    const v = this.vehicleOf(db, user, id);
    v.archivedAt = now();
    db.assignments.filter((a) => a.vehicleId === id && !a.unassignedAt).forEach((a) => (a.unassignedAt = now()));
    await this.persist();
  };

  listAssignments: ApiClient['listAssignments'] = async () => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    const ids = new Set(db.vehicles.filter((v) => v.tenantId === user.tenantId).map((v) => v.id));
    return clone(db.assignments.filter((a) => ids.has(a.vehicleId) && !a.unassignedAt));
  };
  assignVehicle: ApiClient['assignVehicle'] = async ({ vehicleId, driverId, shiftLabel }) => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    this.vehicleOf(db, user, vehicleId);
    const driver = db.users.find((u) => u.id === driverId && u.tenantId === user.tenantId && u.role === 'WORKER');
    if (!driver) throw new ApiError('not_found', 404);
    if (db.assignments.some((a) => a.vehicleId === vehicleId && a.driverId === driverId && !a.unassignedAt)) throw new ApiError('already_assigned', 409);
    const a = { id: uuid(), vehicleId, driverId, shiftLabel: shiftLabel?.trim() || null, notes: null, assignedAt: now(), unassignedAt: null };
    db.assignments.push(a);
    await this.persist();
    return clone(a);
  };
  unassignVehicle: ApiClient['unassignVehicle'] = async (id) => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    const a = db.assignments.find((x) => x.id === id);
    if (!a) throw new ApiError('not_found', 404);
    this.vehicleOf(db, user, a.vehicleId);
    a.unassignedAt = now();
    await this.persist();
  };

  listTemplates: ApiClient['listTemplates'] = async (scope) => {
    const { db, user } = await this.me('SUPERADMIN', 'ADMIN', 'SUBADMIN');
    return clone(
      db.templates.filter((t) => (scope === 'global' ? t.tenantId === null : t.tenantId === user.tenantId) && t.status !== 'ARCHIVED'),
    );
  };
  getTemplate: ApiClient['getTemplate'] = async (id) => {
    const { db, user } = await this.me();
    const t = db.templates.find((x) => x.id === id);
    if (!t || !this.templateVisible(user, t)) throw new ApiError('not_found', 404);
    return clone(t);
  };
  private editableTemplate(db: MockDb, user: MockUser, id: string): ChecklistTemplate {
    const t = db.templates.find((x) => x.id === id);
    if (!t) throw new ApiError('not_found', 404);
    const own = user.role === 'SUPERADMIN' ? t.tenantId === null : t.tenantId === user.tenantId;
    if (!own) throw new ApiError('forbidden', 403);
    return t;
  }
  createTemplate: ApiClient['createTemplate'] = async (input) => {
    const { db, user } = await this.me('SUPERADMIN', 'ADMIN', 'SUBADMIN');
    const schema = templateSchema.safeParse(input.schema);
    if (!schema.success) throw new ApiError('invalid_template', 422, undefined, schema.error.issues);
    const t: ChecklistTemplate = {
      id: uuid(),
      tenantId: user.role === 'SUPERADMIN' ? null : user.tenantId,
      code: `CUSTOM_${Date.now().toString(36).toUpperCase()}`,
      name: input.name,
      description: input.description ?? null,
      kind: input.kind,
      vehicleTypes: input.vehicleTypes,
      status: 'DRAFT',
      version: 1,
      schema: schema.data,
      sourceTemplateId: null,
      publishedAt: null,
      updatedAt: now(),
    };
    db.templates.push(t);
    await this.persist();
    return clone(t);
  };
  updateTemplate: ApiClient['updateTemplate'] = async (id, input) => {
    const { db, user } = await this.me('SUPERADMIN', 'ADMIN', 'SUBADMIN');
    const t = this.editableTemplate(db, user, id);
    const schema = templateSchema.safeParse(input.schema);
    if (!schema.success) throw new ApiError('invalid_template', 422, undefined, schema.error.issues);
    Object.assign(t, input, { schema: schema.data, status: 'DRAFT', updatedAt: now() });
    await this.persist();
    return clone(t);
  };
  cloneTemplate: ApiClient['cloneTemplate'] = async (id) => {
    const { db, user } = await this.me('SUPERADMIN', 'ADMIN', 'SUBADMIN');
    const source = db.templates.find((x) => x.id === id);
    if (!source || !this.templateVisible(user, source)) throw new ApiError('not_found', 404);
    const t: ChecklistTemplate = {
      ...clone(source),
      id: uuid(),
      tenantId: user.role === 'SUPERADMIN' ? null : user.tenantId,
      code: `${source.code}_COPY_${Date.now().toString(36).toUpperCase()}`,
      name: `${source.name} (copia)`,
      status: 'DRAFT',
      version: 1,
      sourceTemplateId: source.id,
      publishedAt: null,
      updatedAt: now(),
    };
    db.templates.push(t);
    await this.persist();
    return clone(t);
  };
  publishTemplate: ApiClient['publishTemplate'] = async (id) => {
    const { db, user } = await this.me('SUPERADMIN', 'ADMIN', 'SUBADMIN');
    const t = this.editableTemplate(db, user, id);
    if (t.publishedAt) t.version += 1;
    t.status = 'PUBLISHED';
    t.publishedAt = now();
    t.updatedAt = now();
    await this.persist();
    return clone(t);
  };
  archiveTemplate: ApiClient['archiveTemplate'] = async (id) => {
    const { db, user } = await this.me('SUPERADMIN', 'ADMIN');
    const t = this.editableTemplate(db, user, id);
    t.status = 'ARCHIVED';
    await this.persist();
    return clone(t);
  };

  getCompanyKpis: ApiClient['getCompanyKpis'] = async () => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    const tenant = this.tenantOf(db, user);
    const vehicles = db.vehicles.filter((v) => v.tenantId === tenant.id && !v.archivedAt);
    const ids = new Set(vehicles.map((v) => v.id));
    const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: tenant.timezone }).format(new Date());
    const isToday = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tenant.timezone }).format(new Date(iso)) === todayKey;
    const checklistsToday = db.submissions.filter((s) => ids.has(s.vehicleId) && s.kind === 'PRE_TRIP' && isToday(s.start.timestampUtc));
    const assignedVehicles = new Set(db.assignments.filter((a) => ids.has(a.vehicleId) && !a.unassignedAt).map((a) => a.vehicleId));
    const checkedToday = new Set(checklistsToday.map((s) => s.vehicleId));
    const in30 = Date.now() + 30 * 86_400_000;
    const nameOf = (id: string) => {
      const u = db.users.find((x) => x.id === id);
      return u ? `${u.firstName} ${u.lastName}` : '—';
    };
    return {
      fleetTotal: vehicles.length,
      fleetOperational: vehicles.filter((v) => v.status === 'OPERATIONAL').length,
      fleetInRoute: vehicles.filter((v) => v.status === 'IN_ROUTE').length,
      fleetBlocked: vehicles.filter((v) => v.status === 'MAINTENANCE_REQUIRED' || v.status === 'IN_MAINTENANCE' || v.status === 'OUT_OF_SERVICE').length,
      checklistsToday: checklistsToday.length,
      pendingChecklistsToday: [...assignedVehicles].filter(
        (id) => !checkedToday.has(id) && vehicles.find((v) => v.id === id)?.status === 'OPERATIONAL',
      ).length,
      criticalAlertsOpen: db.alerts.filter(
        (a) => ids.has(a.vehicleId) && (a.severity === 'CRITICAL' || a.blocksVehicle) && a.status !== 'RESOLVED' && a.status !== 'DISMISSED',
      ).length,
      expiringDocuments: vehicles
        .flatMap((v) => v.documents.map((d) => ({ vehicleId: v.id, identifier: v.identifier, type: d.type, expiresAt: d.expiresAt })))
        .filter((d) => Date.parse(d.expiresAt) <= in30)
        .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt)),
      expiringLicenses: db.users
        .filter((u) => u.tenantId === tenant.id && u.role === 'WORKER' && u.driverLicenseExpiresAt && Date.parse(u.driverLicenseExpiresAt) <= in30)
        .map((u) => ({ driverId: u.id, name: `${u.firstName} ${u.lastName}`, expiresAt: u.driverLicenseExpiresAt! })),
      tripStartsToday: db.trips
        .filter((t) => ids.has(t.vehicleId) && isToday(t.startedAt))
        .map((t) => ({ ...clone(t), vehicleIdentifier: vehicles.find((v) => v.id === t.vehicleId)?.identifier ?? '—', driverName: nameOf(t.driverId) })),
    };
  };
  listAlerts: ApiClient['listAlerts'] = async (filter) => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    const ids = new Set(db.vehicles.filter((v) => v.tenantId === user.tenantId).map((v) => v.id));
    return clone(
      db.alerts
        .filter((a) => ids.has(a.vehicleId) && (!filter?.status?.length || filter.status.includes(a.status)))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    );
  };
  updateAlert: ApiClient['updateAlert'] = async (id, input) => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    const a = db.alerts.find((x) => x.id === id);
    if (!a) throw new ApiError('not_found', 404);
    const v = this.vehicleOf(db, user, a.vehicleId);
    a.status = input.status;
    if (input.status === 'ACKNOWLEDGED' && !a.acknowledgedAt) a.acknowledgedAt = now();
    if (input.status === 'RESOLVED' || input.status === 'DISMISSED') {
      a.resolvedAt = now();
      a.resolutionNotes = input.resolutionNotes ?? null;
    }
    this.recomputeVehicleStatus(db, v);
    await this.persist();
    return clone(a);
  };
  listSubmissions: ApiClient['listSubmissions'] = async (filter = {}) => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN', 'WORKER');
    const ids = new Set(db.vehicles.filter((v) => v.tenantId === user.tenantId).map((v) => v.id));
    const items = db.submissions
      .filter(
        (s) =>
          ids.has(s.vehicleId) &&
          (user.role !== 'WORKER' || s.driverId === user.id) &&
          (!filter.mine || s.driverId === user.id) &&
          (!filter.vehicleId || s.vehicleId === filter.vehicleId) &&
          (!filter.driverId || s.driverId === filter.driverId),
      )
      .sort((a, b) => b.start.timestampUtc.localeCompare(a.start.timestampUtc));
    return { items: clone(items.slice(0, filter.limit ?? 100)), total: items.length };
  };

  // --- Trabajador -------------------------------------------------------------------------------
  getWorkerHome: ApiClient['getWorkerHome'] = async () => {
    const { db, user } = await this.me('WORKER');
    const mine = db.assignments.filter((a) => a.driverId === user.id && !a.unassignedAt);
    const vehicles = mine
      .map((a) => {
        const v = db.vehicles.find((x) => x.id === a.vehicleId && !x.archivedAt);
        if (!v) return null;
        const tpl = db.templates.find((t) => t.id === v.defaultTemplateId && t.status === 'PUBLISHED') ?? null;
        return { ...clone(v), shiftLabel: a.shiftLabel, template: tpl ? clone(tpl) : null, lastOdometerKm: v.currentOdometerKm };
      })
      .filter((v): v is NonNullable<typeof v> => v !== null);
    const trip = db.trips.find((t) => t.driverId === user.id && t.status === 'IN_PROGRESS');
    return {
      vehicles,
      activeTrip: trip ? { ...clone(trip), vehicleIdentifier: db.vehicles.find((v) => v.id === trip.vehicleId)?.identifier ?? '—' } : null,
    };
  };

  submitChecklist: ApiClient['submitChecklist'] = async (input) => {
    const { db, user } = await this.me('WORKER');
    // Idempotencia: reenvíos de la cola offline devuelven el mismo resultado
    const existing = db.submissions.find((s) => s.clientSubmissionId === input.clientSubmissionId);
    const vehicle = this.vehicleOf(db, user, input.vehicleId);
    if (existing) {
      return {
        submission: clone(existing),
        vehicleStatus: vehicle.status,
        trip: clone(db.trips.find((t) => t.preTripSubmissionId === existing.id || t.postTripSubmissionId === existing.id) ?? null),
        alert: clone(db.alerts.find((a) => a.submissionId === existing.id) ?? null),
      };
    }
    if (!db.assignments.some((a) => a.vehicleId === vehicle.id && a.driverId === user.id && !a.unassignedAt)) throw new ApiError('vehicle_not_assigned', 403);
    const tpl = db.templates.find((t) => t.id === input.templateId);
    if (!tpl) throw new ApiError('not_found', 404);

    // Se valida contra la versión que el conductor vio (puede haber cambiado mientras estaba offline)
    const errors = validateAnswers(tpl.schema, input.answers, { lastOdometerKm: vehicle.currentOdometerKm });
    if (Object.keys(errors).length) throw new ApiError('invalid_answers', 422, undefined, errors);

    let trip: Trip | null = null;
    if (input.kind === 'PRE_TRIP') {
      if (vehicle.status === 'MAINTENANCE_REQUIRED' || vehicle.status === 'IN_MAINTENANCE' || vehicle.status === 'OUT_OF_SERVICE') {
        throw new ApiError('vehicle_blocked', 409);
      }
      if (db.trips.some((t) => t.status === 'IN_PROGRESS' && (t.vehicleId === vehicle.id || t.driverId === user.id))) {
        throw new ApiError('trip_already_in_progress', 409);
      }
    }

    const evaluation = evaluateSubmission(tpl.schema, input.answers);
    const id = uuid();
    const distance =
      vehicle.lastKnownLatitude !== null && vehicle.lastKnownLongitude !== null
        ? haversineM(input.start.latitude, input.start.longitude, vehicle.lastKnownLatitude, vehicle.lastKnownLongitude)
        : null;
    const submission = {
      id,
      templateId: tpl.id,
      templateVersion: input.templateVersion,
      templateName: tpl.name,
      vehicleId: vehicle.id,
      driverId: user.id,
      kind: input.kind,
      status: evaluation.status,
      answers: clone(input.answers),
      odometerKm: evaluation.odometerKm,
      fuelLevelPercent: evaluation.fuelLevelPercent,
      nonCompliantCount: evaluation.nonCompliantCount,
      criticalFailCount: evaluation.criticalFailCount,
      start: { ...input.start, address: input.start.address ?? (await this.reverseGeocodeSync(input.start.latitude, input.start.longitude)) },
      end: { ...input.end, address: input.end.address ?? (await this.reverseGeocodeSync(input.end.latitude, input.end.longitude)) },
      phoneToVehicleDistanceM: distance,
      clientSubmissionId: input.clientSubmissionId,
      capturedOffline: input.capturedOffline,
      syncedAt: now(),
      reviewedById: null,
      reviewedAt: null,
    };
    db.submissions.push(submission);
    if (evaluation.odometerKm !== null && evaluation.odometerKm > vehicle.currentOdometerKm) {
      vehicle.currentOdometerKm = evaluation.odometerKm;
      vehicle.odometerUpdatedAt = now();
    }

    let alert: MaintenanceAlert | null = null;
    if (evaluation.nonCompliantCount > 0) {
      const labels = new Map([...iterateQuestions(tpl.schema)].map(({ question }) => [question.id, question.label.es ?? question.label.en ?? question.id]));
      const critical = evaluation.criticalFailCount > 0;
      alert = {
        id: uuid(),
        vehicleId: vehicle.id,
        submissionId: id,
        tripId: input.tripId ?? null,
        source: critical ? 'CRITICAL_CHECKLIST_FAILURE' : 'CHECKLIST_OBSERVATION',
        severity: critical ? 'CRITICAL' : 'MEDIUM',
        status: 'OPEN',
        title: critical ? `Falla crítica en ${vehicle.identifier}: vehículo bloqueado` : `Observaciones en checklist de ${vehicle.identifier}`,
        description: evaluation.failedItems.map((f) => `${labels.get(f.questionId)}: ${f.comment ?? ''}`).join('\n'),
        failedItems: evaluation.failedItems.map((f) => ({ questionId: f.questionId, label: labels.get(f.questionId) ?? f.questionId, comment: f.comment })),
        blocksVehicle: critical,
        reportedById: user.id,
        acknowledgedAt: null,
        resolvedAt: null,
        resolutionNotes: null,
        createdAt: now(),
      };
      db.alerts.push(alert);
    }

    if (input.kind === 'PRE_TRIP' && evaluation.status !== 'REJECTED_CRITICAL') {
      trip = {
        id: uuid(),
        vehicleId: vehicle.id,
        driverId: user.id,
        preTripSubmissionId: id,
        postTripSubmissionId: null,
        status: 'IN_PROGRESS',
        startedAt: input.end.timestampUtc,
        startLatitude: input.end.latitude,
        startLongitude: input.end.longitude,
        startAddress: submission.end.address,
        startOdometerKm: evaluation.odometerKm ?? vehicle.currentOdometerKm,
        endedAt: null,
        endOdometerKm: null,
      };
      db.trips.push(trip);
    }
    if (input.kind === 'POST_TRIP' && input.tripId) {
      const open = db.trips.find((t) => t.id === input.tripId && t.driverId === user.id && t.status === 'IN_PROGRESS');
      if (open) {
        open.status = 'COMPLETED';
        open.postTripSubmissionId = id;
        open.endedAt = input.end.timestampUtc;
        open.endOdometerKm = evaluation.odometerKm ?? vehicle.currentOdometerKm;
        trip = open;
      }
    }
    this.recomputeVehicleStatus(db, vehicle);
    await this.persist();
    return { submission: clone(submission), vehicleStatus: vehicle.status, trip: clone(trip), alert: clone(alert) };
  };

  endTrip: ApiClient['endTrip'] = async ({ tripId, odometerKm, end }) => {
    const { db, user } = await this.me('WORKER');
    const trip = db.trips.find((t) => t.id === tripId && t.driverId === user.id);
    if (!trip) throw new ApiError('not_found', 404);
    if (trip.status !== 'IN_PROGRESS') return clone(trip);
    if (odometerKm < trip.startOdometerKm) throw new ApiError('odometer_below_start', 422);
    const vehicle = this.vehicleOf(db, user, trip.vehicleId);
    trip.status = 'COMPLETED';
    trip.endedAt = end.timestampUtc;
    trip.endOdometerKm = odometerKm;
    if (odometerKm > vehicle.currentOdometerKm) {
      vehicle.currentOdometerKm = odometerKm;
      vehicle.odometerUpdatedAt = now();
    }
    this.recomputeVehicleStatus(db, vehicle);
    await this.persist();
    return clone(trip);
  };

  reportIncident: ApiClient['reportIncident'] = async (input) => {
    const { db, user } = await this.me('WORKER');
    const dup = db.alerts.find((a) => a.id === input.clientIncidentId);
    if (dup) return clone(dup);
    const vehicle = this.vehicleOf(db, user, input.vehicleId);
    const alert: MaintenanceAlert = {
      id: input.clientIncidentId,
      vehicleId: vehicle.id,
      submissionId: null,
      tripId: input.tripId ?? null,
      source: 'ROUTE_INCIDENT',
      severity: input.severity,
      status: 'OPEN',
      title: input.title,
      description: input.description + (input.location?.address ? `\n📍 ${input.location.address}` : ''),
      failedItems: null,
      blocksVehicle: input.blocksVehicle,
      reportedById: user.id,
      acknowledgedAt: null,
      resolvedAt: null,
      resolutionNotes: null,
      createdAt: now(),
    };
    db.alerts.push(alert);
    this.recomputeVehicleStatus(db, vehicle);
    await this.persist();
    return clone(alert);
  };

  // --- Archivos y geo ------------------------------------------------------------------------------
  uploadFile: ApiClient['uploadFile'] = async (file, kind) => {
    const db = await this.tick();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    const key = `${kind.toLowerCase()}/${uuid()}`;
    db.files[key] = dataUrl;
    await this.persist();
    return { key };
  };
  fileUrl: ApiClient['fileUrl'] = async (key) => {
    const db = await this.load();
    if (key.startsWith('demo/')) return `/${key}`;
    return db.files[key] ?? null;
  };
  private async reverseGeocodeSync(lat: number, lng: number): Promise<string> {
    return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  }
  reverseGeocode: ApiClient['reverseGeocode'] = async (lat, lng) => {
    await sleep(LATENCY_MS);
    // El mock no consulta servicios externos: devuelve coordenadas legibles.
    return this.reverseGeocodeSync(lat, lng);
  };

  /** Solo para la demo: vuelve a los datos iniciales. */
  async resetDemo(): Promise<void> {
    this.db = createSeedDb();
    await this.persist();
  }
}

function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}
