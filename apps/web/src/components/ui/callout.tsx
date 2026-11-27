import { AlertTriangle, CheckCircle2, Info, OctagonAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

const tones = {
  info: { cls: 'border-info bg-info-soft text-info', Icon: Info },
  ok: { cls: 'border-ok bg-ok-soft text-ok', Icon: CheckCircle2 },
  warn: { cls: 'border-warn bg-warn-soft text-warn', Icon: AlertTriangle },
  danger: { cls: 'border-danger bg-danger-soft text-danger', Icon: OctagonAlert },
} as const;

/** Mensaje destacado. El ícono es decorativo: el texto siempre transmite el significado. */
export function Callout({
  tone = 'info',
  title,
  children,
  className,
  role,
}: {
  tone?: keyof typeof tones;
  title?: ReactNode;
  children?: ReactNode;
  className?: string;
  role?: 'alert' | 'status';
}) {
  const { cls, Icon } = tones[tone];
  return (
    <div role={role} className={cn('flex gap-3 rounded-md border-l-4 px-4 py-3', cls, className)}>
      <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
      <div className="min-w-0 text-ink">
        {title ? <p className={cn('font-bold', tones[tone].cls.split(' ').find((c) => c.startsWith('text-')))}>{title}</p> : null}
        {children ? <div className="text-sm">{children}</div> : null}
      </div>
    </div>
  );
}
