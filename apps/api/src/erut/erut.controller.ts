import { createHash, randomUUID } from 'node:crypto';
import { Body, Controller, Delete, Get, HttpCode, Injectable, Logger, Module, Param, ParseUUIDPipe, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { ApiError, forbidden, notFound } from '../common/api-error';
import { RequireFeature, Roles, TenantUser } from '../common/decorators';
import { canSeeDriver, type TenantPrincipal } from '../common/principal';
import { parse, uuid } from '../common/zod';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { compressPdf } from '../uploads/compress';
import { sniffMime } from '../uploads/file-type';
import { StorageService } from '../uploads/storage.service';
import { UploadsModule } from '../uploads/uploads.controller';
import { erutEnabledOf } from './erut-settings';


/** Cada persona tiene su propio e-RUT: se sube de a uno (sin carga masiva). */
const uploadSchema = z.object({
  /** Dueño del e-RUT. Vacío = el propio. */
  userId: z.preprocess((v) => (v === '' ? undefined : v), uuid.optional()),
});

type ErutRow = { userId: string; createdAt: Date; uploadedBy: { firstName: string; lastName: string }; attachment: { storageKey: string; sizeBytes: number } };
const erutInclude = { uploadedBy: { select: { firstName: true, lastName: true } }, attachment: { select: { storageKey: true, sizeBytes: true } } } as const;

function serializeErut(e: ErutRow | null | undefined) {
  if (!e) return null;
  return {
    fileKey: e.attachment.storageKey,
    fileSizeBytes: e.attachment.sizeBytes,
    uploadedByName: `${e.uploadedBy.firstName} ${e.uploadedBy.lastName}`,
    uploadedAt: e.createdAt.toISOString(),
  };
}

/**
 * e-RUT por persona: el Admin y el supervisor tienen el suyo; el supervisor carga el de cada
 * conductor de su alcance (el Admin, el de cualquiera) y el conductor lo ve en su app para
 * mostrarlo al comprar. Solo PDF; subir otro reemplaza al anterior.
 */
@Injectable()
export class ErutService {
  private readonly logger = new Logger(ErutService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  private async enabled(tenantId: string) {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { settings: true } });
    return erutEnabledOf(t.settings);
  }

  /** Personas cuyo e-RUT puede cargar quien consulta (además del propio). */
  private peopleWhere(user: TenantPrincipal) {
    if (user.role === 'ADMIN') return { tenantId: user.tenantId, isActive: true, id: { not: user.userId }, role: { in: ['ADMIN', 'SUBADMIN', 'WORKER'] as ('ADMIN' | 'SUBADMIN' | 'WORKER')[] } };
    if (user.role === 'SUBADMIN') return { tenantId: user.tenantId, isActive: true, role: 'WORKER' as const, ...(user.driverScope ? { id: { in: [...user.driverScope] } } : {}) };
    return null;
  }

  async overview(user: TenantPrincipal) {
    const enabled = await this.enabled(user.tenantId);
    if (!enabled) return { enabled, mine: null, people: [] };
    const mine = await this.prisma.erutDocument.findUnique({ where: { userId_tenantId: { userId: user.userId, tenantId: user.tenantId } }, include: erutInclude });
    const where = this.peopleWhere(user);
    const people = where
      ? await this.prisma.user.findMany({
          where,
          select: { id: true, firstName: true, lastName: true, role: true, erut: { include: erutInclude } },
          orderBy: [{ role: 'asc' }, { firstName: 'asc' }, { lastName: 'asc' }],
        })
      : [];
    return {
      enabled,
      mine: serializeErut(mine),
      people: people.map((p) => ({ userId: p.id, name: `${p.firstName} ${p.lastName}`, role: p.role, erut: serializeErut(p.erut) })),
    };
  }

  private async assertCanManage(user: TenantPrincipal, targetIds: string[]) {
    if (user.role === 'WORKER') throw forbidden();
    const others = targetIds.filter((id) => id !== user.userId);
    if (!others.length) return;
    const found = await this.prisma.user.findMany({ where: { id: { in: others }, tenantId: user.tenantId }, select: { id: true, role: true } });
    for (const id of others) {
      const u = found.find((x) => x.id === id);
      const ok = u && (user.role === 'ADMIN' ? u.role !== 'SUPERADMIN' : u.role === 'WORKER' && canSeeDriver(user, u.id));
      if (!ok) throw notFound('user_not_found');
    }
  }

  async upload(user: TenantPrincipal, file: { buffer: Buffer }, userId?: string) {
    if (!(await this.enabled(user.tenantId))) throw new ApiError('erut_disabled', 403, 'El Admin no ha habilitado el e-RUT');
    if (sniffMime(file.buffer)?.mime !== 'application/pdf') throw new ApiError('pdf_required', 415, 'El e-RUT debe ser un PDF');
    const targets = [userId ?? user.userId];
    await this.assertCanManage(user, targets);
    // El e-RUT es personal: el mismo archivo no puede quedar a nombre de otra persona.
    const sha = createHash('sha256').update(file.buffer).digest('hex');
    const taken = await this.prisma.erutDocument.findFirst({ where: { tenantId: user.tenantId, userId: { not: targets[0] }, attachment: { sha256: sha } }, select: { id: true } });
    if (taken) throw new ApiError('erut_belongs_to_other', 409, 'Este e-RUT ya está cargado a otra persona');
    const body = (await compressPdf(file.buffer, true)) ?? file.buffer;
    const replaced: string[] = [];
    // Una copia por persona: cada una se reemplaza o borra sin tocar las demás.
    for (const target of targets) {
      const key = `tenants/${user.tenantId}/erut/${new Date().toISOString().slice(0, 7)}/${randomUUID()}.pdf`;
      await this.storage.put(key, body, 'application/pdf');
      try {
        await this.prisma.$transaction(async (tx) => {
          const old = await tx.erutDocument.findUnique({ where: { userId_tenantId: { userId: target, tenantId: user.tenantId } }, include: { attachment: { select: { storageKey: true } } } });
          if (old) {
            await tx.erutDocument.delete({ where: { id: old.id } });
            await tx.attachment.delete({ where: { id: old.attachmentId } });
            replaced.push(old.attachment.storageKey);
          }
          const att = await tx.attachment.create({
            data: { tenantId: user.tenantId, kind: 'DOCUMENT', storageKey: key, mimeType: 'application/pdf', sizeBytes: body.length, sha256: sha, uploadedById: user.userId },
            select: { id: true },
          });
          await tx.erutDocument.create({ data: { tenantId: user.tenantId, userId: target, attachmentId: att.id, uploadedById: user.userId } });
          await this.audit.log({ tenantId: user.tenantId, actorId: user.userId, action: 'erut.uploaded', entityType: 'user', entityId: target, data: { replaced: !!old } }, tx);
        });
      } catch (e) {
        await this.storage.remove(key).catch(() => undefined);
        throw e;
      }
    }
    for (const k of replaced) await this.storage.remove(k).catch((err) => this.logger.warn(`No se pudo borrar ${k}: ${err}`));
    return this.overview(user);
  }

  async remove(user: TenantPrincipal, userId: string) {
    await this.assertCanManage(user, [userId]);
    const e = await this.prisma.erutDocument.findUnique({ where: { userId_tenantId: { userId, tenantId: user.tenantId } }, include: { attachment: { select: { storageKey: true } } } });
    if (!e) throw notFound();
    await this.prisma.$transaction(async (tx) => {
      await tx.erutDocument.delete({ where: { id: e.id } });
      await tx.attachment.delete({ where: { id: e.attachmentId } });
      await this.audit.log({ tenantId: user.tenantId, actorId: user.userId, action: 'erut.removed', entityType: 'user', entityId: userId }, tx);
    });
    await this.storage.remove(e.attachment.storageKey).catch((err) => this.logger.warn(`No se pudo borrar ${e.attachment.storageKey}: ${err}`));
  }
}

