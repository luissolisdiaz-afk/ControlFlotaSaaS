import { useTranslation } from 'react-i18next';

/** "Saltar al contenido": primer elemento enfocable de cada layout (WCAG 2.4.1). */
export function SkipLink() {
  const { t } = useTranslation();
  return (
    <a
      href="#main"
      className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-md focus:bg-signal focus:px-4 focus:py-3 focus:font-bold focus:text-on-signal"
    >
      {t('common.skipToContent')}
    </a>
  );
}
