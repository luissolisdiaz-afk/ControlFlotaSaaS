import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type LeaveKind, type LeaveStatus, type UserRole } from '@prisma/client';
import { LEAVE_ENTITY } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { conflict, forbidden, notFound, unprocessable } from '../common/api-error';
import { localDateKey } from '../common/geo';
import { canSeeDriver, driverFilter, type TenantPrincipal } from '../common/principal';
import { checklistRulesOf } from '../checklists/daily-requirement';
import { env } from '../config/env';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { SubstitutionsService } from '../supervisors/substitutions.controller';
import { pdfLinesIsolated } from '../uploads/pdf-jobs';
import { StorageService } from '../uploads/storage.service';
import { addDays, businessDays, calendarDays, leavePhase, validateLeaveDates } from './leave-rules';
import { extractMedicalLeave, MANUAL_EXTRACTION, type LeaveExtraction } from './medical-leave-extract';

export interface CreateLeaveInput {
  kind: LeaveKind;
  startsOn: string;
  endsOn: string;
  /** Clave de POST /uploads (kind DOCUMENT). Obligatoria en la licencia médica. */
  fileKey: string | null;
  folio: string | null;
  note: string | null;
  /** Solo supervisor / gerente: registrar en nombre de otra persona (queda aprobada). */
  userId: string | null;
}

export interface ListLeavesFilter {
  status?: LeaveStatus;
  userId?: string;
  /** Solo las propias (pestaña "Mis solicitudes" del supervisor). */
  mine?: boolean;
  /** Solo las que puedo aprobar ahora (bandeja). */
  toReview?: boolean;
  from?: string;
  to?: string;
  limit: number;
}

const person = { select: { firstName: true, lastName: true } } as const;
const include = {
  user: { select: { firstName: true, lastName: true, role: true, email: true, isActive: true } },
  submittedBy: person,
  reviewedBy: person,
  cancelledBy: person,
  attachment: { select: { storageKey: true, mimeType: true, sizeBytes: true } },
  substitution: { select: { id: true, cancelledAt: true, endsOn: true, substitute: person } },
} satisfies Prisma.LeaveRequestInclude;
type Row = Prisma.LeaveRequestGetPayload<{ include: typeof include }>;

const day = (d: Date) => d.toISOString().slice(0, 10);
const asDate = (d: string) => new Date(`${d}T00:00:00Z`);
const name = (u: { firstName: string; lastName: string } | null) => (u ? `${u.firstName} ${u.lastName}` : null);

/** Lo que se guarda de la lectura del PDF: solo estado, valores y advertencias (nunca el texto). */
function storedExtraction(ex: LeaveExtraction): Prisma.InputJsonObject {
  return { status: ex.status, values: { startsOn: ex.startsOn, endsOn: ex.endsOn, days: ex.days, folio: ex.folio }, warnings: ex.warnings };
}

/**
 * Vacaciones y licencias médicas (reglas en leave-rules.ts):
 * - Conductor: solicita / sube y ve las suyas.
 * - Supervisor: aprueba las de los conductores de su alcance (incluido el modo reemplazo),
 *   solicita las propias y puede registrar en nombre de sus conductores.
 * - Gerente (Admin): aprueba todas, incluidas las de los supervisores, y al aprobar la de un
 *   supervisor puede designar su reemplazante.
 */
@Injectable()
export class LeavesService {
  private readonly logger = new Logger(LeavesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly mail: MailService,
    private readonly substitutions: SubstitutionsService,
  ) {}

