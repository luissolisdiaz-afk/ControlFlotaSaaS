import type { GpsAdapter, GpsConnection, GpsDevice, GpsPosition } from './types';
import { describeFetchError, finite, GpsProviderError, httpJson, knotsToKph, parseAlarms, trimSlash, validCoords } from './types';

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
 * - Auth: token de acceso (Bearer, o /api/session?token= en versiones antiguas) o usuario + clave (Basic).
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

  private api(conn: GpsConnection, path: string) {
    const base = trimSlash(conn.baseUrl ?? '');
    return `${base.endsWith('/api') ? base : `${base}/api`}${path}`;
  }

  /**
   * Cabeceras de autenticación:
   * - usuario + clave → Basic.
   * - solo token (recomendado: Traccar → Ajustes → Token) → Bearer. Si el servidor no acepta
   *   Bearer (versiones antiguas), abre sesión con GET /api/session?token=… y usa la cookie.
   */
  private async auth(conn: GpsConnection): Promise<Record<string, string>> {
    if (!conn.secret) throw new GpsProviderError('falta la clave o el token', 'auth');
    if (conn.username) return { Authorization: `Basic ${Buffer.from(`${conn.username}:${conn.secret}`).toString('base64')}` };
    const bearer = { Authorization: `Bearer ${conn.secret}` };
    try {
      // GET /api/session devuelve el usuario dueño del token (Traccar 5.x/6.x).
      await httpJson<unknown>(this.api(conn, '/session'), { headers: bearer });
      return bearer;
    } catch (e) {
      if (!(e instanceof GpsProviderError) || (e.kind !== 'auth' && !/HTTP 404/.test(e.message))) throw e;
    }
    const cookie = await this.sessionCookie(conn);
    return { Cookie: cookie };
  }

  private async sessionCookie(conn: GpsConnection): Promise<string> {
    const url = `${this.api(conn, '/session')}?token=${encodeURIComponent(conn.secret!)}`;
    let res: Response;
    try {
      res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json', 'User-Agent': 'ControlFlota-GPS/1.0' } });
    } catch (e) {
      throw new GpsProviderError(describeFetchError(e, url), 'network');
    }
    if (res.status === 401 || res.status === 403 || res.status === 404) throw new GpsProviderError(`token rechazado por el servidor (HTTP ${res.status}); genera uno nuevo en Traccar → Ajustes → Token`, 'auth');
    if (!res.ok) throw new GpsProviderError(`el servidor respondió HTTP ${res.status} al abrir sesión con token`, 'protocol');
    const setCookie = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie') ?? ''];
    const session = setCookie.map((c) => c.split(';')[0]).find((c) => /^JSESSIONID=/i.test(c));
    if (!session) throw new GpsProviderError('el servidor aceptó el token pero no devolvió sesión', 'protocol');
    return session;
  }

  private async load(conn: GpsConnection) {
    const headers = await this.auth(conn);
    const [devices, positions] = await Promise.all([
      httpJson<TraccarDevice[]>(this.api(conn, '/devices'), { headers }),
      httpJson<TraccarPosition[]>(this.api(conn, '/positions'), { headers }),
    ]);
    if (!Array.isArray(devices)) throw new GpsProviderError('respuesta inesperada de /api/devices');
    return { devices, positions: Array.isArray(positions) ? positions : [] };
  }

  async listDevices(conn: GpsConnection): Promise<GpsDevice[]> {
    const { devices, positions } = await this.load(conn);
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
    const { devices, positions } = await this.load(conn);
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
