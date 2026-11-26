import { MailX } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Spinner } from '@/components/ui/misc';
import { useResource } from '@/hooks/use-resource';
import { api, type UnsubscribeInfo } from '@/lib/api';
import { PublicLayout } from '@/pages/legal/legal-layout';

/**
 * Enlace de baja de los correos: /unsubscribe?token=… (token HMAC, sin iniciar sesión).
 * Un solo botón confirma (no se da de baja al abrir el enlace para que los escáneres de
 * correo no ejecuten la baja por accidente).
 */
export function UnsubscribePage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const info = useResource<UnsubscribeInfo | null>(() => (token ? api.inspectUnsubscribeToken(token) : Promise.resolve(null)), [token]);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const confirm = async () => {
    setBusy(true);
    try {
      await api.unsubscribe(token);
      setDone(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <PublicLayout>
      <div className="max-w-xl rounded-lg border border-line border-t-4 border-t-signal bg-surface p-6">
        <h1 className="flex items-center gap-3 font-display text-3xl font-bold uppercase">
          <MailX aria-hidden="true" className="size-8" />
          {t('unsubscribe.title')}
        </h1>
        <div className="mt-4" aria-live="polite">
          {info.loading ? (
            <Spinner />
          ) : !info.data || info.error || failed ? (
            <Callout tone="warn">{t('unsubscribe.invalid')}</Callout>
          ) : done ? (
            <Callout tone="ok" role="status">
              {t('unsubscribe.done')}
            </Callout>
          ) : (
            <>
              <p>
                {info.data.category === 'ALL'
                  ? t('unsubscribe.confirmAll', { email: info.data.maskedEmail })
                  : t('unsubscribe.confirm', { email: info.data.maskedEmail, category: t(`enums.emailCategory.${info.data.category}`) })}
              </p>
              <Button className="mt-4" onClick={() => void confirm()} disabled={busy}>
                {t('unsubscribe.button')}
              </Button>
            </>
          )}
        </div>
        <p className="mt-6 text-sm">
          <Link to="/preferences">{t('unsubscribe.manage')}</Link>
        </p>
      </div>
    </PublicLayout>
  );
}
