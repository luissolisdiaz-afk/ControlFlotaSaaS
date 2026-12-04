import { Building2, Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/auth/auth-context';
import { TenantStatusBadge } from '@/components/domain/status';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { LOCALE_NAMES, SUPPORTED_LOCALES } from '@/i18n';
import { api, planIncludes, PRO_FEATURES, type Plan, type ProFeature, type TenantInput, type TenantWithUsage } from '@/lib/api';
import { formatDate, formatMoney } from '@/lib/format';
import { TenantUsersDialog } from './tenant-users-dialog';

/** Formulario de empresa: el mismo para crear y para editar. `kind` = Demo o un plan pagado. */
type Form = Omit<TenantInput, 'kind' | 'demoDays' | 'features'> & { kind: 'DEMO' | 'PLAN'; demoDays: string; features: Record<ProFeature, boolean> };

/** Funciones marcadas según una lista (las efectivas de una empresa). */
const featuresOf = (list: readonly string[] | undefined): Record<ProFeature, boolean> =>
  Object.fromEntries(PRO_FEATURES.map((f) => [f, !!list?.includes(f)])) as Record<ProFeature, boolean>;
/** Funciones que trae un plan: las que nombra más los módulos base. */
const planFeaturesOf = (list: readonly string[] | undefined): Record<ProFeature, boolean> =>
  Object.fromEntries(PRO_FEATURES.map((f) => [f, planIncludes(list, f)])) as Record<ProFeature, boolean>;

const EMPTY: Form = {
  name: '',
  legalName: '',
  taxId: '',
  countryCode: 'CL',
  plan: 'standard',
  kind: 'PLAN',
  demoDays: '14',
  maxVehicles: 10,
  maxUsers: 20,
  defaultLocale: 'es',
  timezone: 'America/Santiago',
  distanceUnit: 'KM',
  volumeUnit: 'LITERS',
  vehicleIdentifierLabel: 'Patente',
  adminEmail: '',
  adminFirstName: '',
  adminLastName: '',
  adminPhone: '',
  features: planFeaturesOf([]),
};

const TIMEZONES = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC', 'America/Santiago'];

function DemoBadge({ tenant }: { tenant: TenantWithUsage }) {
  const { t } = useTranslation();
  if (tenant.suspendedReason === 'Demo vencida') return <Badge tone="danger">{t('ops.tenants.expired')}</Badge>;
  if (tenant.status !== 'TRIAL' || tenant.demoDaysLeft == null) return null;
  const d = tenant.demoDaysLeft;
  return <Badge tone={d <= 3 ? 'danger' : d <= 7 ? 'warn' : 'info'}>{d === 0 ? t('ops.tenants.daysLeftZero') : t('ops.tenants.daysLeft', { count: d })}</Badge>;
}

export function TenantsPage() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const { canPlatform, session } = useAuth();
  // Las funciones Pro se cobran: solo el dueño las activa o desactiva.
  const isOwner = session?.user.role === 'SUPERADMIN';
  const canManage = canPlatform('tenants.manage');
  const canUsers = canPlatform('users.activate');
  const tenants = useResource(() => api.listTenants(), []);
  const plans = useResource(() => api.listPlans(), []);
  const activePlans = plans.data?.filter((p) => p.isActive !== false) ?? [];
  const planLabel = (p: Plan) =>
    t('billing.planOption', {
      name: p.name,
      price: formatMoney(p.monthlyPrice, p.currency, i18n.language),
      included: p.includedVehicles,
      extra: formatMoney(p.pricePerVehicle, p.currency, i18n.language),
    });
  const planName = (code: string) => plans.data?.find((p) => p.code === code)?.name ?? code;

  // null = cerrado; id null = creando
  const [editing, setEditing] = useState<{ id: string | null; form: Form; wasDemo: boolean } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [suspendTarget, setSuspendTarget] = useState<TenantWithUsage | null>(null);
  const [usersTarget, setUsersTarget] = useState<TenantWithUsage | null>(null);
  const [reason, setReason] = useState('');

  const form = editing?.form;
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setEditing((e) => (e ? { ...e, form: { ...e.form, [key]: value } } : e));
  const choosePlan = (code: string) => {
    const p = plans.data?.find((x) => x.code === code);
    setEditing((e) => (e ? { ...e, form: { ...e.form, plan: code, features: planFeaturesOf(p?.features), ...(p ? { maxVehicles: p.maxVehicles, maxUsers: p.maxUsers } : {}) } } : e));
  };

  const openCreate = () => {
    setFormError(null);
    const first = activePlans[0];
    setEditing({ id: null, wasDemo: false, form: { ...EMPTY, plan: first?.code ?? EMPTY.plan, features: planFeaturesOf(first?.features), maxVehicles: first?.maxVehicles ?? 10, maxUsers: first?.maxUsers ?? 20 } });
  };
  const openEdit = (tn: TenantWithUsage) => {
    setFormError(null);
    setEditing({
      id: tn.id,
      wasDemo: tn.status === 'TRIAL',
      form: {
        ...EMPTY,
        name: tn.name,
        legalName: tn.legalName ?? '',
        taxId: tn.taxId ?? '',
        countryCode: tn.countryCode,
        plan: tn.plan,
        kind: tn.status === 'TRIAL' ? 'DEMO' : 'PLAN',
        demoDays: '',
        maxVehicles: tn.maxVehicles,
        maxUsers: tn.maxUsers,
        defaultLocale: tn.defaultLocale,
        timezone: tn.timezone,
        distanceUnit: tn.distanceUnit,
        volumeUnit: tn.volumeUnit,
        vehicleIdentifierLabel: tn.vehicleIdentifierLabel,
        features: featuresOf(tn.features),
      },
    });
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const f = editing.form;
    setBusy(true);
    setFormError(null);
    try {
      const days = f.demoDays.trim() ? Number(f.demoDays) : undefined;
      const common = {
        name: f.name.trim(),
        legalName: f.legalName?.trim() || null,
        taxId: f.taxId?.trim() || null,
        countryCode: f.countryCode,
        plan: f.plan,
        maxVehicles: f.maxVehicles,
        maxUsers: f.maxUsers,
        defaultLocale: f.defaultLocale,
        timezone: f.timezone,
        distanceUnit: f.distanceUnit,
        volumeUnit: f.volumeUnit,
        vehicleIdentifierLabel: f.vehicleIdentifierLabel.trim(),
        ...(isOwner ? { features: f.features } : {}),
      };
      if (editing.id) {
        // Demo existente sin días nuevos: se mantiene la fecha de término.
        const kindChanged = (f.kind === 'DEMO') !== editing.wasDemo;
        await api.updateTenant(editing.id, { ...common, ...(kindChanged || days ? { kind: f.kind } : {}), ...(f.kind === 'DEMO' && days ? { demoDays: days } : {}) });
        toast(t('common.saved'));
      } else {
        await api.createTenant({
          ...common,
          kind: f.kind,
          demoDays: f.kind === 'DEMO' ? (days ?? 14) : undefined,
          adminEmail: f.adminEmail.trim(),
          adminFirstName: f.adminFirstName.trim(),
          adminLastName: f.adminLastName.trim(),
          adminPhone: f.adminPhone?.trim() || null,
        });
        toast(t('superadmin.created'));
      }
      setEditing(null);
      void tenants.reload();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const changeStatus = async (tenant: TenantWithUsage, status: 'ACTIVE' | 'SUSPENDED') => {
    setBusy(true);
    try {
      await api.setTenantStatus(tenant.id, status, reason || undefined);
      toast(t('common.saved'));
      setSuspendTarget(null);
      setReason('');
      void tenants.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const editedTenant = tenants.data?.find((x) => x.id === editing?.id);

  return (
    <>
      <PageHeader
        title={t('superadmin.tenantsTitle')}
        subtitle={t('superadmin.tenantsSubtitle')}
        actions={
          canManage ? (
            <Button onClick={openCreate}>
              <Plus aria-hidden="true" />
              {t('superadmin.newTenant')}
            </Button>
          ) : undefined
        }
      />
      {tenants.loading && !tenants.data ? <Spinner /> : null}
      {tenants.error ? <Callout tone="danger" role="alert">{errorMessage(tenants.error)}</Callout> : null}
      {tenants.data ? (
        <Table label={t('superadmin.tenantsTitle')} className="rounded-lg border border-line bg-surface">
          <thead>
            <tr>
              <Th>{t('superadmin.tenantName')}</Th>
              <Th>{t('common.status')}</Th>
              <Th>{t('superadmin.plan')}</Th>
              <Th className="text-right">{t('billing.monthlyFee')}</Th>
              <Th>{t('superadmin.totalVehicles')}</Th>
              <Th>{t('superadmin.totalUsers')}</Th>
              <Th>{t('common.actions')}</Th>
            </tr>
          </thead>
          <tbody>
            {tenants.data.map((tenant) => (
              <Tr key={tenant.id}>
                <Td>
                  <span className="flex items-center gap-2 font-semibold">
                    <Building2 aria-hidden="true" className="size-4 text-ink-muted" />
                    {tenant.name}
                  </span>
                  <span className="text-xs text-ink-muted">
                    {tenant.countryCode} · {tenant.timezone} · {formatDate(tenant.createdAt, i18n.language)}
                  </span>
                  {tenant.admin ? (
                    <span className="block text-xs text-ink-muted">
                      {t('ops.tenants.admin')}: {tenant.admin.firstName} {tenant.admin.lastName} · {tenant.admin.email}
                      {tenant.admin.phone ? ` · ${tenant.admin.phone}` : ''}
                      {!tenant.admin.lastLoginAt ? ` · ${t('ops.tenants.pendingInvite')}` : ''}
                    </span>
                  ) : null}
                </Td>
                <Td>
                  <span className="flex flex-col items-start gap-1">
                    <TenantStatusBadge status={tenant.status} />
                    <DemoBadge tenant={tenant} />
                  </span>
                  {tenant.suspendedReason && tenant.suspendedReason !== 'Demo vencida' ? <span className="mt-1 block text-xs text-ink-muted">{tenant.suspendedReason}</span> : null}
                </Td>
                <Td>
                  {planName(tenant.plan)}
                  <FeatureExceptions tenant={tenant} />
                </Td>
                <Td className="whitespace-nowrap text-right tabular">{formatMoney(tenant.monthlyFee, tenant.currency, i18n.language)}</Td>
                <Td className="tabular">{t('superadmin.usageValue', { used: tenant.vehicleCount, max: tenant.maxVehicles })}</Td>
                <Td className="tabular">{t('superadmin.usageValue', { used: tenant.userCount, max: tenant.maxUsers })}</Td>
                <Td>
                  <div className="flex flex-wrap gap-2">
                    {canManage ? (
                      <Button size="sm" variant="outline" onClick={() => openEdit(tenant)}>{t('ops.tenants.edit')}</Button>
                    ) : null}
                    <Button size="sm" variant="outline" onClick={() => setUsersTarget(tenant)}>{t('ops.tenants.users')}</Button>
                    {canManage ? (
                      tenant.status === 'SUSPENDED' ? (
                        <Button size="sm" variant="outline" onClick={() => void changeStatus(tenant, 'ACTIVE')} disabled={busy}>{t('superadmin.activate')}</Button>
                      ) : (
                        <Button size="sm" variant="outline" className="text-danger" onClick={() => setSuspendTarget(tenant)}>{t('superadmin.suspend')}</Button>
                      )
                    ) : null}
                  </div>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : null}

      <Dialog
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing?.id ? t('ops.tenants.editTitle', { name: editedTenant?.name ?? '' }) : t('superadmin.newTenant')}
        size="lg"
        footer={
          <>
            <Button variant="outline" onClick={() => setEditing(null)}>{t('common.cancel')}</Button>
            <Button type="submit" form="tenant-form" disabled={busy}>{busy ? t('common.saving') : editing?.id ? t('common.save') : t('common.create')}</Button>
          </>
        }
      >
        {form && editing ? (
          <form id="tenant-form" onSubmit={save} className="grid gap-4 sm:grid-cols-2">
            {formError ? <Callout tone="danger" role="alert" className="sm:col-span-2">{formError}</Callout> : null}

            {/* Tipo de cliente: Demo o uno de los planes (Plan Básico, Plan Pro…) */}
            <fieldset className="sm:col-span-2">
              <legend className="mb-2 font-semibold text-sm">{t('ops.tenants.kind')}</legend>
              <div className="flex flex-wrap gap-2" role="radiogroup">
                <KindOption checked={form.kind === 'DEMO'} onSelect={() => set('kind', 'DEMO')} label={t('ops.tenants.demo')} />
                {activePlans.map((p) => (
                  <KindOption key={p.code} checked={form.kind === 'PLAN' && form.plan === p.code} onSelect={() => { set('kind', 'PLAN'); choosePlan(p.code); }} label={p.name} />
                ))}
              </div>
            </fieldset>
            {form.kind === 'DEMO' ? (
              <>
                <Field
                  label={editing.id && editing.wasDemo ? t('ops.tenants.extendDemo') : t('ops.tenants.demoDays')}
                  hint={editing.id && editing.wasDemo ? `${t('ops.tenants.keepDemo')} ${editedTenant?.trialEndsAt ? t('ops.tenants.demoEnds', { date: formatDate(editedTenant.trialEndsAt, i18n.language) }) : ''}` : t('ops.tenants.demoDaysHelp')}
                  required={!(editing.id && editing.wasDemo)}
                >
                  {(p) => <Input {...p} type="number" min={1} max={365} required={!(editing.id && editing.wasDemo)} value={form.demoDays} onChange={(e) => set('demoDays', e.target.value)} />}
                </Field>
                <Field label={t('ops.tenants.demoPlan')} hint={t('ops.tenants.demoPlanHelp')}>
                  {(p) => (
                    <Select {...p} value={form.plan} onChange={(e) => choosePlan(e.target.value)}>
                      {activePlans.map((pl) => <option key={pl.code} value={pl.code}>{pl.name}</option>)}
                    </Select>
                  )}
                </Field>
              </>
            ) : (
              <p className="text-sm text-ink-muted sm:col-span-2">
                {(() => {
                  const p = plans.data?.find((x) => x.code === form.plan);
                  return p ? planLabel(p) : null;
                })()}
              </p>
            )}

            <fieldset className="sm:col-span-2">
              <legend className="mb-1 font-display text-lg font-semibold uppercase tracking-wider">{t('ops.features.title')}</legend>
              <p className="mb-2 text-sm text-ink-muted">{isOwner ? t('ops.features.help') : t('ops.features.ownerOnly')}</p>
              {PRO_FEATURES.map((ft) => {
                const inPlan = planIncludes(plans.data?.find((x) => x.code === form.plan)?.features, ft);
                const id = `feature-${ft}`;
                return (
                  <div key={ft} className="flex items-start gap-3 border-b border-line py-2.5 last:border-0">
                    <Checkbox
                      id={id}
                      className="mt-0.5"
                      disabled={!isOwner}
                      checked={form.features[ft]}
                      aria-describedby={`${id}-help`}
                      onChange={(e) => set('features', { ...form.features, [ft]: e.target.checked })}
                    />
                    <div className="min-w-0">
                      <label htmlFor={id} className="cursor-pointer font-semibold">
                        {t(`ops.features.${ft}`)}{' '}
                        <Badge tone={inPlan ? 'neutral' : 'info'}>{inPlan ? t('ops.features.inPlan') : t('ops.features.extra')}</Badge>
                      </label>
                      <p id={`${id}-help`} className="text-sm text-ink-muted">
                        {t(`ops.features.${ft}Help`)}
                        {inPlan && !form.features[ft] ? ` ${t('ops.features.offNote')}` : ''}
                      </p>
                    </div>
                  </div>
                );
              })}
            </fieldset>

            <Field label={t('superadmin.tenantName')} required>
              {(p) => <Input {...p} required value={form.name} onChange={(e) => set('name', e.target.value)} />}
            </Field>
            <Field label={t('superadmin.legalName')}>
              {(p) => <Input {...p} value={form.legalName ?? ''} onChange={(e) => set('legalName', e.target.value)} />}
            </Field>
            <Field label={t('superadmin.taxId')} hint={t('superadmin.taxIdHelp')}>
              {(p) => <Input {...p} spellCheck={false} value={form.taxId ?? ''} onChange={(e) => set('taxId', e.target.value)} />}
            </Field>
            <Field label={t('superadmin.country')} required>
              {(p) => <Input {...p} required maxLength={2} pattern="[A-Za-z]{2}" autoCapitalize="characters" value={form.countryCode} onChange={(e) => set('countryCode', e.target.value.toUpperCase())} />}
            </Field>
            <Field label={t('superadmin.timezone')}>
              {(p) => (
                <Select {...p} value={form.timezone} onChange={(e) => set('timezone', e.target.value)}>
                  {TIMEZONES.map((tz) => <option key={tz} value={tz}>{tz}</option>)}
                </Select>
              )}
            </Field>
            <Field label={t('settings.defaultLocale')}>
              {(p) => (
                <Select {...p} value={form.defaultLocale} onChange={(e) => set('defaultLocale', e.target.value as Form['defaultLocale'])}>
                  {SUPPORTED_LOCALES.map((l) => <option key={l} value={l}>{LOCALE_NAMES[l]}</option>)}
                </Select>
              )}
            </Field>
            <Field label={t('superadmin.maxVehicles')} required>
              {(p) => <Input {...p} type="number" min={editedTenant?.vehicleCount || 1} required value={form.maxVehicles} onChange={(e) => set('maxVehicles', Number(e.target.value))} />}
            </Field>
            <Field label={t('superadmin.maxUsers')} required>
              {(p) => <Input {...p} type="number" min={editedTenant?.userCount || 1} required value={form.maxUsers} onChange={(e) => set('maxUsers', Number(e.target.value))} />}
            </Field>
            <Field label={t('superadmin.identifierLabel')} hint={t('superadmin.identifierLabelHelp')}>
              {(p) => <Input {...p} value={form.vehicleIdentifierLabel} onChange={(e) => set('vehicleIdentifierLabel', e.target.value)} />}
            </Field>
            <Field label={t('settings.distanceUnit')}>
              {(p) => (
                <Select {...p} value={form.distanceUnit} onChange={(e) => set('distanceUnit', e.target.value as Form['distanceUnit'])}>
                  <option value="KM">{t('settings.kilometers')}</option>
                  <option value="MI">{t('settings.miles')}</option>
                </Select>
              )}
            </Field>
            <Field label={t('settings.volumeUnit')}>
              {(p) => (
                <Select {...p} value={form.volumeUnit} onChange={(e) => set('volumeUnit', e.target.value as Form['volumeUnit'])}>
                  <option value="LITERS">{t('settings.liters')}</option>
                  <option value="GALLONS">{t('settings.gallons')}</option>
                </Select>
              )}
            </Field>
            {!editing.id ? (
              <fieldset className="grid gap-4 border-t border-line pt-4 sm:col-span-2 sm:grid-cols-2">
                <legend className="font-display text-lg font-semibold uppercase tracking-wider">{t('superadmin.adminSection')}</legend>
                <p className="-mt-2 text-sm text-ink-muted sm:col-span-2">{t('billing.adminSectionHelp')}</p>
                <Field label={t('superadmin.firstName')} required>
                  {(p) => <Input {...p} required value={form.adminFirstName} onChange={(e) => set('adminFirstName', e.target.value)} />}
                </Field>
                <Field label={t('superadmin.lastName')} required>
                  {(p) => <Input {...p} required value={form.adminLastName} onChange={(e) => set('adminLastName', e.target.value)} />}
                </Field>
                <Field label={t('superadmin.adminEmail')} required>
                  {(p) => <Input {...p} type="email" required autoComplete="off" value={form.adminEmail} onChange={(e) => set('adminEmail', e.target.value)} />}
                </Field>
                <Field label={t('ops.tenants.adminPhone')}>
                  {(p) => <Input {...p} type="tel" value={form.adminPhone ?? ''} onChange={(e) => set('adminPhone', e.target.value)} />}
                </Field>
              </fieldset>
            ) : null}
          </form>
        ) : null}
      </Dialog>

      <TenantUsersDialog tenant={usersTarget} canEdit={canUsers} onClose={() => { setUsersTarget(null); void tenants.reload(); }} />

      <ConfirmDialog
        open={suspendTarget !== null}
        onOpenChange={(o) => !o && setSuspendTarget(null)}
        title={t('superadmin.suspendTitle', { name: suspendTarget?.name ?? '' })}
        description={t('superadmin.suspendBody')}
        confirmLabel={t('superadmin.suspend')}
        destructive
        busy={busy}
        onConfirm={() => suspendTarget && void changeStatus(suspendTarget, 'SUSPENDED')}
      >
        <Field label={t('superadmin.suspendReason')}>
          {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      </ConfirmDialog>
    </>
  );
}

function KindOption({ checked, onSelect, label }: { checked: boolean; onSelect: () => void; label: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onSelect}
      className={
        checked
          ? 'min-h-11 rounded-md border-2 border-ink bg-ink px-4 font-semibold text-surface'
          : 'min-h-11 rounded-md border-2 border-line bg-surface px-4 font-semibold text-ink hover:border-ink'
      }
    >
      {label}
    </button>
  );
}

/** Excepciones del dueño respecto del plan: funciones Pro agregadas (+) o quitadas (−). */
function FeatureExceptions({ tenant }: { tenant: TenantWithUsage }) {
  const { t } = useTranslation();
  const entries = Object.entries(tenant.featureOverrides ?? {}) as [ProFeature, boolean][];
  if (!entries.length) return null;
  return (
    <span className="mt-1 block text-xs text-ink-muted">
      {entries.map(([f, on]) => `${on ? '+' : '−'} ${t(`ops.features.${f}`)}`).join(' · ')}
    </span>
  );
}
