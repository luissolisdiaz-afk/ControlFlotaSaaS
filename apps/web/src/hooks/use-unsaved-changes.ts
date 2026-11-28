import { useEffect } from 'react';

/**
 * Avisa al cerrar o recargar la pestaña si hay cambios sin guardar. El navegador muestra
 * su propio mensaje (no se puede personalizar); no afecta la navegación dentro de la app.
 */
export function useUnsavedChangesWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Chrome/Edge antiguos todavía exigen returnValue
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);
}
