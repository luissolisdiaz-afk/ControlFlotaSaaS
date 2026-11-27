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
  raw?: unknown;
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
    throw new GpsProviderError(`No se pudo conectar: ${(e as Error).message}`, 'network');
  }
  if (res.status === 401 || res.status === 403) throw new GpsProviderError(`Credenciales rechazadas (HTTP ${res.status})`, 'auth');
  if (!res.ok) throw new GpsProviderError(`HTTP ${res.status}`, 'protocol');
  try {
    return (await res.json()) as T;
  } catch {
    throw new GpsProviderError('Respuesta no es JSON', 'protocol');
  }
}

export const trimSlash = (url: string) => url.replace(/\/+$/, '');
