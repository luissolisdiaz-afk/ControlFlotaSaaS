import { useBrandName } from '@/lib/branding';
import { cn } from '@/lib/utils';

/**
 * Logotipo (señal de advertencia vial estilizada) con el nombre de la plataforma. Marca
 * blanca: el nombre es el que eligió el dueño; "ControlFlota" conserva su estilo bicolor.
 */
export function Logo({ className, onDark = false }: { className?: string; onDark?: boolean }) {
  const name = useBrandName();
  const split = /^ControlFlota$/i.test(name.replace(/\s+/g, ''));
  return (
    <span translate="no" className={cn('inline-flex items-center gap-2', className)}>
      <svg viewBox="0 0 32 32" className="size-8 shrink-0" aria-hidden="true" focusable="false">
        <rect width="32" height="32" rx="6" fill={onDark ? '#f5b301' : '#1c2027'} />
        <path d="M7 23 L16 7 L25 23 Z" fill={onDark ? '#1c2027' : '#f5b301'} />
        <rect x="14.6" y="12" width="2.8" height="6" rx="1" fill={onDark ? '#f5b301' : '#1c2027'} />
        <circle cx="16" cy="20.4" r="1.5" fill={onDark ? '#f5b301' : '#1c2027'} />
      </svg>
      <span className={cn('font-display text-2xl font-bold uppercase tracking-wider', onDark ? 'text-on-asphalt' : 'text-ink')}>
        {split ? (
          <>
            Control<span className={onDark ? 'text-signal' : 'text-ink-muted'}>Flota</span>
          </>
        ) : (
          name
        )}
      </span>
    </span>
  );
}
