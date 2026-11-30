import { LayoutDashboard, Send, Settings2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { KpiDashboardEditor } from '@/components/kpis/dashboard-editor';
import { KpiBuilder } from '@/components/kpis/kpi-builder';
import { KpiDetailDialog, KpiWidgetCard } from '@/components/kpis/kpi-widgets';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card, CardBody } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, type KpiResult, type KpiResults, type KpiWidget, type User } from '@/lib/api';
import { fullName } from '@/lib/format';

/**
 * Bloques del dashboard en grilla (FULL ocupa dos columnas). Sin KPI asignados igual se ven los
 * gráficos de reparto de la flota (no dependen de los KPI).
 */
function WidgetGrid({ widgets, data, manager, onOpen }: { widgets: KpiWidget[]; data: KpiResults; manager: boolean; onOpen(r: KpiResult): void }) {
  const shown = data.results.length ? widgets : widgets.filter((w) => w.type === 'BREAKDOWN');
  if (!shown.length) return null;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {shown.map((w) => (
        <KpiWidgetCard key={w.id} widget={w} data={data} manager={manager} onOpen={onOpen} />
      ))}
    </div>
  );
}

/** Fecha de referencia ("Ver al") y botón para volver a hoy. */
function AsOf({ date, today, onChange }: { date: string; today: string; onChange(d: string): void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Field label={t('kpis.asOf')} className="w-48">
        {(p) => <Input {...p} type="date" max={today} value={date} onChange={(e) => onChange(e.target.value || today)} />}
      </Field>
      {date !== today ? <Button variant="ghost" onClick={() => onChange(today)}>{t('kpis.today')}</Button> : null}
    </div>
  );
}

/**
 * Pestaña del gerente para entregar a cada supervisor su dashboard de KPI y decidir si él
 * puede armar uno propio (desactivado por defecto).
 */
