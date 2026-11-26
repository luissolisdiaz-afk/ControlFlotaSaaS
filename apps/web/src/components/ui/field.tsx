import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';

export interface FieldControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  'aria-required'?: boolean;
}

interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  required?: boolean;
  className?: string;
  /** id fijo del control (p. ej. para enlazar desde un resumen de errores); por defecto se genera */
  id?: string;
  children: (props: FieldControlProps) => ReactNode;
}

/**
 * Campo de formulario accesible: etiqueta visible asociada, ayuda y error enlazados con
 * aria-describedby, aria-invalid y el error anunciado (role="alert" solo al aparecer).
 */
export function Field({ label, hint, error, required, className, id: fixedId, children }: FieldProps) {
  const { t } = useTranslation();
  const generatedId = useId();
  const id = fixedId ?? generatedId;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="font-semibold text-sm">
        {label}
        {required ? (
          <span className="text-danger" aria-hidden="true">
            {' '}*
          </span>
        ) : null}
        {required ? <span className="sr-only"> ({t('common.requiredMark')})</span> : null}
      </label>
      {children({ id, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined, 'aria-required': required || undefined })}
      {hint ? (
        <p id={hintId} className="text-sm text-ink-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-sm font-semibold text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
