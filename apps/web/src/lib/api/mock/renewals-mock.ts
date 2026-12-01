/**
 * Renovación de documentos en el modo demo: mismas reglas que la API (apps/api/src/documents).
 */
import type { AuditAction } from '@audit/audit-actions';
import {
  daysBetween,
  documentRulesOf,
  dueDateMismatch,
  MIN_DOCUMENT_IMAGE,
  regimeFor,
  renewalWindowOpen,
  suggestDueDate,
} from '@documents/prt-rules';
import { buildSimplePdf } from '@expenses/simple-pdf';
import { SEED_IDS } from '@seed/ids';
import { ApiError, type ApiClient } from '../client';
import type { DocumentRenewal, DocumentRenewalDetail } from '../renewal-types';
import type { AuditLogEntry, UserRole, Vehicle } from '../types';
import type { MockDb, MockUser } from './seed-data';
import { DEMO_IDS } from './seed-data';

type MockRenewal = DocumentRenewal & { tenantId: string };
type DbWithRenewals = MockDb & { renewals?: MockRenewal[] };

interface Ctx {
  me(...roles: UserRole[]): Promise<{ db: MockDb; user: MockUser }>;
  persist(): Promise<void>;
  visibleVehicleIds(db: MockDb, user: MockUser): Set<string>;
  permissions(db: MockDb, user: MockUser): string[];
  today(db: MockDb, tenantId: string): string;
  audit(db: MockDb, user: MockUser, entry: Pick<AuditLogEntry, 'entityType' | 'entityId' | 'data'> & { action: AuditAction }): void;
}

const MAX_ISSUED_AGE_DAYS = 120;
const MAX_VALIDITY_DAYS = 50 * 31;
const clone = <T>(v: T): T => structuredClone(v);
const nowIso = () => new Date().toISOString();
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function toDataUrl(bytes: Uint8Array, mime: string): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `data:${mime};base64,${btoa(bin)}`;
}

/** Certificado de revisión técnica de ejemplo (PDF) para la renovación pendiente de la demo. */
function demoCertificate(v: Vehicle, issuedAt: string, expiresAt: string): Uint8Array {
  const fmt = (d: string) => d.split('-').reverse().join('/');
  return buildSimplePdf(
    [
      { text: 'CERTIFICADO DE REVISION TECNICA', x: 120, y: 770, size: 18, bold: true },
      { text: 'Planta Revisora Demo - Santiago', x: 190, y: 748, size: 11 },
      { text: 'Placa patente', x: 70, y: 690, size: 10 },
      { text: v.identifier, x: 230, y: 690, size: 14, bold: true },
      { text: 'Marca / modelo', x: 70, y: 665, size: 10 },
      { text: `${v.brand} ${v.model} (${v.year})`, x: 230, y: 665, size: 12 },
      { text: 'Fecha de revision', x: 70, y: 640, size: 10 },
      { text: fmt(issuedAt), x: 230, y: 640, size: 12 },
      { text: 'Resultado', x: 70, y: 615, size: 10 },
      { text: 'APROBADO', x: 230, y: 615, size: 14, bold: true },
      { text: 'Valido hasta', x: 70, y: 590, size: 10 },
      { text: fmt(expiresAt), x: 230, y: 590, size: 14, bold: true },
      { text: 'Folio', x: 70, y: 565, size: 10 },
      { text: 'RT-40977', x: 230, y: 565, size: 12 },
      { text: 'Documento de ejemplo generado por la demo de ControlFlota.', x: 70, y: 120, size: 9 },
    ],
    [
      { x: 50, y: 540, w: 495, h: 250 },
      { x: 50, y: 720, w: 495, h: 70 },
    ],
  );
}

