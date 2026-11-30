/**
 * Tipos del panel del dueño de la plataforma: primera instalación (marca blanca), equipo
 * interno (staff con privilegios), tickets de soporte y ajustes de la propia cuenta.
 * Espejo de apps/api/src/{setup,platform/staff.controller,support}.
 */
import type { ISODate, UUID } from './types';

export const PLATFORM_PERMISSIONS = ['tenants.view', 'tenants.manage', 'users.activate', 'tickets.answer', 'billing.view', 'billing.manage'] as const;
export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

export interface Branding {
  name: string;
}

/** GET /setup/status (público). */
export interface SetupStatus {
  needsSetup: boolean;
  /** El asistente pide el código que mostró ./preparar.sh. */
  requiresCode: boolean;
  branding: Branding;
}

export interface SetupInput {
  setupCode?: string;
  platformName: string;
  firstName: string;
  lastName: string;
  email: string;
  phone?: string;
  password: string;
}

/** Usuario de la plataforma (dueño o trabajador interno). */
export interface StaffMember {
  id: UUID;
  role: 'SUPERADMIN' | 'STAFF';
  email: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  isActive: boolean;
  lastLoginAt: ISODate | null;
  createdAt: ISODate;
  permissions: PlatformPermission[];
}

export interface StaffInput {
  email: string;
  firstName: string;
  lastName: string;
  phone?: string | null;
  permissions: PlatformPermission[];
}

export type StaffPatch = Partial<StaffInput & { isActive: boolean; role: 'SUPERADMIN' | 'STAFF' }>;

export const TICKET_STATUSES = ['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER', 'RESOLVED', 'CLOSED'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const TICKET_CATEGORIES = ['QUESTION', 'PROBLEM', 'BILLING', 'ACCOUNT', 'SUGGESTION'] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];
export const TICKET_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

export interface TicketPerson {
  id: UUID;
  name: string;
  role: string;
  /** Escribió desde la plataforma (dueño o staff). */
  isSupport: boolean;
}

export interface Ticket {
  id: UUID;
  number: number;
  subject: string;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  tenant: { id: UUID; name: string } | null;
  createdBy: TicketPerson & { email: string };
  assignedTo: TicketPerson | null;
  messageCount: number;
  lastMessageAt: ISODate;
  closedAt: ISODate | null;
  createdAt: ISODate;
}

export interface TicketMessage {
  id: UUID;
  body: string;
  /** Nota interna del soporte: el cliente no la ve. */
  internal: boolean;
  createdAt: ISODate;
  author: TicketPerson | null;
}

export interface TicketDetail extends Ticket {
  messages: TicketMessage[];
}

export interface TicketList {
  items: Ticket[];
  total: number;
  counts: Record<TicketStatus, number>;
}

export interface TicketFilter {
  status?: TicketStatus[];
  mine?: boolean;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface TicketInput {
  subject: string;
  category: TicketCategory;
  priority?: TicketPriority;
  body: string;
}

export type TicketPatch = Partial<{ status: TicketStatus; priority: TicketPriority; assignedToId: UUID | null }>;

export interface SupportAgent {
  id: UUID;
  name: string;
  role: string;
}

/** PATCH /auth/me: teléfono (todos) y correo (solo dueño y gerente, con su contraseña). */
export interface AccountPatch {
  phone?: string | null;
  email?: string;
  currentPassword?: string;
}
