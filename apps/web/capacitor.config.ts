import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Paso 5: el mismo build de Vite (dist/) se empaqueta como APK (Android) y proyecto Xcode (iOS).
 *   npx cap add android && npx cap add ios   # una sola vez
 *   npm run cap:sync -w apps/web             # build + copia a las plataformas
 */
const config: CapacitorConfig = {
  appId: 'com.controlflota.app',
  appName: 'ControlFlota',
  webDir: 'dist',
  android: { allowMixedContent: false },
  plugins: {
    // Sin plugins de analítica ni rastreo: ver docs/compliance/auditoria-sdks.md
  },
};

export default config;
