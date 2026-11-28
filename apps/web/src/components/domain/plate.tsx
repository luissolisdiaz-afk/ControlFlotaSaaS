import { cn } from '@/lib/utils';

/** Identificador vehicular con estilo de placa (sin formato de país). */
export function Plate({ children, className, size = 'md' }: { children: string; className?: string; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span
      translate="no"
      className={cn(
        'inline-flex items-center whitespace-nowrap rounded-[3px] border-2 border-ink bg-surface font-mono font-semibold uppercase tracking-[0.12em] text-ink shadow-[inset_0_0_0_2px_var(--color-surface),inset_0_0_0_3px_var(--color-line)]',
        size === 'sm' && 'px-1.5 text-xs',
        size === 'md' && 'px-2 py-0.5 text-sm',
        size === 'lg' && 'px-3 py-1 text-xl',
        className,
      )}
    >
      {children}
    </span>
  );
}
