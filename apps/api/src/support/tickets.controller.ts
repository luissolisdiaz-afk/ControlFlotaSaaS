import { Body, Controller, Get, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Prisma, TicketCategory, TicketPriority, TicketStatus } from '@prisma/client';
import { z } from 'zod';
import { ApiError, notFound } from '../common/api-error';
import { CurrentUser } from '../common/decorators';
import { isPlatformRole } from '../common/platform-permissions';
import type { Principal } from '../common/principal';
import { parse } from '../common/zod';
import { env } from '../config/env';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';

const body = z.string().trim().min(1).max(10_000);

const createSchema = z
  .object({
    subject: z.string().trim().min(3).max(160),
    category: z.nativeEnum(TicketCategory).default('QUESTION'),
    priority: z.nativeEnum(TicketPriority).default('NORMAL'),
    body,
  })
  .strict();

const replySchema = z.object({ body, internal: z.boolean().default(false) }).strict();

const patchSchema = z
  .object({
    status: z.nativeEnum(TicketStatus),
    priority: z.nativeEnum(TicketPriority),
    assignedToId: z.string().uuid().nullable(),
  })
  .partial()
  .strict();

const listSchema = z.object({
  status: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(',') : undefined))
    .pipe(z.array(z.nativeEnum(TicketStatus)).optional()),
  /** Soporte: solo los asignados a mí. */
  mine: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
  tenantId: z.string().uuid().optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const person = { select: { id: true, firstName: true, lastName: true, role: true, email: true } } as const;
const ticketInclude = {
  tenant: { select: { id: true, name: true } },
  createdBy: person,
  assignedTo: person,
  _count: { select: { messages: true } },
} satisfies Prisma.SupportTicketInclude;
type TicketRow = Prisma.SupportTicketGetPayload<{ include: typeof ticketInclude }>;
type Person = { id: string; firstName: string; lastName: string; role: string; email: string };

const who = (p: Person | null) => (p ? { id: p.id, name: `${p.firstName} ${p.lastName}`, role: p.role, isSupport: isPlatformRole(p.role as never) } : null);

function serialize(t: TicketRow) {
  return {
    id: t.id,
    number: t.number,
    subject: t.subject,
    category: t.category,
    priority: t.priority,
    status: t.status,
    tenant: t.tenant,
    createdBy: { ...who(t.createdBy)!, email: t.createdBy.email },
    assignedTo: who(t.assignedTo),
    messageCount: t._count.messages,
    lastMessageAt: t.lastMessageAt.toISOString(),
    closedAt: t.closedAt?.toISOString() ?? null,
    createdAt: t.createdAt.toISOString(),
  };
}

/**
 * Tickets de soporte: cualquier usuario (gerente, supervisor o conductor) abre una consulta o
 * reporta un problema; el dueño de la plataforma y el staff con `tickets.answer` responden.
 * El gerente ve los tickets de toda su empresa; los demás, solo los suyos.
 */
