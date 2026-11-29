import type { GpsProvider } from '@prisma/client';

/** Datos de conexión ya descifrados. */
export interface GpsConnection {
  baseUrl: string | null;
  username: string | null;
  secret: string | null;
}

export interface GpsDevice {
  /** ID estable del equipo en la plataforma (IMEI / uniqueId cuando existe). Se guarda en vehicles.external_gps_id. */
  externalId: string;
  name: string;
  lastPositionAt: Date | null;
  latitude: number | null;
  longitude: number | null;
}

export interface GpsPosition {
  externalId: string;
  latitude: number;
  longitude: number;
  recordedAt: Date;
  speedKph?: number | null;
  headingDeg?: number | null;
  odometerKm?: number | null;
  ignitionOn?: boolean | null;
  /** Alarmas de manejo que informa la plataforma en esta posición (evaluación de conductores). */
  alarms?: DrivingAlarm[];
  raw?: unknown;
}

export type DrivingAlarm = 'SPEEDING' | 'HARSH_BRAKING' | 'HARSH_ACCELERATION' | 'HARSH_CORNERING';

/** Nombres de alarma de Traccar y equivalentes habituales → alarma de manejo. */
const ALARM_NAMES: Record<string, DrivingAlarm> = {
  overspeed: 'SPEEDING',
  speeding: 'SPEEDING',
  hardbraking: 'HARSH_BRAKING',
  harshbraking: 'HARSH_BRAKING',
  braking: 'HARSH_BRAKING',
  hardacceleration: 'HARSH_ACCELERATION',
  harshacceleration: 'HARSH_ACCELERATION',
  acceleration: 'HARSH_ACCELERATION',
  hardcornering: 'HARSH_CORNERING',
  harshcornering: 'HARSH_CORNERING',
  cornering: 'HARSH_CORNERING',
};

/** Lee alarmas como "hardBraking", "HARSH_BRAKING" o "overspeed,hardCornering" (Traccar las separa con coma). */
export function parseAlarms(value: unknown): DrivingAlarm[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const out = new Set<DrivingAlarm>();
  for (const v of list) {
    if (typeof v !== 'string') continue;
    const a = ALARM_NAMES[v.trim().toLowerCase().replace(/[^a-z]/g, '')];
    if (a) out.add(a);
  }
  return [...out];
}

/**
 * Adaptador de una plataforma GPS. Para agregar una nueva:
 * 1. Crea `adapters/<proveedor>.ts` que implemente esta interfaz.
 * 2. Agrega el valor al enum `GpsProvider` (migración) y regístralo en `adapters/index.ts`.
 * Los adaptadores no tocan la BD: solo traducen la API del proveedor a GpsDevice/GpsPosition.
 */
export interface GpsAdapter {
  readonly provider: GpsProvider;
  /** Qué necesita la conexión (se valida al crear la integración). */
  readonly requires: { baseUrl: 'required' | 'optional' | 'none'; username: boolean; secret: boolean };
  /** URL por defecto (p. ej. Wialon Hosting). */
  readonly defaultBaseUrl?: string;
  /** true si la plataforma puede enviarnos posiciones (webhook). */
  readonly supportsPush: boolean;
  /** true si podemos consultarla periódicamente. */
  readonly supportsPolling: boolean;

  listDevices(conn: GpsConnection): Promise<GpsDevice[]>;
  fetchPositions(conn: GpsConnection): Promise<GpsPosition[]>;
  /** Traduce el cuerpo de un webhook a posiciones. */
  parseWebhook?(body: unknown): GpsPosition[];
}

export class GpsProviderError extends Error {
  constructor(
    message: string,
    public readonly kind: 'auth' | 'network' | 'protocol' | 'not_implemented' = 'protocol',
  ) {
    super(message);
    this.name = 'GpsProviderError';
  }
}

const KNOTS_TO_KPH = 1.852;
export const knotsToKph = (knots: number | null | undefined) => (typeof knots === 'number' ? Math.round(knots * KNOTS_TO_KPH * 10) / 10 : null);

export const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

export function validCoords(lat: unknown, lng: unknown): boolean {
  return finite(lat) && finite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
}

/** fetch con timeout y errores tipados para el log de la integración. */
export async function httpJson<T>(url: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json', 'User-Agent': 'ControlFlota-GPS/1.0', ...(init.headers ?? {}) } });
  } catch (e) {
    throw new GpsProviderError(describeFetchError(e, url), 'network');
  }
  if (res.status === 401 || res.status === 403) throw new GpsProviderError(`usuario o clave rechazados por el servidor (HTTP ${res.status})`, 'auth');
  if (res.status === 404) throw new GpsProviderError(`la dirección no corresponde a la API (HTTP 404 en ${safePath(url)}); revisa la URL del servidor`, 'protocol');
  if (!res.ok) throw new GpsProviderError(`el servidor respondió HTTP ${res.status}`, 'protocol');
  try {
    return (await res.json()) as T;
  } catch {
    throw new GpsProviderError('el servidor no respondió JSON; revisa que la URL sea la de la plataforma GPS', 'protocol');
  }
}

function safePath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/** Traduce el error de fetch (undici esconde la causa en `cause`) a un mensaje que diga qué pasó. */
export function describeFetchError(e: unknown, url: string): string {
  const err = e as Error & { cause?: { code?: string; message?: string } };
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  })();
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return `el servidor ${host} no respondió a tiempo`;
  const code = err?.cause?.code ?? '';
  const causeMsg = err?.cause?.message ?? '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `no se encontró el servidor ${host} (DNS); revisa la dirección`;
  if (code === 'ECONNREFUSED') return `el servidor ${host} rechazó la conexión (puerto cerrado)`;
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') return `el servidor ${host} cortó la conexión`;
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return `el servidor ${host} no respondió a tiempo`;
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return `no hay ruta de red hacia ${host}`;
  if (/CERT|SSL|TLS|SELF_SIGNED/i.test(code) || /certificate|ssl|tls/i.test(causeMsg)) return `certificado HTTPS no válido en ${host} (${code || causeMsg})`;
  if (/redirect/i.test(causeMsg) || /redirect/i.test(err?.message ?? '')) return `el servidor ${host} redirige a otra dirección; usa la URL final (por ejemplo con https://)`;
  if (/Invalid URL|Failed to parse URL/i.test(err?.message ?? '') || code === 'ERR_INVALID_URL') return 'la URL del servidor no es válida';
  return `no se pudo conectar con ${host}: ${code || causeMsg || err?.message || 'error de red'}`;
}

export const trimSlash = (url: string) => url.replace(/\/+$/, '');
