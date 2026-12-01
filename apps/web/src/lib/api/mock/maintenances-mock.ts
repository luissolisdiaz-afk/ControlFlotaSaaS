/**
 * Historial de mantenciones en el modo demo: mismas reglas que la API (apps/api/src/maintenances).
 */
import type { AuditAction } from '@audit/audit-actions';
import { diffValues, MAX_MAINTENANCE_FILES, MIN_CHANGE_REASON, pickValues, validateMaintenance, workshopDays, type MaintenancePatch, type MaintenanceValues } from '@maintenance/maintenance-rules';
import { SEED_IDS } from '@seed/ids';
import { ApiError, type ApiClient } from '../client';
import type { Maintenance, MaintenanceChange, VehicleHistory, VehicleHistoryEvent } from '../maintenance-types';
import type { DocumentRenewal } from '../renewal-types';
import type { AuditLogEntry, EffectiveAccess, UserRole, Vehicle } from '../types';
import type { MockDb, MockUser } from './seed-data';
import { DEMO_IDS } from './seed-data';

interface StoredChange extends Omit<MaintenanceChange, 'requestedByName' | 'reviewedByName' | 'addedFiles'> {
  requestedById: string | null;
  reviewedById: string | null;
  baseVersion: number;
  addFileKeys: string[];
}
interface StoredFile {
  key: string;
  mimeType: string;
  sizeBytes: number;
  changeId: string | null;
}
interface Stored extends MaintenanceValues {
  id: string;
  tenantId: string;
  vehicleId: string;
  status: Maintenance['status'];
  currency: string;
  version: number;
  original: MaintenanceValues | null;
  files: StoredFile[];
  changes: StoredChange[];
  createdById: string | null;
  completedById: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
}
type Db = MockDb & { maintenances?: Stored[]; renewals?: (DocumentRenewal & { tenantId: string })[] };

interface Ctx {
  me(...roles: UserRole[]): Promise<{ db: MockDb; user: MockUser }>;
  persist(): Promise<void>;
  access(db: MockDb, user: MockUser): EffectiveAccess;
  visibleVehicleIds(db: MockDb, user: MockUser): Set<string>;
  today(db: MockDb, tenantId: string): string;
  audit(db: MockDb, user: MockUser, entry: Pick<AuditLogEntry, 'entityType' | 'entityId' | 'data'> & { action: AuditAction }): void;
}

const clone = <T>(v: T): T => structuredClone(v);
const nowIso = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const fullName = (u: { firstName: string; lastName: string } | undefined) => (u ? `${u.firstName} ${u.lastName}` : null);
const ENTITY = 'maintenance';