  private async ctx(tenantId: string) {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true, settings: true } });
    return { today: localDateKey(new Date(), t.timezone), holidays: checklistRulesOf(t.settings).holidays };
  }

  /** ¿Puede este usuario aprobar (o registrar) ausencias de esa persona? */
  static canDecide(p: TenantPrincipal, user: { id: string; role: UserRole }): boolean {
    if (user.id === p.userId) return false;
    if (p.role === 'ADMIN') return user.role === 'WORKER' || user.role === 'SUBADMIN';
    return p.role === 'SUBADMIN' && user.role === 'WORKER' && canSeeDriver(p, user.id);
  }

  private visibleWhere(p: TenantPrincipal): Prisma.LeaveRequestWhereInput {
    if (p.role === 'WORKER') return { tenantId: p.tenantId, userId: p.userId };
    if (p.role === 'SUBADMIN') return { tenantId: p.tenantId, OR: [{ userId: p.userId }, { userId: driverFilter(p), user: { role: 'WORKER' } }] };
    return { tenantId: p.tenantId };
  }

  /** Lo que el usuario puede aprobar: pendientes de otros dentro de su alcance. */
  private reviewableWhere(p: TenantPrincipal): Prisma.LeaveRequestWhereInput {
    if (p.role === 'ADMIN') return { tenantId: p.tenantId, status: 'PENDING', userId: { not: p.userId }, user: { role: { in: ['WORKER', 'SUBADMIN'] } } };
    if (p.role === 'SUBADMIN') return { tenantId: p.tenantId, status: 'PENDING', AND: [{ userId: { not: p.userId } }, { userId: driverFilter(p) }], user: { role: 'WORKER' } };
    return { id: { in: [] } };
  }

  private serialize(r: Row, p: TenantPrincipal, today: string, holidays: string[]) {
    const startsOn = day(r.startsOn);
    const endsOn = day(r.endsOn);
    const phase = r.status === 'APPROVED' ? leavePhase({ startsOn, endsOn }, today) : null;
    const own = r.userId === p.userId;
    const decider = LeavesService.canDecide(p, { id: r.userId, role: r.user.role });
    const ex = r.extraction as { status: LeaveExtraction['status']; warnings: LeaveExtraction['warnings']; values: Record<string, unknown> } | null;
    return {
      id: r.id,
      userId: r.userId,
      userName: name(r.user)!,
      userRole: r.user.role,
      kind: r.kind,
      status: r.status,
      phase,
      startsOn,
      endsOn,
      days: calendarDays(startsOn, endsOn),
      businessDays: businessDays(startsOn, endsOn, holidays),
      folio: r.folio,
      note: r.note,
      fileKey: r.attachment?.storageKey ?? null,
      fileMimeType: r.attachment?.mimeType ?? null,
      extraction: ex ? { status: ex.status, warnings: ex.warnings } : null,
      manuallyEdited: r.manuallyEdited,
      submittedByName: name(r.submittedBy),
      onBehalf: !!r.submittedById && r.submittedById !== r.userId,
      reviewedByName: name(r.reviewedBy),
      reviewedAt: r.reviewedAt?.toISOString() ?? null,
      reviewNote: r.reviewNote,
      substitution: r.substitution
        ? { id: r.substitution.id, substituteName: name(r.substitution.substitute)!, cancelled: !!r.substitution.cancelledAt, endsOn: day(r.substitution.endsOn) }
        : null,
      cancelledByName: name(r.cancelledBy),
      cancelledAt: r.cancelledAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      canReview: r.status === 'PENDING' && decider,
      canCancel: (own && (r.status === 'PENDING' || phase === 'UPCOMING')) || (decider && (phase === 'UPCOMING' || phase === 'ONGOING')),
    };
  }

  private async findVisible(p: TenantPrincipal, id: string): Promise<Row> {
    const r = await this.prisma.leaveRequest.findFirst({ where: { id, ...this.visibleWhere(p) }, include });
    if (!r) throw notFound();
    return r;
  }

  async list(p: TenantPrincipal, f: ListLeavesFilter) {
    const { today, holidays } = await this.ctx(p.tenantId);
    const and: Prisma.LeaveRequestWhereInput[] = [this.visibleWhere(p)];
    if (f.toReview) and.push(this.reviewableWhere(p));
    if (f.mine) and.push({ userId: p.userId });
    if (f.userId) and.push({ userId: f.userId });
    if (f.status) and.push({ status: f.status });
    if (f.from) and.push({ endsOn: { gte: asDate(f.from) } });
    if (f.to) and.push({ startsOn: { lte: asDate(f.to) } });
    const rows = await this.prisma.leaveRequest.findMany({
      where: { AND: and },
      include,
      // Bandeja: la más antigua primero (orden de llegada). Historial: la más reciente primero.
      orderBy: f.toReview ? [{ createdAt: 'asc' }] : [{ startsOn: 'desc' }, { createdAt: 'desc' }],
      take: f.limit,
    });
    return rows.map((r) => this.serialize(r, p, today, holidays));
  }

  async get(p: TenantPrincipal, id: string) {
    const { today, holidays } = await this.ctx(p.tenantId);
    return this.serialize(await this.findVisible(p, id), p, today, holidays);
  }

  /** Archivo subido por el mismo usuario como DOCUMENT y sin usar en otra solicitud. */
  private async ownAttachment(p: TenantPrincipal, key: string) {
    const att = await this.prisma.attachment.findFirst({
      where: { tenantId: p.tenantId, storageKey: key, uploadedById: p.userId, kind: 'DOCUMENT' },
      select: { id: true, storageKey: true, mimeType: true, leaveRequest: { select: { id: true } } },
    });
    if (!att) throw unprocessable('leave_invalid_file');
    if (att.leaveRequest) throw conflict('leave_file_already_used');
    return att;
  }

  /** Lee el PDF; una foto o un PDF ilegible se rellenan a mano. Nunca lanza. */
  private async read(att: { storageKey: string; mimeType: string }): Promise<LeaveExtraction> {
    if (att.mimeType !== 'application/pdf') return MANUAL_EXTRACTION;
    try {
      const lines = await pdfLinesIsolated(await this.storage.read(att.storageKey), 2);
      return extractMedicalLeave(lines);
    } catch {
      return { ...MANUAL_EXTRACTION, status: 'FAILED', warnings: ['no_text'] };
    }
  }

  /** Vista previa para autorrellenar el formulario con lo que dice la licencia. */
  async extract(p: TenantPrincipal, fileKey: string): Promise<LeaveExtraction> {
    return this.read(await this.ownAttachment(p, fileKey));
  }

  async create(p: TenantPrincipal, input: CreateLeaveInput) {
    const { today, holidays } = await this.ctx(p.tenantId);
    const targetId = input.userId ?? p.userId;
    const onBehalf = targetId !== p.userId;
    const target = await this.prisma.user.findFirst({ where: { id: targetId, tenantId: p.tenantId }, select: { id: true, role: true, isActive: true } });
    if (!target) throw notFound('user_not_found');
    if (onBehalf ? !LeavesService.canDecide(p, target) : !['WORKER', 'SUBADMIN'].includes(p.role)) throw forbidden('leave_not_allowed');
    if (!target.isActive) throw unprocessable('user_inactive');

    const dateError = validateLeaveDates({ kind: input.kind, startsOn: input.startsOn, endsOn: input.endsOn, today, onBehalf });
    if (dateError) throw unprocessable(dateError);
    if (input.kind === 'MEDICAL_LEAVE' && !input.fileKey) throw unprocessable('leave_file_required');

    const att = input.fileKey ? await this.ownAttachment(p, input.fileKey) : null;
    const ex = att && input.kind === 'MEDICAL_LEAVE' ? await this.read(att) : null;
    // Se cambiaron a mano las fechas que se leyeron del PDF: el revisor lo ve destacado.
    const edited = !!ex && ((!!ex.startsOn && ex.startsOn !== input.startsOn) || (!!ex.endsOn && ex.endsOn !== input.endsOn));
    const now = new Date();

    const created = await this.prisma
      .$transaction(async (tx) => {
        // Bloquea a la persona: dos solicitudes simultáneas no pueden solaparse.
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${targetId}::uuid AND tenant_id = ${p.tenantId}::uuid FOR UPDATE`;
        const clash = await tx.leaveRequest.findFirst({
          where: { tenantId: p.tenantId, userId: targetId, kind: input.kind, status: { in: ['PENDING', 'APPROVED'] }, startsOn: { lte: asDate(input.endsOn) }, endsOn: { gte: asDate(input.startsOn) } },
          select: { id: true },
        });
        if (clash) throw conflict('leave_overlap');
        const r = await tx.leaveRequest.create({
          data: {
            tenantId: p.tenantId,
            userId: targetId,
            kind: input.kind,
            status: onBehalf ? 'APPROVED' : 'PENDING',
            startsOn: asDate(input.startsOn),
            endsOn: asDate(input.endsOn),
            folio: input.folio ?? (ex?.folio && !edited ? ex.folio : null),
            note: input.note,
            attachmentId: att?.id ?? null,
            extraction: ex ? storedExtraction(ex) : undefined,
            manuallyEdited: edited,
            submittedById: p.userId,
            ...(onBehalf ? { reviewedById: p.userId, reviewedAt: now } : {}),
          },
          include,
        });
        if (onBehalf) {
          await this.audit.log(
            { tenantId: p.tenantId, actorId: p.userId, action: 'leave.registered', entityType: LEAVE_ENTITY, entityId: r.id, data: { kind: r.kind, userId: targetId, userName: name(r.user), startsOn: input.startsOn, endsOn: input.endsOn } },
            tx,
          );
        }
        return r;
      })
      .catch((e: unknown) => {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('leave_file_already_used');
        throw e;
      });

    if (created.status === 'PENDING') void this.notifyReviewers(p.tenantId, created);
    return this.serialize(created, p, today, holidays);
  }

  /** Busca una pendiente que este usuario puede decidir. */
  private async pendingForReview(p: TenantPrincipal, id: string): Promise<Row> {
    const r = await this.findVisible(p, id);
    if (!LeavesService.canDecide(p, { id: r.userId, role: r.user.role })) throw forbidden('leave_cannot_review');
    if (r.status !== 'PENDING') throw conflict('leave_not_pending');
    return r;
  }

  async approve(p: TenantPrincipal, id: string, input: { note: string | null; substituteId?: string | null }) {
    const r = await this.pendingForReview(p, id);
    const startsOn = day(r.startsOn);
    const endsOn = day(r.endsOn);
    // El reemplazante de un supervisor lo designa el gerente al aprobar (usa el modo vacaciones existente).
    let substitutionId: string | null = null;
    if (input.substituteId) {
      if (p.role !== 'ADMIN' || r.user.role !== 'SUBADMIN') throw unprocessable('leave_substitute_not_allowed');
      const s = await this.substitutions.create(p, { kind: r.kind, absentId: r.userId, substituteId: input.substituteId, startsOn, endsOn, reason: r.kind === 'VACATION' ? 'Vacaciones aprobadas' : 'Licencia médica aprobada' });
      substitutionId = s.id;
    }
    try {
      await this.prisma.$transaction(async (tx) => {
        // Solo una decisión gana si dos revisores aprueban a la vez.
        const updated = await tx.leaveRequest.updateMany({
          where: { id, tenantId: p.tenantId, status: 'PENDING' },
          data: { status: 'APPROVED', reviewedById: p.userId, reviewedAt: new Date(), reviewNote: input.note, substitutionId },
        });
        if (updated.count !== 1) throw conflict('leave_not_pending');
        await this.audit.log(
          { tenantId: p.tenantId, actorId: p.userId, action: 'leave.approved', entityType: LEAVE_ENTITY, entityId: id, data: { kind: r.kind, userId: r.userId, userName: name(r.user), startsOn, endsOn, substitutionId } },
          tx,
        );
      });
    } catch (e) {
      if (substitutionId) await this.substitutions.cancel(p, substitutionId).catch(() => undefined);
      throw e;
    }
    const out = await this.get(p, id);
    void this.notifyRequester(r, out.status, input.note);
    return out;
  }

  async reject(p: TenantPrincipal, id: string, reason: string) {
    const r = await this.pendingForReview(p, id);
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.leaveRequest.updateMany({
        where: { id, tenantId: p.tenantId, status: 'PENDING' },
        data: { status: 'REJECTED', reviewedById: p.userId, reviewedAt: new Date(), reviewNote: reason },
      });
      if (updated.count !== 1) throw conflict('leave_not_pending');
      await this.audit.log(
        { tenantId: p.tenantId, actorId: p.userId, action: 'leave.rejected', entityType: LEAVE_ENTITY, entityId: id, data: { kind: r.kind, userId: r.userId, userName: name(r.user), startsOn: day(r.startsOn), endsOn: day(r.endsOn), reason } },
        tx,
      );
    });
    const out = await this.get(p, id);
    void this.notifyRequester(r, out.status, reason);
    return out;
  }

  /**
   * - Quien la pidió: retira una pendiente o una aprobada que todavía no empieza.
   * - Quien aprueba: anula una aprobada que no empieza, o termina hoy una en curso (vuelve
   *   antes): queda hasta ayer y desde hoy se le vuelve a pedir el checklist.
   * Si tenía un reemplazo de supervisor asociado, también se cancela o se termina.
   */
  async cancel(p: TenantPrincipal, id: string) {
    const { today } = await this.ctx(p.tenantId);
    const r = await this.findVisible(p, id);
    const own = r.userId === p.userId;
    const decider = LeavesService.canDecide(p, { id: r.userId, role: r.user.role });
    const startsOn = day(r.startsOn);
    const phase = r.status === 'APPROVED' ? leavePhase({ startsOn, endsOn: day(r.endsOn) }, today) : null;
    const allowed = (own && (r.status === 'PENDING' || phase === 'UPCOMING')) || (decider && (phase === 'UPCOMING' || phase === 'ONGOING'));
    if (!allowed) throw r.status === 'PENDING' || r.status === 'APPROVED' ? forbidden('leave_cannot_cancel') : conflict('leave_closed');

    const yesterday = addDays(today, -1);
    const endEarly = phase === 'ONGOING' && yesterday >= startsOn;
    await this.prisma.$transaction(async (tx) => {
      const data: Prisma.LeaveRequestUncheckedUpdateManyInput = endEarly
        ? { endsOn: asDate(yesterday) }
        : { status: 'CANCELLED', cancelledAt: new Date(), cancelledById: p.userId };
      const updated = await tx.leaveRequest.updateMany({ where: { id, tenantId: p.tenantId, status: r.status, endsOn: r.endsOn }, data });
      if (updated.count !== 1) throw conflict('leave_closed');
      await this.audit.log(
        {
          tenantId: p.tenantId,
          actorId: p.userId,
          action: endEarly ? 'leave.ended_early' : 'leave.cancelled',
          entityType: LEAVE_ENTITY,
          entityId: id,
          data: { kind: r.kind, userId: r.userId, userName: name(r.user), startsOn, endsOn: day(r.endsOn), ...(endEarly ? { newEndsOn: yesterday } : {}), previousStatus: r.status },
        },
        tx,
      );
    });
    if (r.substitution && !r.substitution.cancelledAt && day(r.substitution.endsOn) >= today) {
      await this.substitutions.cancel(p, r.substitution.id).catch((e: unknown) => this.logger.warn(`No se pudo cerrar el reemplazo ${r.substitution!.id}: ${(e as Error).message}`));
    }
    return this.get(p, id);
  }

  /** Pendientes que este usuario puede aprobar (panel "Necesita atención"). */
  pendingCount(p: TenantPrincipal) {
    return this.prisma.leaveRequest.count({ where: this.reviewableWhere(p) });
  }

  /** Personas con vacaciones o licencia aprobadas que cubren `date` (YYYY-MM-DD). */
  async absentOn(tenantId: string, date: string, userIds?: string[]): Promise<Set<string>> {
    const d = asDate(date);
    const rows = await this.prisma.leaveRequest.findMany({
      where: { tenantId, status: 'APPROVED', startsOn: { lte: d }, endsOn: { gte: d }, ...(userIds ? { userId: { in: userIds } } : {}) },
      select: { userId: true },
    });
    return new Set(rows.map((r) => r.userId));
  }

  /** Ausencia aprobada en curso o próxima de un usuario (aviso en su pantalla de inicio). */
  async currentFor(p: TenantPrincipal) {
    const { today, holidays } = await this.ctx(p.tenantId);
    const r = await this.prisma.leaveRequest.findFirst({
      where: { tenantId: p.tenantId, userId: p.userId, status: 'APPROVED', endsOn: { gte: asDate(today) } },
      include,
      orderBy: { startsOn: 'asc' },
    });
    return r ? this.serialize(r, p, today, holidays) : null;
  }

  // --- Avisos por correo (nunca rompen la operación) ------------------------------------------

  private describe(r: Pick<Row, 'kind' | 'startsOn' | 'endsOn' | 'user'>) {
    const kind = r.kind === 'VACATION' ? 'Vacaciones' : 'Licencia médica';
    const fmt = (d: Date) => day(d).split('-').reverse().join('/');
    return `${kind} de ${name(r.user)}: del ${fmt(r.startsOn)} al ${fmt(r.endsOn)} (${calendarDays(day(r.startsOn), day(r.endsOn))} días).`;
  }

  private async notifyReviewers(tenantId: string, r: Row) {
    try {
      let to: string[] = [];
      if (r.user.role === 'WORKER') {
        const sups = await this.prisma.user.findMany({ where: { tenantId, role: 'SUBADMIN', isActive: true }, select: { email: true, driverScope: true } });
        // Supervisores que lo tienen a cargo de forma explícita; si nadie, el gerente.
        to = sups.filter((s) => Array.isArray(s.driverScope) && (s.driverScope as unknown[]).includes(r.userId)).map((s) => s.email);
      }
      if (!to.length) to = (await this.prisma.user.findMany({ where: { tenantId, role: 'ADMIN', isActive: true }, select: { email: true } })).map((u) => u.email);
      const subject = r.kind === 'VACATION' ? `Solicitud de vacaciones de ${name(r.user)}` : `Licencia médica de ${name(r.user)}`;
      await Promise.all(to.slice(0, 20).map((email) => this.mail.send({ to: email, template: 'leave_requested', subject, text: this.describe(r), link: `${env().APP_PUBLIC_URL}/company/leaves` })));
    } catch (e) {
      this.logger.warn(`Aviso de ausencia no enviado: ${(e as Error).message}`);
    }
  }

  private async notifyRequester(r: Row, status: LeaveStatus, note: string | null) {
    if (!r.user.isActive) return;
    const verdict = status === 'APPROVED' ? 'aprobada' : 'rechazada';
    const link = `${env().APP_PUBLIC_URL}${r.user.role === 'WORKER' ? '/driver/leaves' : '/company/leaves'}`;
    await this.mail.send({
      to: r.user.email,
      template: 'leave_decided',
      subject: `Tu solicitud fue ${verdict}`,
      text: [this.describe(r), `Estado: ${verdict}.`, note ? `Comentario: ${note}` : null].filter(Boolean).join('\n'),
      link,
    });
  }
}
