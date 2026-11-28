import { X } from 'lucide-react';
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';

type Tone = 'ok' | 'danger' | 'info';
interface Toast {
  id: number;
  tone: Tone;
  message: string;
}

const ToastContext = createContext<(message: string, tone?: Tone) => void>(() => {});

/**
 * Notificaciones efímeras anunciadas por región aria-live (polite; errores como assertive).
 * Duran 6 s (tiempo suficiente para leerlas) y se pueden cerrar con teclado.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setToasts((all) => all.filter((x) => x.id !== id)), []);
  const push = useCallback(
    (message: string, tone: Tone = 'ok') => {
      const id = ++seq.current;
      setToasts((all) => [...all.slice(-3), { id, tone, message }]);
      setTimeout(() => dismiss(id), 6000);
    },
    [dismiss],
  );
  const value = useMemo(() => push, [push]);
  const render = (list: Toast[]) =>
    list.map((toast) => (
      <div
        key={toast.id}
        className={cn(
          'pointer-events-auto flex items-start gap-3 rounded-md border-l-4 bg-asphalt px-4 py-3 text-on-asphalt shadow-xl animate-rise on-dark',
          toast.tone === 'ok' && 'border-signal',
          toast.tone === 'danger' && 'border-[#ff8a80]',
          toast.tone === 'info' && 'border-on-asphalt-muted',
        )}
      >
        <p className="flex-1">{toast.message}</p>
        <button type="button" onClick={() => dismiss(toast.id)} className="-m-1 p-1 cursor-pointer" aria-label={t('common.close')}>
          <X aria-hidden="true" className="size-4" />
        </button>
      </div>
    ));
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-[60] flex flex-col items-end gap-2 sm:left-auto sm:w-96">
        <div aria-live="polite" className="contents">
          {render(toasts.filter((x) => x.tone !== 'danger'))}
        </div>
        <div aria-live="assertive" className="contents">
          {render(toasts.filter((x) => x.tone === 'danger'))}
        </div>
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
