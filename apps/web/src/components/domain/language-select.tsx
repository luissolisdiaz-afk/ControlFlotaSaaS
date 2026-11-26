import { Languages } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { LOCALE_NAMES, SUPPORTED_LOCALES } from '@/i18n';
import { cn } from '@/lib/utils';

export function LanguageSelect({ className, onDark = false }: { className?: string; onDark?: boolean }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  return (
    <div className={cn('flex items-center gap-2', className)}>
      <Languages aria-hidden="true" className={cn('size-5', onDark ? 'text-on-asphalt-muted' : 'text-ink-muted')} />
      <label htmlFor={id} className="sr-only">
        {t('common.language')}
      </label>
      <select
        id={id}
        value={i18n.resolvedLanguage}
        onChange={(e) => void i18n.changeLanguage(e.target.value)}
        className={cn(
          'min-h-11 rounded-md border px-2 font-semibold cursor-pointer',
          onDark ? 'border-asphalt-3 bg-asphalt-2 text-on-asphalt' : 'border-line-strong bg-surface text-ink',
        )}
      >
        {SUPPORTED_LOCALES.map((l) => (
          <option key={l} value={l} lang={l}>
            {LOCALE_NAMES[l]}
          </option>
        ))}
      </select>
    </div>
  );
}
