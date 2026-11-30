/**
 * Vacaciones y licencias médicas en el modo demo: mismas reglas que la API (apps/api/src/leaves).
 */
import type { AuditAction } from '@audit/audit-actions';
import { pdfToLines } from '@expenses/pdf-lines';
import { addDays, businessDays, calendarDays, leavePhase, validateLeaveDates } from '@leaves/leave-rules';
import { extractMedicalLeave, MANUAL_EXTRACTION, type LeaveExtraction } from '@leaves/medical-leave-extract';
import { checklistRulesOf } from '@contract/daily-requirement';
import { SEED_IDS } from '@seed/ids';
import { ApiError, type ApiClient } from '../client';
import type { LeaveRequest } from '../leave-types';
import type { AuditLogEntry, EffectiveAccess, UserRole } from '../types';
import { loadPdfJs } from './expenses-mock';
import type { MockDb, MockUser } from './seed-data';
import { DEMO_IDS } from './seed-data';

type Stored = Omit<LeaveRequest, 'phase' | 'days' | 'businessDays' | 'canReview' | 'canCancel' | 'userName' | 'userRole'> & { tenantId: string; submittedById: string };
type DbWithLeaves = MockDb & { leaves?: Stored[] };

interface Ctx {
  me(...roles: UserRole[]): Promise<{ db: MockDb; user: MockUser }>;
  persist(): Promise<void>;
  access(db: MockDb, user: MockUser): EffectiveAccess;
  today(db: MockDb, tenantId: string): string;
  audit(db: MockDb, user: MockUser, entry: Pick<AuditLogEntry, 'entityType' | 'entityId' | 'data'> & { action: AuditAction }): void;
}

const clone = <T>(v: T): T => structuredClone(v);
const nowIso = () => new Date().toISOString();
const fullName = (u: { firstName: string; lastName: string } | undefined) => (u ? `${u.firstName} ${u.lastName}` : '—');

function seedLeaves(db: MockDb, today: string): Stored[] {
  const base = { tenantId: SEED_IDS.tenant, folio: null, note: null, fileKey: null, fileMimeType: null, extraction: null, manuallyEdited: false, reviewNote: null, substitution: null, cancelledByName: null, cancelledAt: null };
  const out: Stored[] = [];
  const w2 = db.users.find((u) => u.id === SEED_IDS.users.worker2);
  if (w2) {
    out.push({
      ...base,
      id: '019a0000-0000-7000-8000-00000000c001',
      userId: w2.id,
      kind: 'VACATION',
      status: 'PENDING',
      startsOn: addDays(today, 14),
      endsOn: addDays(today, 27),
      note: 'Vacaciones de verano con la familia',
      submittedById: w2.id,
      submittedByName: fullName(w2),
      onBehalf: false,
      reviewedByName: null,
      reviewedAt: null,
      createdAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    });
  }
  const w4 = db.users.find((u) => u.id === DEMO_IDS.worker4);
  const admin = db.users.find((u) => u.id === SEED_IDS.users.admin);
  if (w4 && w4.tenantId === SEED_IDS.tenant) {
    out.push({
      ...base,
      id: '019a0000-0000-7000-8000-00000000c002',
      userId: w4.id,
      kind: 'MEDICAL_LEAVE',
      status: 'APPROVED',
      startsOn: addDays(today, -2),
      endsOn: addDays(today, 4),
      folio: '3-45678912',
      extraction: { status: 'EXTRACTED', warnings: ['end_calculated'] },
      submittedById: w4.id,
      submittedByName: fullName(w4),
      onBehalf: false,
      reviewedByName: fullName(admin),
      reviewedAt: new Date(Date.now() - 86_400_000).toISOString(),
      createdAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    });
  }
  return out;
}

async function dataUrlBytes(url: string): Promise<{ mime: string; bytes: Uint8Array }> {
  const res = await fetch(url);
  const blob = await res.blob();
  return { mime: blob.type || url.slice(5, url.indexOf(';')), bytes: new Uint8Array(await blob.arrayBuffer()) };
}

export class MockLeaves {
  constructor(private readonly ctx: Ctx) {}

  private all(db: MockDb): Stored[] {
    const d = db as DbWithLeaves;
    d.leaves ??= seedLeaves(db, this.ctx.today(db, SEED_IDS.tenant));
    return d.leaves;
  }

