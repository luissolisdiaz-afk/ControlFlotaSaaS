import type { UserRole } from '@prisma/client';

/**
 * Privilegios que el Superadmin (dueño de la plataforma) otorga a sus trabajadores internos
 * (rol STAFF). El Superadmin los tiene todos; "convertir en admin" = pasarlo a SUPERADMIN.
 */
export const PLATFORM_PERMISSIONS = [
  /** Ver empresas clientes, su uso y sus usuarios. */
  'tenants.view',
  /** Crear y editar empresas (plan, demo, límites) y suspenderlas o reactivarlas. */
  'tenants.manage',
  /** Activar o desactivar usuarios de los clientes, reenviar invitaciones y cambiar su correo. */
  'users.activate',
  /** Ver y responder tickets de soporte. */
  'tickets.answer',
  /** Ver facturación, ingresos y pagos por cobrar. */
  'billing.view',
  /** Emitir facturas y registrar pagos. */
  'billing.manage',
] as const;
export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

export const isPlatformRole = (role: UserRole) => role === 'SUPERADMIN' || role === 'STAFF';

export function platformPermissionsFor(role: UserRole, stored: unknown): ReadonlySet<PlatformPermission> {
  if (role === 'SUPERADMIN') return new Set(PLATFORM_PERMISSIONS);
  if (role !== 'STAFF' || !Array.isArray(stored)) return new Set();
  return new Set(stored.filter((p): p is PlatformPermission => (PLATFORM_PERMISSIONS as readonly string[]).includes(p)));
}
