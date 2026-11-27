import { Injectable, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { ApiError, notFound } from '../common/api-error';
import { vehicleFilter, type TenantPrincipal } from '../common/principal';
import { safeFileName, ZipWriter } from '../common/zip';
import { iterateQuestions, type ChecklistTemplateSchema } from '../checklists/template-schema';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../uploads/storage.service';

/** Tope de lo que se empaqueta en una descarga (las fotos se leen una por una). */
const MAX_ZIP_SOURCE_BYTES = 1024 * 1024 * 1024;
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'application/pdf': 'pdf' };

/**
 * Descarga en un ZIP todas las fotos (y la firma) de un checklist, nombradas por orden,
 * sección y pregunta: "03 - Luces - Luces delanteras.jpg". Respeta los mismos permisos que
 * ver el checklist (alcance de vehículos del supervisor, conductor solo los suyos).
 */
@Injectable()
export class SubmissionPhotosService {
  private readonly logger = new Logger(SubmissionPhotosService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async streamZip(user: TenantPrincipal, id: string, res: Response): Promise<void> {
    const s = await this.prisma.checklistSubmission.findFirst({
      where: { id, tenantId: user.tenantId, vehicleId: vehicleFilter(user), ...(user.role === 'WORKER' ? { driverId: user.userId } : {}) },
      select: { id: true, startedAt: true, templateSnapshot: true, vehicle: { select: { identifier: true } }, tenant: { select: { defaultLocale: true, timezone: true } } },
    });
    if (!s) throw notFound();
    const files = await this.prisma.attachment.findMany({
      where: { tenantId: user.tenantId, submissionId: s.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { storageKey: true, mimeType: true, sizeBytes: true, questionId: true, kind: true, capturedAt: true, createdAt: true },
    });
    if (!files.length) throw new ApiError('no_attachments', 404, 'Este checklist no tiene fotos');
    if (files.reduce((n, f) => n + f.sizeBytes, 0) > MAX_ZIP_SOURCE_BYTES) throw new ApiError('zip_too_large', 413, 'Hay demasiadas fotos para un solo ZIP');

    // Orden y nombres según el formulario que vio el conductor.
    const locale = s.tenant.defaultLocale as 'es' | 'en' | 'pt';
    const label = (t: { es?: string; en?: string; pt?: string } | undefined) => (t ? (t[locale] ?? t.es ?? t.en ?? t.pt ?? '') : '');
    const order = new Map<string, { index: number; name: string }>();
    let index = 0;
    for (const { section, question } of iterateQuestions(s.templateSnapshot as unknown as ChecklistTemplateSchema)) {
      order.set(question.id, { index: ++index, name: `${label(section.title)} - ${label(question.label)}` });
    }
    const sorted = [...files].sort((a, b) => rank(a) - rank(b));
    function rank(f: (typeof files)[number]) {
      if (f.kind === 'SIGNATURE') return Number.MAX_SAFE_INTEGER;
      return f.questionId ? (order.get(f.questionId)?.index ?? 10_000) : 10_000;
    }

    const date = new Intl.DateTimeFormat('sv-SE', { timeZone: s.tenant.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .format(s.startedAt)
      .replace(' ', '_')
      .replace(':', '');
    const zipName = safeFileName(`checklist_${s.vehicle.identifier}_${date}.zip`);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${zipName.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(zipName)}`);
    res.setHeader('Cache-Control', 'private, no-store');

    const zip = new ZipWriter(res);
    const perQuestion = new Map<string, number>();
    try {
      for (const f of sorted) {
        const ext = EXT[f.mimeType] ?? f.storageKey.split('.').pop() ?? 'bin';
        let base: string;
        if (f.kind === 'SIGNATURE') base = 'Firma del conductor';
        else if (f.questionId && order.has(f.questionId)) {
          const q = order.get(f.questionId)!;
          const n = (perQuestion.get(f.questionId) ?? 0) + 1;
          perQuestion.set(f.questionId, n);
          base = `${String(q.index).padStart(2, '0')} - ${q.name}${n > 1 ? ` (${n})` : ''}`;
        } else base = 'Otra evidencia';
        await zip.add(`${safeFileName(base, 120)}.${ext}`, await this.storage.read(f.storageKey), f.capturedAt ?? f.createdAt);
      }
      await zip.finish();
    } catch (e) {
      // Las cabeceras ya salieron: se corta la descarga para que el navegador la marque como fallida.
      this.logger.error(`ZIP del checklist ${s.id} falló: ${e instanceof Error ? e.message : e}`);
      res.destroy(e instanceof Error ? e : undefined);
    }
  }
}