  private canDecide(db: MockDb, me: MockUser, target: MockUser | undefined): boolean {
    if (!target || target.id === me.id) return false;
    if (me.role === 'ADMIN') return target.role === 'WORKER' || target.role === 'SUBADMIN';
    if (me.role !== 'SUBADMIN' || target.role !== 'WORKER') return false;
    const scope = this.ctx.access(db, me).driverScope;
    return !scope || scope.includes(target.id);
  }

  private visible(db: MockDb, me: MockUser, l: Stored): boolean {
    if (l.tenantId !== me.tenantId) return false;
    if (l.userId === me.id || me.role === 'ADMIN') return true;
    if (me.role !== 'SUBADMIN') return false;
    return this.canDecide(db, me, db.users.find((u) => u.id === l.userId));
  }

  private present(db: MockDb, me: MockUser, l: Stored): LeaveRequest {
    const today = this.ctx.today(db, l.tenantId);
    const holidays = checklistRulesOf(db.tenants.find((t) => t.id === l.tenantId)?.settings).holidays;
    const target = db.users.find((u) => u.id === l.userId);
    const phase = l.status === 'APPROVED' ? leavePhase(l, today) : null;
    const own = l.userId === me.id;
    const decider = this.canDecide(db, me, target);
    const { tenantId: _t, submittedById: _s, ...rest } = l;
    return {
      ...clone(rest),
      userName: fullName(target),
      userRole: target?.role ?? 'WORKER',
      phase,
      days: calendarDays(l.startsOn, l.endsOn),
      businessDays: businessDays(l.startsOn, l.endsOn, holidays),
      canReview: l.status === 'PENDING' && decider,
      canCancel: (own && (l.status === 'PENDING' || phase === 'UPCOMING')) || (decider && (phase === 'UPCOMING' || phase === 'ONGOING')),
    };
  }

  list: ApiClient['listLeaves'] = async (filter = {}) => {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN', 'WORKER');
    const rows = this.all(db)
      .filter((l) => this.visible(db, user, l))
      .filter((l) => !filter.status || l.status === filter.status)
      .filter((l) => !filter.userId || l.userId === filter.userId)
      .filter((l) => !filter.mine || l.userId === user.id)
      .filter((l) => !filter.toReview || (l.status === 'PENDING' && this.canDecide(db, user, db.users.find((u) => u.id === l.userId))))
      .filter((l) => !filter.from || l.endsOn >= filter.from)
      .filter((l) => !filter.to || l.startsOn <= filter.to)
      .sort((a, b) => (filter.toReview ? a.createdAt.localeCompare(b.createdAt) : b.startsOn.localeCompare(a.startsOn) || b.createdAt.localeCompare(a.createdAt)));
    return rows.slice(0, filter.limit ?? 200).map((l) => this.present(db, user, l));
  };

  get: ApiClient['getLeave'] = async (id) => {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN', 'WORKER');
    const l = this.all(db).find((x) => x.id === id && this.visible(db, user, x));
    if (!l) throw new ApiError('not_found', 404);
    return this.present(db, user, l);
  };

  private async read(db: MockDb, key: string): Promise<LeaveExtraction> {
    const url = db.files[key];
    if (!url) throw new ApiError('leave_invalid_file', 422);
    const { mime, bytes } = await dataUrlBytes(url);
    if (mime !== 'application/pdf') return MANUAL_EXTRACTION;
    try {
      return extractMedicalLeave(await pdfToLines(await loadPdfJs(), bytes, 2));
    } catch {
      return { ...MANUAL_EXTRACTION, status: 'FAILED', warnings: ['no_text'] };
    }
  }

  extract: ApiClient['extractLeave'] = async (fileKey) => {
    const { db } = await this.ctx.me('ADMIN', 'SUBADMIN', 'WORKER');
    return this.read(db, fileKey);
  };

