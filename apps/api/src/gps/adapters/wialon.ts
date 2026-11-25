import type { GpsAdapter, GpsConnection, GpsDevice, GpsPosition } from './types';
import { GpsProviderError, finite, httpJson, trimSlash, validCoords } from './types';

interface WialonItem {
  id: number;
  nm: string;
  uid?: string; // ID único del hardware (IMEI), flag 256
  pos?: { t: number; y: number; x: number; s?: number; c?: number } | null; // flag 1024
  cnm?: number; // contador de kilometraje (km), flag 8192
}

/** 1 (generales) + 256 (avanzadas: uid) + 1024 (último mensaje y posición) + 8192 (contadores). */
const FLAGS = 1 | 256 | 1024 | 8192;

/**
 * Wialon Remote API (Hosting: https://hst-api.wialon.com; Local: la URL del servidor).
 * - Auth: token de 72 caracteres → `svc=token/login` devuelve `eid` (sesión, expira a los
 *   5 min sin uso). Se abre y cierra una sesión por sincronización.
 * - Consulta: `svc=core/search_items` sobre `avl_unit` con flags de posición y contadores.
 * - Wialon no envía datos a terceros por HTTP: solo consulta periódica.
 * Posición: pos.y = latitud, pos.x = longitud, pos.t = UNIX, pos.s = km/h, pos.c = rumbo.
 */
export class WialonAdapter implements GpsAdapter {
  readonly provider = 'WIALON' as const;
  readonly requires = { baseUrl: 'optional', username: false, secret: true } as const;
  readonly defaultBaseUrl = 'https://hst-api.wialon.com';
  readonly supportsPush = false;
  readonly supportsPolling = true;

  private url(conn: GpsConnection, svc: string, params: unknown, sid?: string): string {
    const base = trimSlash(conn.baseUrl ?? this.defaultBaseUrl);
    const q = new URLSearchParams({ svc, params: JSON.stringify(params) });
    if (sid) q.set('sid', sid);
    return `${base}/wialon/ajax.html?${q.toString()}`;
  }

  private async call<T>(conn: GpsConnection, svc: string, params: unknown, sid?: string): Promise<T> {
    // POST con cuerpo form-urlencoded: el token no queda en logs de URL de proxies.
    const base = trimSlash(conn.baseUrl ?? this.defaultBaseUrl);
    const body = new URLSearchParams({ svc, params: JSON.stringify(params), ...(sid ? { sid } : {}) });
    const data = await httpJson<T & { error?: number }>(`${base}/wialon/ajax.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (data && typeof data === 'object' && 'error' in data && data.error) {
      const code = data.error;
      throw new GpsProviderError(`Wialon error ${code}`, code === 1 || code === 7 || code === 8 ? 'auth' : 'protocol');
    }
    return data;
  }

  private async withSession<T>(conn: GpsConnection, fn: (sid: string) => Promise<T>): Promise<T> {
    if (!conn.secret) throw new GpsProviderError('Falta el token de Wialon', 'auth');
    const login = await this.call<{ eid: string }>(conn, 'token/login', { token: conn.secret, fl: 1 });
    try {
      return await fn(login.eid);
    } finally {
      await this.call(conn, 'core/logout', {}, login.eid).catch(() => undefined);
    }
  }

  private async units(conn: GpsConnection): Promise<WialonItem[]> {
    return this.withSession(conn, async (sid) => {
      const res = await this.call<{ items: WialonItem[] }>(
        conn,
        'core/search_items',
        { spec: { itemsType: 'avl_unit', propName: 'sys_name', propValueMask: '*', sortType: 'sys_name' }, force: 1, flags: FLAGS, from: 0, to: 0 },
        sid,
      );
      return Array.isArray(res.items) ? res.items : [];
    });
  }

  async listDevices(conn: GpsConnection): Promise<GpsDevice[]> {
    return (await this.units(conn)).map((u) => ({
      externalId: u.uid || String(u.id),
      name: u.nm,
      lastPositionAt: u.pos?.t ? new Date(u.pos.t * 1000) : null,
      latitude: u.pos?.y ?? null,
      longitude: u.pos?.x ?? null,
    }));
  }

  async fetchPositions(conn: GpsConnection): Promise<GpsPosition[]> {
    return (await this.units(conn)).flatMap((u) => {
      if (!u.pos || !validCoords(u.pos.y, u.pos.x) || !u.pos.t) return [];
      return [
        {
          externalId: u.uid || String(u.id),
          latitude: u.pos.y,
          longitude: u.pos.x,
          recordedAt: new Date(u.pos.t * 1000),
          speedKph: finite(u.pos.s) ? u.pos.s : null,
          headingDeg: finite(u.pos.c) ? u.pos.c : null,
          odometerKm: finite(u.cnm) ? u.cnm : null,
          raw: { id: u.id, pos: u.pos, cnm: u.cnm },
        },
      ];
    });
  }

  /** Solo para depurar: URL equivalente (sin sid). */
  debugUrl(conn: GpsConnection): string {
    return this.url(conn, 'core/search_items', { spec: { itemsType: 'avl_unit' }, flags: FLAGS });
  }
}
