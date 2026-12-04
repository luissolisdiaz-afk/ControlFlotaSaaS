import type { AuditAction } from '@audit/audit-actions';
import { checklistDay, checklistRulesOf, MAX_HOLIDAYS, pendingChecklists, type VehicleActivity } from '@contract/daily-requirement';
import { addDays, MAX_CALENDAR_DATES, MAX_FUTURE_DAYS, planImport, resolveScheduleMode, type ImportRowStatus } from '@contract/operating-dates';
import { iterateQuestions, templateSchema } from '@/lib/checklist/types';
import { evaluateSubmission, validateAnswers } from '@/lib/checklist/rules';
import { kv } from '@/lib/storage';
import { createZip } from '@/lib/zip';
import { ApiError, NetworkError, type ApiClient } from '../client';
import { DEFAULT_GPS_RULES, PAYMENT_METHODS, SUBADMIN_PERMISSIONS } from '../types';
import type {
  AuditLogEntry,
  AuthSession,
  EffectiveAccess,
  Substitution,
  SubstitutionStatus,
  ChecklistTemplate,
  EmailCategory,
  GpsAutoLinkResult,
  GpsIntegration,
  LegalDocumentRef,
  MaintenanceAlert,
  SubadminPermission,
  Tenant,
  TenantWithUsage,
  Trip,
  User,
  UserRole,
  Vehicle,
} from '../types';
import { MockExpenses } from './expenses-mock';
import { MockRenewals } from './renewals-mock';
import { MockPayments } from './payments-mock';
import { MockLeaves } from './leaves-mock';
import { MockMaintenances } from './maintenances-mock';
import { CURRENT_TERMS_VERSION, MOCK_PASSWORD, PLACES, createSeedDb, type MockDb, type MockSubstitution, type MockUser } from './seed-data';
import { MockSupport, platformPermissionsOf } from './support-mock';
import { PRO_FEATURES, effectiveFeatures, planIncludes, hasFeature, type ApprovalKind, type ProFeature } from '../types';

/** Datos demo guardados antes de `plan.features`: lo que traía cada plan. */
const DEFAULT_PLAN_FEATURES: Record<string, string[]> = { professional: [...PRO_FEATURES], enterprise: [...PRO_FEATURES] };
import { MockReporting } from './reporting-mock';
import { MockScoring } from './scoring-mock';
import { MockKpis } from './kpis-mock';

const DB_KEY = 'cf_mock_db';
const SESSION_KEY = 'cf_mock_session';
const LATENCY_MS = 180;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();
const clone = <T>(v: T): T => structuredClone(v);

