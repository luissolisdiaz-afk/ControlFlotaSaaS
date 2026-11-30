import { useEffect, useState } from 'react';
import { api, type SetupStatus } from '@/lib/api';

/**
 * Estado de instalación y marca (nombre de la plataforma), leídos una vez por carga de página
 * desde GET /setup/status. Marca blanca: el dueño elige el nombre en la primera instalación.
 */
let cache: Promise<SetupStatus> | null = null;
let current: SetupStatus | null = null;
const listeners = new Set<(s: SetupStatus) => void>();
const FALLBACK: SetupStatus = { needsSetup: false, requiresCode: false, branding: { name: 'ControlFlota' } };

export function loadSetupStatus(force = false): Promise<SetupStatus> {
  if (!cache || force) {
    cache = api
      .getSetupStatus()
      .catch(() => FALLBACK)
      .then((s) => {
        current = s;
        listeners.forEach((l) => l(s));
        if (typeof document !== 'undefined') document.title = s.branding.name;
        return s;
      });
  }
  return cache;
}

/** Actualiza la marca en pantalla sin recargar (tras guardarla o terminar la instalación). */
export function setBrandName(name: string) {
  const next = { ...(current ?? FALLBACK), needsSetup: false, branding: { name } };
  current = next;
  cache = Promise.resolve(next);
  listeners.forEach((l) => l(next));
  if (typeof document !== 'undefined') document.title = name;
}

export function useSetupStatus(): SetupStatus | null {
  const [s, setS] = useState<SetupStatus | null>(current);
  useEffect(() => {
    listeners.add(setS);
    void loadSetupStatus();
    return () => void listeners.delete(setS);
  }, []);
  return s;
}

export function useBrandName(): string {
  return useSetupStatus()?.branding.name ?? 'ControlFlota';
}
