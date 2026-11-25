import { Server } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useConsent } from '@/components/consent/consent-context';

export function LegalFooter({ onDark = false }: { onDark?: boolean }) {
  const { t } = useTranslation();
  const { openPreferences } = useConsent();
  const link = onDark ? 'text-on-asphalt-muted hover:text-on-asphalt' : 'text-ink-muted hover:text-ink';
  return (
    <footer className={onDark ? 'on-dark' : undefined}>
      <nav aria-label={t('layout.footerNav')}>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <li><Link className={link} to="/legal/privacidad">{t('layout.privacy')}</Link></li>
          <li><Link className={link} to="/legal/terminos">{t('layout.terms')}</Link></li>
          <li><Link className={link} to="/legal/cookies">{t('layout.cookies')}</Link></li>
          <li><Link className={link} to="/legal/sla">{t('layout.sla')}</Link></li>
          <li><Link className={link} to="/legal/licencias">{t('layout.licenses')}</Link></li>
          <li>
            <button type="button" onClick={openPreferences} className={`${link} underline underline-offset-2 cursor-pointer`}>
              {t('layout.cookiePrefs')}
            </button>
          </li>
        </ul>
      </nav>
      <p className={`mt-2 flex items-center gap-1.5 text-xs ${onDark ? 'text-on-asphalt-muted' : 'text-ink-muted'}`}>
        <Server aria-hidden="true" className="size-3.5" />
        © {new Date().getFullYear()} ControlFlota · {t('layout.hosting')}
      </p>
    </footer>
  );
}