function seed(db: MockDb, today: string): Stored[] {
  if (!db.tenants.some((t) => t.id === SEED_IDS.tenant)) return [];
  const has = (id: string) => db.vehicles.some((v) => v.id === id);
  const admin = SEED_IDS.users.admin;
  const sup = SEED_IDS.users.subadmin;
  const base = () => ({ tenantId: SEED_IDS.tenant, currency: 'CLP', files: [] as StoredFile[], changes: [] as StoredChange[], cancelledAt: null, reason: null });
  const done = (id: string, vehicleId: string, v: Omit<MaintenanceValues, 'reason'> & { reason?: string | null }, by: string): Stored => {
    const values = pickValues({ reason: null, ...v });
    return { ...base(), ...values, id, vehicleId, status: 'COMPLETED', version: 1, original: clone(values), createdById: by, completedById: by, completedAt: `${values.returnedOn}T18:00:00.000Z`, createdAt: `${values.sentOn}T09:00:00.000Z` };
  };
  const out: Stored[] = [];
  const X = (n: number) => `019a0000-0000-7000-8000-${String(900_000 + n).padStart(12, '0')}`;
  if (has(SEED_IDS.vehicles.volvo)) {
    out.push(done(X(1), SEED_IDS.vehicles.volvo, { kind: 'PREVENTIVE', description: 'Mantención 60.000 km: aceite de motor, filtros de aceite, aire y combustible. Revisión de frenos.', workshop: 'Taller Mecánico Los Andes SpA', sentOn: addDays(today, -28), returnedOn: addDays(today, -27), odometerKm: 60_150, cost: 327_000 }, sup));
    // Un cambio aprobado por el gerente: se ve la versión original.
    const m = done(X(2), SEED_IDS.vehicles.volvo, { kind: 'CORRECTIVE', reason: 'Fuga de aire en el sistema de frenos', description: 'Cambio de válvula de freno y manguera trasera.', workshop: 'Frenos del Norte', sentOn: addDays(today, -120), returnedOn: addDays(today, -117), odometerKm: 52_400, cost: 410_000 }, sup);
    m.original = { ...m.original!, cost: 380_000 };
    m.version = 2;
    m.changes.push({ id: X(50), status: 'APPROVED', reason: 'La factura final incluyó la manguera trasera', previous: { cost: 380_000 }, next: { cost: 410_000 }, baseVersion: 1, addFileKeys: [], requestedById: sup, requestedAt: `${addDays(today, -110)}T14:00:00.000Z`, reviewedById: admin, reviewedAt: `${addDays(today, -109)}T10:00:00.000Z`, reviewNote: 'Revisada la factura' });
    out.push(m);
  }
  if (has(SEED_IDS.vehicles.hilux)) {
    const m = done(X(3), SEED_IDS.vehicles.hilux, { kind: 'PREVENTIVE', description: 'Mantención 20.000 km en concesionario.', workshop: 'Toyota Pompeyo', sentOn: addDays(today, -26), returnedOn: addDays(today, -26), odometerKm: 20_080, cost: 145_000 }, admin);
    // Cambio pedido por el supervisor, esperando al gerente.
    m.changes.push({ id: X(51), status: 'PENDING', reason: 'El taller cobró también la rotación de neumáticos', previous: { cost: 145_000, description: m.description }, next: { cost: 163_000, description: 'Mantención 20.000 km en concesionario y rotación de neumáticos.' }, baseVersion: 1, addFileKeys: [], requestedById: sup, requestedAt: `${addDays(today, -1)}T16:20:00.000Z`, reviewedById: null, reviewedAt: null, reviewNote: null });
    out.push(m);
  }
  if (has(DEMO_IDS.h1)) {
    out.push({ ...base(), id: X(4), vehicleId: DEMO_IDS.h1, status: 'IN_WORKSHOP', kind: 'CORRECTIVE', reason: 'Embrague patina al subir pendientes', description: null, workshop: 'Embragues Santiago', sentOn: addDays(today, -2), returnedOn: null, odometerKm: 188_560, cost: null, version: 1, original: null, createdById: sup, completedById: null, completedAt: null, createdAt: `${addDays(today, -2)}T08:30:00.000Z` });
  }
  return out;
}

export class MockMaintenances {
  constructor(private readonly ctx: Ctx) {}

  private all(db: MockDb): Stored[] {
    const d = db as Db;
    d.maintenances ??= seed(db, this.ctx.today(db, SEED_IDS.tenant));
    return d.maintenances;
  }

  private canWrite(db: MockDb, user: MockUser) {
    return user.role === 'ADMIN' || this.ctx.access(db, user).permissions.includes('vehicles.write');
  }
  private requireWrite(db: MockDb, user: MockUser) {
    if (!this.canWrite(db, user)) throw new ApiError('forbidden', 403);
  }

  private present(db: MockDb, user: MockUser, m: Stored): Maintenance {
    const today = this.ctx.today(db, m.tenantId);
    const nameOf = (id: string | null) => fullName(db.users.find((u) => u.id === id));
    const v = db.vehicles.find((x) => x.id === m.vehicleId);
    const change = (c: StoredChange): MaintenanceChange => {
      const { requestedById, reviewedById, baseVersion: _b, addFileKeys, ...rest } = c;
      return { ...clone(rest), addedFiles: addFileKeys.length, requestedByName: nameOf(requestedById), reviewedByName: nameOf(reviewedById) };
    };
    const pending = m.changes.find((c) => c.status === 'PENDING');
    const values = pickValues(m);
    return {
      id: m.id,
      vehicleId: m.vehicleId,
      vehicleIdentifier: v?.identifier ?? '—',
      vehicleUnitLabel: v?.unitLabel ?? null,
      status: m.status,
      ...values,
      days: m.status === 'CANCELLED' ? null : workshopDays(values.sentOn, values.returnedOn, today),
      currency: m.currency,
      version: m.version,
      files: m.files.map((f) => ({ key: f.key, mimeType: f.mimeType, sizeBytes: f.sizeBytes, addedLater: f.changeId !== null })),
      original: clone(m.original),
      edited: m.version > 1,
      changes: m.changes.map(change),
      pendingChange: pending ? change(pending) : null,
      createdByName: nameOf(m.createdById),
      completedByName: nameOf(m.completedById),
      completedAt: m.completedAt,
      cancelledAt: m.cancelledAt,
      createdAt: m.createdAt,
      canWrite: this.canWrite(db, user),
      canReview: user.role === 'ADMIN' && !!pending,
    };
  }

