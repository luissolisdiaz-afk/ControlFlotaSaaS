import { Building2, Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { TenantStatusBadge } from '@/components/domain/status';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { LOCALE_NAMES, SUPPORTED_LOCALES } from '@/i18n';
import { api, type Plan, type TenantInput, type TenantWithUsage } from '@/lib/api';
import { formatDate, formatMoney } from '@/lib/format';

const EMPTY: TenantInput = {
  name: '',
  legalName: '',
  taxId: '',
  countryCode: '',
  plan: 'standard',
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
};

const TIMEZONES = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC', 'America/Santiago'];

export function TenantsPage() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const tenants = useResource(() => api.listTenants(), []);
  const plans = useResource(() => api.listPlans(), []);
  const planLabel = (p: Plan) =>
    t('billing.planOption', {
      name: p.name,
      price: formatMoney(p.monthlyPrice, p.currency, i18n.language),
      included: p.includedVehicles,
      extra: formatMoney(p.pricePerVehicle, p.currency, i18n.language),
    });
  const choosePlan = (code: string) => {
    const p = plans.data?.find((x) => x.code === code);
    setForm((f) => ({ ...f, plan: code, planCode: code, ...(p ? { maxVehicles: p.maxVehicles, maxUsers: p.maxUsers } : {}) }));
  };
  const planOptions = plans.data?.length
    ? plans.data.map((p) => (
        <option key={p.code} value={p.code}>
          {planLabel(p)}
        </option>
      ))
    : ['standard', 'professional', 'enterprise'].map((c) => (
        <option key={c} value={c}>
          {c}
        </option>
      ));
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<TenantInput>(EMPTY);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [suspendTarget, setSuspendTarget] = useState<TenantWithUsage | null>(null);
  const [reason, setReason] = useState('');
  const [limitsTarget, setLimitsTarget] = useState<TenantWithUsage | null>(null);

  const set = <K extends keyof TenantInput>(key: K, value: TenantInput[K]) => setForm((f) => ({ ...f, [key]: value }));

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFormError(null);
    try {
      await api.createTenant(form);
      toast(t('superadmin.created'));
      setCreating(false);
      setForm(EMPTY);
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

  const saveLimits = async (e: FormEvent) => {
    e.preventDefault();
    if (!limitsTarget) return;
    setBusy(true);
    try {
      await api.updateTenant(limitsTarget.id, { plan: limitsTarget.plan, maxVehicles: limitsTarget.maxVehicles, maxUsers: limitsTarget.maxUsers });
      toast(t('common.saved'));
      setLimitsTarget(null);
      void tenants.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title={t('superadmin.tenantsTitle')}
        subtitle={t('superadmin.tenantsSubtitle')}
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" />
            {t('superadmin.newTenant')}
          </Button>
        }
      />
      {tenants.loading && !tenants.data ? <Spinner /> : null}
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
              <Th>{t('superadmin.submissions30d')}</Th>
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
                </Td>
                <Td>
                  <TenantStatusBadge status={tenant.status} />
                  {tenant.suspendedReason ? <span className="mt-1 block text-xs text-ink-muted">{tenant.suspendedReason}</span> : null}
                </Td>
                <Td className="capitalize">{tenant.plan}</Td>
                <Td className="whitespace-nowrap text-right tabular">{formatMoney(tenant.monthlyFee, tenant.currency, i18n.language)}</Td>
                <Td className="tabular">{t('superadmin.usageValue', { used: tenant.vehicleCount, max: tenant.maxVehicles })}</Td>
                <Td className="tabular">{t('superadmin.usageValue', { used: tenant.userCount, max: tenant.maxUsers })}</Td>
                <Td className="tabular">{tenant.submissionsLast30d}</Td>
                <Td>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => setLimitsTarget(tenant)}>
                      {t('superadmin.editLimits')}
                    </Button>
                    {tenant.status === 'SUSPENDED' ? (
                      <Button size="sm" variant="outline" onClick={() => void changeStatus(tenant, 'ACTIVE')} disabled={busy}>
                        {t('superadmin.activate')}
                      </Button>
                    ) : (
                      <Button size="sm" variant="outline" className="text-danger" onClick={() => setSuspendTarget(tenant)}>
                        {t('superadmin.suspend')}
                      </Button>
                    )}
                  </div>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : null}

      <Dialog
        open={creating}
        onOpenChange={setCreating}
        title={t('superadmin.newTenant')}
        size="lg"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreating(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" form="tenant-form" disabled={busy}>
              {busy ? t('common.saving') : t('common.create')}
            </Button>
          </>
        }
      >
        <form id="tenant-form" onSubmit={create} className="grid gap-4 sm:grid-cols-2">
          {formError ? <Callout tone="danger" role="alert" className="sm:col-span-2">{formError}</Callout> : null}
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
            {(p) => (
              <Input {...p} required maxLength={2} pattern="[A-Za-z]{2}" autoCapitalize="characters" value={form.countryCode} onChange={(e) => set('countryCode', e.target.value.toUpperCase())} />
            )}
          </Field>
          <Field label={t('superadmin.plan')} hint={t('billing.planHelp')}>
            {(p) => (
              <Select {...p} value={form.plan} onChange={(e) => choosePlan(e.target.value)}>
                {planOptions}
              </Select>
            )}
          </Field>
          <Field label={t('superadmin.timezone')}>
            {(p) => (
              <Select {...p} value={form.timezone} onChange={(e) => set('timezone', e.target.value)}>
                {TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>{tz}</option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('superadmin.maxVehicles')} required>
            {(p) => <Input {...p} type="number" min={1} required value={form.maxVehicles} onChange={(e) => set('maxVehicles', Number(e.target.value))} />}
          </Field>
          <Field label={t('superadmin.maxUsers')} required>
            {(p) => <Input {...p} type="number" min={1} required value={form.maxUsers} onChange={(e) => set('maxUsers', Number(e.target.value))} />}
          </Field>
          <Field label={t('settings.defaultLocale')}>
            {(p) => (
              <Select {...p} value={form.defaultLocale} onChange={(e) => set('defaultLocale', e.target.value as TenantInput['defaultLocale'])}>
                {SUPPORTED_LOCALES.map((l) => (
                  <option key={l} value={l}>{LOCALE_NAMES[l]}</option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('superadmin.identifierLabel')} hint={t('superadmin.identifierLabelHelp')}>
            {(p) => <Input {...p} value={form.vehicleIdentifierLabel} onChange={(e) => set('vehicleIdentifierLabel', e.target.value)} />}
          </Field>
          <Field label={t('settings.distanceUnit')}>
            {(p) => (
              <Select {...p} value={form.distanceUnit} onChange={(e) => set('distanceUnit', e.target.value as TenantInput['distanceUnit'])}>
                <option value="KM">{t('settings.kilometers')}</option>
                <option value="MI">{t('settings.miles')}</option>
              </Select>
            )}
          </Field>
          <Field label={t('settings.volumeUnit')}>
            {(p) => (
              <Select {...p} value={form.volumeUnit} onChange={(e) => set('volumeUnit', e.target.value as TenantInput['volumeUnit'])}>
                <option value="LITERS">{t('settings.liters')}</option>
                <option value="GALLONS">{t('settings.gallons')}</option>
              </Select>
            )}
          </Field>
          <fieldset className="grid gap-4 border-t border-line pt-4 sm:col-span-2 sm:grid-cols-3">
            <legend className="font-display text-lg font-semibold uppercase tracking-wider">{t('superadmin.adminSection')}</legend>
            <p className="-mt-2 text-sm text-ink-muted sm:col-span-3">{t('billing.adminSectionHelp')}</p>
            <Field label={t('superadmin.adminEmail')} required>
              {(p) => <Input {...p} type="email" required autoComplete="off" value={form.adminEmail} onChange={(e) => set('adminEmail', e.target.value)} />}
            </Field>
            <Field label={t('superadmin.firstName')} required>
              {(p) => <Input {...p} required value={form.adminFirstName} onChange={(e) => set('adminFirstName', e.target.value)} />}
            </Field>
            <Field label={t('superadmin.lastName')} required>
              {(p) => <Input {...p} required value={form.adminLastName} onChange={(e) => set('adminLastName', e.target.value)} />}
            </Field>
          </fieldset>
        </form>
      </Dialog>

      <Dialog
        open={limitsTarget !== null}
        onOpenChange={(o) => !o && setLimitsTarget(null)}
        title={`${t('superadmin.editLimits')} · ${limitsTarget?.name ?? ''}`}
        footer={
          <>
            <Button variant="outline" onClick={() => setLimitsTarget(null)}>{t('common.cancel')}</Button>
            <Button type="submit" form="limits-form" disabled={busy}>{t('common.save')}</Button>
          </>
        }
      >
        {limitsTarget ? (
          <form id="limits-form" onSubmit={saveLimits} className="grid gap-4 sm:grid-cols-3">
            <Field label={t('superadmin.plan')}>
              {(p) => (
                <Select {...p} value={limitsTarget.plan} onChange={(e) => setLimitsTarget({ ...limitsTarget, plan: e.target.value })}>
                  {planOptions}
                </Select>
              )}
            </Field>
            <Field label={t('superadmin.maxVehicles')}>
              {(p) => <Input {...p} type="number" min={limitsTarget.vehicleCount} value={limitsTarget.maxVehicles} onChange={(e) => setLimitsTarget({ ...limitsTarget, maxVehicles: Number(e.target.value) })} />}
            </Field>
            <Field label={t('superadmin.maxUsers')}>
              {(p) => <Input {...p} type="number" min={limitsTarget.userCount} value={limitsTarget.maxUsers} onChange={(e) => setLimitsTarget({ ...limitsTarget, maxUsers: Number(e.target.value) })} />}
            </Field>
          </form>
        ) : null}
      </Dialog>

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
