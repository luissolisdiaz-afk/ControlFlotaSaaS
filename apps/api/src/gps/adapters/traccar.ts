import type { GpsAdapter, GpsConnection, GpsDevice, GpsPosition } from './types';
import { finite, GpsProviderError, httpJson, knotsToKph, parseAlarms, trimSlash, validCoords } from './types';

interface TraccarDevice {
  id: number;
  name: string;
  uniqueId: string;
  lastUpdate?: string | null;
  positionId?: number | null;
}

interface TraccarPosition {
  id?: number;
  deviceId: number;
  latitude: number;
  longitude: number;
  fixTime?: string;
  deviceTime?: string;
  serverTime?: string;
  speed?: number; // nudos
  course?: number;
  attributes?: { totalDistance?: number; odometer?: number; ignition?: boolean; [k: string]: unknown };
}

/**
 * Traccar (https://www.traccar.org/traccar-api/).
 * - Auth: usuario + clave (Basic) o token de usuario (Bearer) si no hay usuario.
 * - Consulta: GET /api/devices (uniqueId = IMEI) y GET /api/positions (última posición de cada equipo).
 * - Tiempo real: Traccar reenvía cada posición con `forward.url` + `forward.type=json`
 *   (cuerpo: { position, device }) a nuestro webhook.
 * Velocidad en nudos; distancias (totalDistance / odometer) en metros.
 */
export class TraccarAdapter implements GpsAdapter {
  readonly provider = 'TRACCAR' as const;
  readonly requires = { baseUrl: 'required', username: false, secret: true } as const;
  readonly supportsPush = true;
  readonly supportsPolling = true;

  private headers(conn: GpsConnection): Record<string, string> {
    if (!conn.secret) throw new GpsProviderError('Falta la clave o el token', 'auth');
    return {
      Authorization: conn.username ? `Basic ${Buffer.from(`${conn.username}:${conn.secret}`).toString('base64')}` : `Bearer ${conn.secret}`,
    };
  }

  private api(conn: GpsConnection, path: string) {
    const base = trimSlash(conn.baseUrl ?? '');
    return `${base.endsWith('/api') ? base : `${base}/api`}${path}`;
  }

  async listDevices(conn: GpsConnection): Promise<GpsDevice[]> {
    const [devices, positions] = await Promise.all([
      httpJson<TraccarDevice[]>(this.api(conn, '/devices'), { headers: this.headers(conn) }),
      httpJson<TraccarPosition[]>(this.api(conn, '/positions'), { headers: this.headers(conn) }),
    ]);
    if (!Array.isArray(devices)) throw new GpsProviderError('Respuesta inesperada de /api/devices');
    const byDevice = new Map(positions.map((p) => [p.deviceId, p]));
    return devices.map((d) => {
      const p = byDevice.get(d.id);
      return {
        externalId: d.uniqueId,
        name: d.name,
        lastPositionAt: p?.fixTime ? new Date(p.fixTime) : d.lastUpdate ? new Date(d.lastUpdate) : null,
        latitude: p?.latitude ?? null,
        longitude: p?.longitude ?? null,
      };
    });
  }

  async fetchPositions(conn: GpsConnection): Promise<GpsPosition[]> {
    const [devices, positions] = await Promise.all([
      httpJson<TraccarDevice[]>(this.api(conn, '/devices'), { headers: this.headers(conn) }),
      httpJson<TraccarPosition[]>(this.api(conn, '/positions'), { headers: this.headers(conn) }),
    ]);
    const uniqueIds = new Map(devices.map((d) => [d.id, d.uniqueId]));
    return positions.flatMap((p) => {
      const uniqueId = uniqueIds.get(p.deviceId);
      const position = uniqueId ? this.toPosition(p, uniqueId) : null;
      return position ? [position] : [];
    });
  }

  parseWebhook(body: unknown): GpsPosition[] {
    const items = Array.isArray(body) ? body : [body];
    return items.flatMap((item) => {
      const { position, device } = (item ?? {}) as { position?: TraccarPosition; device?: TraccarDevice };
      if (!position || !device?.uniqueId) return [];
      const p = this.toPosition(position, device.uniqueId);
      return p ? [p] : [];
    });
  }

  private toPosition(p: TraccarPosition, uniqueId: string): GpsPosition | null {
    if (!validCoords(p.latitude, p.longitude)) return null;
    const time = p.fixTime ?? p.deviceTime ?? p.serverTime;
    if (!time) return null;
    const meters = finite(p.attributes?.odometer) ? p.attributes.odometer : finite(p.attributes?.totalDistance) ? p.attributes.totalDistance : null;
    return {
      externalId: uniqueId,
      latitude: p.latitude,
      longitude: p.longitude,
      recordedAt: new Date(time),
      speedKph: knotsToKph(p.speed),
      headingDeg: finite(p.course) ? p.course : null,
      odometerKm: meters !== null ? Math.round(meters / 100) / 10 : null,
      ignitionOn: typeof p.attributes?.ignition === 'boolean' ? p.attributes.ignition : null,
      alarms: parseAlarms(p.attributes?.alarm),
      raw: p,
    };
  }
}
