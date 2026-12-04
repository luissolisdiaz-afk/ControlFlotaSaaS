import type { FeatureOverrides, ProFeature } from '../common/features';

/**
 * Entrada desde Roadsafe GPS (Traccar) en el mismo dominio. Traccar es la base para todos los
 * clientes y Control Flota son los módulos de empresa: el administrador de Traccar activa cada
 * módulo en los atributos del usuario y la empresa entra aquí con su sesión del mapa.
 *
 * Los atributos `modulo.*` solo los puede cambiar un administrador de Traccar (parche de
 * Roadsafe en PermissionsService); por eso se confía en ellos.
 */
export const TRACCAR_MODULES: Readonly<Record<string, ProFeature>> = {
  'modulo.checklists': 'checklists',
  'modulo.mantenciones': 'maintenance',
  'modulo.documentos': 'documents',
  'modulo.gastos': 'expenses',
  'modulo.conductores': 'driver_scoring',
  'modulo.powerbi': 'powerbi',
  'modulo.gpsExterno': 'gps',
};

/** Correo de una cuenta que ya existe en Control Flota y que este usuario de Traccar debe usar. */
export const TRACCAR_LINK_ATTRIBUTE = 'modulo.cuenta';
/** Nombre de la empresa al crearla (si falta, el nombre del usuario de Traccar). */
export const TRACCAR_COMPANY_ATTRIBUTE = 'modulo.empresa';

export interface TraccarUser {
  id: number;
  name: string;
  email: string;
  administrator: boolean;
  disabled: boolean;
  attributes: Record<string, unknown>;
}

const truthy = (v: unknown) => v === true || v === 'true';

/** Usuario de GET /api/session de Traccar, o null si la respuesta no tiene esa forma. */
export function parseTraccarUser(json: unknown): TraccarUser | null {
  if (!json || typeof json !== 'object') return null;
  const o = json as Record<string, unknown>;
  if (typeof o.id !== 'number' || !Number.isSafeInteger(o.id) || o.id <= 0) return null;
  const attributes = o.attributes && typeof o.attributes === 'object' && !Array.isArray(o.attributes) ? (o.attributes as Record<string, unknown>) : {};
  return {
    id: o.id,
    name: typeof o.name === 'string' ? o.name.trim() : '',
    email: typeof o.email === 'string' ? o.email.trim().toLowerCase() : '',
    administrator: o.administrator === true,
    disabled: o.disabled === true,
    attributes,
  };
}

/** Módulos activos según los atributos: todos los conocidos, en true o false. */
export function modulesOf(attributes: Record<string, unknown>): FeatureOverrides {
  const out: FeatureOverrides = {};
  for (const [key, feature] of Object.entries(TRACCAR_MODULES)) out[feature] = truthy(attributes[key]);
  return out;
}

export const hasAnyModule = (attributes: Record<string, unknown>) => Object.values(modulesOf(attributes)).some(Boolean);

/** Texto de un atributo (o null si está vacío). */
export function attributeText(attributes: Record<string, unknown>, key: string, max = 160): string | null {
  const v = attributes[key];
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
}

/** "Transportes Andinos SpA" → nombre "Transportes", apellido "Andinos SpA" (máx. 80 cada uno). */
export function splitName(name: string): { firstName: string; lastName: string } {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const firstName = (parts.shift() ?? 'Empresa').slice(0, 80);
  return { firstName, lastName: (parts.join(' ') || '-').slice(0, 80) };
}

/** Valor de la cookie de sesión de Traccar (JSESSIONID), validado para no reenviar basura. */
export function readSessionCookie(cookieHeader: string | undefined, name = 'JSESSIONID'): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const i = part.indexOf('=');
    if (i < 0 || part.slice(0, i).trim() !== name) continue;
    const value = part.slice(i + 1).trim();
    return /^[A-Za-z0-9._~-]{8,200}$/.test(value) ? value : null;
  }
  return null;
}
