import { ArrowRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { DailyBars } from '@/components/charts/daily-bars';
import { RevenueBars } from '@/components/charts/revenue-bars';
import { Kpi } from '@/components/domain/kpi';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Callout } from '@/components/ui/callout';
import { PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api } from '@/lib/api';
import { useAuth } from '@/auth/auth-context';
import { Badge } from '@/components/ui/badge';
import { formatDate } from '@/lib/format';
import { daysUntil, formatMoney } from '@/lib/format';

export function PlatformDashboardPage() {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const errorMessage = useErrorMessage();
  const { canPlatform } = useAuth();
  const seesBilling = canPlatform('billing.view');
  const { data, error, loading } = useResource(() => Promise.all([api.getPlatformMetrics(), seesBilling ? api.getBillingSummary() : Promise.resolve(null)]), [seesBilling]);
  const n = (v: number) => new Intl.NumberFormat(lng).format(v);
  const metrics = data?.[0];
  const billing = data?.[1];
  const money = billing?.byCurrency[0];

  return (
    <>
      <PageHeader title={t('superadmin.dashboardTitle')} subtitle={t('superadmin.dashboardSubtitle')} />
      {loading && !data ? <Spinner /> : null}
      {error ? <Callout tone="danger" role="alert">{errorMessage(error)}</Callout> : null}
      {money && billing ? (
        <section aria-labelledby="money-title">
          <h2 id="money-title" className="mb-3 font-display text-xl font-semibold uppercase tracking-wider">{t('billing.moneyTitle')}</h2>
          <dl className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <Kpi label={t('billing.mrr')} value={formatMoney(money.mrr, money.currency, lng)} detail={t('billing.mrrHelp')} />
            <Kpi label={t('billing.revenueThisMonth')} value={formatMoney(money.revenueThisMonth, money.currency, lng)} tone="ok" />
            <Kpi label={t('billing.receivable')} value={formatMoney(money.receivable, money.currency, lng)} tone={money.receivable ? 'warn' : 'neutral'} detail={t('billing.receivableHelp')} />
            <Kpi
              label={t('billing.overdue')}
              value={formatMoney(money.overdue, money.currency, lng)}
              tone={money.overdue ? 'danger' : 'neutral'}
              detail={t('billing.overdueDetail', { invoices: money.overdueInvoices, tenants: money.overdueTenants })}
            />
          </dl>
          <div className="mt-6 grid gap-6 xl:grid-cols-[3fr_2fr]">
            <Card>
              <CardHeader>
                <CardTitle>{t('billing.chartTitle')}</CardTitle>
              </CardHeader>
              <CardBody>
                <RevenueBars data={money.revenueByMonth} currency={money.currency} title={t('billing.chartTitle')} />
              </CardBody>
            </Card>
            <Card>
              <CardHeader className="flex items-center justify-between gap-3">
                <CardTitle>{t('billing.debtorsTitle')}</CardTitle>
                <Link to="/platform/billing" className="text-sm font-semibold">
                  {t('billing.viewInvoices')}
                  <ArrowRight aria-hidden="true" className="ml-1 inline size-4" />
                </Link>
              </CardHeader>
              <CardBody>
                {billing.topDebtors.length ? (
                  <Table label={t('billing.debtorsTitle')}>
                    <thead>
                      <tr>
                        <Th>{t('superadmin.tenantName')}</Th>
                        <Th className="text-right">{t('billing.balance')}</Th>
                        <Th>{t('billing.oldestDue')}</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {billing.topDebtors.map((d) => {
                        const days = daysUntil(d.oldestDueAt);
                        return (
                          <Tr key={d.tenantId}>
                            <Td className="font-semibold">{d.tenantName}</Td>
                            <Td className="text-right tabular">{formatMoney(d.balance, d.currency, lng)}</Td>
                            <Td className={days < 0 ? 'font-semibold text-danger' : 'text-ink-muted'}>
                              {days < 0 ? t('billing.overdueDays', { count: -days }) : t('billing.dueInDays', { count: days })}
                            </Td>
                          </Tr>
                        );
                      })}
                    </tbody>
                  </Table>
                ) : (
                  <p className="text-ink-muted">{t('billing.noDebt')}</p>
                )}
              </CardBody>
            </Card>
          </div>
        </section>
      ) : null}
      {metrics ? (
        <section aria-labelledby="demos-title" className="mt-10 grid gap-6 lg:grid-cols-[2fr_1fr]">
          <Card>
            <CardHeader className="flex items-center justify-between gap-3">
              <CardTitle id="demos-title">{t('ops.demos.title')}</CardTitle>
              <Link to="/platform/tenants" className="text-sm font-semibold">
                {t('superadmin.tenantsTitle')}
                <ArrowRight aria-hidden="true" className="ml-1 inline size-4" />
              </Link>
            </CardHeader>
            <CardBody>
              {metrics.demos?.length ? (
                <ul className="divide-y divide-line">
                  {metrics.demos.map((d) => (
                    <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                      <span className="font-semibold">{d.name}</span>
                      <span className="flex items-center gap-2 text-sm text-ink-muted">
                        {d.trialEndsAt ? t('ops.demos.ends', { date: formatDate(d.trialEndsAt, lng) }) : null}
                        <Badge tone={(d.daysLeft ?? 0) <= 3 ? 'danger' : (d.daysLeft ?? 0) <= 7 ? 'warn' : 'info'}>
                          {d.daysLeft === 0 ? t('ops.tenants.daysLeftZero') : t('ops.tenants.daysLeft', { count: d.daysLeft ?? 0 })}
                        </Badge>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-ink-muted">{t('ops.demos.empty')}</p>
              )}
            </CardBody>
          </Card>
          <div className="grid content-start gap-2">
            <dl className="grid">
              <Kpi label={t('ops.demos.openTickets')} value={n(metrics.openTickets ?? 0)} tone={metrics.openTickets ? 'warn' : 'neutral'} />
            </dl>
            <Link to="/support" className="text-sm font-semibold">
              {t('ops.tickets.title')}
              <ArrowRight aria-hidden="true" className="ml-1 inline size-4" />
            </Link>
          </div>
        </section>
      ) : null}
      {metrics ? (
        <section aria-labelledby="ops-title" className="mt-10">
          <h2 id="ops-title" className="mb-3 font-display text-xl font-semibold uppercase tracking-wider">{t('billing.opsTitle')}</h2>
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Kpi label={t('superadmin.activeTenants')} value={n(metrics.activeTenants)} tone="ok" />
            <Kpi label={t('superadmin.trialTenants')} value={n(metrics.trialTenants)} />
            <Kpi label={t('superadmin.suspendedTenants')} value={n(metrics.suspendedTenants)} tone={metrics.suspendedTenants ? 'warn' : 'neutral'} />
            <Kpi label={t('superadmin.totalVehicles')} value={n(metrics.totalVehicles)} />
            <Kpi label={t('superadmin.totalUsers')} value={n(metrics.totalUsers)} />
            <Kpi label={t('superadmin.submissions30d')} value={n(metrics.submissionsLast30d)} />
          </dl>
          <Card className="mt-6">
            <CardHeader>
              <CardTitle>{t('superadmin.chartTitle')}</CardTitle>
            </CardHeader>
            <CardBody>
              <DailyBars
                data={metrics.submissionsByDay}
                title={t('superadmin.chartTitle')}
                summary={t('superadmin.chartSummary', {
                  total: metrics.submissionsByDay.reduce((a, d) => a + d.count, 0),
                  max: Math.max(0, ...metrics.submissionsByDay.map((d) => d.count)),
                })}
              />
            </CardBody>
          </Card>
        </section>
      ) : null}
    </>
  );
}
