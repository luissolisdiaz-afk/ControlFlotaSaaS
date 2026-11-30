import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConsent } from '@/components/consent/consent-context';
import { LanguageSelect } from '@/components/domain/language-select';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/input';
import { PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, EMAIL_CATEGORIES, type EmailPreferences } from '@/lib/api';
import { MockApiClient } from '@/lib/api/mock/mock-client';
import { formatDateTime } from '@/lib/format';
import { AccountCard } from './account-card';

export function PreferencesPage() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const { openPreferences } = useConsent();
  const prefs = useResource(() => api.getEmailPreferences(), []);
  const legal = useResource(() => api.myLegalAcceptances(), []);
  const [local, setLocal] = useState<EmailPreferences | null>(null);
  useEffect(() => setLocal(prefs.data), [prefs.data]);

  const save = async (next: EmailPreferences) => {
    setLocal(next);
    try {
      await api.updateEmailPreferences(next);
      toast(t('common.saved'));
    } catch (err) {
      toast(errorMessage(err), 'danger');
      setLocal(prefs.data);
    }
  };

  return (
    <>
      <PageHeader title={t('preferences.title')} subtitle={t('preferences.subtitle')} />
      <div className="grid max-w-3xl gap-6">
        <AccountCard />
        <Card>
          <CardHeader><CardTitle>{t('common.language')}</CardTitle></CardHeader>
          <CardBody>
            <LanguageSelect />
            <p className="mt-2 text-sm text-ink-muted">{t('preferences.languageHelp')}</p>
          </CardBody>
        </Card>

        <Card>
          <CardHeader><CardTitle>{t('preferences.emailTitle')}</CardTitle></CardHeader>
          <CardBody>
            <p className="mb-3 text-sm text-ink-muted">{t('preferences.emailHelp')}</p>
            {!local ? (
              <Spinner />
            ) : (
              <fieldset>
                <legend className="sr-only">{t('preferences.emailTitle')}</legend>
                {EMAIL_CATEGORIES.map((c) => (
                  <div key={c} className="flex items-start gap-3 border-b border-line py-3 last:border-0">
                    <Checkbox id={`email-${c}`} className="mt-0.5" checked={local[c]} aria-describedby={`email-${c}-help`} onChange={(e) => void save({ ...local, [c]: e.target.checked })} />
                    <div>
                      <label htmlFor={`email-${c}`} className="font-semibold cursor-pointer">{t(`enums.emailCategory.${c}`)}</label>
                      <p id={`email-${c}-help`} className="text-sm text-ink-muted">{t(`enums.emailCategoryHelp.${c}`)}</p>
                    </div>
                  </div>
                ))}
                <Button variant="outline" size="sm" className="mt-3" onClick={() => void save({ PRODUCT_UPDATES: false, MARKETING: false, ACTIVITY_DIGEST: false })}>
                  {t('preferences.unsubscribeAll')}
                </Button>
              </fieldset>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader><CardTitle>{t('preferences.privacyTitle')}</CardTitle></CardHeader>
          <CardBody>
            <Button variant="outline" onClick={openPreferences}>{t('preferences.openCookiePrefs')}</Button>
            <h3 className="mt-6 font-display text-lg font-semibold uppercase">{t('preferences.legalTitle')}</h3>
            {legal.data?.length === 0 ? <p className="text-ink-muted">{t('preferences.legalEmpty')}</p> : null}
            <ul className="mt-2 flex flex-col gap-2">
              {legal.data?.map((a, i) => (
                <li key={i} className="text-sm">
                  <span className="font-semibold">{t(`enums.legalDoc.${a.documentType}`)}</span> ({t('auth.version', { version: a.version })})
                  <span className="block text-ink-muted">{t('preferences.acceptedOn', { date: formatDateTime(a.acceptedAt, i18n.language), method: t(`enums.legalMethod.${a.method}`) })}</span>
                </li>
              ))}
            </ul>
            {api instanceof MockApiClient ? (
              <Button
                variant="ghost"
                size="sm"
                className="mt-6 text-danger"
                onClick={async () => {
                  await (api as MockApiClient).resetDemo();
                  window.location.reload();
                }}
              >
                {t('common.resetDemo')}
              </Button>
            ) : null}
          </CardBody>
        </Card>
      </div>
    </>
  );
}
