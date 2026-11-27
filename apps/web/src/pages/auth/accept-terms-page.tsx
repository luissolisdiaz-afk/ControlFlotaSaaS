import { FileCheck2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useAuth } from '@/auth/auth-context';
import { Logo } from '@/components/domain/logo';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api } from '@/lib/api';

/**
 * Aceptación de Términos y Privacidad. La casilla empieza SIN marcar. La API registra en
 * LegalAcceptance quién aceptó, qué versión, cuándo, la IP y el user agent.
 * - Primer acceso: método SIGNUP_CHECKBOX.
 * - Versión nueva de un documento ya aceptado: RE_ACCEPT_PROMPT.
 */
export function AcceptTermsPage() {
  const { t } = useTranslation();
  const { session, acceptPendingLegal, logout } = useAuth();
  const errorMessage = useErrorMessage();
  const [checked, setChecked] = useState(false);
  const [showRequired, setShowRequired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const previous = useResource(() => api.myLegalAcceptances(), []);
  if (!session) return null;

  // Si ya aceptó alguna versión anterior, esto es una re-aceptación por cambio de versión
  const isUpdate = (previous.data?.length ?? 0) > 0;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!checked) {
      setShowRequired(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await acceptPendingLegal(isUpdate ? 'RE_ACCEPT_PROMPT' : 'SIGNUP_CHECKBOX');
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  const linkProps = { target: '_blank', rel: 'noopener' } as const;
  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-10">
      <main id="main" className="w-full max-w-xl rounded-lg border border-line border-t-4 border-t-signal bg-surface p-6 shadow-lg sm:p-8">
        <Logo />
        <h1 className="mt-6 flex items-center gap-3 font-display text-3xl font-bold uppercase tracking-wide">
          <FileCheck2 aria-hidden="true" className="size-8" />
          {t('auth.acceptTitle')}
        </h1>
        <p className="mt-3 text-ink-muted">{isUpdate ? t('auth.acceptUpdated') : t('auth.acceptIntro')}</p>
        <ul className="mt-4 list-disc pl-6">
          {session.pendingLegal.map((doc) => (
            <li key={doc.type}>
              <Link to={doc.type === 'TERMS_OF_SERVICE' ? '/legal/terminos' : '/legal/privacidad'} {...linkProps}>
                {t(`enums.legalDoc.${doc.type}`)}
              </Link>{' '}
              <span className="text-sm text-ink-muted">({t('auth.version', { version: doc.version })})</span>
            </li>
          ))}
        </ul>
        <form onSubmit={submit} className="mt-6 flex flex-col gap-4" noValidate>
          {error ? (
            <Callout tone="danger" role="alert">
              {error}
            </Callout>
          ) : null}
          <div className="flex items-start gap-3">
            <input
              id="accept-legal"
              type="checkbox"
              className="mt-0.5 size-6 shrink-0 accent-ink cursor-pointer"
              checked={checked}
              onChange={(e) => {
                setChecked(e.target.checked);
                if (e.target.checked) setShowRequired(false);
              }}
              aria-invalid={showRequired || undefined}
              aria-describedby={showRequired ? 'accept-legal-error' : undefined}
            />
            <label htmlFor="accept-legal" className="cursor-pointer">
              <Trans
                i18nKey="auth.acceptCheckbox"
                components={{ terms: <Link to="/legal/terminos" {...linkProps} />, privacy: <Link to="/legal/privacidad" {...linkProps} /> }}
              />
            </label>
          </div>
          {showRequired ? (
            <p id="accept-legal-error" role="alert" className="text-sm font-semibold text-danger">
              {t('auth.acceptRequired')}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>
              {t('auth.acceptSubmit')}
            </Button>
            <Button variant="outline" onClick={() => void logout()}>
              {t('auth.acceptDecline')}
            </Button>
          </div>
        </form>
      </main>
    </div>
  );
}
