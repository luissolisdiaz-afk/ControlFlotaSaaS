import { LayoutDashboard, Settings2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { KpiDashboardEditor } from '@/components/kpis/dashboard-editor';
import { KpiBuilder } from '@/components/kpis/kpi-builder';
import { KpiDetailDialog, KpiWidgetCard } from '@/components/kpis/kpi-widgets';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, type KpiDashboardLayout, type KpiResult } from '@/lib/api';
import { fullName } from '@/lib/format';

/**
 * KPI de supervisores. El gerente (Admin) arma sus KPI en el constructor, los asigna con su
 * meta y ve el dashboard general que configura a su gusto. Cada supervisor ve sus propios KPI
 * y también puede ordenar su dashboard.
 */
export function KpisPage() {
  const { t } = useTranslation();
  const session = useSession();
  const errorMessage = useErrorMessage();
  const manager = session.user.role === 'ADMIN';
  const tz = session.tenant?.timezone ?? 'UTC';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  const [date, setDate] = useState(today);
  const [tab, setTab] = useState('dashboard');
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState<KpiResult | null>(null);

  const results = useResource(() => api.getKpiResults({ date }), [date]);
  const layout = useResource(() => api.getKpiDashboard(), []);
  const definitions = useResource(() => api.listKpiDefinitions(), []);
  const users = useResource(() => (manager ? api.listUsers() : Promise.resolve([])), [manager]);
  const groups = useResource(() => (manager ? api.listVehicleGroups().then((g) => g.groups) : Promise.resolve([])), [manager]);

  const supervisors = useMemo(() => (users.data ?? []).filter((u) => u.role === 'SUBADMIN' && u.isActive), [users.data]);
  const kpiOptions = (definitions.data ?? []).map((d) => ({ id: d.id, name: d.name }));
  const supervisorOptions = supervisors.map((u) => ({ id: u.id, name: fullName(u) }));

  const reloadAll = () => {
    void definitions.reload();
    void results.reload();
  };

  const dashboard = (
    <>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <Field label={t('kpis.asOf')} className="w-48">
            {(p) => <Input {...p} type="date" max={today} value={date} onChange={(e) => setDate(e.target.value || today)} />}
          </Field>
          {date !== today ? (
            <Button variant="ghost" onClick={() => setDate(today)}>{t('kpis.today')}</Button>
          ) : null}
        </div>
        {!editing && layout.data ? (
          <Button variant="outline" onClick={() => setEditing(true)}>
            <Settings2 aria-hidden="true" />
            {t('kpis.editor.customize')}
          </Button>
        ) : null}
      </div>
      {editing && layout.data ? (
        <KpiDashboardEditor
          layout={layout.data}
          kpis={kpiOptions}
          supervisors={supervisorOptions}
          manager={manager}
          onDone={(saved: KpiDashboardLayout | null) => {
            setEditing(false);
            if (saved) void layout.reload();
          }}
        />
      ) : null}
      {results.error ? <Callout tone="danger" role="alert">{errorMessage(results.error)}</Callout> : null}
      {(results.loading && !results.data) || (layout.loading && !layout.data) ? <Spinner /> : null}
      {results.data && layout.data ? (
        results.data.results.length === 0 ? (
          <EmptyState action={manager ? <Button onClick={() => setTab('builder')}>{t('kpis.goBuilder')}</Button> : undefined}>
            {manager ? t('kpis.emptyAdmin') : t('kpis.emptyOwn')}
          </EmptyState>
        ) : (
          <div className="grid gap-6 lg:grid-cols-2">
            {layout.data.widgets.map((w) => (
              <KpiWidgetCard key={w.id} widget={w} data={results.data!} manager={manager} onOpen={setOpen} />
            ))}
          </div>
        )
      ) : null}
      <KpiDetailDialog result={open} currency={results.data?.currency ?? 'CLP'} onClose={() => setOpen(null)} />
    </>
  );

  return (
    <>
      <PageHeader title={manager ? t('kpis.title') : t('kpis.titleOwn')} subtitle={manager ? t('kpis.subtitle') : t('kpis.subtitleOwn')} />
      {manager ? (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="mb-4">
            <TabsTrigger value="dashboard">
              <LayoutDashboard aria-hidden="true" className="mr-1.5 inline size-4" />
              {t('kpis.tabs.dashboard')}
            </TabsTrigger>
            <TabsTrigger value="builder">{t('kpis.tabs.builder')}</TabsTrigger>
          </TabsList>
          <TabsContent value="dashboard">{dashboard}</TabsContent>
          <TabsContent value="builder">
            <KpiBuilder
              definitions={definitions.data}
              loading={definitions.loading}
              supervisors={supervisors}
              groups={groups.data ?? []}
              currency={results.data?.currency ?? 'CLP'}
              reload={reloadAll}
            />
          </TabsContent>
        </Tabs>
      ) : (
        dashboard
      )}
    </>
  );
}