  private find(db: MockDb, user: MockUser, id: string): Stored {
    const m = this.all(db).find((x) => x.id === id && x.tenantId === user.tenantId);
    if (!m || !this.ctx.visibleVehicleIds(db, user).has(m.vehicleId)) throw new ApiError('not_found', 404);
    return m;
  }

  private vehicle(db: MockDb, user: MockUser, id: string): Vehicle {
    const v = db.vehicles.find((x) => x.id === id && x.tenantId === user.tenantId && !x.archivedAt);
    if (!v || !this.ctx.visibleVehicleIds(db, user).has(v.id)) throw new ApiError('vehicle_not_found', 404);
    return v;
  }

  private files(db: MockDb, keys: string[] = [], current = 0): StoredFile[] {
    if (new Set(keys).size !== keys.length) throw new ApiError('duplicate_file', 422);
    if (current + keys.length > MAX_MAINTENANCE_FILES) throw new ApiError('too_many_files', 422);
    const used = new Set(this.all(db).flatMap((m) => m.files.map((f) => f.key)));
    return keys.map((key) => {
      const data = db.files[key];
      if (!data) throw new ApiError('invalid_file', 422);
      if (used.has(key)) throw new ApiError('file_already_used', 409);
      const mime = data.slice(5, data.indexOf(';')) || 'application/octet-stream';
      return { key, mimeType: mime, sizeBytes: Math.round((data.length - data.indexOf(',') - 1) * 0.75), changeId: null };
    });
  }

  private vehicleBack(db: MockDb, v: Vehicle, odometerKm: number | null) {
    if (v.status === 'IN_MAINTENANCE') {
      const blocking = db.alerts.some((a) => a.vehicleId === v.id && a.blocksVehicle && !['RESOLVED', 'DISMISSED'].includes(a.status));
      v.status = blocking ? 'MAINTENANCE_REQUIRED' : 'OPERATIONAL';
    }
    if (odometerKm != null && odometerKm > v.currentOdometerKm) v.currentOdometerKm = odometerKm;
  }

  /** ¿Tiene el vehículo una pasada por taller abierta? (para no habilitarlo "a mano"). */
  hasOpen(db: MockDb, vehicleId: string): boolean {
    return this.all(db).some((m) => m.vehicleId === vehicleId && m.status === 'IN_WORKSHOP');
  }

  pendingCount(db: MockDb, user: MockUser): number {
    if (user.role !== 'ADMIN') return 0;
    return this.all(db).filter((m) => m.tenantId === user.tenantId && m.changes.some((c) => c.status === 'PENDING')).length;
  }

  list: ApiClient['listMaintenances'] = async (filter = {}) => {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN');
    const visible = this.ctx.visibleVehicleIds(db, user);
    if (filter.vehicleId && !visible.has(filter.vehicleId)) throw new ApiError('not_found', 404);
    return this.all(db)
      .filter((m) => m.tenantId === user.tenantId && visible.has(m.vehicleId))
      .filter((m) => !filter.vehicleId || m.vehicleId === filter.vehicleId)
      .filter((m) => !filter.status || m.status === filter.status)
      .filter((m) => !filter.pendingChanges || m.changes.some((c) => c.status === 'PENDING'))
      .sort((a, b) => b.sentOn.localeCompare(a.sentOn) || b.createdAt.localeCompare(a.createdAt))
      .slice(0, filter.limit ?? 200)
      .map((m) => this.present(db, user, m));
  };

  get: ApiClient['getMaintenance'] = async (id) => {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN');
    return this.present(db, user, this.find(db, user, id));
  };

