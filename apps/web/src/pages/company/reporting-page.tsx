import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { PageHeader } from '@/components/ui/misc';
import { ReportingSettings } from './reporting-settings';

/**
 * Power BI / Excel para el supervisor: solo si el gerente le dio el permiso
 * "reporting.connect". Sus claves leen únicamente los datos de su alcance.
 */
export function ReportingPage() {
  const { t } = useTranslation();
  const session = useSession();
  return (
    <>
      <PageHeader title={t('reporting.nav')} subtitle={t('reporting.supervisorIntro')} />
      <ReportingSettings timeZone={session.tenant?.timezone ?? 'America/Santiago'} />
    </>
  );
}
