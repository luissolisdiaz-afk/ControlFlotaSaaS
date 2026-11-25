import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Tarjeta de indicador: valor grande en tipografía condensada, etiqueta clara. */
export function Kpi({
  label,
  value,
  detail,
  tone = 'neutral',
  icon,
  className,
}: {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  tone?: 'neutral' | 'ok' | 'warn' | 'danger';
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-lg border border-line bg-surface px-4 pb-4 pt-5 animate-rise',
        tone === 'danger' && 'border-danger',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'absolute inset-x-0 top-0 h-1.5',
          tone === 'neutral' && 'bg-ink',
          tone === 'ok' && 'bg-ok',
          tone === 'warn' && 'bg-signal',
          tone === 'danger' && 'hazard-stripes',
        )}
      />
      <dt className="flex items-center gap-2 text-sm font-semibold text-ink-muted">
        {icon}
        {label}
      </dt>
      <dd className="mt-1 font-display text-5xl font-bold leading-none tabular">{value}</dd>
      {detail ? <dd className="mt-1 text-sm text-ink-muted">{detail}</dd> : null}
    </div>
  );
}
