import { z } from 'zod';
import type { GpsAdapter, GpsDevice, GpsPosition } from './types';
import { GpsProviderError, parseAlarms } from './types';

const positionSchema = z.object({
  deviceId: z.union([z.string(), z.number()]).transform(String).optional(),
  imei: z.union([z.string(), z.number()]).transform(String).optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  timestamp: z.union([z.string().datetime({ offset: true }), z.number()]),
  speedKph: z.number().min(0).max(1000).nullish(),
  headingDeg: z.number().min(0).max(360).nullish(),
  odometerKm: z.number().min(0).nullish(),
  ignition: z.boolean().nullish(),
  /** Alarma de manejo: "overspeed", "hardBraking", "hardAcceleration", "hardCornering" (o lista). */
  alarm: z.union([z.string().max(200), z.array(z.string().max(60)).max(10)]).nullish(),
});

/**
 * Webhook genérico para cualquier plataforma que pueda hacer POST JSON (WOX, GPS-Trace,
 * Flespi, n8n…). Formato aceptado: una posición, un arreglo o `{ positions: [...] }` con
 * { deviceId | imei, latitude, longitude, timestamp (ISO o UNIX s), speedKph?, headingDeg?, odometerKm?, ignition?, alarm? }.
 */
export class GenericWebhookAdapter implements GpsAdapter {
  readonly provider = 'GENERIC_WEBHOOK' as const;
  readonly requires = { baseUrl: 'none', username: false, secret: false } as const;
  readonly supportsPush = true;
  readonly supportsPolling = false;

  async listDevices(): Promise<GpsDevice[]> {
    return [];
  }

  async fetchPositions(): Promise<GpsPosition[]> {
    throw new GpsProviderError('Este proveedor solo recibe datos por webhook', 'not_implemented');
  }

  parseWebhook(body: unknown): GpsPosition[] {
    const list = Array.isArray(body) ? body : (body as { positions?: unknown[] })?.positions ?? [body];
    return list.slice(0, 1000).flatMap((item) => {
      const parsed = positionSchema.safeParse(item);
      if (!parsed.success) return [];
      const p = parsed.data;
      const externalId = p.imei ?? p.deviceId;
      if (!externalId) return [];
      return [
        {
          externalId,
          latitude: p.latitude,
          longitude: p.longitude,
          recordedAt: typeof p.timestamp === 'number' ? new Date(p.timestamp * 1000) : new Date(p.timestamp),
          speedKph: p.speedKph ?? null,
          headingDeg: p.headingDeg ?? null,
          odometerKm: p.odometerKm ?? null,
          ignitionOn: p.ignition ?? null,
          alarms: parseAlarms(p.alarm),
          raw: item,
        },
      ];
    });
  }
}