  open: ApiClient['openMaintenance'] = async (input) => {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN');
    this.requireWrite(db, user);
    const v = this.vehicle(db, user, input.vehicleId);
    const today = this.ctx.today(db, v.tenantId);
    const err = validateMaintenance({ sentOn: input.sentOn, returnedOn: null, description: null }, today, { completed: false });
    if (err) throw new ApiError(err, 422);
    if (db.trips.some((t) => t.vehicleId === v.id && t.status === 'IN_PROGRESS')) throw new ApiError('trip_in_progress', 409);
    if (this.hasOpen(db, v.id)) throw new ApiError('maintenance_already_open', 409);
    const m: Stored = {
      id: uuid(), tenantId: v.tenantId, vehicleId: v.id, status: 'IN_WORKSHOP', kind: input.kind ?? 'PREVENTIVE', reason: input.reason?.trim() || null, description: null,
      workshop: input.workshop?.trim() || null, sentOn: input.sentOn, returnedOn: null, odometerKm: input.odometerKm ?? null, cost: null, currency: 'CLP', version: 1, original: null,
      files: [], changes: [], createdById: user.id, completedById: null, completedAt: null, cancelledAt: null, createdAt: nowIso(),
    };
    this.all(db).push(m);
    v.status = 'IN_MAINTENANCE';
    this.ctx.audit(db, user, { action: 'maintenance.sent_to_workshop', entityType: ENTITY, entityId: m.id, data: { vehicleId: v.id, vehicle: v.identifier, sentOn: m.sentOn, reason: m.reason } });
    await this.ctx.persist();
    return this.present(db, user, m);
  };

  complete: ApiClient['completeMaintenance'] = async (id, input) => {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN');
    this.requireWrite(db, user);
    const m = this.find(db, user, id);
    if (m.status !== 'IN_WORKSHOP') throw new ApiError('maintenance_not_open', 409);
    const v = this.vehicle(db, user, m.vehicleId);
    const values = pickValues({ ...m, kind: input.kind ?? m.kind, description: input.description.trim(), workshop: input.workshop?.trim() || m.workshop, returnedOn: input.returnedOn, odometerKm: input.odometerKm ?? m.odometerKm, cost: input.cost ?? null });
    const err = validateMaintenance(values, this.ctx.today(db, m.tenantId), { completed: true });
    if (err) throw new ApiError(err, 422);
    const files = this.files(db, input.fileKeys);
    Object.assign(m, values, { status: 'COMPLETED', completedById: user.id, completedAt: nowIso(), original: clone(values), files });
    this.vehicleBack(db, v, values.odometerKm);
    this.ctx.audit(db, user, { action: 'maintenance.completed', entityType: ENTITY, entityId: m.id, data: { vehicleId: v.id, vehicle: v.identifier, ...values, files: files.length } });
    await this.ctx.persist();
    return this.present(db, user, m);
  };

  register: ApiClient['registerMaintenance'] = async (input) => {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN');
    this.requireWrite(db, user);
    const v = this.vehicle(db, user, input.vehicleId);
    const values = pickValues({ kind: input.kind ?? 'PREVENTIVE', reason: input.reason?.trim() || null, description: input.description.trim(), workshop: input.workshop?.trim() || null, sentOn: input.sentOn, returnedOn: input.returnedOn, odometerKm: input.odometerKm ?? null, cost: input.cost ?? null });
    const err = validateMaintenance(values, this.ctx.today(db, v.tenantId), { completed: true });
    if (err) throw new ApiError(err, 422);
    const files = this.files(db, input.fileKeys);
    const m: Stored = { ...values, id: uuid(), tenantId: v.tenantId, vehicleId: v.id, status: 'COMPLETED', currency: 'CLP', version: 1, original: clone(values), files, changes: [], createdById: user.id, completedById: user.id, completedAt: nowIso(), cancelledAt: null, createdAt: nowIso() };
    this.all(db).push(m);
    if (values.odometerKm != null && values.odometerKm > v.currentOdometerKm) v.currentOdometerKm = values.odometerKm;
    this.ctx.audit(db, user, { action: 'maintenance.registered', entityType: ENTITY, entityId: m.id, data: { vehicleId: v.id, vehicle: v.identifier, ...values, files: files.length } });
    await this.ctx.persist();
    return this.present(db, user, m);
  };

  cancel: ApiClient['cancelMaintenance'] = async (id) => {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN');
    this.requireWrite(db, user);
    const m = this.find(db, user, id);
    if (m.status !== 'IN_WORKSHOP') throw new ApiError('maintenance_not_open', 409);
    const v = this.vehicle(db, user, m.vehicleId);
    m.status = 'CANCELLED';
    m.cancelledAt = nowIso();
    this.vehicleBack(db, v, null);
    this.ctx.audit(db, user, { action: 'maintenance.cancelled', entityType: ENTITY, entityId: m.id, data: { vehicleId: v.id, vehicle: v.identifier, sentOn: m.sentOn } });
    await this.ctx.persist();
    return this.present(db, user, m);
  };

