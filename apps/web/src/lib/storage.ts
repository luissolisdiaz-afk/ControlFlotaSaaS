import { Preferences } from '@capacitor/preferences';

/**
 * Almacenamiento clave-valor pequeño (sesión, preferencias). En Android/iOS usa el
 * almacenamiento nativo de Capacitor; en la web, localStorage.
 *
 * Nota de seguridad: el refresh token se guarda aquí para que la app móvil pueda renovar la
 * sesión sin conexión al volver. En la web de producción conviene que la API lo entregue en
 * una cookie httpOnly + SameSite=Strict (estrictamente necesaria: no requiere consentimiento).
 */
export const kv = {
  async get<T>(key: string): Promise<T | null> {
    const { value } = await Preferences.get({ key });
    if (value === null) return null;
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  },
  async set(key: string, value: unknown): Promise<void> {
    await Preferences.set({ key, value: JSON.stringify(value) });
  },
  async remove(key: string): Promise<void> {
    await Preferences.remove({ key });
  },
};
