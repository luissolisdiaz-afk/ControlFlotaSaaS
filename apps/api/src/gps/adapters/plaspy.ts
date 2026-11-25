import type { GpsAdapter, GpsConnection, GpsDevice, GpsPosition } from './types';
import { GpsProviderError, finite, httpJson, trimSlash, validCoords } from './types';

interface PlaspyLocation {
  dateTime: string;
  latitude: number;
  longitude: number;
  speed?: number;
  course?: number;
  milleage?: number; // sic (así viene en la API)
}

const CONCURRENCY = 5;

/**
 * Plaspy / Altagama (https://api.plaspy.com).
 * - Auth: POST /api/Auth/Token { userName, apiKey } → JWT (Bearer).
 * - Consulta: GET /api/devices y GET /api/devices/{id}/lastLocation por equipo.
 * Las unidades de velocidad y kilometraje no están documentadas: se asumen km/h y km
 * (verificar con una cuenta real antes de producción).
 */
export class PlaspyAdapter implements GpsAdapter {
  readonly provider = 'PLASPY' as const;
  readonly requires = { baseUrl: 'optional', username: true, secret: true } as const;
  readonly defaultBaseUrl = 'https://api.plaspy.com';
  readonly supportsPush = false;
  readonly supportsPolling = true;

  private base(conn: GpsConnection) {
    return trimSlash(conn.baseUrl ?? this.defaultBaseUrl);
  }

  private async token(conn: GpsConnection): Promise<string> {
    if (!conn.username || !conn.secret) throw new GpsProviderError('Faltan usuario y API key', 'auth');
    const res = await httpJson<{ success: boolean; token?: string; error?: string }>(`${this.base(conn)}/api/Auth/Token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userName: conn.username, apiKey: conn.secret }),
    });
    if (!res.success || !res.token) throw new GpsProviderError(res.error ?? 'Autenticación rechazada', 'auth');
    return res.token;
  }

  private async devicesWithLocation(conn: GpsConnection) {
    const token = await this.token(conn);
    const headers = { Authorization: `Bearer ${token}` };
    const list = await httpJson<{ success: boolean; devices?: { id: string; name: string }[]; error?: string }>(`${this.base(conn)}/api/devices`, { headers });
    if (!list.success) throw new GpsProviderError(list.error ?? 'No se pudo listar equipos');
    const devices = list.devices ?? [];
    const out: { id: string; name: string; loc: PlaspyLocation | null }[] = [];
    for (let i = 0; i < devices.length; i += CONCURRENCY) {
      const chunk = devices.slice(i, i + CONCURRENCY);
      const locs = await Promise.all(
        chunk.map((d) =>
          httpJson<{ success: boolean; lastLocation?: PlaspyLocation }>(`${this.base(conn)}/api/devices/${encodeURIComponent(d.id)}/lastLocation`, { headers })
            .then((r) => (r.success ? (r.lastLocation ?? null) : null))
            .catch(() => null),
        ),
      );
      chunk.forEach((d, j) => out.push({ id: d.id, name: d.name, loc: locs[j] ?? null }));
    }
    return out;
  }

  async listDevices(conn: GpsConnection): Promise<GpsDevice[]> {
    return (await this.devicesWithLocation(conn)).map((d) => ({
      externalId: d.id,
      name: d.name,
      lastPositionAt: d.loc?.dateTime ? new Date(d.loc.dateTime) : null,
      latitude: d.loc?.latitude ?? null,
      longitude: d.loc?.longitude ?? null,
    }));
  }

  async fetchPositions(conn: GpsConnection): Promise<GpsPosition[]> {
    return (await this.devicesWithLocation(conn)).flatMap((d) => {
      if (!d.loc || !validCoords(d.loc.latitude, d.loc.longitude) || !d.loc.dateTime) return [];
      return [
        {
          externalId: d.id,
          latitude: d.loc.latitude,
          longitude: d.loc.longitude,
          recordedAt: new Date(d.loc.dateTime),
          speedKph: finite(d.loc.speed) ? d.loc.speed : null,
          headingDeg: finite(d.loc.course) ? d.loc.course : null,
          odometerKm: finite(d.loc.milleage) ? d.loc.milleage : null,
          raw: d.loc,
        },
      ];
    });
  }
}
