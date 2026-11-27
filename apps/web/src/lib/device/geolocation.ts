import { Geolocation } from '@capacitor/geolocation';
import type { GeoFix } from '@/lib/api/types';
import { kv } from '@/lib/storage';

const LAST_FIX_KEY = 'cf_last_fix';
/** Una posición cacheada sirve si tiene menos de 5 minutos (p. ej. el GPS tarda en túneles). */
const MAX_CACHED_AGE_MS = 5 * 60_000;

export class GeoError extends Error {
  constructor(public readonly code: 'denied' | 'unavailable' | 'timeout') {
    super(code);
    this.name = 'GeoError';
  }
}

export const deviceTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/**
 * Captura obligatoria de ubicación al iniciar y finalizar el checklist.
 * El GPS no necesita internet; la dirección legible (reverse geocoding) se resuelve después
 * en el servidor si el dispositivo está offline.
 */
export async function captureFix(): Promise<GeoFix & { cached: boolean }> {
  try {
    const pos = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 20_000, maximumAge: 30_000 });
    const fix: GeoFix = {
      latitude: pos.coords.latitude,
      longitude: pos.coords.longitude,
      accuracyM: Math.round(pos.coords.accuracy),
      timestampUtc: new Date(pos.timestamp).toISOString(),
      timezone: deviceTimezone(),
      address: null,
    };
    await kv.set(LAST_FIX_KEY, fix);
    return { ...fix, cached: false };
  } catch (e) {
    const cached = await kv.get<GeoFix>(LAST_FIX_KEY);
    if (cached && Date.now() - Date.parse(cached.timestampUtc) < MAX_CACHED_AGE_MS) return { ...cached, cached: true };
    const message = e instanceof Error ? e.message.toLowerCase() : '';
    const code = (e as { code?: number }).code;
    if (code === 1 || message.includes('denied') || message.includes('permission')) throw new GeoError('denied');
    if (code === 3 || message.includes('timeout')) throw new GeoError('timeout');
    throw new GeoError('unavailable');
  }
}
