import type { Prisma } from '@prisma/client';

/** Slug URL-safe a partir del nombre ("Transportes Andinos" → "transportes-andinos"). */
export function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return base || 'empresa';
}

/**
 * Copia a la empresa las plantillas globales publicadas (con su versión inmutable), para
 * que pueda editarlas sin afectar a las demás.
 */
export async function cloneGlobalTemplates(tx: Prisma.TransactionClient, tenantId: string, createdById: string | null): Promise<number> {
  const globals = await tx.checklistTemplate.findMany({ where: { tenantId: null, status: 'PUBLISHED' } });
  const now = new Date();
  for (const g of globals) {
    const created = await tx.checklistTemplate.create({
      data: {
        tenantId,
        code: g.code,
        name: g.name,
        description: g.description,
        kind: g.kind,
        vehicleTypes: g.vehicleTypes,
        status: 'PUBLISHED',
        version: 1,
        schema: g.schema as Prisma.InputJsonValue,
        sourceTemplateId: g.id,
        createdById,
        publishedAt: now,
      },
    });
    await tx.checklistTemplateVersion.create({
      data: { templateId: created.id, version: 1, name: created.name, schema: g.schema as Prisma.InputJsonValue, publishedById: createdById },
    });
  }
  return globals.length;
}