  create: ApiClient['createLeave'] = async (input) => {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN', 'WORKER');
    const leaves = this.all(db);
    const today = this.ctx.today(db, user.tenantId!);
    const targetId = input.userId ?? user.id;
    const onBehalf = targetId !== user.id;
    const target = db.users.find((u) => u.id === targetId && u.tenantId === user.tenantId);
    if (!target) throw new ApiError('user_not_found', 404);
    if (onBehalf ? !this.canDecide(db, user, target) : !['WORKER', 'SUBADMIN'].includes(user.role)) throw new ApiError('leave_not_allowed', 403);
    if (!target.isActive) throw new ApiError('user_inactive', 422);
    const err = validateLeaveDates({ kind: input.kind, startsOn: input.startsOn, endsOn: input.endsOn, today, onBehalf });
    if (err) throw new ApiError(err, 422);
    if (input.kind === 'MEDICAL_LEAVE' && !input.fileKey) throw new ApiError('leave_file_required', 422);
    if (input.fileKey && leaves.some((l) => l.fileKey === input.fileKey)) throw new ApiError('leave_file_already_used', 409);
    const clash = leaves.some(
      (l) => l.tenantId === user.tenantId && l.userId === targetId && l.kind === input.kind && (l.status === 'PENDING' || l.status === 'APPROVED') && l.startsOn <= input.endsOn && l.endsOn >= input.startsOn,
    );
    if (clash) throw new ApiError('leave_overlap', 409);
    const ex = input.fileKey && input.kind === 'MEDICAL_LEAVE' ? await this.read(db, input.fileKey) : null;
    const edited = !!ex && ((!!ex.startsOn && ex.startsOn !== input.startsOn) || (!!ex.endsOn && ex.endsOn !== input.endsOn));
    const mime = input.fileKey ? (await dataUrlBytes(db.files[input.fileKey])).mime : null;
    const row: Stored = {
      id: crypto.randomUUID(),
      tenantId: user.tenantId!,
      userId: targetId,
      kind: input.kind,
      status: onBehalf ? 'APPROVED' : 'PENDING',
      startsOn: input.startsOn,
      endsOn: input.endsOn,
      folio: input.folio?.trim() || (ex?.folio && !edited ? ex.folio : null),
      note: input.note?.trim() || null,
      fileKey: input.fileKey ?? null,
      fileMimeType: mime,
      extraction: ex ? { status: ex.status, warnings: ex.warnings } : null,
      manuallyEdited: edited,
      submittedById: user.id,
      submittedByName: fullName(user),
      onBehalf,
      reviewedByName: onBehalf ? fullName(user) : null,
      reviewedAt: onBehalf ? nowIso() : null,
      reviewNote: null,
      substitution: null,
      cancelledByName: null,
      cancelledAt: null,
      createdAt: nowIso(),
    };
    leaves.push(row);
    if (onBehalf) this.ctx.audit(db, user, { action: 'leave.registered', entityType: 'leave', entityId: row.id, data: { kind: row.kind, userId: targetId, userName: fullName(target), startsOn: row.startsOn, endsOn: row.endsOn } });
    await this.ctx.persist();
    return this.present(db, user, row);
  };

  private async pending(id: string) {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN');
    const l = this.all(db).find((x) => x.id === id && this.visible(db, user, x));
    if (!l) throw new ApiError('not_found', 404);
    const target = db.users.find((u) => u.id === l.userId);
    if (!this.canDecide(db, user, target)) throw new ApiError('leave_cannot_review', 403);
    if (l.status !== 'PENDING') throw new ApiError('leave_not_pending', 409);
    return { db, user, l, target: target! };
  }

  approve: ApiClient['approveLeave'] = async (id, input = {}) => {
    const { db, user, l, target } = await this.pending(id);
    if (input.substituteId) {
      if (user.role !== 'ADMIN' || target.role !== 'SUBADMIN') throw new ApiError('leave_substitute_not_allowed', 422);
      const sub = db.users.find((u) => u.id === input.substituteId && u.tenantId === user.tenantId && u.role === 'SUBADMIN' && u.isActive);
      if (!sub || sub.id === target.id) throw new ApiError('substitution_requires_supervisors', 422);
      const overlap = (absentId: string) => db.substitutions.some((s) => s.tenantId === user.tenantId && s.absentId === absentId && !s.cancelledAt && s.startsOn <= l.endsOn && s.endsOn >= l.startsOn);
      if (overlap(target.id)) throw new ApiError('substitution_overlap', 409);
      if (overlap(sub.id)) throw new ApiError('substitute_on_vacation', 409);
      const sid = crypto.randomUUID();
      db.substitutions.push({ id: sid, tenantId: user.tenantId!, kind: l.kind, absentId: target.id, substituteId: sub.id, startsOn: l.startsOn, endsOn: l.endsOn, reason: l.kind === 'VACATION' ? 'Vacaciones aprobadas' : 'Licencia médica aprobada', createdById: user.id, createdAt: nowIso(), cancelledAt: null, cancelledById: null });
      this.ctx.audit(db, user, { action: 'substitution.created', entityType: 'substitution', entityId: sid, data: { kind: l.kind, absentName: fullName(target), substituteName: fullName(sub), startsOn: l.startsOn, endsOn: l.endsOn } });
      l.substitution = { id: sid, substituteName: fullName(sub), cancelled: false, endsOn: l.endsOn };
    }
    Object.assign(l, { status: 'APPROVED', reviewedByName: fullName(user), reviewedAt: nowIso(), reviewNote: input.note?.trim() || null });
    this.ctx.audit(db, user, { action: 'leave.approved', entityType: 'leave', entityId: l.id, data: { kind: l.kind, userId: l.userId, userName: fullName(target), startsOn: l.startsOn, endsOn: l.endsOn } });
    await this.ctx.persist();
    return this.present(db, user, l);
  };