@Injectable()
export class TicketsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  private isAgent(p: Principal) {
    return p.platformPermissions?.has('tickets.answer') ?? false;
  }

  /** Qué tickets puede ver: soporte todos; Admin los de su empresa; el resto los propios. */
  private visible(p: Principal): Prisma.SupportTicketWhereInput {
    if (this.isAgent(p)) return {};
    if (p.role === 'ADMIN' && p.tenantId) return { tenantId: p.tenantId };
    return { createdById: p.userId };
  }

  async list(p: Principal, f: z.infer<typeof listSchema>) {
    const where: Prisma.SupportTicketWhereInput = {
      AND: [
        this.visible(p),
        f.status ? { status: { in: f.status } } : {},
        f.mine && this.isAgent(p) ? { assignedToId: p.userId } : {},
        f.tenantId && this.isAgent(p) ? { tenantId: f.tenantId } : {},
        f.q ? { OR: [{ subject: { contains: f.q, mode: 'insensitive' } }, ...(/^\d+$/.test(f.q) ? [{ number: Number(f.q) }] : [])] } : {},
      ],
    };
    const [rows, total, counts] = await Promise.all([
      this.prisma.supportTicket.findMany({ where, include: ticketInclude, orderBy: [{ lastMessageAt: 'desc' }], take: f.limit, skip: f.offset }),
      this.prisma.supportTicket.count({ where }),
      this.prisma.supportTicket.groupBy({ by: ['status'], where: this.visible(p), _count: { _all: true } }),
    ]);
    return {
      items: rows.map(serialize),
      total,
      counts: Object.fromEntries(Object.values(TicketStatus).map((s) => [s, counts.find((c) => c.status === s)?._count._all ?? 0])),
    };
  }

  private async load(p: Principal, id: string) {
    const t = await this.prisma.supportTicket.findFirst({ where: { AND: [{ id }, this.visible(p)] }, include: ticketInclude });
    if (!t) throw notFound();
    return t;
  }

  async get(p: Principal, id: string) {
    const t = await this.load(p, id);
    const messages = await this.prisma.supportTicketMessage.findMany({
      where: { ticketId: id, ...(this.isAgent(p) ? {} : { internal: false }) },
      include: { author: person },
      orderBy: { createdAt: 'asc' },
    });
    return {
      ...serialize(t),
      messages: messages.map((m) => ({ id: m.id, body: m.body, internal: m.internal, createdAt: m.createdAt.toISOString(), author: who(m.author) })),
    };
  }

  async create(p: Principal, input: z.infer<typeof createSchema>) {
    const t = await this.prisma.supportTicket.create({
      data: {
        tenantId: p.tenantId,
        createdById: p.userId,
        subject: input.subject,
        category: input.category,
        priority: input.priority,
        messages: { create: { authorId: p.userId, body: input.body } },
      },
      include: ticketInclude,
    });
    await this.notifyAgents(t, `Nuevo ticket #${t.number}: ${t.subject}`, input.body);
    return this.get(p, t.id);
  }

  async reply(p: Principal, id: string, input: z.infer<typeof replySchema>) {
    const t = await this.load(p, id);
    const agent = this.isAgent(p);
    if (input.internal && !agent) throw new ApiError('forbidden', 403);
    const now = new Date();
    // Respuesta del soporte → espera al cliente. Respuesta del cliente → vuelve a la cola (reabre si estaba resuelto).
    const status: TicketStatus | undefined = input.internal ? undefined : agent && t.createdById !== p.userId ? 'WAITING_CUSTOMER' : 'OPEN';
    await this.prisma.$transaction([
      this.prisma.supportTicketMessage.create({ data: { ticketId: id, authorId: p.userId, body: input.body, internal: input.internal } }),
      this.prisma.supportTicket.update({
        where: { id },
        data: {
          lastMessageAt: now,
          ...(status ? { status, closedAt: null } : {}),
          // Quien responde primero desde soporte se queda con el ticket.
          ...(agent && !t.assignedToId && !input.internal ? { assignedToId: p.userId } : {}),
        },
      }),
    ]);
    if (!input.internal) {
      if (status === 'WAITING_CUSTOMER') {
        await this.mail.send({
          to: t.createdBy.email,
          subject: `Respuesta a tu ticket #${t.number}: ${t.subject}`,
          template: 'ticket_update',
          text: input.body.slice(0, 2000),
          link: `${env().APP_PUBLIC_URL}/support/${t.id}`,
        });
      } else {
        await this.notifyAgents(t, `El cliente respondió el ticket #${t.number}: ${t.subject}`, input.body);
      }
    }
    return this.get(p, id);
  }

  async update(p: Principal, id: string, patch: z.infer<typeof patchSchema>) {
    const t = await this.load(p, id);
    const agent = this.isAgent(p);
    // El cliente solo puede cerrar o dar por resuelto su propio ticket.
    if (!agent) {
      const onlyClosing = patch.priority === undefined && patch.assignedToId === undefined && (patch.status === 'CLOSED' || patch.status === 'RESOLVED');
      if (!onlyClosing || t.createdById !== p.userId) throw new ApiError('forbidden', 403);
    }
    if (patch.assignedToId) {
      const ok = await this.prisma.user.count({ where: { id: patch.assignedToId, isActive: true, role: { in: ['SUPERADMIN', 'STAFF'] } } });
      if (!ok) throw new ApiError('invalid_assignee', 422);
    }
    const closing = patch.status === 'CLOSED' || patch.status === 'RESOLVED';
    await this.prisma.supportTicket.update({
      where: { id },
      data: { ...patch, ...(patch.status ? { closedAt: closing ? new Date() : null } : {}) },
    });
    return this.get(p, id);
  }

  /** Equipo que puede atender tickets (para asignar). */
  async agents() {
    const users = await this.prisma.user.findMany({ where: { role: { in: ['SUPERADMIN', 'STAFF'] }, isActive: true }, select: { id: true, firstName: true, lastName: true, role: true, permissions: true }, orderBy: { firstName: 'asc' } });
    return users
      .filter((u) => u.role === 'SUPERADMIN' || (Array.isArray(u.permissions) && u.permissions.includes('tickets.answer')))
      .map((u) => ({ id: u.id, name: `${u.firstName} ${u.lastName}`, role: u.role }));
  }

  /** Avisa al responsable del ticket o, si no tiene, a los administradores de la plataforma. */
  private async notifyAgents(t: TicketRow, subject: string, text: string) {
    const to = t.assignedTo
      ? [t.assignedTo.email]
      : (await this.prisma.user.findMany({ where: { role: 'SUPERADMIN', isActive: true }, select: { email: true } })).map((u) => u.email);
    const from = `${t.createdBy.firstName} ${t.createdBy.lastName}${t.tenant ? ` (${t.tenant.name})` : ''}`;
    for (const email of to) {
      await this.mail.send({ to: email, subject, template: 'ticket_update', text: `${from}:\n\n${text.slice(0, 2000)}`, link: `${env().APP_PUBLIC_URL}/support/${t.id}` });
    }
  }
}

/** Los conductores no usan el soporte por tickets (decisión de Luis): lo usan el gerente, los supervisores y la plataforma. */
function noDrivers(user: Principal): Principal {
  if (user.role === 'WORKER') throw new ApiError('forbidden', 403, 'El soporte por tickets es para el gerente y los supervisores');
  return user;
}

@Controller('support')
export class TicketsController {
  constructor(private readonly tickets: TicketsService) {}

  @Get('tickets')
  list(@CurrentUser() user: Principal, @Query() query: unknown) {
    return this.tickets.list(noDrivers(user), parse(listSchema, query));
  }

  @Post('tickets')
  create(@CurrentUser() user: Principal, @Body() input: unknown) {
    return this.tickets.create(noDrivers(user), parse(createSchema, input));
  }

  @Get('tickets/:id')
  get(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.tickets.get(noDrivers(user), id);
  }

  @Post('tickets/:id/messages')
  reply(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() input: unknown) {
    return this.tickets.reply(noDrivers(user), id, parse(replySchema, input));
  }

  @Patch('tickets/:id')
  update(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() input: unknown) {
    return this.tickets.update(noDrivers(user), id, parse(patchSchema, input));
  }

  @Get('agents')
  agents(@CurrentUser() user: Principal) {
    if (!user.platformPermissions?.has('tickets.answer')) throw new ApiError('forbidden', 403);
    return this.tickets.agents();
  }
}

@Module({ controllers: [TicketsController], providers: [TicketsService] })
export class SupportModule {}
