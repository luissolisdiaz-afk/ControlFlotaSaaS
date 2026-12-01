/**
 * Panel del dueño en el modo demo: equipo interno (staff), tickets de soporte, ajustes de
 * cuenta y usuarios de una empresa. Mismas reglas básicas que la API (apps/api/src/support,
 * platform/staff.controller); la primera instalación no aplica (la demo ya trae dueño).
 */
import { ApiError, type ApiClient } from '../client';
import { PLATFORM_PERMISSIONS, type PlatformPermission, type StaffMember, type Ticket, type TicketDetail, type TicketMessage, type TicketStatus } from '../support-types';
import type { User, UserRole } from '../types';
import { MOCK_PASSWORD, type MockDb, type MockUser } from './seed-data';

type MockTicket = Omit<Ticket, 'messageCount'> & { tenantId: string | null; createdById: string; messages: TicketMessage[] };
type DbX = MockDb & { tickets?: MockTicket[]; branding?: { name: string }; ticketSeq?: number };

interface Ctx {
  me(...roles: UserRole[]): Promise<{ db: MockDb; user: MockUser }>;
  persist(): Promise<void>;
  publicUser(u: MockUser): User;
}

const clone = <T>(v: T): T => structuredClone(v);
const now = () => new Date().toISOString();
const isPlatform = (r: UserRole) => r === 'SUPERADMIN' || r === 'STAFF';

export function platformPermissionsOf(u: Pick<MockUser, 'role' | 'permissions'>): PlatformPermission[] {
  if (u.role === 'SUPERADMIN') return [...PLATFORM_PERMISSIONS];
  if (u.role !== 'STAFF' || !Array.isArray(u.permissions)) return [];
  return (u.permissions as string[]).filter((p): p is PlatformPermission => (PLATFORM_PERMISSIONS as readonly string[]).includes(p));
}

/** Los conductores no usan el soporte por tickets (como la API). */
const TICKET_ROLES = ['SUPERADMIN', 'STAFF', 'ADMIN', 'SUBADMIN'] as const;

export class MockSupport {
  constructor(private readonly ctx: Ctx) {}

  private person(u: MockUser | undefined) {
    return u ? { id: u.id, name: `${u.firstName} ${u.lastName}`, role: u.role, isSupport: isPlatform(u.role) } : null;
  }
  private agent(u: MockUser) {
    return platformPermissionsOf(u).includes('tickets.answer');
  }
  private visible(u: MockUser, t: MockTicket) {
    if (this.agent(u)) return true;
    if (u.role === 'ADMIN') return t.tenantId === u.tenantId;
    return t.createdById === u.id;
  }
  private out(db: DbX, t: MockTicket, u: MockUser): TicketDetail {
    const creator = db.users.find((x) => x.id === t.createdById);
    const { tenantId: _t, createdById: _c, messages, ...rest } = t;
    const shown = this.agent(u) ? messages : messages.filter((m) => !m.internal);
    return { ...clone(rest), createdBy: { ...this.person(creator)!, email: creator?.email ?? '' }, messageCount: messages.length, messages: clone(shown) };
  }
  private staffOut(u: MockUser): StaffMember {
    const p = this.ctx.publicUser(u);
    return { ...p, role: u.role as StaffMember['role'], permissions: platformPermissionsOf(u) };
  }
  private async load(id: string) {
    const { db, user } = await this.ctx.me(...TICKET_ROLES);
    const x = db as DbX;
    const t = (x.tickets ?? []).find((k) => k.id === id);
    if (!t || !this.visible(user, t)) throw new ApiError('not_found', 404);
    return { db: x, user, t };
  }

