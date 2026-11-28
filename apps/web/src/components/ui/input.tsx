import { forwardRef, type InputHTMLAttributes, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

const base =
  'w-full rounded-md border border-line-strong bg-surface px-3 text-ink placeholder:text-ink-muted aria-[invalid=true]:border-danger aria-[invalid=true]:border-2 disabled:bg-sunken disabled:text-ink-muted';

/** Tipos donde el corrector ortográfico estorba (correos, URLs, teléfonos, claves). */
const NO_SPELLCHECK = new Set(['email', 'url', 'tel', 'password']);

/**
 * Por defecto `autoComplete="off"` para que los gestores de contraseñas no se activen en
 * campos que no son de acceso; los formularios de login lo sobrescriben (username, current-password).
 */
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(({ className, autoComplete, spellCheck, ...props }, ref) => (
  <input
    ref={ref}
    autoComplete={autoComplete ?? 'off'}
    spellCheck={spellCheck ?? (props.type && NO_SPELLCHECK.has(props.type) ? false : undefined)}
    className={cn(base, 'min-h-11', className)}
    {...props}
  />
));
Input.displayName = 'Input';

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...props }, ref) => (
  <textarea ref={ref} className={cn(base, 'min-h-24 py-2', className)} {...props} />
));
Textarea.displayName = 'Textarea';

/** Select nativo: accesible por defecto en lectores de pantalla y en móviles. */
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(({ className, ...props }, ref) => (
  <select ref={ref} className={cn(base, 'min-h-11 pr-8', className)} {...props} />
));
Select.displayName = 'Select';

export const Checkbox = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>>(({ className, ...props }, ref) => (
  <input ref={ref} type="checkbox" className={cn('size-5 shrink-0 accent-ink cursor-pointer', className)} {...props} />
));
Checkbox.displayName = 'Checkbox';