  reject: ApiClient['rejectLeave'] = async (id, reason) => {
    if (reason.trim().length < 3) throw new ApiError('validation_failed', 422);
    const { db, user, l, target } = await this.pending(id);
    Object.assign(l, { status: 'REJECTED', reviewedByName: fullName(user), reviewedAt: nowIso(), reviewNote: reason.trim() });
    this.ctx.audit(db, user, { action: 'leave.rejected', entityType: 'leave', entityId: l.id, data: { kind: l.kind, userId: l.userId, userName: fullName(target), startsOn: l.startsOn, endsOn: l.endsOn, reason: reason.trim() } });
    await this.ctx.persist();
    return this.present(db, user, l);
  };

  cancel: ApiClient['cancelLeave'] = async (id) => {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN', 'WORKER');
    const l = this.all(db).find((x) => x.id === id && this.visible(db, user, x));
    if (!l) throw new ApiError('not_found', 404);
    const view = this.present(db, user, l);
    if (!view.canCancel) throw new ApiError(l.status === 'PENDING' || l.status === 'APPROVED' ? 'leave_cannot_cancel' : 'leave_closed', l.status === 'PENDING' || l.status === 'APPROVED' ? 403 : 409);
    const today = this.ctx.today(db, l.tenantId);
    const yesterday = addDays(today, -1);
    const endEarly = view.phase === 'ONGOING' && yesterday >= l.startsOn;
    const target = db.users.find((u) => u.id === l.userId);
    const previousEndsOn = l.endsOn;
    if (endEarly) l.endsOn = yesterday;
    else Object.assign(l, { status: 'CANCELLED', cancelledAt: nowIso(), cancelledByName: fullName(user) });
    this.ctx.audit(db, user, { action: endEarly ? 'leave.ended_early' : 'leave.cancelled', entityType: 'leave', entityId: l.id, data: { kind: l.kind, userId: l.userId, userName: fullName(target), startsOn: l.startsOn, endsOn: previousEndsOn, ...(endEarly ? { newEndsOn: yesterday } : {}) } });
    if (l.substitution && !l.substitution.cancelled) {
      const s = db.substitutions.find((x) => x.id === l.substitution!.id);
      if (s && !s.cancelledAt && s.endsOn >= today) {
        s.cancelledAt = nowIso();
        s.cancelledById = user.id;
        l.substitution.cancelled = true;
      }
    }
    await this.ctx.persist();
    return this.present(db, user, l);
  };

  /** Pendientes que el usuario puede aprobar (panel). */
  pendingCount(db: MockDb, user: MockUser): number {
    return this.all(db).filter((l) => l.tenantId === user.tenantId && l.status === 'PENDING' && this.canDecide(db, user, db.users.find((u) => u.id === l.userId))).length;
  }

  /** Aprobadas que cubren `date`, para el aviso de checklist y la lista de ausentes. */
  onLeave(db: MockDb, tenantId: string, date: string) {
    return this.all(db).filter((l) => l.tenantId === tenantId && l.status === 'APPROVED' && l.startsOn <= date && l.endsOn >= date);
  }

  /** Ausencia aprobada en curso o próxima del usuario. */
  current(db: MockDb, user: MockUser): LeaveRequest | null {
    const today = this.ctx.today(db, user.tenantId!);
    const l = this.all(db)
      .filter((x) => x.tenantId === user.tenantId && x.userId === user.id && x.status === 'APPROVED' && x.endsOn >= today)
      .sort((a, b) => a.startsOn.localeCompare(b.startsOn))[0];
    return l ? this.present(db, user, l) : null;
  }
}