@RequireFeature('expenses')
@Controller('erut')
@Roles('ADMIN', 'SUBADMIN', 'WORKER')
export class ErutController {
  constructor(private readonly erut: ErutService) {}

  /** El propio e-RUT y, para Admin y supervisor, el de las personas que manejan. */
  @Get()
  get(@TenantUser() user: TenantPrincipal) {
    return this.erut.overview(user);
  }

  /** multipart: `file` (PDF) + `userId?` (vacío = el propio). Un e-RUT por persona. */
  @Post()
  @Roles('ADMIN', 'SUBADMIN')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: env().UPLOAD_MAX_BYTES, files: 1, fields: 5 } }))
  upload(@TenantUser() user: TenantPrincipal, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: unknown) {
    const { userId } = parse(uploadSchema, body ?? {});
    if (!file) throw new ApiError('file_required', 422);
    return this.erut.upload(user, file, userId);
  }

  @Delete(':userId')
  @HttpCode(204)
  @Roles('ADMIN', 'SUBADMIN')
  async remove(@TenantUser() user: TenantPrincipal, @Param('userId', ParseUUIDPipe) userId: string) {
    await this.erut.remove(user, userId);
  }
}

@Module({ imports: [UploadsModule], controllers: [ErutController], providers: [ErutService] })
export class ErutModule {}
