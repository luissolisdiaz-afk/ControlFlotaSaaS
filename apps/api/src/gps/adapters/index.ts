import type { GpsProvider } from '@prisma/client';
import { GenericWebhookAdapter } from './generic-webhook';
import { PlaspyAdapter } from './plaspy';
import { TraccarAdapter } from './traccar';
import type { GpsAdapter } from './types';
import { WialonAdapter } from './wialon';

/**
 * Registro de adaptadores. GPSWOX queda pendiente hasta que un cliente lo use
 * (decisión de producto); su valor existe en el enum para no requerir migración luego.
 */
const ADAPTERS: Partial<Record<GpsProvider, GpsAdapter>> = {
  TRACCAR: new TraccarAdapter(),
  WIALON: new WialonAdapter(),
  PLASPY: new PlaspyAdapter(),
  GENERIC_WEBHOOK: new GenericWebhookAdapter(),
};

export function adapterFor(provider: GpsProvider): GpsAdapter | null {
  return ADAPTERS[provider] ?? null;
}

export const AVAILABLE_PROVIDERS = Object.keys(ADAPTERS) as GpsProvider[];
