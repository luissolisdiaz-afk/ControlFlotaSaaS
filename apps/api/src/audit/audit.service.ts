import { Controller, Get, Global, Injectable, Module, Query } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { Roles, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { parse } from '../common/zod';
import { PrismaService } from '../prisma/prisma.service';
import type { AuditAction } from './audit-actions';

export interface AuditEntry {
  tenantId: string;
  actorId: string | null;
  action: AuditAction;
  entityType: string;
  entityId?: string | null;
  data?: Prisma.InputJsonObject;
}

type Db = Pick<PrismaService, 'auditLog'> | Prisma.TransactionClient;

/**
 * Registro de auditoría de la configuración de la empresa (alcances del supervisor,
 * modo vacaciones, altas). Solo inserta: nada en la aplicación lo modifica ni lo borra.
 * Pasa el `tx` de la transacción para que el registro y el cambio se confirmen juntos.
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async log(entry: AuditEntry, db: Db = this.prisma): Promise<void> {
    await db.auditLog.create({
      data: {
        tenantId: entry.tenantId,
        actorId: entry.actorId,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        data: entry.data ?? {},
      },
    });
  }

  async list(tenantId: string, filter: { entityType?: string; entityId?: string; limit: number }) {
    const rows = await this.prisma.auditLog.findMany({
      where: { tenantId, entityType: filter.entityType, entityId: filter.entityId },
      include: { actor: { select: { firstName: true, lastName: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: filter.limit,
    });
    return rows.map((r) => ({
      id: r.id,
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      data: r.data,
      actorId: r.actorId,
      actorName: r.actor ? `${r.actor.firstName} ${r.actor.lastName}` : null,
      createdAt: r.createdAt.toISOString(),
    }));
  }
}

const listSchema = z.object({
  entityType: z.string().max(40).optional(),
  entityId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

@Roles('ADMIN')
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  list(@TenantUser() user: TenantPrincipal, @Query() query: unknown) {
    return this.audit.list(user.tenantId, parse(listSchema, query));
  }
}

@Global()
@Module({ controllers: [AuditController], providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
