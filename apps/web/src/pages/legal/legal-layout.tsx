import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { LanguageSelect } from '@/components/domain/language-select';
import { Logo } from '@/components/domain/logo';
import { LegalFooter } from '@/components/layout/footer';
import { SkipLink } from '@/components/layout/skip-link';

/** Marco de las páginas públicas (legales, baja de correos): accesibles sin sesión. */
export function PublicLayout({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-dvh flex-col">
      <SkipLink />
      <header className="on-dark bg-asphalt">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link to="/" className="no-underline" aria-label={t('legal.backToApp')}>
            <Logo onDark />
          </Link>
          <LanguageSelect onDark />
        </div>
        <div className="hazard-stripes h-1.5" aria-hidden="true" />
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 outline-none sm:px-6">
        <Link to="/" className="mb-6 inline-flex items-center gap-1.5 font-semibold">
          <ArrowLeft aria-hidden="true" className="size-4" />
          {t('legal.backToApp')}
        </Link>
        {children}
      </main>
      <div className="mx-auto w-full max-w-5xl border-t border-line px-4 py-5 pb-28 sm:px-6">
        <LegalFooter />
      </div>
    </div>
  );
}
