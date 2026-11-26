import { Check, Minus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TriStateValue } from '@/lib/checklist/types';
import { cn } from '@/lib/utils';

/**
 * Cumple / No cumple / N/A como grupo de radios nativos (flechas para cambiar, Tab para
 * salir). Botones grandes para usar con guantes; el estado se comunica con texto e ícono,
 * no solo con color.
 */
export function TriStateField({
  name,
  value,
  allowNA,
  onChange,
  labelledBy,
  describedBy,
  invalid,
}: {
  name: string;
  value: TriStateValue | undefined;
  allowNA: boolean;
  onChange: (v: TriStateValue) => void;
  labelledBy: string;
  describedBy?: string;
  invalid?: boolean;
}) {
  const { t } = useTranslation();
  const options: { v: TriStateValue; label: string; Icon: typeof Check; on: string }[] = [
    { v: 'PASS', label: t('checklist.pass'), Icon: Check, on: 'border-ok bg-ok text-surface' },
    { v: 'FAIL', label: t('checklist.fail'), Icon: X, on: 'border-danger bg-danger text-surface' },
    ...(allowNA ? [{ v: 'NA' as const, label: t('checklist.na'), Icon: Minus, on: 'border-ink bg-ink text-surface' }] : []),
  ];
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} aria-describedby={describedBy} aria-invalid={invalid || undefined} className="grid grid-cols-3 gap-2">
      {options.map(({ v, label, Icon, on }) => {
        const id = `${name}-${v}`;
        const checked = value === v;
        return (
          <label
            key={v}
            htmlFor={id}
            className={cn(
              'flex min-h-14 cursor-pointer items-center justify-center gap-2 rounded-md border-2 px-2 text-center font-bold transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus',
              checked ? on : 'border-line-strong bg-surface text-ink hover:bg-sunken',
              invalid && !value && 'border-danger',
            )}
          >
            <input id={id} type="radio" name={name} value={v} checked={checked} onChange={() => onChange(v)} className="sr-only" />
            <Icon aria-hidden="true" className="size-5 shrink-0" />
            {label}
          </label>
        );
      })}
    </div>
  );
}