  private apply(db: MockDb, m: Stored, c: StoredChange) {
    if (m.version !== c.baseVersion) throw new ApiError('maintenance_changed_meanwhile', 409);
    Object.assign(m, c.next);
    m.version += 1;
    m.files.push(...this.files(db, c.addFileKeys, m.files.length).map((f) => ({ ...f, changeId: c.id })));
  }

  requestChange: ApiClient['requestMaintenanceChange'] = async (id, input) => {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN');
    this.requireWrite(db, user);
    const m = this.find(db, user, id);
    if (m.status !== 'COMPLETED') throw new ApiError('maintenance_not_completed', 409);
    const reason = input.reason.trim();
    if (reason.length < MIN_CHANGE_REASON) throw new ApiError('validation_failed', 422);
    const changes: MaintenancePatch = { ...input.changes };
    for (const k of ['reason', 'workshop'] as const) if (typeof changes[k] === 'string') changes[k] = changes[k]!.trim() || null;
    if (typeof changes.description === 'string') changes.description = changes.description.trim();
    const current = pickValues(m);
    const { previous, next } = diffValues(current, changes);
    const addFileKeys = input.addFileKeys ?? [];
    if (!Object.keys(next).length && !addFileKeys.length) throw new ApiError('no_changes', 422);
    const err = validateMaintenance({ ...current, ...next }, this.ctx.today(db, m.tenantId), { completed: true });
    if (err) throw new ApiError(err, 422);
    if (m.changes.some((c) => c.status === 'PENDING')) throw new ApiError('change_already_pending', 409);
    this.files(db, addFileKeys, m.files.length);
    const direct = user.role === 'ADMIN';
    const c: StoredChange = {
      id: uuid(), status: direct ? 'APPROVED' : 'PENDING', reason, previous, next, baseVersion: m.version, addFileKeys, requestedById: user.id, requestedAt: nowIso(),
      reviewedById: direct ? user.id : null, reviewedAt: direct ? nowIso() : null, reviewNote: null,
    };
    if (direct) this.apply(db, m, c);
    m.changes.push(c);
    const v = db.vehicles.find((x) => x.id === m.vehicleId);
    this.ctx.audit(db, user, { action: direct ? 'maintenance.changed' : 'maintenance.change_requested', entityType: ENTITY, entityId: m.id, data: { vehicleId: m.vehicleId, vehicle: v?.identifier, changeId: c.id, reason, previous, next, addedFiles: addFileKeys.length } });
    await this.ctx.persist();
    return this.present(db, user, m);
  };

  private pending(db: MockDb, user: MockUser, id: string, changeId: string) {
    if (user.role !== 'ADMIN') throw new ApiError('only_manager_authorizes', 403);
    const m = this.find(db, user, id);
    const c = m.changes.find((x) => x.id === changeId);
    if (!c) throw new ApiError('not_found', 404);
    if (c.status !== 'PENDING') throw new ApiError('change_not_pending', 409);
    return { m, c };
  }

  approveChange: ApiClient['approveMaintenanceChange'] = async (id, changeId, note) => {
    const { db, user } = await this.ctx.me('ADMIN');
    const { m, c } = this.pending(db, user, id, changeId);
    const err = validateMaintenance({ ...pickValues(m), ...c.next }, this.ctx.today(db, m.tenantId), { completed: true });
    if (err) throw new ApiError(err, 422);
    this.apply(db, m, c);
    Object.assign(c, { status: 'APPROVED', reviewedById: user.id, reviewedAt: nowIso(), reviewNote: note?.trim() || null });
    const v = db.vehicles.find((x) => x.id === m.vehicleId);
    this.ctx.audit(db, user, { action: 'maintenance.changed', entityType: ENTITY, entityId: m.id, data: { vehicleId: m.vehicleId, vehicle: v?.identifier, changeId, reason: c.reason, previous: c.previous, next: c.next, note: c.reviewNote } });
    await this.ctx.persist();
    return this.present(db, user, m);
  };

  rejectChange: ApiClient['rejectMaintenanceChange'] = async (id, changeId, note) => {
    const { db, user } = await this.ctx.me('ADMIN');
    const { m, c } = this.pending(db, user, id, changeId);
    if (note.trim().length < 3) throw new ApiError('validation_failed', 422);
    Object.assign(c, { status: 'REJECTED', reviewedById: user.id, reviewedAt: nowIso(), reviewNote: note.trim() });
    const v = db.vehicles.find((x) => x.id === m.vehicleId);
    this.ctx.audit(db, user, { action: 'maintenance.change_rejected', entityType: ENTITY, entityId: m.id, data: { vehicleId: m.vehicleId, vehicle: v?.identifier, changeId, reason: c.reason, note: c.reviewNote } });
    await this.ctx.persist();
    return this.present(db, user, m);
  };

