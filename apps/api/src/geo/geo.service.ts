import { Controller, Get, Global, Injectable, Logger, Module, Query } from '@nestjs/common';
import { z } from 'zod';
import { SkipLegalCheck } from '../common/decorators';
import { parse } from '../common/zod';
import { env } from '../config/env';

const CACHE_MAX = 5_000;

/**
 * Geocodificación inversa en el servidor: el teléfono del conductor no envía su ubicación
 * directamente a terceros. Con GEOCODER=none devuelve null (la UI muestra coordenadas).
 * Con Nominatim respeta su política: User-Agent identificable, cache y baja frecuencia;
 * para volumen alto usa una instancia propia (GEOCODER_URL).
 */
@Injectable()
export class GeoService {
  private readonly logger = new Logger(GeoService.name);
  private readonly cache = new Map<string, string | null>();

  async reverse(latitude: number, longitude: number): Promise<string | null> {
    const e = env();
    if (e.GEOCODER === 'none') return null;
    // ~11 m de precisión: suficiente para una dirección y mejora el acierto del cache.
    const key = `${latitude.toFixed(4)},${longitude.toFixed(4)}`;
    if (this.cache.has(key)) return this.cache.get(key)!;
    try {
      const url = `${e.GEOCODER_URL}/reverse?format=jsonv2&zoom=18&lat=${latitude}&lon=${longitude}`;
      const res = await fetch(url, { headers: { 'User-Agent': e.GEOCODER_USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(2500) });
      if (!res.ok) return null;
      const data = (await res.json()) as { display_name?: string };
      const address = data.display_name?.slice(0, 500) ?? null;
      if (this.cache.size >= CACHE_MAX) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, address);
      return address;
    } catch (err) {
      this.logger.warn(`Geocodificación falló: ${(err as Error).message}`);
      return null;
    }
  }
}

@Controller('geo')
export class GeoController {
  constructor(private readonly geo: GeoService) {}

  @SkipLegalCheck()
  @Get('reverse')
  async reverse(@Query() query: unknown) {
    const { lat, lng } = parse(z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) }), query);
    return { address: await this.geo.reverse(lat, lng) };
  }
}

@Global()
@Module({ controllers: [GeoController], providers: [GeoService], exports: [GeoService] })
export class GeoModule {}