  // --- Tickets -------------------------------------------------------------------------------
  listTickets: ApiClient['listTickets'] = async (f = {}) => {
    const { db, user } = await this.ctx.me(...TICKET_ROLES);
    const x = db as DbX;
    const all = (x.tickets ?? []).filter((t) => this.visible(user, t));
    const q = f.q?.toLowerCase();
    const items = all
      .filter((t) => !f.status?.length || f.status.includes(t.status))
      .filter((t) => !f.mine || t.assignedTo?.id === user.id)
      .filter((t) => !q || t.subject.toLowerCase().includes(q) || String(t.number) === q)
      .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
    const counts = { OPEN: 0, IN_PROGRESS: 0, WAITING_CUSTOMER: 0, RESOLVED: 0, CLOSED: 0 } as Record<TicketStatus, number>;
    for (const t of all) counts[t.status]++;
    const page = items.slice(f.offset ?? 0, (f.offset ?? 0) + (f.limit ?? 50));
    return { items: page.map(({ messages: _m, ...t }) => this.out(x, { ...t, messages: _m }, user)), total: items.length, counts };
  };
  getTicket: ApiClient['getTicket'] = async (id) => {
    const { db, user, t } = await this.load(id);
    return this.out(db, t, user);
  };
  createTicket: ApiClient['createTicket'] = async (input) => {
    const { db, user } = await this.ctx.me(...TICKET_ROLES);
    const x = db as DbX;
    x.tickets ??= [];
    x.ticketSeq = (x.ticketSeq ?? 1000) + 1;
    const at = now();
    const tenant = db.tenants.find((t) => t.id === user.tenantId);
    const t: MockTicket = {
      id: crypto.randomUUID(),
      number: x.ticketSeq,
      subject: input.subject.trim(),
      category: input.category,
      priority: input.priority ?? 'NORMAL',
      status: 'OPEN',
      tenant: tenant ? { id: tenant.id, name: tenant.name } : null,
      tenantId: user.tenantId,
      createdById: user.id,
      createdBy: { ...this.person(user)!, email: user.email },
      assignedTo: null,
      lastMessageAt: at,
      closedAt: null,
      createdAt: at,
      messages: [{ id: crypto.randomUUID(), body: input.body.trim(), internal: false, createdAt: at, author: this.person(user) }],
    };
    x.tickets.push(t);
    await this.ctx.persist();
    return this.out(x, t, user);
  };
  replyTicket: ApiClient['replyTicket'] = async (id, body, internal = false) => {
    const { db, user, t } = await this.load(id);
    const agent = this.agent(user);
    if (internal && !agent) throw new ApiError('forbidden', 403);
    const at = now();
    t.messages.push({ id: crypto.randomUUID(), body: body.trim(), internal, createdAt: at, author: this.person(user) });
    t.lastMessageAt = at;
    if (!internal) {
      t.status = agent && t.createdById !== user.id ? 'WAITING_CUSTOMER' : 'OPEN';
      t.closedAt = null;
      if (agent && !t.assignedTo) t.assignedTo = this.person(user);
    }
    await this.ctx.persist();
    return this.out(db, t, user);
  };
  updateTicket: ApiClient['updateTicket'] = async (id, patch) => {
    const { db, user, t } = await this.load(id);
    if (!this.agent(user)) {
      const closing = patch.priority === undefined && patch.assignedToId === undefined && (patch.status === 'CLOSED' || patch.status === 'RESOLVED');
      if (!closing || t.createdById !== user.id) throw new ApiError('forbidden', 403);
    }
    if (patch.status) {
      t.status = patch.status;
      t.closedAt = patch.status === 'CLOSED' || patch.status === 'RESOLVED' ? now() : null;
    }
    if (patch.priority) t.priority = patch.priority;
    if (patch.assignedToId !== undefined) t.assignedTo = patch.assignedToId ? this.person(db.users.find((u) => u.id === patch.assignedToId)) : null;
    await this.ctx.persist();
    return this.out(db, t, user);
  };
  listSupportAgents: ApiClient['listSupportAgents'] = async () => {
    const { db, user } = await this.ctx.me();
    if (!this.agent(user)) throw new ApiError('forbidden', 403);
    return db.users.filter((u) => u.isActive && this.agent(u)).map((u) => ({ id: u.id, name: `${u.firstName} ${u.lastName}`, role: u.role }));
  };

