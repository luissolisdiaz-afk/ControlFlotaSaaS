import { Cookie, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Callout } from '@/components/ui/callout';
import { Checkbox } from '@/components/ui/input';
import { useConsent } from './consent-context';

/**
 * Banner de cookies no modal (no bloquea la página ni atrapa el foco). "Aceptar todo" y
 * "Rechazar todo" tienen el mismo peso visual; cerrar equivale a rechazar.
 */
export function CookieBanner() {
  const { t } = useTranslation();
  const { needsDecision, decide, openPreferences } = useConsent();
  if (!needsDecision) return null;
  return (
    <section
      aria-labelledby="cookie-banner-title"
      className="fixed inset-x-0 bottom-0 z-40 pb-[env(safe-area-inset-bottom)] border-t-4 border-signal bg-asphalt text-on-asphalt shadow-[0_-8px_24px_rgb(0_0_0/0.25)] on-dark"
    >
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-4 sm:px-6 lg:flex-row lg:items-center">
        <div className="flex flex-1 gap-3">
          <Cookie aria-hidden="true" className="mt-1 size-6 shrink-0 text-signal" />
          <div>
            <h2 id="cookie-banner-title" className="font-display text-xl font-semibold uppercase tracking-wider text-on-asphalt">
              {t('cookies.bannerTitle')}
            </h2>
            <p className="text-sm text-on-asphalt-muted">
              <Trans i18nKey="cookies.bannerBody" components={{ policy: <Link to="/legal/cookies" className="text-on-asphalt" /> }} />
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={() => decide({ analytics: false, marketing: false })}>
            {t('cookies.rejectAll')}
          </Button>
          <Button variant="primary" onClick={() => decide({ analytics: true, marketing: true })}>
            {t('cookies.acceptAll')}
          </Button>
          <Button variant="nav" className="border border-on-asphalt-muted" onClick={openPreferences}>
            {t('cookies.customize')}
          </Button>
          <Button variant="nav" size="icon" aria-label={t('cookies.closeReject')} onClick={() => decide({ analytics: false, marketing: false })}>
            <X aria-hidden="true" />
          </Button>
        </div>
      </div>
    </section>
  );
}

export function CookiePreferencesDialog() {
  const { t } = useTranslation();
  const { prefsOpen, closePreferences, choice, gpc, decide } = useConsent();
  const [analytics, setAnalytics] = useState(false);
  const [marketing, setMarketing] = useState(false);

  useEffect(() => {
    if (prefsOpen) {
      setAnalytics(!gpc && (choice?.analytics ?? false));
      setMarketing(!gpc && (choice?.marketing ?? false));
    }
  }, [prefsOpen, choice, gpc]);

  const row = (id: string, title: string, help: string, control: React.ReactNode) => (
    <div className="flex items-start justify-between gap-4 border-b border-line py-4 last:border-0">
      <div>
        <label htmlFor={id} className="font-semibold">
          {title}
        </label>
        <p id={`${id}-help`} className="text-sm text-ink-muted">
          {help}
        </p>
      </div>
      {control}
    </div>
  );

  return (
    <Dialog
      open={prefsOpen}
      onOpenChange={(o) => (o ? undefined : closePreferences())}
      title={t('cookies.prefsTitle')}
      description={t('cookies.prefsIntro')}
      footer={
        <>
          <Button variant="outline" onClick={() => decide({ analytics: false, marketing: false })}>
            {t('cookies.rejectAll')}
          </Button>
          <Button variant="outline" onClick={() => decide({ analytics: true, marketing: true })} disabled={gpc}>
            {t('cookies.acceptAll')}
          </Button>
          <Button onClick={() => decide({ analytics, marketing })}>{t('cookies.save')}</Button>
        </>
      }
    >
      {gpc ? (
        <Callout tone="info" className="mb-2">
          {t('cookies.gpcNotice')}
        </Callout>
      ) : null}
      {row('cookie-necessary', t('cookies.necessary'), t('cookies.necessaryHelp'), (
        <Checkbox id="cookie-necessary" checked disabled aria-describedby="cookie-necessary-help" />
      ))}
      {row('cookie-analytics', t('cookies.analytics'), t('cookies.analyticsHelp'), (
        <Checkbox id="cookie-analytics" checked={analytics} disabled={gpc} onChange={(e) => setAnalytics(e.target.checked)} aria-describedby="cookie-analytics-help" />
      ))}
      {row('cookie-marketing', t('cookies.marketing'), t('cookies.marketingHelp'), (
        <Checkbox id="cookie-marketing" checked={marketing} disabled={gpc} onChange={(e) => setMarketing(e.target.checked)} aria-describedby="cookie-marketing-help" />
      ))}
    </Dialog>
  );
}