function SupervisorDashboards({ supervisors, date, onOpen }: { supervisors: User[]; date: string; onOpen(r: KpiResult): void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [supervisorId, setSupervisorId] = useState('');
  useEffect(() => {
    if (!supervisorId && supervisors.length) setSupervisorId(supervisors[0]!.id);
  }, [supervisors, supervisorId]);
  const sup = supervisors.find((u) => u.id === supervisorId);
  const name = sup ? fullName(sup) : '';
  const layout = useResource(() => (supervisorId ? api.getSupervisorKpiDashboard(supervisorId) : Promise.resolve(null)), [supervisorId]);
  const results = useResource(() => (supervisorId ? api.getKpiResults({ date, supervisorId }) : Promise.resolve(null)), [supervisorId, date]);
  const [busy, setBusy] = useState(false);

  if (!supervisors.length) return <Callout tone="warn">{t('kpis.noSupervisors')}</Callout>;
  const kpis = [...new Map((results.data?.results ?? []).map((r) => [r.definitionId, { id: r.definitionId, name: r.definitionName }])).values()];

  const toggle = async (allowCustom: boolean) => {
    setBusy(true);
    try {
      await api.saveSupervisorKpiDashboard(supervisorId, { allowCustom });
      toast(t(allowCustom ? 'kpis.delivery.allowOn' : 'kpis.delivery.allowOff', { name }));
      await layout.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-6">
      <p className="max-w-3xl text-ink-muted">{t('kpis.delivery.help')}</p>
      <Card>
        <CardBody className="grid gap-4 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] md:items-end">
          <Field label={t('kpis.delivery.pick')}>
            {(p) => (
              <Select {...p} value={supervisorId} onChange={(e) => setSupervisorId(e.target.value)}>
                {supervisors.map((u) => (
                  <option key={u.id} value={u.id}>{fullName(u)}</option>
                ))}
              </Select>
            )}
          </Field>
          {layout.data ? (
            <label className="flex items-start gap-3 rounded-md border border-line p-3">
              <Checkbox className="mt-0.5" checked={layout.data.allowCustom} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
              <span>
                <span className="block font-semibold">{t('kpis.delivery.allowCustom', { name })}</span>
                <span className="block text-sm text-ink-muted">{t('kpis.delivery.allowCustomHint')}</span>
                {layout.data.allowCustom && layout.data.customWidgets ? (
                  <span className="mt-1 block text-sm">{t('kpis.delivery.ownBlocks', { name, count: layout.data.customWidgets.length })}</span>
                ) : null}
              </span>
            </label>
          ) : null}
        </CardBody>
      </Card>

      {(layout.loading && !layout.data) || (results.loading && !results.data) ? <Spinner /> : null}
      {layout.data && results.data ? (
        <>
          {!kpis.length ? <Callout tone="warn">{t('kpis.delivery.noKpis', { name })}</Callout> : null}
          {!layout.data.custom ? <Callout tone="info">{t('kpis.delivery.initial')}</Callout> : null}
          <KpiDashboardEditor
            key={supervisorId}
            initial={layout.data.widgets}
            kpis={kpis}
            supervisors={[]}
            manager={false}
            title={t('kpis.delivery.editorTitle', { name })}
            help={t('kpis.delivery.editorHelp')}
            onSave={async (widgets) => {
              await api.saveSupervisorKpiDashboard(supervisorId, { widgets });
              await layout.reload();
            }}
            onReset={async () => {
              await api.saveSupervisorKpiDashboard(supervisorId, { widgets: null });
              await layout.reload();
            }}
          />
          <h2 className="flex items-center gap-2 font-display text-xl font-semibold uppercase tracking-wider">
            <Send aria-hidden="true" className="size-5" />
            {t('kpis.delivery.preview', { name })}
          </h2>
          <WidgetGrid widgets={layout.data.widgets} data={results.data} manager={false} onOpen={onOpen} />
        </>
      ) : null}
    </div>
  );
}

/**
 * KPI de supervisores. El gerente (Admin) arma sus KPI en el constructor, los asigna con su
 * meta, arma su propio dashboard y le entrega a cada supervisor el suyo. El supervisor ve el
 * dashboard que le entregó el gerente y, si este se lo habilita, arma además uno propio.
 */
export function KpisPage() {
  const { t } = useTranslation();
  const session = useSession();
  const errorMessage = useErrorMessage();
  const manager = session.user.role === 'ADMIN';
  const tz = session.tenant?.timezone ?? 'UTC';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  const [date, setDate] = useState(today);
  const [tab, setTab] = useState(manager ? 'dashboard' : 'fromManager');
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
  const currency = results.data?.currency ?? 'CLP';

  const reloadAll = () => {
    void definitions.reload();
    void results.reload();
  };

  const loading = (results.loading && !results.data) || (layout.loading && !layout.data);
  const empty = results.data && results.data.results.length === 0;

  /** Dashboard editable por la propia persona (el gerente, o el supervisor habilitado). */
  const ownDashboard = (widgets: KpiWidget[], help?: string) => (
    <>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <AsOf date={date} today={today} onChange={setDate} />
        {!editing ? (
          <Button variant="outline" onClick={() => setEditing(true)}>
            <Settings2 aria-hidden="true" />
            {t('kpis.editor.customize')}
          </Button>
        ) : null}
      </div>
      {help ? <p className="mb-4 text-ink-muted">{help}</p> : null}
      {editing ? (
        <KpiDashboardEditor
          initial={widgets}
          kpis={kpiOptions}
          supervisors={supervisorOptions}
          manager={manager}
          onSave={async (w) => {
            await api.saveKpiDashboard(w);
            setEditing(false);
            await layout.reload();
          }}
          onReset={async () => {
            await api.resetKpiDashboard();
            setEditing(false);
            await layout.reload();
          }}
          onCancel={() => setEditing(false)}
        />
      ) : null}
      {results.data ? <WidgetGrid widgets={widgets} data={results.data} manager={manager} onOpen={setOpen} /> : null}
    </>
  );

  const emptyState = empty ? (
    <EmptyState action={manager ? <Button onClick={() => setTab('builder')}>{t('kpis.goBuilder')}</Button> : undefined}>
      {manager ? t('kpis.emptyAdmin') : t('kpis.emptyOwn')}
    </EmptyState>
  ) : null;

  const header = <PageHeader title={manager ? t('kpis.title') : t('kpis.titleOwn')} subtitle={manager ? t('kpis.subtitle') : t('kpis.subtitleOwn')} />;
  const errorBox = results.error ? <Callout tone="danger" role="alert">{errorMessage(results.error)}</Callout> : null;

  if (manager) {
    return (
      <>
        {header}
        <Tabs value={tab} onValueChange={(v) => { setTab(v); setEditing(false); }}>
          <TabsList className="mb-4">
            <TabsTrigger value="dashboard">
              <LayoutDashboard aria-hidden="true" className="mr-1.5 inline size-4" />
              {t('kpis.tabs.dashboard')}
            </TabsTrigger>
            <TabsTrigger value="delivery">{t('kpis.tabs.delivery')}</TabsTrigger>
            <TabsTrigger value="builder">{t('kpis.tabs.builder')}</TabsTrigger>
          </TabsList>
          <TabsContent value="dashboard">
            {errorBox}
            {loading ? <Spinner /> : null}
            {emptyState}
            {layout.data ? ownDashboard(layout.data.widgets) : null}
          </TabsContent>
          <TabsContent value="delivery">
            <div className="mb-4">
              <AsOf date={date} today={today} onChange={setDate} />
            </div>
            <SupervisorDashboards supervisors={supervisors} date={date} onOpen={setOpen} />
          </TabsContent>
          <TabsContent value="builder">
            <KpiBuilder definitions={definitions.data} loading={definitions.loading} supervisors={supervisors} groups={groups.data ?? []} currency={currency} reload={reloadAll} />
          </TabsContent>
        </Tabs>
        <KpiDetailDialog result={open} currency={currency} onClose={() => setOpen(null)} />
      </>
    );
  }

  // Supervisor: el dashboard que le entregó el gerente y, si lo habilitó, el suyo propio.
  const fromManager = (
    <>
      <div className="mb-4">
        <AsOf date={date} today={today} onChange={setDate} />
      </div>
      <p className="mb-4 text-ink-muted">{t('kpis.fromManager')}</p>
      {results.data && layout.data ? <WidgetGrid widgets={layout.data.widgets} data={results.data} manager={false} onOpen={setOpen} /> : null}
    </>
  );
  return (
    <>
      {header}
      {errorBox}
      {loading ? <Spinner /> : null}
      {emptyState}
      {layout.data ? (
        layout.data.allowCustom ? (
          <Tabs value={tab} onValueChange={(v) => { setTab(v); setEditing(false); }}>
            <TabsList className="mb-4">
              <TabsTrigger value="fromManager">{t('kpis.tabs.fromManager')}</TabsTrigger>
              <TabsTrigger value="mine">{t('kpis.tabs.mine')}</TabsTrigger>
            </TabsList>
            <TabsContent value="fromManager">{fromManager}</TabsContent>
            <TabsContent value="mine">{ownDashboard(layout.data.customWidgets ?? [], t('kpis.mineHelp'))}</TabsContent>
          </Tabs>
        ) : (
          fromManager
        )
      ) : null}
      <KpiDetailDialog result={open} currency={currency} onClose={() => setOpen(null)} />
    </>
  );
}
