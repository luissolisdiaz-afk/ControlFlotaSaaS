import type { ApiClient } from './client';
import { HttpApiClient } from './http-client';
import { MockApiClient } from './mock/mock-client';

export * from './client';
export * from './types';
export * from './expense-types';
export * from './renewal-types';
export * from './reporting-types';
export * from './scoring-types';
export * from './kpi-types';
export * from './payment-types';
export * from './support-types';
export * from './leave-types';
export * from './maintenance-types';

/**
 * Cliente único de la app. VITE_DATA_SOURCE=http usa la API real (VITE_API_URL);
 * cualquier otro valor (o ausente) usa los datos demo en el navegador.
 */
function createClient(): ApiClient {
  if (import.meta.env.VITE_DATA_SOURCE === 'http') {
    return new HttpApiClient(import.meta.env.VITE_API_URL ?? '/api/v1');
  }
  return new MockApiClient();
}

export const api: ApiClient = createClient();