function seedRenewals(db: MockDb, today: string): MockRenewal[] {
  const v = db.vehicles.find((x) => x.id === DEMO_IDS.scania);
  const driver = db.users.find((u) => u.id === DEMO_IDS.worker5);
  if (!v || !driver) return [];
  const rules = documentRulesOf(db.tenants.find((t) => t.id === v.tenantId)?.settings);
  const issuedAt = addDays(today, -2);
  const suggested = suggestDueDate({ regime: regimeFor({ ...v, inspectionRegime: v.inspectionRegime ?? null, emissionsRegime: v.emissionsRegime ?? null }, 'TECHNICAL_INSPECTION', rules), identifier: v.identifier, inspectedOn: issuedAt }).dueOn;
  const expiresAt = suggested ?? addDays(issuedAt, 365);
  const pdf = demoCertificate(v, issuedAt, expiresAt);
  const key = 'document/demo-rt-scania';
  db.files[key] = toDataUrl(pdf, 'application/pdf');
  const prev = v.documents.find((d) => d.type === 'TECHNICAL_INSPECTION')?.expiresAt ?? null;
  return [
    {
      id: crypto.randomUUID(),
      tenantId: v.tenantId,
      vehicleId: v.id,
      vehicleIdentifier: v.identifier,
      vehicleType: v.type,
      type: 'TECHNICAL_INSPECTION',
      status: 'PENDING',
      submittedById: driver.id,
      submittedByName: `${driver.firstName} ${driver.lastName}`,
      number: 'RT-40977',
      issuedAt,
      expiresAt,
      suggestedExpiresAt: suggested,
      previousExpiresAt: prev,
      dateMismatch: false,
      files: [{ key, mimeType: 'application/pdf', sizeBytes: pdf.length }],
      reviewedById: null,
      reviewedByName: null,
      reviewedAt: null,
      approvedExpiresAt: null,
      reviewNote: null,
      createdAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    },
  ];
}

export class MockRenewals {
  constructor(private readonly ctx: Ctx) {}

  /** Crea las renovaciones demo la primera vez (una pendiente del Scania). */
  private ensure(db: MockDb): MockRenewal[] {
    const d = db as DbWithRenewals;
    d.renewals ??= db.tenants.some((t) => t.id === SEED_IDS.tenant) ? seedRenewals(db, this.ctx.today(db, SEED_IDS.tenant)) : [];
    return d.renewals;
  }

  private async session(...roles: UserRole[]) {
    const { db, user } = await this.ctx.me(...roles);
    const fresh = !(db as DbWithRenewals).renewals;
    const all = this.ensure(db);
    if (fresh) await this.ctx.persist();
    return { db, user, all };
  }

  private publicOf(r: MockRenewal): DocumentRenewal {
    const { tenantId: _t, ...rest } = r;
    return clone(rest);
  }

  private visible(s: Awaited<ReturnType<MockRenewals['session']>>) {
    const ids = this.ctx.visibleVehicleIds(s.db, s.user);
    return (r: MockRenewal) => r.tenantId === s.user.tenantId && (s.user.role === 'WORKER' ? r.submittedById === s.user.id : ids.has(r.vehicleId));
  }

  private detail(db: MockDb, r: MockRenewal): DocumentRenewalDetail {
    const v = db.vehicles.find((x) => x.id === r.vehicleId);
    const doc = v?.documents.filter((d) => d.type === r.type).sort((a, b) => b.expiresAt.localeCompare(a.expiresAt))[0];
    return { ...this.publicOf(r), currentDocument: doc ? { number: doc.number, issuedAt: doc.issuedAt, expiresAt: doc.expiresAt } : null };
  }

