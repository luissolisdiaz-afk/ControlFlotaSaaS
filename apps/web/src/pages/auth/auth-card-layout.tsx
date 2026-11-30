import type { ReactNode } from 'react';
import { LanguageSelect } from '@/components/domain/language-select';
import { Logo } from '@/components/domain/logo';
import { LegalFooter } from '@/components/layout/footer';
import { SkipLink } from '@/components/layout/skip-link';

/** Página pública de una sola tarjeta (instalación, activar cuenta, nueva contraseña). */
export function AuthCardLayout({ title, subtitle, children, wide = false }: { title: string; subtitle?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className="flex min-h-dvh flex-col bg-sunken">
      <SkipLink />
      <header className="on-dark flex items-center justify-between gap-4 bg-asphalt px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-8">
        <Logo onDark />
        <LanguageSelect onDark />
      </header>
      <div className="hazard-stripes h-1.5" aria-hidden="true" />
      <main id="main" tabIndex={-1} className="flex flex-1 justify-center px-4 py-8 outline-none sm:py-12">
        <div className={wide ? 'w-full max-w-2xl' : 'w-full max-w-md'}>
          <h1 className="font-display text-4xl font-bold uppercase tracking-wide">{title}</h1>
          {subtitle ? <p className="mt-2 text-ink-muted">{subtitle}</p> : null}
          <div className="mt-6 rounded-lg border border-line bg-surface p-5 shadow-sm sm:p-6">{children}</div>
        </div>
      </main>
      <div className="px-4 pb-6 sm:px-8">
        <LegalFooter />
      </div>
    </div>
  );
}
