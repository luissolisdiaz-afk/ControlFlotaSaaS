import { Injectable } from '@nestjs/common';
import { Prisma, type ChecklistKind, type ChecklistTemplate, type VehicleType } from '@prisma/client';
import { ApiError, conflict, forbidden, notFound, unprocessable } from '../common/api-error';
import type { Principal } from '../common/principal';
import { serializeTemplate } from '../common/serialize';
import { templateSchema } from '../checklists/template-schema';
import { PrismaService } from '../prisma/prisma.service';

export interface TemplateInput {
  name: string;
  description: string | null;
  kind: ChecklistKind;
  vehicleTypes: VehicleType[];
  schema: unknown;
}

@Injectable()
export class TemplatesService {
  constructor(private readonly prisma: PrismaService) {}

  /** Globales (tenant NULL) para todos; las de la empresa solo para sus usuarios. */
  private visibleWhere(p: Principal): Prisma.ChecklistTemplateWhereInput {
    return p.role === 'SUPERADMIN' ? { tenantId: null } : { OR: [{ tenantId: null, status: 'PUBLISHED' }, { tenantId: p.tenantId }] };
  }

  /** Plantillas que el usuario puede editar: globales para el SUPERADMIN, propias para la empresa. */
  private async editable(p: Principal, id: string): Promise<ChecklistTemplate> {
    const t = await this.prisma.checklistTemplate.findUnique({ where: { id } });
    if (!t) throw notFound();
    const own = p.role === 'SUPERADMIN' ? t.tenantId === null : t.tenantId === p.tenantId;
    if (!own) throw t.tenantId === null || t.tenantId === p.tenantId ? forbidden() : notFound();
    return t;
  }

  private validate(schema: unknown) {
    const parsed = templateSchema.safeParse(schema);
    if (!parsed.success) throw unprocessable('invalid_template', parsed.error.issues);
    return parsed.data as unknown as Prisma.InputJsonValue;
  }

  async list(p: Principal, scope: 'global' | 'tenant') {
    if (scope === 'tenant' && !p.tenantId) throw new ApiError('tenant_required', 422);
    const where: Prisma.ChecklistTemplateWhereInput =
      scope === 'global'
        ? { tenantId: null, status: p.role === 'SUPERADMIN' ? { not: 'ARCHIVED' } : 'PUBLISHED' }
        : { tenantId: p.tenantId, status: { not: 'ARCHIVED' } };
    const rows = await this.prisma.checklistTemplate.findMany({ where, orderBy: { name: 'asc' } });
    return rows.map(serializeTemplate);
  }

  async get(p: Principal, id: string) {
    const t = await this.prisma.checklistTemplate.findFirst({ where: { id, ...this.visibleWhere(p) } });
    if (!t) throw notFound();
    // El conductor siempre ve la última versión PUBLICADA, aunque el Admin esté editando un borrador.
    if (p.role === 'WORKER') {
      const published = await this.latestPublished(t.id);
      if (!published) throw notFound();
      return published;
    }
    return serializeTemplate(t);
  }

  /** Última versión publicada (inmutable) con forma de plantilla, o null si nunca se publicó. */
  async latestPublished(templateId: string) {
    const t = await this.prisma.checklistTemplate.findUnique({
      where: { id: templateId },
      include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
    });
    const v = t?.versions[0];
    if (!t || !v || t.status === 'ARCHIVED') return null;
    return { ...serializeTemplate(t), name: v.name, version: v.version, schema: v.schema, status: 'PUBLISHED' as const, publishedAt: v.publishedAt.toISOString() };
  }

  async create(p: Principal, input: TemplateInput) {
    const t = await this.prisma.checklistTemplate.create({
      data: {
        ...input,
        schema: this.validate(input.schema),
        tenantId: p.role === 'SUPERADMIN' ? null : p.tenantId,
        code: `CUSTOM_${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
        status: 'DRAFT',
        version: 1,
        createdById: p.userId,
      },
    });
    return serializeTemplate(t);
  }

  /** Editar deja la plantilla en borrador; los conductores siguen usando la última publicada. */
  async update(p: Principal, id: string, input: TemplateInput) {
    const t = await this.editable(p, id);
    if (t.status === 'ARCHIVED') throw conflict('template_archived');
    const updated = await this.prisma.checklistTemplate.update({
      where: { id },
      data: { ...input, schema: this.validate(input.schema), status: 'DRAFT' },
    });
    return serializeTemplate(updated);
  }

  async clone(p: Principal, id: string) {
    const source = await this.prisma.checklistTemplate.findFirst({ where: { id, ...this.visibleWhere(p) } });
    if (!source) throw notFound();
    const t = await this.prisma.checklistTemplate.create({
      data: {
        tenantId: p.role === 'SUPERADMIN' ? null : p.tenantId,
        code: `${source.code.slice(0, 40)}_COPY_${Date.now().toString(36).toUpperCase()}`,
        name: `${source.name} (copia)`.slice(0, 160),
        description: source.description,
        kind: source.kind,
        vehicleTypes: source.vehicleTypes,
        status: 'DRAFT',
        version: 1,
        schema: source.schema as Prisma.InputJsonValue,
        sourceTemplateId: source.id,
        createdById: p.userId,
      },
    });
    return serializeTemplate(t);
  }

  /** Publica: congela el esquema actual como versión nueva (inmutable). Idempotente si ya está publicada. */
  async publish(p: Principal, id: string) {
    const t = await this.editable(p, id);
    if (t.status === 'PUBLISHED') return serializeTemplate(t);
    if (t.status === 'ARCHIVED') throw conflict('template_archived');
    this.validate(t.schema);
    const updated = await this.prisma.$transaction(async (tx) => {
      const last = await tx.checklistTemplateVersion.findFirst({ where: { templateId: id }, orderBy: { version: 'desc' }, select: { version: true } });
      const version = last ? last.version + 1 : 1;
      await tx.checklistTemplateVersion.create({
        data: { templateId: id, version, name: t.name, schema: t.schema as Prisma.InputJsonValue, publishedById: p.userId },
      });
      return tx.checklistTemplate.update({ where: { id }, data: { status: 'PUBLISHED', version, publishedAt: new Date() } });
    });
    return serializeTemplate(updated);
  }

  async archive(p: Principal, id: string) {
    const t = await this.editable(p, id);
    if (t.status === 'ARCHIVED') return serializeTemplate(t);
    const updated = await this.prisma.$transaction(async (tx) => {
      // Los vehículos que la usaban por defecto quedan sin plantilla (el Admin elige otra).
      await tx.vehicle.updateMany({ where: { defaultTemplateId: id }, data: { defaultTemplateId: null } });
      return tx.checklistTemplate.update({ where: { id }, data: { status: 'ARCHIVED' } });
    });
    return serializeTemplate(updated);
  }
}