  history: ApiClient['getVehicleHistory'] = async (vehicleId, range = {}) => {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN');
    const v = db.vehicles.find((x) => x.id === vehicleId && x.tenantId === user.tenantId);
    if (!v || !this.ctx.visibleVehicleIds(db, user).has(v.id)) throw new ApiError('not_found', 404);
    const inRange = (at: string) => (!range.from || at.slice(0, 10) >= range.from) && (!range.to || at.slice(0, 10) <= range.to);
    const nameOf = (id: string) => fullName(db.users.find((u) => u.id === id));
    const maintenances = this.all(db).filter((m) => m.vehicleId === v.id && inRange(m.sentOn));
    const submissions = db.submissions.filter((s) => s.vehicleId === v.id && s.status !== 'APPROVED' && inRange(s.end.timestampUtc));
    const incidents = db.alerts.filter((a) => a.vehicleId === v.id && ['ROUTE_INCIDENT', 'MANUAL', 'TELEMETRY'].includes(a.source) && inRange(a.createdAt));
    const renewals = ((db as Db).renewals ?? []).filter((r) => r.vehicleId === v.id && r.status === 'APPROVED' && inRange(r.reviewedAt ?? r.issuedAt));
    const assignments = db.assignments.filter((a) => a.vehicleId === v.id && inRange(a.assignedAt));
    const today = this.ctx.today(db, v.tenantId);

    const events: VehicleHistoryEvent[] = [
      ...maintenances.map((m) => ({ type: 'MAINTENANCE' as const, id: m.id, at: m.returnedOn ?? m.sentOn, maintenance: this.present(db, user, m) })),
      ...submissions.map((s) => ({
        type: 'CHECKLIST_FAILED' as const,
        id: s.id,
        at: s.end.timestampUtc,
        checklist: { status: s.status as 'APPROVED_WITH_OBSERVATIONS' | 'REJECTED_CRITICAL', nonCompliantCount: s.nonCompliantCount, criticalFailCount: s.criticalFailCount, odometerKm: s.odometerKm, driverName: nameOf(s.driverId) },
      })),
      ...incidents.map((a) => ({
        type: 'INCIDENT' as const,
        id: a.id,
        at: a.createdAt,
        incident: { title: a.title, severity: a.severity, status: a.status, source: a.source as 'ROUTE_INCIDENT' | 'MANUAL' | 'TELEMETRY', resolvedAt: a.resolvedAt, resolutionNotes: a.resolutionNotes },
      })),
      ...renewals.map((r) => ({ type: 'DOCUMENT_RENEWED' as const, id: r.id, at: r.reviewedAt ?? r.issuedAt, document: { type: r.type, issuedAt: r.issuedAt, expiresAt: r.approvedExpiresAt ?? r.expiresAt } })),
      ...assignments.map((a) => ({ type: 'ASSIGNMENT' as const, id: a.id, at: a.assignedAt, assignment: { driverName: nameOf(a.driverId), shiftLabel: a.shiftLabel, assignedAt: a.assignedAt, unassignedAt: a.unassignedAt } })),
    ].sort((a, b) => b.at.localeCompare(a.at));

    const done = maintenances.filter((m) => m.status === 'COMPLETED').sort((a, b) => (b.returnedOn ?? '').localeCompare(a.returnedOn ?? ''));
    const result: VehicleHistory = {
      vehicle: { id: v.id, identifier: v.identifier, unitLabel: v.unitLabel ?? null, brand: v.brand, model: v.model, year: v.year, status: v.status, currentOdometerKm: v.currentOdometerKm, createdAt: (v as { createdAt?: string }).createdAt ?? nowIso(), archivedAt: v.archivedAt ?? null },
      summary: {
        maintenances: done.length,
        workshopDays: done.reduce((s, m) => s + workshopDays(m.sentOn, m.returnedOn, today), 0),
        totalCost: done.reduce((s, m) => s + (m.cost ?? 0), 0),
        currency: done[0]?.currency ?? 'CLP',
        lastMaintenanceOn: done[0]?.returnedOn ?? null,
        failedChecklists: submissions.length,
        incidents: incidents.length,
      },
      events,
    };
    return result;
  };
}