  /** Renovaciones recientes de los vehículos del conductor (para su inicio). */
  async recentFor(db: MockDb, vehicleIds: string[]): Promise<DocumentRenewal[]> {
    const all = this.ensure(db);
    const since = Date.now() - 30 * 86_400_000;
    const seen = new Set<string>();
    return all
      .filter((r) => vehicleIds.includes(r.vehicleId) && (r.status === 'PENDING' || ((r.status === 'APPROVED' || r.status === 'REJECTED') && r.reviewedAt && Date.parse(r.reviewedAt) >= since)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .filter((r) => !seen.has(`${r.vehicleId}:${r.type}`) && !!seen.add(`${r.vehicleId}:${r.type}`))
      .map((r) => this.publicOf(r));
  }

  async pendingCount(db: MockDb, user: MockUser): Promise<number> {
    // Igual que la API: el supervisor solo cuenta si tiene el permiso de revisar documentos.
    if (user.role === 'SUBADMIN' && !this.ctx.permissions(db, user).includes('documents.review')) return 0;
    const ids = this.ctx.visibleVehicleIds(db, user);
    return this.ensure(db).filter((r) => r.tenantId === user.tenantId && r.status === 'PENDING' && ids.has(r.vehicleId)).length;
  }

  /** Igual que la API: una foto de documento debe tener al menos 1600 × 1000 px. */
  static async checkDocumentImage(file: Blob): Promise<void> {
    if (!file.type.startsWith('image/') || typeof createImageBitmap === 'undefined') return;
    const bmp = await createImageBitmap(file);
    const long = Math.max(bmp.width, bmp.height);
    const short = Math.min(bmp.width, bmp.height);
    bmp.close();
    if (long < MIN_DOCUMENT_IMAGE.longSide || short < MIN_DOCUMENT_IMAGE.shortSide) throw new ApiError('document_image_too_small', 422);
  }

  list: ApiClient['listRenewals'] = async (filter = {}) => {
    const s = await this.session('ADMIN', 'SUBADMIN', 'WORKER');
    const ok = this.visible(s);
    return s.all
      .filter((r) => ok(r) && (!filter.status || r.status === filter.status) && (!filter.vehicleId || r.vehicleId === filter.vehicleId))
      .sort((a, b) => (filter.status === 'PENDING' ? a.createdAt.localeCompare(b.createdAt) : b.createdAt.localeCompare(a.createdAt)))
      .slice(0, filter.limit ?? 200)
      .map((r) => this.publicOf(r));
  };

  get: ApiClient['getRenewal'] = async (id) => {
    const s = await this.session('ADMIN', 'SUBADMIN', 'WORKER');
    const r = s.all.find((x) => x.id === id && this.visible(s)(x));
    if (!r) throw new ApiError('not_found', 404);
    return this.detail(s.db, r);
  };

  create: ApiClient['createRenewal'] = async (input) => {
    const s = await this.session('WORKER');
    const { db, user } = s;
    const assigned = db.assignments.some((a) => a.vehicleId === input.vehicleId && a.driverId === user.id && !a.unassignedAt);
    const v = db.vehicles.find((x) => x.id === input.vehicleId && x.tenantId === user.tenantId && !x.archivedAt);
    if (!assigned || !v) throw new ApiError('vehicle_not_assigned', 403);
    const today = this.ctx.today(db, user.tenantId!);
    const rules = documentRulesOf(db.tenants.find((t) => t.id === user.tenantId)?.settings);
    if (input.issuedAt > today) throw new ApiError('renewal_issued_in_future', 422);
    if (daysBetween(input.issuedAt, today) > MAX_ISSUED_AGE_DAYS) throw new ApiError('renewal_issued_too_old', 422);
    if (input.expiresAt <= today) throw new ApiError('renewal_already_expired', 422);
    if (input.expiresAt <= input.issuedAt || daysBetween(input.issuedAt, input.expiresAt) > MAX_VALIDITY_DAYS) throw new ApiError('renewal_invalid_dates', 422);
    const current = v.documents.filter((d) => d.type === input.type).sort((a, b) => b.expiresAt.localeCompare(a.expiresAt))[0];
    if (current && !renewalWindowOpen(current.expiresAt, today, rules.renewalWindowDays)) throw new ApiError('renewal_window_closed', 409);
    if (s.all.some((r) => r.vehicleId === v.id && r.type === input.type && r.status === 'PENDING')) throw new ApiError('renewal_already_pending', 409);
    const keys = [...new Set(input.fileKeys)];
    if (!keys.length || keys.some((k) => !db.files[k])) throw new ApiError('renewal_invalid_files', 422);
    if (s.all.some((r) => r.files.some((f) => keys.includes(f.key)))) throw new ApiError('renewal_file_already_used', 409);

    const isInspection = input.type === 'TECHNICAL_INSPECTION' || input.type === 'EMISSIONS';
    const suggested = isInspection
      ? suggestDueDate({ regime: regimeFor({ ...v, inspectionRegime: v.inspectionRegime ?? null, emissionsRegime: v.emissionsRegime ?? null }, input.type as 'TECHNICAL_INSPECTION', rules), identifier: v.identifier, inspectedOn: input.issuedAt }).dueOn
      : null;
    const r: MockRenewal = {
      id: crypto.randomUUID(),
      tenantId: user.tenantId!,
      vehicleId: v.id,
      vehicleIdentifier: v.identifier,
      vehicleType: v.type,
      type: input.type,
      status: 'PENDING',
      submittedById: user.id,
      submittedByName: `${user.firstName} ${user.lastName}`,
      number: input.number ?? null,
      issuedAt: input.issuedAt,
      expiresAt: input.expiresAt,
      suggestedExpiresAt: suggested,
      previousExpiresAt: current?.expiresAt ?? null,
      dateMismatch: dueDateMismatch(input.expiresAt, suggested),
      files: keys.map((key) => {
        const url = db.files[key];
        const mimeType = url.slice(5, url.indexOf(';'));
        return { key, mimeType, sizeBytes: Math.round(((url.length - url.indexOf(',') - 1) * 3) / 4) };
      }),
      reviewedById: null,
      reviewedByName: null,
      reviewedAt: null,
      approvedExpiresAt: null,
      reviewNote: null,
      createdAt: nowIso(),
    };
    s.all.push(r);
    await this.ctx.persist();
    return this.publicOf(r);
  };

  private async pending(id: string) {
    const s = await this.session('ADMIN', 'SUBADMIN');
    if (s.user.role === 'SUBADMIN' && !this.ctx.permissions(s.db, s.user).includes('documents.review')) throw new ApiError('missing_permission', 403);
    const r = s.all.find((x) => x.id === id && this.visible(s)(x));
    if (!r) throw new ApiError('not_found', 404);
    if (r.status !== 'PENDING') throw new ApiError('renewal_not_pending', 409);
    return { ...s, r };
  }

  approve: ApiClient['approveRenewal'] = async (id, input = {}) => {
    const { db, user, r } = await this.pending(id);
    const issuedAt = input.issuedAt ?? r.issuedAt;
    const expiresAt = input.expiresAt ?? r.expiresAt;
    if (expiresAt <= issuedAt || daysBetween(issuedAt, expiresAt) > MAX_VALIDITY_DAYS) throw new ApiError('renewal_invalid_dates', 422);
    const number = input.number !== undefined ? input.number : r.number;
    Object.assign(r, { status: 'APPROVED', reviewedById: user.id, reviewedByName: `${user.firstName} ${user.lastName}`, reviewedAt: nowIso(), approvedExpiresAt: expiresAt, number, reviewNote: input.note ?? null });
    const v = db.vehicles.find((x) => x.id === r.vehicleId)!;
    const doc = v.documents.filter((d) => d.type === r.type).sort((a, b) => b.expiresAt.localeCompare(a.expiresAt))[0];
    const fileKey = r.files[0]?.key ?? null;
    if (doc) Object.assign(doc, { number, issuedAt, expiresAt, fileKey });
    else v.documents.push({ id: crypto.randomUUID(), vehicleId: v.id, type: r.type, name: null, number, issuedAt, expiresAt, fileKey });
    this.ctx.audit(db, user, { action: 'document_renewal.approved', entityType: 'vehicle', entityId: v.id, data: { renewalId: r.id, type: r.type, previousExpiresAt: r.previousExpiresAt, expiresAt, declaredExpiresAt: r.expiresAt } });
    await this.ctx.persist();
    return this.detail(db, r);
  };

  reject: ApiClient['rejectRenewal'] = async (id, reason) => {
    if (reason.trim().length < 3) throw new ApiError('validation_failed', 422);
    const { db, user, r } = await this.pending(id);
    Object.assign(r, { status: 'REJECTED', reviewedById: user.id, reviewedByName: `${user.firstName} ${user.lastName}`, reviewedAt: nowIso(), reviewNote: reason.trim() });
    this.ctx.audit(db, user, { action: 'document_renewal.rejected', entityType: 'vehicle', entityId: r.vehicleId, data: { renewalId: r.id, type: r.type, reason: reason.trim() } });
    await this.ctx.persist();
    return this.detail(db, r);
  };

  cancel: ApiClient['cancelRenewal'] = async (id) => {
    const s = await this.session('WORKER');
    const r = s.all.find((x) => x.id === id && x.submittedById === s.user.id);
    if (!r) throw new ApiError('not_found', 404);
    if (r.status !== 'PENDING') throw new ApiError('renewal_not_pending', 409);
    r.status = 'CANCELLED';
    await this.ctx.persist();
    return this.detail(s.db, r);
  };
}
