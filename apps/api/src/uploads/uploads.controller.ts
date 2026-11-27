import { createHash, randomUUID } from 'node:crypto';
import { Body, Controller, Get, Module, Param, Post, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { z } from 'zod';
import { ApiError, notFound } from '../common/api-error';
import { Public, Roles, SkipLegalCheck, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { isoDateTime, parse } from '../common/zod';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { MIN_DOCUMENT_IMAGE } from '../documents/prt-rules';
import { loadPdfJs } from '../expenses/pdf-text';
import { pdfToLines } from '../expenses/pdf-lines';
import { compressPdf, compressPhoto } from './compress';
import { ALLOWED_BY_KIND, imageSize, sniffMime } from './file-type';
import { StorageService } from './storage.service';

const fieldsSchema = z.object({
  kind: z.enum(['PHOTO', 'SIGNATURE', 'DOCUMENT']),
  latitude: z.coerce.number().min(-90).max(90).optional(),
  longitude: z.coerce.number().min(-180).max(180).optional(),
  capturedAt: isoDateTime.optional(),
});

@Controller()
export class UploadsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /**
   * Sube una evidencia (multipart: `file` + `kind`). Devuelve la clave que luego se usa en
   * las respuestas del checklist (`photoKeys`, firma) o en un incidente.
   * SkipLegalCheck: las fotos capturadas offline deben poder sincronizarse.
   */
  @Roles('ADMIN', 'SUBADMIN', 'WORKER')
  @SkipLegalCheck()
  @Post('uploads')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: env().UPLOAD_MAX_BYTES, files: 1, fields: 10 } }))
  async upload(@TenantUser() user: TenantPrincipal, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: unknown) {
    const fields = parse(fieldsSchema, body);
    if (!file) throw new ApiError('file_required', 422);
    const sniffed = sniffMime(file.buffer);
    if (!sniffed || !ALLOWED_BY_KIND[fields.kind].includes(sniffed.mime)) throw new ApiError('unsupported_file_type', 415);
    if (fields.kind === 'DOCUMENT' && sniffed.mime.startsWith('image/')) {
      // Un certificado (revisión técnica, SOAP…) debe poder leerse: se rechazan fotos chicas.
      const size = imageSize(file.buffer);
      const long = size ? Math.max(size.width, size.height) : 0;
      const short = size ? Math.min(size.width, size.height) : 0;
      if (long < MIN_DOCUMENT_IMAGE.longSide || short < MIN_DOCUMENT_IMAGE.shortSide) {
        throw new ApiError('document_image_too_small', 422, undefined, { width: size?.width ?? null, height: size?.height ?? null, min: MIN_DOCUMENT_IMAGE });
      }
    }

    // Compresión para que años de evidencias ocupen poco (ver compress.ts). Si no conviene, va el original.
    let content: Buffer = file.buffer;
    let stored = sniffed;
    if (fields.kind === 'PHOTO') {
      const small = await compressPhoto(content, sniffed.mime);
      if (small) {
        content = small.buffer;
        stored = { mime: small.mime, ext: small.ext };
      }
    } else if (fields.kind === 'DOCUMENT' && sniffed.mime === 'application/pdf') {
      const hasText = await loadPdfJs()
        .then((pdfjs) => pdfToLines(pdfjs, new Uint8Array(content), 1))
        .then((l) => l.length > 3)
        .catch(() => false);
      content = (await compressPdf(content, hasText)) ?? content;
    }

    const month = new Date().toISOString().slice(0, 7);
    const key = `tenants/${user.tenantId}/${fields.kind.toLowerCase()}/${month}/${randomUUID()}.${stored.ext}`;
    await this.storage.put(key, content, stored.mime);
    await this.prisma.attachment.create({
      data: {
        tenantId: user.tenantId,
        kind: fields.kind,
        storageKey: key,
        mimeType: stored.mime,
        sizeBytes: content.length,
        sha256: createHash('sha256').update(content).digest('hex'),
        uploadedById: user.userId,
        latitude: fields.latitude ?? null,
        longitude: fields.longitude ?? null,
        capturedAt: fields.capturedAt ? new Date(fields.capturedAt) : null,
      },
    });
    return { key };
  }

  /** URL temporal (5 min) para ver un archivo de la empresa. El trabajador solo ve lo que subió. */
  @Roles('ADMIN', 'SUBADMIN', 'WORKER')
  @SkipLegalCheck()
  @Get('uploads/:key/url')
  async url(@TenantUser() user: TenantPrincipal, @Param('key') key: string) {
    const att = await this.prisma.attachment.findFirst({
      where: { storageKey: key, tenantId: user.tenantId, ...(user.role === 'WORKER' ? { uploadedById: user.userId } : {}) },
      select: { storageKey: true },
    });
    if (!att) throw notFound();
    return { url: await this.storage.signedUrl(att.storageKey) };
  }

  /** Descarga con URL firmada (solo driver local). */
  @Public()
  @Get('files/:token')
  async file(@Param('token') token: string, @Res() res: Response) {
    const file = await this.storage.readSigned(token);
    if (!file) throw notFound();
    const att = await this.prisma.attachment.findUnique({ where: { storageKey: file.key }, select: { mimeType: true } });
    res.setHeader('Content-Type', att?.mimeType ?? 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    res.send(file.body);
  }
}

@Module({ controllers: [UploadsController], providers: [StorageService], exports: [StorageService] })
export class UploadsModule {}