const LEGAL_REQUIRED: LegalDocumentRef[] = [
  { type: 'TERMS_OF_SERVICE', version: CURRENT_TERMS_VERSION },
  { type: 'PRIVACY_POLICY', version: CURRENT_TERMS_VERSION },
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
  /** Facturas de gastos (archivo aparte para no mezclar con el resto del mock). */
  private readonly expenses = new MockExpenses({
    me: (...roles) => this.me(...roles),
    persist: () => this.persist(),
    visibleVehicleIds: (db, user) => this.visibleVehicleIds(db, user),
    driverScope: (db, user) => this.accessOf(db, user).driverScope,
  });
  /** Claves de la API de reportes (Power BI). */
  private readonly reporting = new MockReporting({ me: (...roles) => this.me(...roles), persist: () => this.persist(), permissions: (db, user) => this.permissionsOf(db, user) });

  /** Evaluación de conductores: eventos de manejo, multas y puntaje. */
  private readonly scoring = new MockScoring({
    me: (...roles) => this.me(...roles),
    persist: () => this.persist(),
    access: (db, user) => this.accessOf(db, user),
    audit: (db, user, entry) => this.audit(db, user, entry),
  });

  /** KPI de supervisores: constructor, metas y dashboards. */
  private readonly kpis = new MockKpis({
    me: (...roles) => this.me(...roles),
    persist: () => this.persist(),
    audit: (db, user, entry) => this.audit(db, user, entry),
  });

  /** Renovaciones de documentos que suben los conductores (revisión técnica, gases…). */
  private readonly renewals = new MockRenewals({
    me: (...roles) => this.me(...roles),
    persist: () => this.persist(),
    visibleVehicleIds: (db, user) => this.visibleVehicleIds(db, user),
    permissions: (db, user) => this.permissionsOf(db, user),
    today: (db, tenantId) => this.todayOf(db, tenantId),
    audit: (db, user, entry) => this.audit(db, user, entry),
  });

  /** Portal de pago: comprobantes por confirmar y datos bancarios. */
  private readonly payments = new MockPayments({
    me: (...roles) => this.me(...roles),
    meBilling: () => this.me({ allowSuspended: true }, 'ADMIN'),
    persist: () => this.persist(),
    today: (db, tenantId) => this.todayOf(db, tenantId),
  });
  /** Panel del dueño: staff, tickets, usuarios de empresas y cuenta. */
  private readonly support = new MockSupport({ me: (...roles) => this.me(...roles), persist: () => this.persist(), publicUser });
  /** Vacaciones y licencias médicas de conductores y supervisores. */
  private readonly leaves = new MockLeaves({
    me: (...roles) => this.me(...roles),
    persist: () => this.persist(),
    access: (db, user) => this.accessOf(db, user),
    today: (db, tenantId) => this.todayOf(db, tenantId),
    audit: (db, user, entry) => this.audit(db, user, entry),
  });

  /** Historial de mantenciones del vehículo (taller, vuelta y cambios autorizados por el gerente). */
  private readonly maintenances = new MockMaintenances({
    me: (...roles) => this.me(...roles),
    persist: () => this.persist(),
    access: (db, user) => this.accessOf(db, user),
    visibleVehicleIds: (db, user) => this.visibleVehicleIds(db, user),
    today: (db, tenantId) => this.todayOf(db, tenantId),
    audit: (db, user, entry) => this.audit(db, user, entry),
  });

  // --- Infraestructura -----------------------------------------------------------------
  private async load(): Promise<MockDb> {
    if (!this.db) {
      const stored = await kv.get<MockDb>(DB_KEY);
      this.db = stored?.version === 10 ? stored : createSeedDb();
      if (!stored || stored.version !== 10) await this.persist();
      // Demos guardadas antes de los grupos B2B.
      this.db.vehicleGroups ??= [];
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
  private async me(...args: (UserRole | { allowSuspended: true })[]): Promise<{ db: MockDb; user: MockUser }> {
    const allowSuspended = args.some((a) => typeof a === 'object');
    const roles = args.filter((a): a is UserRole => typeof a === 'string');
    const db = await this.tick();
    if (!this.sessionUserId) this.sessionUserId = await kv.get<string>(SESSION_KEY);
    const user = db.users.find((u) => u.id === this.sessionUserId && u.isActive);
    if (!user) throw new ApiError('unauthorized', 401);
    if (roles.length && !roles.includes(user.role)) throw new ApiError('forbidden', 403);
    if (user.tenantId) {
      const tenant = db.tenants.find((t) => t.id === user.tenantId);
      // Como la API: con la empresa suspendida, su Admin solo usa el portal de pago.
      const billingOnly = allowSuspended && tenant?.status === 'SUSPENDED' && user.role === 'ADMIN';
      if (!tenant || (tenant.status === 'SUSPENDED' && !billingOnly) || tenant.status === 'CANCELLED') throw new ApiError('tenant_suspended', 403);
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
      tenant: user.tenantId ? clone(this.withFeatures(db, this.tenantOf(db, user))) : null,
      pendingLegal: this.pendingLegal(db, user.id),
      access: this.accessOf(db, user),
      platformPermissions: platformPermissionsOf(user),
    };
  }
  /** Fecha local de hoy (YYYY-MM-DD) en la zona horaria de la empresa. */
  private todayOf(db: MockDb, tenantId: string): string {
    const tz = db.tenants.find((t) => t.id === tenantId)?.timezone ?? 'UTC';
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  }
  private substitutionStatus(s: MockSubstitution, today: string): SubstitutionStatus {
    if (s.cancelledAt) return 'CANCELLED';
    if (s.startsOn > today) return 'SCHEDULED';
    if (s.endsOn < today) return 'FINISHED';
    return 'ACTIVE';
  }
  /**
   * Permisos y alcance efectivos, igual que la API: el supervisor suma lo del titular al que
   * reemplaza hoy (modo vacaciones). Al terminar el periodo deja de aplicar solo.
   */
  private accessOf(db: MockDb, user: MockUser): EffectiveAccess {
    if (user.role !== 'SUBADMIN' || !user.tenantId) {
      return { permissions: user.role === 'ADMIN' ? [...SUBADMIN_PERMISSIONS] : [], vehicleScope: null, driverScope: null, groupScope: null, coveringFor: [] };
    }
    const defaults = this.tenantOf(db, user).settings.subadminPermissions ?? [];
    const today = this.todayOf(db, user.tenantId);
    const covering = db.substitutions
      .filter((s) => s.tenantId === user.tenantId && s.substituteId === user.id && this.substitutionStatus(s, today) === 'ACTIVE')
      .map((s) => ({ s, absent: db.users.find((u) => u.id === s.absentId && u.isActive && u.role === 'SUBADMIN') }))
      .filter((x): x is { s: MockSubstitution; absent: MockUser } => !!x.absent);
    const owners = [user, ...covering.map((c) => c.absent)];
    const merge = (scopes: (string[] | null)[]) => (scopes.some((x) => x === null) ? null : [...new Set(scopes.flat() as string[])]);
    // Igual que la API: con grupos, ve los vehículos de esos grupos más los asignados uno a uno.
    const vehiclesOf = (o: MockUser): string[] | null => {
      if (!o.groupScope) return o.vehicleScope;
      const inGroups = db.vehicles.filter((v) => v.tenantId === user.tenantId && v.groupId && o.groupScope!.includes(v.groupId)).map((v) => v.id);
      return [...new Set([...(o.vehicleScope ?? []), ...inGroups])];
    };
    return {
      permissions: [...new Set(owners.flatMap((o) => o.permissions ?? defaults))],
      vehicleScope: merge(owners.map(vehiclesOf)),
      groupScope: merge(owners.map((o) => o.groupScope ?? null)),
      driverScope: merge(owners.map((o) => o.driverScope ?? null)),
      coveringFor: covering.map(({ s, absent }) => ({ substitutionId: s.id, kind: s.kind, userId: absent.id, name: `${absent.firstName} ${absent.lastName}`, endsOn: s.endsOn })),
    };
  }
  private canSeeDriver(db: MockDb, user: MockUser, driverId: string): boolean {
    const scope = this.accessOf(db, user).driverScope;
    return !scope || scope.includes(driverId);
  }
  private audit(db: MockDb, user: MockUser, entry: Pick<AuditLogEntry, 'entityType' | 'entityId' | 'data'> & { action: AuditAction }): void {
    db.auditLogs.unshift({ ...entry, id: uuid(), tenantId: user.tenantId!, actorId: user.id, actorName: `${user.firstName} ${user.lastName}`, createdAt: now() });
  }
  private publicSubstitution(db: MockDb, s: MockSubstitution): Substitution {
    const nameOf = (id: string | null) => {
      const u = id ? db.users.find((x) => x.id === id) : undefined;
      return u ? `${u.firstName} ${u.lastName}` : null;
    };
    return {
      id: s.id,
      kind: s.kind,
      absentId: s.absentId,
      absentName: nameOf(s.absentId) ?? '—',
      substituteId: s.substituteId,
      substituteName: nameOf(s.substituteId) ?? '—',
      startsOn: s.startsOn,
      endsOn: s.endsOn,
      reason: s.reason,
      status: this.substitutionStatus(s, this.todayOf(db, s.tenantId)),
      createdByName: nameOf(s.createdById),
      createdAt: s.createdAt,
      cancelledAt: s.cancelledAt,
      cancelledByName: nameOf(s.cancelledById),
    };
  }
  /** Empresa con sus funciones Pro efectivas (plan + excepciones del dueño), como la API. */
  private withFeatures(db: MockDb, t: Tenant): Tenant {
    const plan = db.plans.find((p) => p.code === t.plan);
    return { ...t, featureOverrides: t.featureOverrides ?? {}, features: effectiveFeatures(plan?.features ?? DEFAULT_PLAN_FEATURES[t.plan], t.featureOverrides) };
  }
  /** Guarda solo lo que difiere del plan. */
  private normalizeOverrides(db: MockDb, planCode: string, wanted: Partial<Record<ProFeature, boolean>>) {
    const planFeatures = db.plans.find((p) => p.code === planCode)?.features ?? [];
    const out: Partial<Record<ProFeature, boolean>> = {};
    for (const f of PRO_FEATURES) if (typeof wanted[f] === 'boolean' && wanted[f] !== planIncludes(planFeatures, f)) out[f] = wanted[f];
    return out;
  }

  private usage(db: MockDb, t: Tenant): TenantWithUsage {
    const since = Date.now() - 30 * 86_400_000;
    return {
      ...clone(this.withFeatures(db, t)),
      vehicleCount: db.vehicles.filter((v) => v.tenantId === t.id && !v.archivedAt).length,
      userCount: db.users.filter((u) => u.tenantId === t.id && u.isActive).length,
      demoDaysLeft: t.status === 'TRIAL' && t.trialEndsAt ? Math.max(0, Math.ceil((Date.parse(t.trialEndsAt) - Date.now()) / 86_400_000)) : null,
      admin: (() => {
        const a = db.users.find((u) => u.tenantId === t.id && u.role === 'ADMIN');
        return a ? { id: a.id, email: a.email, firstName: a.firstName, lastName: a.lastName, phone: a.phone, isActive: a.isActive, lastLoginAt: a.lastLoginAt } : null;
      })(),
      submissionsLast30d: db.submissions.filter((s) => {
        const v = db.vehicles.find((x) => x.id === s.vehicleId);
        return v?.tenantId === t.id && Date.parse(s.syncedAt) >= since;
      }).length,
    };
  }
  private vehicleOf(db: MockDb, user: MockUser, id: string): Vehicle {
    const v = db.vehicles.find((x) => x.id === id && x.tenantId === user.tenantId);
    if (!v || !this.visibleVehicleIds(db, user).has(v.id)) throw new ApiError('not_found', 404);
    return v;
  }
  /** Vehículos que el usuario puede ver: los de su empresa y, si es supervisor con alcance, solo esos. */
  private visibleVehicleIds(db: MockDb, user: MockUser): Set<string> {
    const scope = this.accessOf(db, user).vehicleScope;
    return new Set(db.vehicles.filter((v) => v.tenantId === user.tenantId && (!scope || scope.includes(v.id))).map((v) => v.id));
  }
  private permissionsOf(db: MockDb, user: MockUser): SubadminPermission[] {
    return this.accessOf(db, user).permissions;
  }
  /** Los Admin pueden todo; los supervisores solo lo que les dieron. */
  private requirePermission(db: MockDb, user: MockUser, p: SubadminPermission): void {
    if (user.role === 'SUBADMIN' && !this.permissionsOf(db, user).includes(p)) throw new ApiError('forbidden', 403);
  }
  private publicGps(db: MockDb, g: MockDb['gpsIntegrations'][number]): GpsIntegration {
    const { tenantId: _t, ...rest } = g;
    return { ...clone(rest), deviceCount: (db.gpsDevices[g.id] ?? []).length };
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
  /** La demo en el navegador no tiene un Traccar detrás. */
  loginWithTraccar: ApiClient['loginWithTraccar'] = async () => {
    throw new ApiError('traccar_sso_disabled', 404);
  };

  login: ApiClient['login'] = async ({ email, password }) => {
    const db = await this.tick();
    const user = db.users.find((u) => u.email === email.trim().toLowerCase());
    if (!user || user.password !== password || !user.isActive) throw new ApiError('invalid_credentials', 401);
    if (user.tenantId) {
      const t = this.tenantOf(db, user);
      if (t.status === 'SUSPENDED' && user.role !== 'ADMIN') throw new ApiError('tenant_suspended', 403);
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
      const { db, user } = await this.me({ allowSuspended: true });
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
    const { db } = await this.me('SUPERADMIN', 'STAFF');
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
      status: input.kind === 'DEMO' ? 'TRIAL' : 'ACTIVE',
      plan: input.plan,
      maxVehicles: input.maxVehicles,
      maxUsers: input.maxUsers,
      defaultLocale: input.defaultLocale,
      timezone: input.timezone,
      distanceUnit: input.distanceUnit,
      volumeUnit: input.volumeUnit,
      vehicleIdentifierLabel: input.vehicleIdentifierLabel,
      settings: {},
      // Como la API: tarifa = precio base del plan (sin vehículos aún)
      monthlyFee: db.plans.find((p) => p.code === (input.planCode ?? input.plan))?.monthlyPrice ?? 0,
      currency: db.plans.find((p) => p.code === (input.planCode ?? input.plan))?.currency ?? 'USD',
      suspendedAt: null,
      suspendedReason: null,
      trialEndsAt: input.kind === 'DEMO' ? new Date(Date.now() + (input.demoDays ?? 14) * 86_400_000).toISOString() : null,
      currentPeriodEndsAt: null,
      cancelRequestedAt: null,
      cancelEffectiveAt: null,
      cancellationReason: null,
      cancelledAt: null,
      createdAt: now(),
      featureOverrides: this.normalizeOverrides(db, input.plan, input.features ?? {}),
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
      phone: input.adminPhone ?? null,
      nationalId: null,
      locale: input.defaultLocale,
      driverLicenseNumber: null,
      driverLicenseClass: null,
      driverLicenseExpiresAt: null,
      isActive: true,
      lastLoginAt: null,
      createdAt: now(),
      password: MOCK_PASSWORD,
      permissions: null,
      vehicleScope: null,
      driverScope: null,
    });
    await this.persist();
    return this.usage(db, tenant);
  };
  updateTenant: ApiClient['updateTenant'] = async (id, patch) => {
    const { db } = await this.me('SUPERADMIN');
    const t = db.tenants.find((x) => x.id === id);
    if (!t) throw new ApiError('not_found', 404);
    const { kind, demoDays, features, ...fields } = patch;
    Object.assign(t, fields);
    if (features !== undefined || fields.plan) t.featureOverrides = this.normalizeOverrides(db, t.plan, features ?? t.featureOverrides ?? {});
    if (kind === 'DEMO' || (kind === undefined && t.status === 'TRIAL' && demoDays)) {
      t.status = 'TRIAL';
      t.trialEndsAt = new Date(Date.now() + (demoDays ?? 14) * 86_400_000).toISOString();
    } else if (kind === 'PLAN' && t.status === 'TRIAL') {
      t.status = 'ACTIVE';
      t.trialEndsAt = null;
    }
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

  getSmtpSettings: ApiClient['getSmtpSettings'] = async () => {
    const { db } = await this.me('SUPERADMIN');
    if (!db.smtp) return null;
    const { password, ...rest } = db.smtp;
    return { ...clone(rest), hasPassword: !!password };
  };
  saveSmtpSettings: ApiClient['saveSmtpSettings'] = async ({ password, ...input }) => {
    const { db } = await this.me('SUPERADMIN');
    if (!input.host.trim() || !input.fromEmail.includes('@') || !(input.port > 0 && input.port < 65536)) throw new ApiError('validation_error', 400);
    db.smtp = {
      ...input,
      host: input.host.trim(),
      username: input.username?.trim() || null,
      replyTo: input.replyTo?.trim() || null,
      password: password === undefined ? (db.smtp?.password ?? null) : password,
    };
    await this.persist();
    return (await this.getSmtpSettings())!;
  };
  testSmtp: ApiClient['testSmtp'] = async (to) => {
    const { db } = await this.me('SUPERADMIN');
    if (!db.smtp) throw new ApiError('smtp_not_configured', 409);
    if (!to.includes('@')) throw new ApiError('validation_error', 400);
    // Modo demo: no envía nada. Un host con "fail" simula el error del servidor
    if (db.smtp.host.includes('fail')) throw new ApiError('smtp_error', 502, '535 5.7.8 Authentication failed');
    return { ok: true };
  };
  getWhatsappSettings: ApiClient['getWhatsappSettings'] = async () => {
    const { db } = await this.me('SUPERADMIN');
    if (!db.whatsapp) return null;
    const { apiKey, ...rest } = db.whatsapp;
    return { ...clone(rest), hasApiKey: !!apiKey };
  };
  saveWhatsappSettings: ApiClient['saveWhatsappSettings'] = async ({ apiKey, ...input }) => {
    const { db } = await this.me('SUPERADMIN');
    if (!input.baseUrl.startsWith('https://') || !input.instance.trim()) throw new ApiError('validation_error', 400);
    db.whatsapp = { ...input, instance: input.instance.trim(), apiKey: apiKey?.trim() || db.whatsapp?.apiKey || null };
    await this.persist();
    return (await this.getWhatsappSettings())!;
  };
  testWhatsapp: ApiClient['testWhatsapp'] = async () => {
    const { db } = await this.me('SUPERADMIN');
    if (!db.whatsapp?.apiKey) throw new ApiError('whatsapp_not_configured', 409);
    return { ok: true, state: 'open' };
  };

  listPlans: ApiClient['listPlans'] = async () => {
    const { db } = await this.me('SUPERADMIN');
    return clone(db.plans.filter((p) => p.isActive));
  };
  private refreshOverdue(db: MockDb): void {
    const t = Date.now();
    for (const i of db.invoices) i.overdue = i.status === 'ISSUED' && !!i.dueAt && Date.parse(i.dueAt) < t;
  }
  getBillingSummary: ApiClient['getBillingSummary'] = async () => {
    const { db } = await this.me('SUPERADMIN');
    this.refreshOverdue(db);
    const currencies = [...new Set(db.invoices.map((i) => i.currency))];
    const thisMonth = new Date().toISOString().slice(0, 7);
    const months: string[] = [];
    for (let m = 5; m >= 0; m--) {
      const d = new Date();
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() - m);
      months.push(d.toISOString().slice(0, 7));
    }
    const live = db.invoices.filter((i) => i.status !== 'VOID' && i.status !== 'DRAFT');
    const byCurrency = currencies.map((currency) => {
      const inv = live.filter((i) => i.currency === currency);
      const overdueInv = inv.filter((i) => i.overdue);
      return {
        currency,
        mrr: db.tenants.filter((t) => t.status === 'ACTIVE' && t.currency === currency).reduce((a, t) => a + t.monthlyFee, 0),
        revenueThisMonth: inv.filter((i) => i.paidAt?.slice(0, 7) === thisMonth).reduce((a, i) => a + i.amountPaid, 0),
        revenueByMonth: months.map((month) => ({
          month,
          amount: inv.filter((i) => i.period === month).reduce((a, i) => a + i.amountPaid, 0),
          pending: inv.filter((i) => i.period === month).reduce((a, i) => a + i.balance, 0),
        })),
        receivable: inv.reduce((a, i) => a + i.balance, 0),
        overdue: overdueInv.reduce((a, i) => a + i.balance, 0),
        overdueInvoices: overdueInv.length,
        overdueTenants: new Set(overdueInv.map((i) => i.tenantId)).size,
      };
    });
    const debt = new Map<string, { tenantId: string; tenantName: string; currency: string; balance: number; oldestDueAt: string }>();
    for (const i of live.filter((x) => x.balance > 0)) {
      const d = debt.get(i.tenantId) ?? { tenantId: i.tenantId, tenantName: i.tenantName, currency: i.currency, balance: 0, oldestDueAt: i.dueAt ?? i.periodEnd };
      d.balance += i.balance;
      if (i.dueAt && i.dueAt < d.oldestDueAt) d.oldestDueAt = i.dueAt;
      debt.set(i.tenantId, d);
    }
    const invoicesByStatus = { DRAFT: 0, ISSUED: 0, PAID: 0, VOID: 0 };
    for (const i of db.invoices) invoicesByStatus[i.status]++;
    return { byCurrency, topDebtors: [...debt.values()].sort((a, b) => b.balance - a.balance), invoicesByStatus, pendingPaymentProofs: this.payments.pendingCount(db) };
  };
  listInvoices: ApiClient['listInvoices'] = async (filter = {}) => {
    const { db } = await this.me('SUPERADMIN');
    this.refreshOverdue(db);
    const items = db.invoices
      .filter(
        (i) =>
          (!filter.status?.length || filter.status.includes(i.status)) &&
          (filter.overdue === undefined || i.overdue === filter.overdue) &&
          (!filter.tenantId || i.tenantId === filter.tenantId),
      )
      .sort((a, b) => b.period.localeCompare(a.period) || a.tenantName.localeCompare(b.tenantName));
    const offset = filter.offset ?? 0;
    return { items: clone(items.slice(offset, offset + (filter.limit ?? 50))), total: items.length };
  };
  markInvoicePaid: ApiClient['markInvoicePaid'] = async (id, input) => {
    const { db } = await this.me('SUPERADMIN');
    // Igual que la API: un medio de pago desconocido es 422 (antes el mock lo aceptaba y ocultó el error).
    if (input?.method !== undefined && !PAYMENT_METHODS.includes(input.method)) throw new ApiError('validation_failed', 422);
    const i = db.invoices.find((x) => x.id === id);
    if (!i) throw new ApiError('not_found', 404);
    if (i.status !== 'ISSUED') throw new ApiError('invalid_state', 409);
    i.amountPaid = i.total;
    i.balance = 0;
    i.status = 'PAID';
    i.overdue = false;
    i.paidAt = now();
    await this.persist();
    return clone(i);
  };

  // --- Empresa --------------------------------------------------------------------------------
  getTenant: ApiClient['getTenant'] = async () => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN', 'WORKER');
    return clone(this.tenantOf(db, user));
  };
  updateTenantSettings: ApiClient['updateTenantSettings'] = async ({ subadminPermissions, notifications, gpsRules, checklistRules, erutEnabled, ...input }) => {
    const { db, user } = await this.me('ADMIN');
    const t = this.tenantOf(db, user);
    Object.assign(t, input);
    if (erutEnabled !== undefined) t.settings = { ...t.settings, erutEnabled };
    if (subadminPermissions) t.settings = { ...t.settings, subadminPermissions };
    if (notifications) {
      const nums = notifications.whatsappNumbers ?? [];
      if (nums.length > 10 || nums.some((n) => !/^\+[0-9]{8,15}$/.test(n))) throw new ApiError('validation_error', 400, undefined, { field: 'whatsappNumbers' });
      t.settings = { ...t.settings, notifications: { ...t.settings.notifications, ...notifications } };
    }
    if (gpsRules) {
      for (const [k, v] of Object.entries(gpsRules)) if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new ApiError('validation_error', 400, undefined, { field: k });
      t.settings = { ...t.settings, gpsRules: { ...DEFAULT_GPS_RULES, ...t.settings.gpsRules, ...gpsRules } };
    }
    if (checklistRules) {
      if ((checklistRules.holidays?.length ?? 0) > MAX_HOLIDAYS) throw new ApiError('validation_error', 400, undefined, { field: 'holidays' });
      t.settings = { ...t.settings, checklistRules: checklistRulesOf({ checklistRules: { ...checklistRulesOf(t.settings), ...checklistRules } }) };
    }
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
  getDataExport: ApiClient['getDataExport'] = async () => {
    const { db, user } = await this.me('ADMIN');
    const t = this.tenantOf(db, user);
    return { purgeAt: t.dataPurgeAt ?? null, status: t.dataPurgeAt ? 'BUILDING' : 'NONE', parts: [] };
  };

  listUsers: ApiClient['listUsers'] = async () => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    // El supervisor ve al equipo de gestión y solo los conductores de su alcance.
    return db.users.filter((u) => u.tenantId === user.tenantId && (u.role !== 'WORKER' || this.canSeeDriver(db, user, u.id))).map(publicUser);
  };
  createUser: ApiClient['createUser'] = async (input) => {
    // Altas de usuarios: exclusivas del Admin de la empresa.
    const { db, user } = await this.me('ADMIN');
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
      permissions: input.role === 'SUBADMIN' ? (input.permissions ?? null) : null,
      vehicleScope: input.role === 'SUBADMIN' ? (input.vehicleScope ?? null) : null,
      driverScope: input.role === 'SUBADMIN' ? (input.driverScope ?? null) : null,
      groupScope: input.role === 'SUBADMIN' ? (input.groupScope ?? null) : null,
    };
    db.users.push(created);
    this.audit(db, user, { action: 'user.created', entityType: 'user', entityId: created.id, data: { name: `${created.firstName} ${created.lastName}`, role: created.role } });
    db.emailPreferences[created.id] = { PRODUCT_UPDATES: true, MARKETING: false, ACTIVITY_DIGEST: true };
    await this.persist();
    return publicUser(created);
  };
  updateUser: ApiClient['updateUser'] = async (id, patch) => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    const target = db.users.find((u) => u.id === id && u.tenantId === user.tenantId);
    if (!target) throw new ApiError('not_found', 404);
    if (target.role === 'ADMIN') throw new ApiError('forbidden', 403);
    if (user.role === 'SUBADMIN') {
      // El supervisor solo edita datos de sus conductores: no cambia roles, alcance ni activa/desactiva.
      this.requirePermission(db, user, 'users.write');
      if (target.role !== 'WORKER' || !this.canSeeDriver(db, user, target.id)) throw new ApiError('not_found', 404);
      if ((patch.role && patch.role !== 'WORKER') || patch.isActive !== undefined) throw new ApiError('forbidden', 403);
      if (patch.permissions !== undefined || patch.vehicleScope !== undefined || patch.driverScope !== undefined || patch.groupScope !== undefined) throw new ApiError('forbidden', 403);
    }
    const before = { permissions: target.permissions, vehicleScope: target.vehicleScope, driverScope: target.driverScope, groupScope: target.groupScope };
    // El supervisor puede cambiar el correo de sus conductores; el suyo solo lo cambia el gerente.
    const newEmail = patch.email?.trim().toLowerCase();
    const previousEmail = target.email;
    if (newEmail && newEmail !== previousEmail && db.users.some((u) => u.id !== target.id && u.email === newEmail)) throw new ApiError('email_taken', 409);
    Object.assign(target, patch, newEmail ? { email: newEmail } : {});
    if (newEmail && newEmail !== previousEmail) {
      this.audit(db, user, { action: 'user.email_changed', entityType: 'user', entityId: target.id, data: { name: `${target.firstName} ${target.lastName}`, before: previousEmail, after: newEmail } });
    }
    if (target.role !== 'SUBADMIN') {
      target.permissions = null;
      target.vehicleScope = null;
      target.driverScope = null;
      target.groupScope = null;
    } else {
      const changedBefore: Record<string, unknown> = {};
      const changedAfter: Record<string, unknown> = {};
      for (const k of ['permissions', 'vehicleScope', 'driverScope', 'groupScope'] as const) {
        if (patch[k] === undefined || JSON.stringify(before[k] ?? null) === JSON.stringify(patch[k] ?? null)) continue;
        changedBefore[k] = before[k] ?? null;
        changedAfter[k] = patch[k] ?? null;
      }
      if (Object.keys(changedAfter).length) {
        this.audit(db, user, { action: 'user.scope_changed', entityType: 'user', entityId: target.id, data: { name: `${target.firstName} ${target.lastName}`, before: changedBefore, after: changedAfter } });
      }
    }
    await this.persist();
    return publicUser(target);
  };

  // --- Modo vacaciones y auditoría (solo Admin) ----------------------------------------------
  listSubstitutions: ApiClient['listSubstitutions'] = async () => {
    const { db, user } = await this.me('ADMIN');
    return db.substitutions
      .filter((s) => s.tenantId === user.tenantId)
      .sort((a, b) => b.startsOn.localeCompare(a.startsOn) || b.createdAt.localeCompare(a.createdAt))
      .map((s) => this.publicSubstitution(db, s));
  };
  createSubstitution: ApiClient['createSubstitution'] = async (input) => {
    const { db, user } = await this.me('ADMIN');
    if (input.absentId === input.substituteId) throw new ApiError('substitute_same_as_absent', 422);
    if (input.endsOn < input.startsOn) throw new ApiError('substitution_invalid_dates', 422);
    if ((Date.parse(input.endsOn) - Date.parse(input.startsOn)) / 86_400_000 > 366) throw new ApiError('substitution_too_long', 422);
    const today = this.todayOf(db, user.tenantId!);
    if (input.endsOn < today) throw new ApiError('substitution_in_past', 422);
    const pair = [input.absentId, input.substituteId].map((id) => db.users.find((u) => u.id === id && u.tenantId === user.tenantId));
    if (pair.some((u) => !u)) throw new ApiError('not_found', 404);
    if (pair.some((u) => u!.role !== 'SUBADMIN' || !u!.isActive)) throw new ApiError('substitution_requires_supervisors', 422);
    const overlaps = (absentId: string) =>
      db.substitutions.some((s) => s.tenantId === user.tenantId && s.absentId === absentId && !s.cancelledAt && s.startsOn <= input.endsOn && s.endsOn >= input.startsOn);
    if (overlaps(input.absentId)) throw new ApiError('substitution_overlap', 409);
    if (overlaps(input.substituteId)) throw new ApiError('substitute_on_vacation', 409);
    const s: MockSubstitution = {
      id: uuid(),
      kind: input.kind,
      tenantId: user.tenantId!,
      absentId: input.absentId,
      substituteId: input.substituteId,
      startsOn: input.startsOn,
      endsOn: input.endsOn,
      reason: input.reason?.trim() || null,
      createdById: user.id,
      createdAt: now(),
      cancelledAt: null,
      cancelledById: null,
    };
    db.substitutions.push(s);
    const out = this.publicSubstitution(db, s);
    this.audit(db, user, {
      action: 'substitution.created',
      entityType: 'substitution',
      entityId: s.id,
      data: { kind: s.kind, absentName: out.absentName, substituteName: out.substituteName, startsOn: s.startsOn, endsOn: s.endsOn, reason: s.reason },
    });
    await this.persist();
    return out;
  };
  cancelSubstitution: ApiClient['cancelSubstitution'] = async (id) => {
    const { db, user } = await this.me('ADMIN');
    const s = db.substitutions.find((x) => x.id === id && x.tenantId === user.tenantId);
    if (!s) throw new ApiError('not_found', 404);
    const status = this.substitutionStatus(s, this.todayOf(db, s.tenantId));
    if (status === 'CANCELLED' || status === 'FINISHED') throw new ApiError('substitution_closed', 409);
    s.cancelledAt = now();
    s.cancelledById = user.id;
    const out = this.publicSubstitution(db, s);
    this.audit(db, user, {
      action: status === 'ACTIVE' ? 'substitution.ended_early' : 'substitution.cancelled',
      entityType: 'substitution',
      entityId: s.id,
      data: { kind: s.kind, absentName: out.absentName, substituteName: out.substituteName, startsOn: s.startsOn, endsOn: s.endsOn },
    });
    await this.persist();
    return out;
  };
  updateSubstitution: ApiClient['updateSubstitution'] = async (id, { endsOn }) => {
    const { db, user } = await this.me('ADMIN');
    const s = db.substitutions.find((x) => x.id === id && x.tenantId === user.tenantId);
    if (!s) throw new ApiError('not_found', 404);
    const today = this.todayOf(db, s.tenantId);
    const status = this.substitutionStatus(s, today);
    if (status === 'CANCELLED' || status === 'FINISHED') throw new ApiError('substitution_closed', 409);
    if (endsOn < s.startsOn) throw new ApiError('substitution_invalid_dates', 422);
    if (endsOn < today) throw new ApiError('substitution_in_past', 422);
    if ((Date.parse(endsOn) - Date.parse(s.startsOn)) / 86_400_000 > 366) throw new ApiError('substitution_too_long', 422);
    const overlaps = (absentId: string) =>
      db.substitutions.some((o) => o.id !== s.id && o.tenantId === s.tenantId && o.absentId === absentId && !o.cancelledAt && o.startsOn <= endsOn && o.endsOn >= s.startsOn);
    if (overlaps(s.absentId)) throw new ApiError('substitution_overlap', 409);
    if (overlaps(s.substituteId)) throw new ApiError('substitute_on_vacation', 409);
    const previousEndsOn = s.endsOn;
    s.endsOn = endsOn;
    const out = this.publicSubstitution(db, s);
    this.audit(db, user, {
      action: 'substitution.end_changed',
      entityType: 'substitution',
      entityId: s.id,
      data: { kind: s.kind, absentName: out.absentName, substituteName: out.substituteName, previousEndsOn, endsOn },
    });
    await this.persist();
    return out;
  };
  listAuditLogs: ApiClient['listAuditLogs'] = async (filter = {}) => {
    const { db, user } = await this.me('ADMIN');
    return clone(
      db.auditLogs
        .filter((l) => l.tenantId === user.tenantId && (!filter.entityType || l.entityType === filter.entityType) && (!filter.entityId || l.entityId === filter.entityId))
        .slice(0, filter.limit ?? 100),
    ).map(({ tenantId: _t, ...rest }) => rest);
  };

  listVehicles: ApiClient['listVehicles'] = async () => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    const ids = this.visibleVehicleIds(db, user);
    return clone(db.vehicles.filter((v) => ids.has(v.id) && !v.archivedAt));
  };
  createVehicle: ApiClient['createVehicle'] = async ({ documents = [], ...input }) => {
    // Altas de vehículos: exclusivas del Admin de la empresa.
    const { db, user } = await this.me('ADMIN');
    const tenant = this.tenantOf(db, user);
    const identifier = input.identifier.trim().toUpperCase();
    if (db.vehicles.some((v) => v.tenantId === tenant.id && v.identifier === identifier && !v.archivedAt)) throw new ApiError('identifier_taken', 409);
    if (input.externalGpsId && db.vehicles.some((v) => v.externalGpsId === input.externalGpsId)) throw new ApiError('gps_id_taken', 409);
    if (db.vehicles.filter((v) => v.tenantId === tenant.id && !v.archivedAt).length >= tenant.maxVehicles) throw new ApiError('vehicle_limit_reached', 409);
    this.checkUnit(db, tenant.id, null, input.groupId ?? null, input.unitLabel?.trim() || null);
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
      groupId: input.groupId ?? null,
      unitLabel: input.groupId ? input.unitLabel?.trim() || null : null,
      inspectionRegime: input.inspectionRegime ?? null,
      emissionsRegime: input.emissionsRegime ?? null,
      operatingDays: [...new Set(input.operatingDays ?? [])].sort((a, b) => a - b),
      scheduleMode: resolveScheduleMode(input) ?? 'COMPANY',
      notes: input.notes ?? null,
      archivedAt: null,
      documents: documents.map((d) => ({ ...d, id: uuid(), vehicleId: id })),
    };
    if (input.calendarDates) this.replaceCalendar(db, tenant.id, id, input.calendarDates);
    db.vehicles.push(v);
    await this.persist();
    return clone(v);
  };
  /** Igual que la API: reemplaza las fechas futuras del calendario personalizado. */
  private replaceCalendar(db: MockDb, tenantId: string, vehicleId: string, dates: string[]): void {
    const today = this.todayOf(db, tenantId);
    const limit = addDays(today, MAX_FUTURE_DAYS);
    const valid = [...new Set(dates)].filter((d) => d >= today && d <= limit).sort();
    if (valid.length > MAX_CALENDAR_DATES) throw new ApiError('too_many_dates', 422);
    db.operatingDates = (db.operatingDates ?? []).filter((d) => !(d.vehicleId === vehicleId && d.source === 'CALENDAR' && d.date >= today));
    db.operatingDates.push(...valid.map((date) => ({ tenantId, vehicleId, source: 'CALENDAR' as const, date })));
  }
  getVehicleOperatingDates: ApiClient['getVehicleOperatingDates'] = async (id) => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    const v = this.vehicleOf(db, user, id);
    const today = this.todayOf(db, v.tenantId);
    const from = addDays(today, -62);
    const of = (s: 'CALENDAR' | 'IMPORT') => (db.operatingDates ?? []).filter((d) => d.vehicleId === id && d.source === s && d.date >= from).map((d) => d.date).sort();
    return { vehicleId: id, scheduleMode: v.scheduleMode ?? 'COMPANY', today, calendar: of('CALENDAR'), import: of('IMPORT') };
  };
  importOperatingDates: ApiClient['importOperatingDates'] = async ({ rows, dryRun, replace = true, date1904 = false }) => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    this.requirePermission(db, user, 'vehicles.write');
    const visible = this.visibleVehicleIds(db, user);
    const vehicles = db.vehicles.filter((v) => visible.has(v.id) && !v.archivedAt);
    const today = this.todayOf(db, user.tenantId!);
    const plan = planImport(rows, vehicles, today, { date1904 });
    const counts = { OK: 0, DUPLICATE: 0, INVALID_DATE: 0, MISSING_PLATE: 0, UNKNOWN_PLATE: 0, PAST_DATE: 0, TOO_FAR: 0 } as Record<ImportRowStatus, number>;
    for (const r of plan.rows) counts[r.status]++;
    const summary = [...plan.byVehicle.entries()]
      .map(([vehicleId, dates]) => {
        const v = vehicles.find((x) => x.id === vehicleId)!;
        return { vehicleId, identifier: v.identifier, dates: [...dates].sort(), previousMode: v.scheduleMode ?? ('COMPANY' as const) };
      })
      .sort((a, b) => a.identifier.localeCompare(b.identifier));
    const result = { dryRun, today, from: plan.from, to: plan.to, counts, vehicles: summary, problems: plan.rows.filter((r) => r.status !== 'OK').slice(0, 1000) };
    if (dryRun || !summary.length) return { ...result, applied: false };
    let list = db.operatingDates ?? [];
    for (const s of summary) {
      if (replace) list = list.filter((d) => !(d.vehicleId === s.vehicleId && d.source === 'IMPORT' && d.date >= plan.from! && d.date <= plan.to!));
      for (const date of s.dates) if (!list.some((d) => d.vehicleId === s.vehicleId && d.source === 'IMPORT' && d.date === date)) list.push({ tenantId: user.tenantId!, vehicleId: s.vehicleId, source: 'IMPORT', date });
      db.vehicles.find((v) => v.id === s.vehicleId)!.scheduleMode = 'IMPORT';
    }
    db.operatingDates = list;
    this.audit(db, user, { action: 'vehicle.operating_dates_imported', entityType: 'vehicle', entityId: summary.length === 1 ? summary[0]!.vehicleId : null, data: { vehicles: summary.length, dates: counts.OK, from: plan.from, to: plan.to } });
    await this.persist();
    return { ...result, applied: true };
  };
  updateVehicle: ApiClient['updateVehicle'] = async (id, { documents, calendarDates, ...patch }) => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    this.requirePermission(db, user, patch.status && Object.keys(patch).length === 1 ? 'maintenance.close' : 'vehicles.write');
    const v = this.vehicleOf(db, user, id);
    if (patch.identifier) patch.identifier = patch.identifier.trim().toUpperCase();
    // Cambiar de grupo cambia qué supervisores lo ven: solo el Admin.
    if (user.role !== 'ADMIN' && patch.groupId !== undefined && (patch.groupId ?? null) !== (v.groupId ?? null)) throw new ApiError('forbidden', 403);
    if (patch.unitLabel !== undefined) patch.unitLabel = patch.unitLabel?.trim() || null;
    if (patch.groupId === null) patch.unitLabel = null;
    this.checkUnit(db, v.tenantId, v.id, patch.groupId !== undefined ? patch.groupId : (v.groupId ?? null), patch.unitLabel !== undefined ? patch.unitLabel : (v.unitLabel ?? null));
    // Como la API: con una pasada por taller abierta se vuelve registrando qué se le hizo.
    if (patch.status && patch.status !== 'IN_MAINTENANCE' && patch.status !== v.status && this.maintenances.hasOpen(db, v.id)) throw new ApiError('maintenance_open', 409);
    const mode = resolveScheduleMode(patch, v);
    delete patch.scheduleMode;
    Object.assign(v, patch);
    if (mode) v.scheduleMode = mode;
    if (calendarDates) this.replaceCalendar(db, v.tenantId, v.id, calendarDates);
    if (documents) {
      // Conserva el certificado de la renovación aprobada si el documento no cambió (igual que la API).
      const prev = v.documents;
      v.documents = documents.map((d) => ({ ...d, id: uuid(), vehicleId: id, fileKey: prev.find((p) => p.type === d.type && p.expiresAt === d.expiresAt)?.fileKey ?? null }));
    }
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

  /** Igual que la API: grupo activo de la empresa y nombre de móvil sin repetir dentro del grupo. */
  private checkUnit(db: MockDb, tenantId: string, vehicleId: string | null, groupId: string | null, unitLabel: string | null): void {
    if (!groupId) return;
    if (!db.vehicleGroups!.some((g) => g.id === groupId && g.tenantId === tenantId && !g.archivedAt)) throw new ApiError('invalid_group', 422);
    if (unitLabel && db.vehicles.some((x) => x.id !== vehicleId && x.tenantId === tenantId && !x.archivedAt && x.groupId === groupId && x.unitLabel?.toLowerCase() === unitLabel.toLowerCase())) {
      throw new ApiError('unit_label_taken', 409);
    }
  }

  // --- Grupos de vehículos (cliente final B2B / zona) ------------------------------------------
  listVehicleGroups: ApiClient['listVehicleGroups'] = async () => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    const access = this.accessOf(db, user);
    const visible = this.visibleVehicleIds(db, user);
    const active = db.vehicles.filter((v) => visible.has(v.id) && !v.archivedAt);
    const groups = db
      .vehicleGroups!.filter((g) => g.tenantId === user.tenantId && !g.archivedAt && (!access.groupScope || access.groupScope.includes(g.id)))
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
      .map(({ tenantId: _t, ...g }) => ({ ...clone(g), vehicleCount: active.filter((v) => v.groupId === g.id).length }));
    return { groups, ungroupedVehicleCount: active.filter((v) => !v.groupId).length };
  };
  createVehicleGroup: ApiClient['createVehicleGroup'] = async (input) => {
    const { db, user } = await this.me('ADMIN');
    const name = input.name.trim();
    if (db.vehicleGroups!.some((g) => g.tenantId === user.tenantId && !g.archivedAt && g.name.toLowerCase() === name.toLowerCase())) throw new ApiError('group_name_taken', 409);
    const g = { id: uuid(), tenantId: user.tenantId!, name, kind: input.kind, clientTaxId: input.clientTaxId?.trim() || null, notes: input.notes?.trim() || null, archivedAt: null, createdAt: now() };
    db.vehicleGroups!.push(g);
    this.audit(db, user, { action: 'vehicle_group.created', entityType: 'vehicle_group', entityId: g.id, data: { name: g.name, kind: g.kind } });
    await this.persist();
    const { tenantId: _t, ...pub } = g;
    return clone(pub);
  };
  updateVehicleGroup: ApiClient['updateVehicleGroup'] = async (id, patch) => {
    const { db, user } = await this.me('ADMIN');
    const g = db.vehicleGroups!.find((x) => x.id === id && x.tenantId === user.tenantId && !x.archivedAt);
    if (!g) throw new ApiError('not_found', 404);
    const name = patch.name?.trim();
    if (name && db.vehicleGroups!.some((x) => x.id !== id && x.tenantId === user.tenantId && !x.archivedAt && x.name.toLowerCase() === name.toLowerCase())) throw new ApiError('group_name_taken', 409);
    Object.assign(g, {
      ...(name ? { name } : {}),
      ...(patch.kind ? { kind: patch.kind } : {}),
      ...(patch.clientTaxId !== undefined ? { clientTaxId: patch.clientTaxId?.trim() || null } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes?.trim() || null } : {}),
    });
    await this.persist();
    const { tenantId: _t, ...pub } = g;
    return clone(pub);
  };
  archiveVehicleGroup: ApiClient['archiveVehicleGroup'] = async (id) => {
    const { db, user } = await this.me('ADMIN');
    const g = db.vehicleGroups!.find((x) => x.id === id && x.tenantId === user.tenantId && !x.archivedAt);
    if (!g) throw new ApiError('not_found', 404);
    g.archivedAt = now();
    for (const v of db.vehicles) if (v.groupId === id) [v.groupId, v.unitLabel] = [null, null];
    for (const u of db.users) if (u.groupScope?.includes(id)) u.groupScope = u.groupScope.filter((x) => x !== id);
    this.audit(db, user, { action: 'vehicle_group.archived', entityType: 'vehicle_group', entityId: id, data: { name: g.name } });
    await this.persist();
  };
  addVehiclesToGroup: ApiClient['addVehiclesToGroup'] = async (id, vehicleIds) => {
    const { db, user } = await this.me('ADMIN');
    if (!db.vehicleGroups!.some((x) => x.id === id && x.tenantId === user.tenantId && !x.archivedAt)) throw new ApiError('not_found', 404);
    const vehicles = [...new Set(vehicleIds)].map((vid) => db.vehicles.find((v) => v.id === vid && v.tenantId === user.tenantId && !v.archivedAt));
    if (vehicles.some((v) => !v)) throw new ApiError('invalid_vehicles', 422);
    const moved: string[] = [];
    for (const v of (vehicles as Vehicle[]).sort((a, b) => a.identifier.localeCompare(b.identifier))) {
      if (v.groupId === id) continue;
      [v.groupId, v.unitLabel] = [id, null];
      moved.push(v.id);
    }
    if (moved.length) this.audit(db, user, { action: 'vehicle_group.vehicles_added', entityType: 'vehicle_group', entityId: id, data: { vehicleIds: moved } });
    await this.persist();
    return this.listVehicleGroups();
  };

  linkVehicleGps: ApiClient['linkVehicleGps'] = async (vehicleId, link) => {
    const { db, user } = await this.me('ADMIN');
    const v = this.vehicleOf(db, user, vehicleId);
    if (!link) {
      v.externalGpsProvider = null;
      v.externalGpsId = null;
    } else {
      const g = db.gpsIntegrations.find((x) => x.id === link.integrationId && x.tenantId === user.tenantId);
      if (!g) throw new ApiError('not_found', 404);
      const other = db.vehicles.find((x) => x.id !== v.id && x.tenantId === user.tenantId && x.externalGpsId === link.externalId && !x.archivedAt);
      if (other) throw new ApiError('gps_id_taken', 409);
      v.externalGpsProvider = g.provider.toLowerCase();
      v.externalGpsId = link.externalId;
      const dev = db.gpsDevices[g.id]?.find((d) => d.externalId === link.externalId);
      if (dev?.latitude != null) {
        v.lastKnownLatitude = dev.latitude;
        v.lastKnownLongitude = dev.longitude;
        v.lastKnownAt = dev.lastPositionAt;
      }
    }
    await this.persist();
    return clone(v);
  };

  listGpsIntegrations: ApiClient['listGpsIntegrations'] = async () => {
    const { db, user } = await this.me('ADMIN');
    return db.gpsIntegrations.filter((g) => g.tenantId === user.tenantId).map((g) => this.publicGps(db, g));
  };
  connectGpsIntegration: ApiClient['connectGpsIntegration'] = async (input) => {
    const { db, user } = await this.me('ADMIN');
    const tenant = this.tenantOf(db, user);
    if (input.provider === 'GPSWOX') throw new ApiError('provider_not_available', 501);
    // La API valida contra el proveedor; el mock acepta cualquier secreto de 6+ caracteres
    if (input.secret.trim().length < 6) throw new ApiError('gps_invalid_credentials', 422);
    if ((input.provider === 'TRACCAR' || input.provider === 'WIALON') && !input.baseUrl?.startsWith('https://')) throw new ApiError('gps_invalid_url', 422);
    let g = db.gpsIntegrations.find((x) => x.tenantId === tenant.id && x.provider === input.provider);
    if (!g) {
      const id = uuid();
      g = {
        id,
        tenantId: tenant.id,
        provider: input.provider,
        status: 'CONNECTED',
        baseUrl: null,
        username: null,
        hasSecret: true,
        lastSyncAt: null,
        lastError: null,
        deviceCount: 0,
        webhookUrl: input.provider === 'TRACCAR' ? `https://api.controlflota.app/api/v1/webhooks/gps/${id}/${uuid().replace(/-/g, '')}` : null,
        createdAt: now(),
      };
      db.gpsIntegrations.push(g);
      db.gpsDevices[g.id] = db.gpsDevices[g.id] ?? [];
    }
    g.baseUrl = input.baseUrl?.trim() || null;
    g.username = input.username?.trim() || null;
    g.hasSecret = true;
    g.status = 'CONNECTED';
    g.lastError = null;
    g.lastSyncAt = now();
    await this.persist();
    return this.publicGps(db, g);
  };
  testGpsIntegration: ApiClient['testGpsIntegration'] = async (id) => {
    const { db, user } = await this.me('ADMIN');
    const g = db.gpsIntegrations.find((x) => x.id === id && x.tenantId === user.tenantId);
    if (!g) throw new ApiError('not_found', 404);
    await sleep(500);
    const ok = g.status === 'CONNECTED';
    if (ok) g.lastSyncAt = now();
    await this.persist();
    const deviceCount = ok ? 3 : 0;
    return { ok, deviceCount, message: ok ? `${deviceCount} equipos encontrados` : (g.lastError ?? 'Sin conexión') };
  };
  disconnectGpsIntegration: ApiClient['disconnectGpsIntegration'] = async (id) => {
    const { db, user } = await this.me('ADMIN');
    const g = db.gpsIntegrations.find((x) => x.id === id && x.tenantId === user.tenantId);
    if (!g) throw new ApiError('not_found', 404);
    const provider = g.provider.toLowerCase();
    for (const v of db.vehicles.filter((x) => x.tenantId === user.tenantId && x.externalGpsProvider === provider)) {
      v.externalGpsProvider = null;
      v.externalGpsId = null;
    }
    db.gpsIntegrations = db.gpsIntegrations.filter((x) => x.id !== id);
    await this.persist();
  };
  listGpsDevices: ApiClient['listGpsDevices'] = async (id) => {
    const { db, user } = await this.me('ADMIN');
    const g = db.gpsIntegrations.find((x) => x.id === id && x.tenantId === user.tenantId);
    if (!g) throw new ApiError('not_found', 404);
    const provider = g.provider.toLowerCase();
    const fleet = db.vehicles.filter((v) => v.tenantId === user.tenantId && !v.archivedAt);
    return (db.gpsDevices[id] ?? []).map((d) => {
      const matches = this.platesIn(fleet, d.name);
      return {
        ...clone(d),
        linkedVehicleId: fleet.find((v) => v.externalGpsProvider === provider && v.externalGpsId === d.externalId)?.id ?? null,
        suggestedVehicleId: matches.length === 1 ? matches[0]!.id : null,
        suggestionAmbiguous: matches.length > 1,
      };
    });
  };
  /** Vehículos cuya patente aparece en el nombre de la unidad GPS (sin guiones ni espacios). */
  private platesIn(fleet: Vehicle[], name: string): Vehicle[] {
    const norm = (x: string) => x.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const n = norm(name);
    return fleet.filter((v) => norm(v.identifier).length >= 4 && n.includes(norm(v.identifier)));
  }
  autoLinkGps: ApiClient['autoLinkGps'] = async (id) => {
    const devices = await this.listGpsDevices(id);
    const { db, user } = await this.me('ADMIN');
    const g = db.gpsIntegrations.find((x) => x.id === id && x.tenantId === user.tenantId)!;
    const provider = g.provider.toLowerCase();
    const result: GpsAutoLinkResult = { linked: [], ambiguous: [], unmatched: 0 };
    for (const d of devices) {
      if (d.linkedVehicleId) continue;
      if (d.suggestionAmbiguous) {
        result.ambiguous.push({ externalId: d.externalId, name: d.name });
        continue;
      }
      const v = d.suggestedVehicleId ? db.vehicles.find((x) => x.id === d.suggestedVehicleId) : undefined;
      // No reemplaza un vínculo que el vehículo ya tenga con otro equipo
      if (!v || v.externalGpsId) {
        result.unmatched++;
        continue;
      }
      v.externalGpsProvider = provider;
      v.externalGpsId = d.externalId;
      if (d.latitude != null) {
        v.lastKnownLatitude = d.latitude;
        v.lastKnownLongitude = d.longitude;
        v.lastKnownAt = d.lastPositionAt;
      }
      result.linked.push({ vehicleId: v.id, externalId: d.externalId, name: d.name });
    }
    await this.persist();
    return result;
  };

  downloadSubmissionPhotos: ApiClient['downloadSubmissionPhotos'] = async (id) => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN', 'WORKER');
    const s = db.submissions.find((x) => x.id === id);
    if (!s || !this.visibleVehicleIds(db, user).has(s.vehicleId) || (user.role === 'WORKER' && s.driverId !== user.id)) throw new ApiError('not_found', 404);
    const tpl = db.templates.find((x) => x.id === s.templateId);
    const clean = (x: string) => x.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    const wanted: { key: string; base: string }[] = [];
    let n = 0;
    let signature: string | null = null;
    for (const { section, question } of tpl ? iterateQuestions(tpl.schema) : []) {
      const a = s.answers[question.id];
      const keys = [...(a?.photoKeys ?? [])];
      // Igual que la API: la firma va al final como "Firma del conductor"
      if (question.type === 'signature' && typeof a?.value === 'string' && !a.value.startsWith('typed:')) signature = a.value;
      keys.forEach((key, i) => {
        n++;
        const base = `${String(n).padStart(2, '0')} - ${clean(section.title.es ?? section.id)} - ${clean(question.label.es ?? question.id)}${keys.length > 1 ? ` (${i + 1})` : ''}`;
        wanted.push({ key, base });
      });
    }
    if (signature) wanted.push({ key: signature, base: 'Firma del conductor' });
    const files: { name: string; data: Uint8Array }[] = [];
    for (const w of wanted) {
      const src = w.key.startsWith('demo/') ? `/${w.key}` : db.files[w.key];
      if (!src) continue;
      try {
        const blob = await (await fetch(src)).blob();
        const ext = blob.type.includes('png') ? 'png' : blob.type.includes('svg') ? 'svg' : 'jpg';
        files.push({ name: `${w.base}.${ext}`, data: new Uint8Array(await blob.arrayBuffer()) });
      } catch {
        /* archivo no disponible en este navegador */
      }
    }
    if (!files.length) throw new ApiError('no_attachments', 404);
    return createZip(files);
  };

  listAssignments: ApiClient['listAssignments'] = async () => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    const ids = this.visibleVehicleIds(db, user);
    return clone(db.assignments.filter((a) => ids.has(a.vehicleId) && !a.unassignedAt));
  };
  assignVehicle: ApiClient['assignVehicle'] = async ({ vehicleId, driverId, shiftLabel }) => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    this.requirePermission(db, user, 'assignments.write');
    this.vehicleOf(db, user, vehicleId);
    const driver = db.users.find((u) => u.id === driverId && u.tenantId === user.tenantId && u.role === 'WORKER');
    if (!driver || !this.canSeeDriver(db, user, driver.id)) throw new ApiError('not_found', 404);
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

  getPendingApprovals: ApiClient['getPendingApprovals'] = async () => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    const tenant = this.withFeatures(db, this.tenantOf(db, user));
    const counts: Record<ApprovalKind, number> = {
      leaves: this.leaves.pendingCount(db, user),
      expenses: hasFeature(tenant, 'expenses') ? await this.expenses.pendingCount() : 0,
      renewals: await this.renewals.pendingCount(db, user),
      maintenance: this.maintenances.pendingCount(db, user),
    };
    const items = (Object.keys(counts) as ApprovalKind[]).filter((k) => counts[k] > 0).map((kind) => ({ kind, count: counts[kind] }));
    return { total: items.reduce((s, i) => s + i.count, 0), items };
  };

  getCompanyKpis: ApiClient['getCompanyKpis'] = async () => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    const tenant = this.tenantOf(db, user);
    const visible = this.visibleVehicleIds(db, user);
    const vehicles = db.vehicles.filter((v) => visible.has(v.id) && !v.archivedAt);
    const ids = new Set(vehicles.map((v) => v.id));
    const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: tenant.timezone }).format(new Date());
    const isToday = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tenant.timezone }).format(new Date(iso)) === todayKey;
    const checklistsToday = db.submissions.filter((s) => ids.has(s.vehicleId) && s.kind === 'PRE_TRIP' && isToday(s.start.timestampUtc));
    const checkedToday = new Set(checklistsToday.map((s) => s.vehicleId));
    // Misma regla que la API (daily-requirement.ts). En el modo demo no hay lecturas GPS: la
    // actividad sale solo de las rutas iniciadas hoy.
    const day = checklistDay(checklistRulesOf(tenant.settings), todayKey);
    const activity = new Map<string, VehicleActivity>(db.trips.filter((t) => ids.has(t.vehicleId) && isToday(t.startedAt)).map((t) => [t.vehicleId, 'TRIP']));
    const in30 = Date.now() + 30 * 86_400_000;
    const nameOf = (id: string) => {
      const u = db.users.find((x) => x.id === id);
      return u ? `${u.firstName} ${u.lastName}` : '—';
    };
    const onLeave = this.leaves.onLeave(db, tenant.id, todayKey).filter((l) => db.users.find((u) => u.id === l.userId)?.role === 'WORKER' && this.canSeeDriver(db, user, l.userId));
    const datesToday = new Set((db.operatingDates ?? []).filter((d) => d.date === todayKey).map((d) => `${d.vehicleId}:${d.source}`));
    const pendingToday = pendingChecklists(day, {
      absent: new Set(onLeave.map((l) => l.userId)),
      vehicles: vehicles.map((v) => ({ ...v, scheduledToday: datesToday.has(`${v.id}:${v.scheduleMode}`) })),
      assignments: db.assignments
        .filter((a) => ids.has(a.vehicleId) && !a.unassignedAt && db.users.find((u) => u.id === a.driverId)?.isActive !== false)
        .map((a) => ({ vehicleId: a.vehicleId, driverId: a.driverId, driverName: nameOf(a.driverId), shiftLabel: a.shiftLabel })),
      checked: checkedToday,
      activity,
    });
    return {
      fleetTotal: vehicles.length,
      fleetOperational: vehicles.filter((v) => v.status === 'OPERATIONAL').length,
      fleetInRoute: vehicles.filter((v) => v.status === 'IN_ROUTE').length,
      fleetBlocked: vehicles.filter((v) => v.status === 'MAINTENANCE_REQUIRED' || v.status === 'IN_MAINTENANCE' || v.status === 'OUT_OF_SERVICE').length,
      checklistsToday: checklistsToday.length,
      pendingChecklistsToday: pendingToday.length,
      checklistDay: day,
      criticalAlertsOpen: db.alerts.filter(
        (a) => ids.has(a.vehicleId) && (a.severity === 'CRITICAL' || a.blocksVehicle) && a.status !== 'RESOLVED' && a.status !== 'DISMISSED',
      ).length,
      pendingRenewals: await this.renewals.pendingCount(db, user),
      pendingLeaves: this.leaves.pendingCount(db, user),
      driversOnLeave: onLeave.map((l) => ({ driverId: l.userId, name: nameOf(l.userId), kind: l.kind, endsOn: l.endsOn })),
      expiringDocuments: vehicles
        .flatMap((v) => v.documents.map((d) => ({ vehicleId: v.id, identifier: v.identifier, type: d.type, expiresAt: d.expiresAt })))
        .filter((d) => Date.parse(d.expiresAt) <= in30)
        .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt)),
      expiringLicenses: db.users
        .filter((u) => u.tenantId === tenant.id && u.role === 'WORKER' && u.driverLicenseExpiresAt && Date.parse(u.driverLicenseExpiresAt) <= in30)
        .filter((u) => this.canSeeDriver(db, user, u.id))
        .map((u) => ({ driverId: u.id, name: `${u.firstName} ${u.lastName}`, expiresAt: u.driverLicenseExpiresAt! })),
      tripStartsToday: db.trips
        .filter((t) => ids.has(t.vehicleId) && isToday(t.startedAt))
        .map((t) => ({ ...clone(t), vehicleIdentifier: vehicles.find((v) => v.id === t.vehicleId)?.identifier ?? '—', driverName: nameOf(t.driverId) })),
      pendingToday,
    };
  };
  listAlerts: ApiClient['listAlerts'] = async (filter) => {
    const { db, user } = await this.me('ADMIN', 'SUBADMIN');
    const ids = this.visibleVehicleIds(db, user);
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
    const ids = this.visibleVehicleIds(db, user);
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
    const renewals = await this.renewals.recentFor(db, vehicles.map((v) => v.id));
    for (const v of vehicles) Object.assign(v, { renewals: renewals.filter((r) => r.vehicleId === v.id) });
    const trip = db.trips.find((t) => t.driverId === user.id && t.status === 'IN_PROGRESS');
    return {
      vehicles,
      currentLeave: this.leaves.current(db, user),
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

  // --- Renovación de documentos ----------------------------------------------------------------------
  getPaymentPortal: ApiClient['getPaymentPortal'] = () => this.payments.getPaymentPortal();
  submitPaymentProof: ApiClient['submitPaymentProof'] = (invoiceId, file, input) => this.payments.submitPaymentProof(invoiceId, file, input);
  cancelPaymentProof: ApiClient['cancelPaymentProof'] = (id) => this.payments.cancelPaymentProof(id);
  paymentProofFileUrl: ApiClient['paymentProofFileUrl'] = (id, scope) => this.payments.paymentProofFileUrl(id, scope);
  listPaymentProofs: ApiClient['listPaymentProofs'] = (filter) => this.payments.listPaymentProofs(filter);
  confirmPaymentProof: ApiClient['confirmPaymentProof'] = (id, input) => this.payments.confirmPaymentProof(id, input);
  rejectPaymentProof: ApiClient['rejectPaymentProof'] = (id, reason) => this.payments.rejectPaymentProof(id, reason);
  getBankTransferSettings: ApiClient['getBankTransferSettings'] = () => this.payments.getBankTransferSettings();
  saveBankTransferSettings: ApiClient['saveBankTransferSettings'] = (input) => this.payments.saveBankTransferSettings(input);
  listRenewals: ApiClient['listRenewals'] = (filter) => this.renewals.list(filter);
  getRenewal: ApiClient['getRenewal'] = (id) => this.renewals.get(id);
  createRenewal: ApiClient['createRenewal'] = (input) => this.renewals.create(input);
  approveRenewal: ApiClient['approveRenewal'] = (id, input) => this.renewals.approve(id, input);
  rejectRenewal: ApiClient['rejectRenewal'] = (id, reason) => this.renewals.reject(id, reason);
  cancelRenewal: ApiClient['cancelRenewal'] = (id) => this.renewals.cancel(id);
  listLeaves: ApiClient['listLeaves'] = (filter) => this.leaves.list(filter);
  getLeave: ApiClient['getLeave'] = (id) => this.leaves.get(id);
  extractLeave: ApiClient['extractLeave'] = (fileKey) => this.leaves.extract(fileKey);
  createLeave: ApiClient['createLeave'] = (input) => this.leaves.create(input);
  approveLeave: ApiClient['approveLeave'] = (id, input) => this.leaves.approve(id, input);
  rejectLeave: ApiClient['rejectLeave'] = (id, reason) => this.leaves.reject(id, reason);
  cancelLeave: ApiClient['cancelLeave'] = (id) => this.leaves.cancel(id);
  listMaintenances: ApiClient['listMaintenances'] = (filter) => this.maintenances.list(filter);
  getMaintenance: ApiClient['getMaintenance'] = (id) => this.maintenances.get(id);
  openMaintenance: ApiClient['openMaintenance'] = (input) => this.maintenances.open(input);
  registerMaintenance: ApiClient['registerMaintenance'] = (input) => this.maintenances.register(input);
  completeMaintenance: ApiClient['completeMaintenance'] = (id, input) => this.maintenances.complete(id, input);
  cancelMaintenance: ApiClient['cancelMaintenance'] = (id) => this.maintenances.cancel(id);
  requestMaintenanceChange: ApiClient['requestMaintenanceChange'] = (id, input) => this.maintenances.requestChange(id, input);
  approveMaintenanceChange: ApiClient['approveMaintenanceChange'] = (id, changeId, note) => this.maintenances.approveChange(id, changeId, note);
  rejectMaintenanceChange: ApiClient['rejectMaintenanceChange'] = (id, changeId, note) => this.maintenances.rejectChange(id, changeId, note);
  getVehicleHistory: ApiClient['getVehicleHistory'] = (vehicleId, range) => this.maintenances.history(vehicleId, range);

  // --- Facturas de gastos ---------------------------------------------------------------------------
  uploadExpense: ApiClient['uploadExpense'] = (file, input) => this.expenses.upload(file, input);
  listExpenses: ApiClient['listExpenses'] = (filter) => this.expenses.list(filter);
  getExpenseSummary: ApiClient['getExpenseSummary'] = (opts) => this.expenses.summary(opts);
  updateExpense: ApiClient['updateExpense'] = (id, patch) => this.expenses.update(id, patch);
  deleteExpense: ApiClient['deleteExpense'] = (id) => this.expenses.remove(id);
  approveExpense: ApiClient['approveExpense'] = (id, patch) => this.expenses.approve(id, patch);
  rejectExpense: ApiClient['rejectExpense'] = (id, reason) => this.expenses.reject(id, reason);
  listExpenseDrivers: ApiClient['listExpenseDrivers'] = () => this.expenses.listDrivers();
  setExpenseDriverAccess: ApiClient['setExpenseDriverAccess'] = (id, enabled) => this.expenses.setDriverAccess(id, enabled);
  getErut: ApiClient['getErut'] = () => this.expenses.erut();
  uploadErut: ApiClient['uploadErut'] = (file, userIds) => this.expenses.uploadErut(file, userIds);
  deleteErut: ApiClient['deleteErut'] = (userId) => this.expenses.deleteErut(userId);
  downloadExpensesZip: ApiClient['downloadExpensesZip'] = (month, uploadedById, groupId) => this.expenses.zip(month, uploadedById, groupId);

  // --- Power BI / API de reportes ---------------------------------------------------------------
  getReporting: ApiClient['getReporting'] = () => this.reporting.overview();

  // --- Panel del dueño: instalación, staff, tickets y cuenta -------------------------------
  getSetupStatus: ApiClient['getSetupStatus'] = async () => {
    const db = await this.load();
    return { needsSetup: false, requiresCode: false, branding: this.support.branding(db) };
  };
  runSetup: ApiClient['runSetup'] = async () => {
    throw new ApiError('setup_done', 409);
  };
  saveBranding = this.support.saveBranding;
  listStaff = this.support.listStaff;
  createStaff = this.support.createStaff;
  updateStaff = this.support.updateStaff;
  resendStaffInvitation = this.support.resendStaffInvitation;
  listTenantUsers = this.support.listTenantUsers;
  updateTenantUser = this.support.updateTenantUser;
  resendTenantInvitation = this.support.resendTenantInvitation;
  listTickets = this.support.listTickets;
  getTicket = this.support.getTicket;
  createTicket = this.support.createTicket;
  replyTicket = this.support.replyTicket;
  updateTicket = this.support.updateTicket;
  listSupportAgents = this.support.listSupportAgents;
  updateAccount: ApiClient['updateAccount'] = async (patch) => {
    await this.support.updateAccount(patch);
    const { db, user } = await this.me();
    return this.session(db, user);
  };
  changePassword: ApiClient['changePassword'] = (current, next) => this.support.changePassword(current, next);
  requestPasswordReset: ApiClient['requestPasswordReset'] = async () => {
    await this.tick();
  };
  resetPassword: ApiClient['resetPassword'] = async () => {
    throw new ApiError('invalid_token', 400);
  };
  createApiKey: ApiClient['createApiKey'] = (input) => this.reporting.create(input);
  revokeApiKey: ApiClient['revokeApiKey'] = (id) => this.reporting.revoke(id);

  // --- Evaluación de conductores ------------------------------------------------------------
  getDriverScoring: ApiClient['getDriverScoring'] = (filter) => this.scoring.overview(filter);
  getDriverScoringSettings: ApiClient['getDriverScoringSettings'] = () => this.scoring.settings();
  updateDriverScoringSettings: ApiClient['updateDriverScoringSettings'] = (rules) => this.scoring.updateSettings(rules);
  getDriverScore: ApiClient['getDriverScore'] = (id, filter) => this.scoring.driver(id, filter);
  listDrivingEvents: ApiClient['listDrivingEvents'] = (filter) => this.scoring.events(filter);
  updateDrivingEvent: ApiClient['updateDrivingEvent'] = (id, patch) => this.scoring.updateEvent(id, patch);
  listFines: ApiClient['listFines'] = (filter) => this.scoring.fines(filter);
  suggestFineDriver: ApiClient['suggestFineDriver'] = (vehicleId, at) => this.scoring.suggestDriver(vehicleId, at);
  createFine: ApiClient['createFine'] = (input) => this.scoring.createFine(input);
  updateFine: ApiClient['updateFine'] = (id, patch) => this.scoring.updateFine(id, patch);

  getKpiCatalog: ApiClient['getKpiCatalog'] = () => this.kpis.catalog();
  listKpiDefinitions: ApiClient['listKpiDefinitions'] = () => this.kpis.list();
  createKpiDefinition: ApiClient['createKpiDefinition'] = (input) => this.kpis.create(input);
  updateKpiDefinition: ApiClient['updateKpiDefinition'] = (id, patch) => this.kpis.update(id, patch);
  archiveKpiDefinition: ApiClient['archiveKpiDefinition'] = (id) => this.kpis.archive(id);
  assignKpi: ApiClient['assignKpi'] = (id, input) => this.kpis.assign(id, input);
  updateKpiAssignment: ApiClient['updateKpiAssignment'] = (id, patch) => this.kpis.updateAssignment(id, patch);
  unassignKpi: ApiClient['unassignKpi'] = (id) => this.kpis.unassign(id);
  getKpiResults: ApiClient['getKpiResults'] = (filter) => this.kpis.results(filter);
  getKpiBreakdown: ApiClient['getKpiBreakdown'] = (filter) => this.kpis.breakdown(filter);
  sendSummaryTest: ApiClient['sendSummaryTest'] = (frequency) => this.kpis.summaryTest(frequency);
  getKpiHistory: ApiClient['getKpiHistory'] = (id, filter) => this.kpis.history(id, filter);
  getKpiDashboard: ApiClient['getKpiDashboard'] = () => this.kpis.dashboard();
  saveKpiDashboard: ApiClient['saveKpiDashboard'] = (widgets) => this.kpis.saveDashboard(widgets);
  resetKpiDashboard: ApiClient['resetKpiDashboard'] = () => this.kpis.resetDashboard();
  getSupervisorKpiDashboard: ApiClient['getSupervisorKpiDashboard'] = (id) => this.kpis.supervisorDashboard(id);
  saveSupervisorKpiDashboard: ApiClient['saveSupervisorKpiDashboard'] = (id, input) => this.kpis.saveSupervisorDashboard(id, input);

  // --- Archivos y geo ------------------------------------------------------------------------------
  uploadFile: ApiClient['uploadFile'] = async (file, kind) => {
    const db = await this.tick();
    if (kind === 'DOCUMENT') {
      if (!['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)) throw new ApiError('unsupported_file_type', 415);
      await MockRenewals.checkDocumentImage(file);
    }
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
  /** El mock no llama servicios externos: usa el lugar demo más cercano (≤ 3 km) o las coordenadas. */
  private async reverseGeocodeSync(lat: number, lng: number): Promise<string> {
    const near = PLACES.map((p) => ({ p, d: haversineM(lat, lng, p.lat, p.lng) })).sort((a, b) => a.d - b.d)[0];
    return near && near.d <= 3000 ? near.p.address : `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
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
