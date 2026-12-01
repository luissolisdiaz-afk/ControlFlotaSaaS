import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@contract': fileURLToPath(new URL('../api/src/checklists', import.meta.url)),
      '@seed': fileURLToPath(new URL('../api/prisma/seed', import.meta.url)),
      '@documents': fileURLToPath(new URL('../api/src/documents', import.meta.url)),
      '@reporting': fileURLToPath(new URL('../api/src/reporting', import.meta.url)),
      '@scoring': fileURLToPath(new URL('../api/src/driver-scoring', import.meta.url)),
      '@kpis': fileURLToPath(new URL('../api/src/kpis', import.meta.url)),
      // Catálogo de acciones de auditoría: cada código tiene su texto traducido
      '@audit': fileURLToPath(new URL('../api/src/audit', import.meta.url)),
      '@leaves': fileURLToPath(new URL('../api/src/leaves', import.meta.url)),
      '@maintenance': fileURLToPath(new URL('../api/src/maintenances', import.meta.url)),
    },
  },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