  // --- Equipo interno ---------------------------------------------------------------------
  listStaff: ApiClient['listStaff'] = async () => {
    const { db } = await this.ctx.me('SUPERADMIN');
    return db.users.filter((u) => isPlatform(u.role)).map((u) => this.staffOut(u));
  };
  createStaff: ApiClient['createStaff'] = async (input) => {
    const { db } = await this.ctx.me('SUPERADMIN');
    const email = input.email.trim().toLowerCase();
    if (db.users.some((u) => u.email === email)) throw new ApiError('email_taken', 409);
    const u = {
      id: crypto.randomUUID(),
      tenantId: null,
      role: 'STAFF',
      email,
      firstName: input.firstName,
      lastName: input.lastName,
      phone: input.phone ?? null,
      nationalId: null,
      locale: 'es',
      driverLicenseNumber: null,
      driverLicenseClass: null,
      driverLicenseExpiresAt: null,
      isActive: true,
      lastLoginAt: null,
      createdAt: now(),
      password: MOCK_PASSWORD,
      permissions: input.permissions,
      vehicleScope: null,
      driverScope: null,
    } as unknown as MockUser;
    db.users.push(u);
    await this.ctx.persist();
    return this.staffOut(u);
  };
  updateStaff: ApiClient['updateStaff'] = async (id, patch) => {
    const { db, user } = await this.ctx.me('SUPERADMIN');
    const u = db.users.find((x) => x.id === id && isPlatform(x.role));
    if (!u) throw new ApiError('not_found', 404);
    if (id === user.id && (patch.role === 'STAFF' || patch.isActive === false)) throw new ApiError('cannot_change_self', 409);
    if (u.role === 'SUPERADMIN' && (patch.role === 'STAFF' || patch.isActive === false) && !db.users.some((x) => x.id !== id && x.role === 'SUPERADMIN' && x.isActive)) {
      throw new ApiError('last_superadmin', 409);
    }
    const { permissions, role, ...rest } = patch;
    Object.assign(u, rest);
    if (role) u.role = role;
    if (u.role === 'SUPERADMIN') u.permissions = null;
    else if (permissions) u.permissions = permissions as never;
    await this.ctx.persist();
    return this.staffOut(u);
  };
  resendStaffInvitation: ApiClient['resendStaffInvitation'] = async () => {
    await this.ctx.me('SUPERADMIN');
  };

  // --- Usuarios de una empresa (soporte) ----------------------------------------------------
  listTenantUsers: ApiClient['listTenantUsers'] = async (tenantId) => {
    const { db } = await this.ctx.me('SUPERADMIN', 'STAFF');
    return db.users.filter((u) => u.tenantId === tenantId).map((u) => this.ctx.publicUser(u));
  };
  updateTenantUser: ApiClient['updateTenantUser'] = async (tenantId, userId, patch) => {
    const { db } = await this.ctx.me('SUPERADMIN', 'STAFF');
    const u = db.users.find((x) => x.id === userId && x.tenantId === tenantId);
    if (!u) throw new ApiError('not_found', 404);
    const email = patch.email?.trim().toLowerCase();
    if (email && email !== u.email && db.users.some((x) => x.email === email)) throw new ApiError('email_taken', 409);
    if (email) u.email = email;
    if (patch.isActive !== undefined) u.isActive = patch.isActive;
    await this.ctx.persist();
    return this.ctx.publicUser(u);
  };
  resendTenantInvitation: ApiClient['resendTenantInvitation'] = async () => {
    await this.ctx.me('SUPERADMIN', 'STAFF');
  };

  // --- Marca y cuenta -----------------------------------------------------------------------
  branding(db: MockDb) {
    return (db as DbX).branding ?? { name: 'ControlFlota' };
  }
  saveBranding: ApiClient['saveBranding'] = async (input) => {
    const { db } = await this.ctx.me('SUPERADMIN');
    (db as DbX).branding = { name: input.name.trim() };
    await this.ctx.persist();
    return this.branding(db);
  };
  /** Cambia teléfono/correo del usuario y devuelve el usuario actualizado (la sesión la arma el cliente). */
  async updateAccount(patch: { phone?: string | null; email?: string; currentPassword?: string }): Promise<MockUser> {
    const { db, user } = await this.ctx.me();
    const email = patch.email?.trim().toLowerCase();
    if (email !== undefined && email !== user.email) {
      if (user.role !== 'SUPERADMIN' && user.role !== 'ADMIN') throw new ApiError('email_change_not_allowed', 403);
      if (patch.currentPassword !== user.password) throw new ApiError('invalid_credentials', 401);
      if (db.users.some((u) => u.email === email)) throw new ApiError('email_taken', 409);
      user.email = email;
    }
    if (patch.phone !== undefined) user.phone = patch.phone;
    await this.ctx.persist();
    return user;
  }
  async changePassword(current: string, next: string): Promise<void> {
    const { user } = await this.ctx.me();
    if (current !== user.password) throw new ApiError('invalid_credentials', 401);
    user.password = next;
    await this.ctx.persist();
  }
}
