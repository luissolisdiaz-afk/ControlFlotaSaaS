import { useTranslation } from 'react-i18next';
import { DailyBars } from '@/components/charts/daily-bars';
import { Kpi } from '@/components/domain/kpi';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Callout } from '@/components/ui/callout';
import { PageHeader, Spinner } from '@/components/ui/misc';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api } from '@/lib/api';

export function PlatformDashboardPage() {
  const { t, i18n } = useTranslation();
  const errorMessage = useErrorMessage();
  const { data, error, loading } = useResource(() => api.getPlatformMetrics(), []);
  const n = (v: number) => new Intl.NumberFormat(i18n.language).format(v);

  return (
    <>
      <PageHeader title={t('superadmin.dashboardTitle')} subtitle={t('superadmin.dashboardSubtitle')} />
      {loading && !data ? <Spinner /> : null}
      {error ? <Callout tone="danger" role="alert">{errorMessage(error)}</Callout> : null}
      {data ? (
        <>
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Kpi label={t('superadmin.activeTenants')} value={n(data.activeTenants)} tone="ok" />
            <Kpi label={t('superadmin.trialTenants')} value={n(data.trialTenants)} />
            <Kpi label={t('superadmin.suspendedTenants')} value={n(data.suspendedTenants)} tone={data.suspendedTenants ? 'warn' : 'neutral'} />
            <Kpi label={t('superadmin.totalVehicles')} value={n(data.totalVehicles)} />
            <Kpi label={t('superadmin.totalUsers')} value={n(data.totalUsers)} />
            <Kpi label={t('superadmin.submissions30d')} value={n(data.submissionsLast30d)} />
          </dl>
          <Card className="mt-6">
            <CardHeader>
              <CardTitle>{t('superadmin.chartTitle')}</CardTitle>
            </CardHeader>
            <CardBody>
              <DailyBars
                data={data.submissionsByDay}
                title={t('superadmin.chartTitle')}
                summary={t('superadmin.chartSummary', {
                  total: data.submissionsByDay.reduce((a, d) => a + d.count, 0),
                  max: Math.max(0, ...data.submissionsByDay.map((d) => d.count)),
                })}
              />
            </CardBody>
          </Card>
        </>
      ) : null}
    </>
  );
}
