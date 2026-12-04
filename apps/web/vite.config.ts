import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// La web reutiliza las plantillas del seed de la API (apps/api/prisma/seed/templates)
// como datos del modo mock, por eso se permite leer la raíz del monorepo.
export default defineConfig({
  // Ruta donde se publica la web: "/" normal, "/operacion/" como módulos de Roadsafe GPS.
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // Contrato compartido con la API: el mismo esquema zod valida plantillas en web y backend
      '@contract': fileURLToPath(new URL('../api/src/checklists', import.meta.url)),
      '@seed': fileURLToPath(new URL('../api/prisma/seed', import.meta.url)),
      // Lector de facturas PDF compartido con la API (modo demo y pruebas)
      '@expenses': fileURLToPath(new URL('../api/src/expenses', import.meta.url)),
      // Reglas de revisión técnica y gases (PRT Chile) compartidas con la API
      '@documents': fileURLToPath(new URL('../api/src/documents', import.meta.url)),
      // Catálogo de tablas de la API de reportes (Power BI), igual en demo y API
      '@reporting': fileURLToPath(new URL('../api/src/reporting', import.meta.url)),
      // Puntaje de conductores (evaluación) compartido con la API
      '@scoring': fileURLToPath(new URL('../api/src/driver-scoring', import.meta.url)),
      // KPI de supervisores: catálogo, períodos y evaluación compartidos con la API
      '@kpis': fileURLToPath(new URL('../api/src/kpis', import.meta.url)),
      // Catálogo de acciones de auditoría: cada código tiene su texto traducido
      '@audit': fileURLToPath(new URL('../api/src/audit', import.meta.url)),
      // Vacaciones y licencias médicas: reglas y lectura de la licencia en PDF
      '@leaves': fileURLToPath(new URL('../api/src/leaves', import.meta.url)),
      '@maintenance': fileURLToPath(new URL('../api/src/maintenances', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    fs: { allow: [fileURLToPath(new URL('../..', import.meta.url))] },
  },
  build: {
    target: 'es2022',
    sourcemap: 'hidden',
  },
});
