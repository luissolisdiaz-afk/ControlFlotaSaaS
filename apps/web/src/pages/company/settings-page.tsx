import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PlugZap } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { buttonVariants } from '@/components/ui/button';
import { useTranslation } from 'react-i18next';
import { useAuth, useSession } from '@/auth/auth-context';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DocumentRulesSettings } from '@/components/documents/document-rules-settings';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useUnsavedChangesWarning } from '@/hooks/use-unsaved-changes';
import { LOCALE_NAMES, SUPPORTED_LOCALES } from '@/i18n';
import { api, hasFeature, DEFAULT_GPS_RULES, SUBADMIN_PERMISSIONS, type GpsRules, type NotificationSettings, type SubadminPermission, type DataExportInfo, type Tenant, type TenantSettingsInput } from '@/lib/api';

import { formatDate } from '@/lib/format';
import { ReportingSettings } from './reporting-settings';
import { ChecklistDaySettings } from '@/components/checklist/checklist-day-settings';

const DEFAULT_NOTIFICATIONS: NotificationSettings = { criticalEmail: true, recipients: [], documentExpiryDays: 30, dailyDigest: false, summaryFrequency: 'OFF', summaryHour: 8, summaryToSupervisors: false };
const SUMMARY_FREQUENCIES = ['OFF', 'DAILY', 'WEEKLY', 'MONTHLY'] as const;

/**
 * Resumen por correo: la empresa elige si lo recibe a diario, cada semana o cada mes, desde qué
 * hora y si cada supervisor recibe el de su alcance. Se puede enviar uno de prueba al instante.
 */
function SummarySettings({ notif, onChange }: { notif: NotificationSettings; onChange(patch: Partial<NotificationSettings>): void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [busy, setBusy] = useState(false);
  const frequency = notif.summaryFrequency ?? (notif.dailyDigest ? 'DAILY' : 'OFF');
  const sendTest = async () => {
    if (frequency === 'OFF') return;
    setBusy(true);
    try {
      const r = await api.sendSummaryTest(frequency);
      toast(t('notifications.summaryTestSent', { email: r.sentTo }));
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };
  return (
    <fieldset className="grid gap-3 rounded-lg border border-line bg-surface p-4">
      <legend className="px-1 font-display text-lg font-semibold uppercase tracking-wider">{t('notifications.summaryTitle')}</legend>
      <p className="text-sm text-ink-muted">{t('notifications.summaryHelp')}</p>
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('notifications.summaryFrequency')} className="w-56">
          {(p) => (
            <Select {...p} value={frequency} onChange={(e) => onChange({ summaryFrequency: e.target.value as (typeof SUMMARY_FREQUENCIES)[number], dailyDigest: e.target.value === 'DAILY' })}>
              {SUMMARY_FREQUENCIES.map((f) => (
                <option key={f} value={f}>{t(`notifications.summaryFreq.${f}`)}</option>
              ))}
            </Select>
          )}
        </Field>
        {frequency !== 'OFF' ? (
          <Field label={t('notifications.summaryHour')} className="w-36">
            {(p) => (
              <Select {...p} value={notif.summaryHour ?? 8} onChange={(e) => onChange({ summaryHour: Number(e.target.value) })}>
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>{`${String(h).padStart(2, '0')}:00`}</option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        {frequency !== 'OFF' ? (
          <Button type="button" variant="outline" disabled={busy} onClick={() => void sendTest()}>
            {busy ? t('notifications.summarySending') : t('notifications.summaryTest')}
          </Button>
        ) : null}
      </div>
      {frequency !== 'OFF' ? (
        <>
          <p className="text-sm text-ink-muted">{t(`notifications.summaryWhen.${frequency}`, { hour: `${String(notif.summaryHour ?? 8).padStart(2, '0')}:00` })}</p>
          <label className="flex min-h-11 items-start gap-3">
            <Checkbox className="mt-0.5" checked={!!notif.summaryToSupervisors} onChange={(e) => onChange({ summaryToSupervisors: e.target.checked })} />
            <span>
              <span className="block font-semibold">{t('notifications.summarySupervisors')}</span>
              <span className="text-sm text-ink-muted">{t('notifications.summarySupervisorsHelp')}</span>
            </span>
          </label>
        </>
      ) : null}
    </fieldset>
  );
}

/** Reglas de telemetría: unidad y paso de cada campo, en el orden en que se muestran. */
const GPS_ALERT_RULES: { key: keyof GpsRules; unit: 'min' | 'm' }[] = [
  { key: 'tripNoMovementMinutes', unit: 'min' },
  { key: 'movementWithoutTripMinutes', unit: 'min' },
  { key: 'gpsSilentMinutes', unit: 'min' },
  { key: 'phoneToVehicleMaxM', unit: 'm' },
];
const GPS_MOVEMENT_RULES: { key: keyof GpsRules; unit: 'm' | 'km' | 'kph' | 'readings'; step?: number }[] = [
  { key: 'movementDistanceM', unit: 'm' },
  { key: 'movementOdometerKm', unit: 'km', step: 0.1 },
  { key: 'movementSpeedKph', unit: 'kph' },
  { key: 'movementConsecutiveReadings', unit: 'readings' },
];

const TIMEZONES = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC'];

export function SettingsPage() {
  const { t } = useTranslation();
  const session = useSession();
  // Integración GPS: función Pro (plan o activada por el dueño).
  const gpsOn = hasFeature(session.tenant, 'gps');
  const { setTenant } = useAuth();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [tenant, setLocalTenant] = useState<Tenant>(session.tenant!);
  const [form, setForm] = useState<TenantSettingsInput>({});
  const [busy, setBusy] = useState(false);
  const [searchParams] = useSearchParams();
  const initialTab = searchParams.get('tab') ?? 'general';
  const [recipients, setRecipients] = useState('');
  const [waNumbers, setWaNumbers] = useState('');
  const waList = waNumbers.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
  const waInvalid = waList.filter((n) => !/^\+[0-9]{8,15}$/.test(n));
  const waError = waInvalid.length ? t('notifications.waInvalid', { numbers: waInvalid.join(', ') }) : waList.length > 10 ? t('notifications.waMax') : null;
  const notif = form.notifications ?? DEFAULT_NOTIFICATIONS;
  const rules: GpsRules = { ...DEFAULT_GPS_RULES, ...form.gpsRules };
  const setRule = (k: keyof GpsRules, v: number) => setForm((f) => ({ ...f, gpsRules: { ...DEFAULT_GPS_RULES, ...f.gpsRules, [k]: v } }));
  const ruleField = ({ key, unit, step }: { key: keyof GpsRules; unit: string; step?: number }) => (
    <Field key={key} label={t(`gpsRules.${key}`)} hint={t(`gpsRules.${key}Help`)}>
      {(p) => (
        <div className="flex items-center gap-2">
          <Input
            {...p}
            type="number"
            inputMode="decimal"
            min={0}
            step={step ?? 1}
            className="max-w-32 tabular"
            value={rules[key]}
            onChange={(e) => setRule(key, e.target.value === '' ? 0 : Number(e.target.value))}
          />
          <span className="text-sm text-ink-muted">{t(`gpsRules.unit.${unit}`)}</span>
        </div>
      )}
    </Field>
  );
  const setNotif = (patch: Partial<NotificationSettings>) => setForm((f) => ({ ...f, notifications: { ...(f.notifications ?? DEFAULT_NOTIFICATIONS), ...patch } }));

  useEffect(() => {
    void api.getTenant().then((tn) => {
      setLocalTenant(tn);
      setTenant(tn);
    });
  }, [setTenant]);

  /** Formulario tal como vino del servidor, para avisar si se cierra la pestaña con cambios sin guardar */
  const baseline = useRef<string | null>(null);
  useUnsavedChangesWarning(baseline.current !== null && JSON.stringify({ form, recipients, waNumbers }) !== baseline.current);

  useEffect(() => {
    const next: TenantSettingsInput = {
      name: tenant.name,
      legalName: tenant.legalName,
      taxId: tenant.taxId,
      defaultLocale: tenant.defaultLocale,
      timezone: tenant.timezone,
      distanceUnit: tenant.distanceUnit,
      volumeUnit: tenant.volumeUnit,
      vehicleIdentifierLabel: tenant.vehicleIdentifierLabel,
      subadminPermissions: tenant.settings.subadminPermissions ?? [],
      notifications: tenant.settings.notifications ?? DEFAULT_NOTIFICATIONS,
      gpsRules: { ...DEFAULT_GPS_RULES, ...tenant.settings.gpsRules },
    };
    const nextRecipients = (tenant.settings.notifications?.recipients ?? []).join(', ');
    const nextWa = (tenant.settings.notifications?.whatsappNumbers ?? []).join(', ');
    setForm(next);
    setRecipients(nextRecipients);
    setWaNumbers(nextWa);
    baseline.current = JSON.stringify({ form: next, recipients: nextRecipients, waNumbers: nextWa });
  }, [tenant]);

  const set = <K extends keyof TenantSettingsInput>(k: K, v: TenantSettingsInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  const apply = (tn: Tenant) => {
    setLocalTenant(tn);
    setTenant(tn);
  };

  const save = async (e: FormEvent, override: TenantSettingsInput = {}) => {
    e.preventDefault();
    setBusy(true);
    try {
      apply(await api.updateTenantSettings({ ...form, ...override }));
      toast(t('common.saved'));
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const saveBar = (
    <div className="mt-6">
      <Button type="submit" disabled={busy}>{busy ? t('common.saving') : t('common.save')}</Button>
    </div>
  );

  return (
    <>
      <PageHeader title={t('settings.title')} subtitle={t('settings.subtitle')} />
      <Tabs defaultValue={initialTab}>
        <TabsList aria-label={t('settings.title')}>
          <TabsTrigger value="general">{t('settings.general')}</TabsTrigger>
          <TabsTrigger value="regional">{t('settings.regional')}</TabsTrigger>
          <TabsTrigger value="permissions">{t('settings.permissions')}</TabsTrigger>
          <TabsTrigger value="notifications">{t('notifications.tab')}</TabsTrigger>
          <TabsTrigger value="checklist">{t('checklistRules.tab')}</TabsTrigger>
          {gpsOn ? <TabsTrigger value="gps">{t('gpsRules.tab')}</TabsTrigger> : null}
          <TabsTrigger value="documents">{t('documents.settings.tab')}</TabsTrigger>
          {gpsOn ? <TabsTrigger value="integrations">{t('nav.integrations')}</TabsTrigger> : null}
          <TabsTrigger value="powerbi">{t('reporting.tab')}</TabsTrigger>
          <TabsTrigger value="plan">{t('settings.plan')}</TabsTrigger>
        </TabsList>

        <TabsContent value="general">
          <form onSubmit={save} className="grid max-w-3xl gap-4 sm:grid-cols-2">
            <Field label={t('superadmin.tenantName')} required>
              {(p) => <Input {...p} required value={form.name ?? ''} onChange={(e) => set('name', e.target.value)} />}
            </Field>
            <Field label={t('superadmin.legalName')}>
              {(p) => <Input {...p} value={form.legalName ?? ''} onChange={(e) => set('legalName', e.target.value)} />}
            </Field>
            <Field label={t('superadmin.taxId')} hint={t('superadmin.taxIdHelp')}>
              {(p) => <Input {...p} value={form.taxId ?? ''} onChange={(e) => set('taxId', e.target.value)} />}
            </Field>
            <div className="sm:col-span-2">{saveBar}</div>
          </form>
        </TabsContent>

        <TabsContent value="regional">
          <form onSubmit={save} className="grid max-w-3xl gap-4 sm:grid-cols-2">
            <Field label={t('settings.defaultLocale')}>
              {(p) => (
                <Select {...p} value={form.defaultLocale} onChange={(e) => set('defaultLocale', e.target.value as Tenant['defaultLocale'])}>
                  {SUPPORTED_LOCALES.map((l) => <option key={l} value={l}>{LOCALE_NAMES[l]}</option>)}
                </Select>
              )}
            </Field>
            <Field label={t('superadmin.timezone')}>
              {(p) => (
                <Select {...p} value={form.timezone} onChange={(e) => set('timezone', e.target.value)}>
                  {TIMEZONES.map((tz) => <option key={tz} value={tz}>{tz}</option>)}
                </Select>
              )}
            </Field>
            <Field label={t('settings.distanceUnit')}>
              {(p) => (
                <Select {...p} value={form.distanceUnit} onChange={(e) => set('distanceUnit', e.target.value as Tenant['distanceUnit'])}>
                  <option value="KM">{t('settings.kilometers')}</option>
                  <option value="MI">{t('settings.miles')}</option>
                </Select>
              )}
            </Field>
            <Field label={t('settings.volumeUnit')}>
              {(p) => (
                <Select {...p} value={form.volumeUnit} onChange={(e) => set('volumeUnit', e.target.value as Tenant['volumeUnit'])}>
                  <option value="LITERS">{t('settings.liters')}</option>
                  <option value="GALLONS">{t('settings.gallons')}</option>
                </Select>
              )}
            </Field>
            <Field label={t('superadmin.identifierLabel')} hint={t('superadmin.identifierLabelHelp')}>
              {(p) => <Input {...p} value={form.vehicleIdentifierLabel ?? ''} onChange={(e) => set('vehicleIdentifierLabel', e.target.value)} />}
            </Field>
            <div className="sm:col-span-2">{saveBar}</div>
          </form>
        </TabsContent>

        <TabsContent value="permissions">
          <form onSubmit={save} className="max-w-3xl">
            <fieldset>
              <legend className="text-ink-muted">{t('settings.permissionsHelp')}</legend>
              <Callout tone="info" className="mt-3">{t('scope.defaultsHint')}</Callout>
              <div className="mt-3 grid gap-x-6 sm:grid-cols-2">
                {SUBADMIN_PERMISSIONS.map((perm) => (
                  <label key={perm} className="flex min-h-11 items-center gap-3 cursor-pointer">
                    <Checkbox
                      checked={form.subadminPermissions?.includes(perm) ?? false}
                      onChange={(e) =>
                        set('subadminPermissions', e.target.checked ? [...(form.subadminPermissions ?? []), perm] : (form.subadminPermissions ?? []).filter((x: SubadminPermission) => x !== perm))
                      }
                    />
                    {t(`enums.permission.${perm}`)}
                  </label>
                ))}
              </div>
            </fieldset>
            {saveBar}
          </form>
        </TabsContent>

        <TabsContent value="notifications">
          <form
            onSubmit={(e) => {
              if (notif.whatsappCritical && waError) {
                e.preventDefault();
                document.getElementById('wa-numbers')?.focus();
                return;
              }
              void save(e, { notifications: { ...notif, recipients: recipients.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean), whatsappNumbers: waList } });
            }}
            className="grid max-w-3xl gap-4"
          >
            <p className="text-ink-muted">{t('notifications.intro')}</p>
            <label className="flex min-h-11 items-start gap-3">
              <Checkbox className="mt-0.5" checked={notif.criticalEmail} onChange={(e) => setNotif({ criticalEmail: e.target.checked })} />
              <span>
                <span className="block font-semibold">{t('notifications.critical')}</span>
                <span className="text-sm text-ink-muted">{t('notifications.criticalHelp')}</span>
              </span>
            </label>
            <SummarySettings notif={notif} onChange={setNotif} />
            <Field label={t('notifications.expiryDays')} hint={t('notifications.expiryDaysHelp')} className="max-w-xs">
              {(p) => (
                <Select {...p} value={notif.documentExpiryDays} onChange={(e) => setNotif({ documentExpiryDays: Number(e.target.value) })}>
                  {[7, 15, 30, 45, 60].map((d) => (
                    <option key={d} value={d}>{t('notifications.days', { count: d })}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('notifications.recipients')} hint={t('notifications.recipientsHelp')}>
              {(p) => <Textarea {...p} rows={2} value={recipients} onChange={(e) => setRecipients(e.target.value)} />}
            </Field>
            <fieldset className="grid gap-3 rounded-lg border border-line bg-surface p-4">
              <legend className="px-1 font-display text-lg font-semibold uppercase tracking-wider">{t('notifications.waTitle')}</legend>
              <label className="flex min-h-11 items-start gap-3">
                <Checkbox className="mt-0.5" checked={!!notif.whatsappCritical} onChange={(e) => setNotif({ whatsappCritical: e.target.checked })} />
                <span>
                  <span className="block font-semibold">{t('notifications.waCritical')}</span>
                  <span className="text-sm text-ink-muted">{t('notifications.waCriticalHelp')}</span>
                </span>
              </label>
              {notif.whatsappCritical ? (
                <Field label={t('notifications.waNumbers')} hint={t('notifications.waNumbersHelp')} error={waError} id="wa-numbers">
                  {(p) => <Textarea {...p} rows={2} inputMode="tel" placeholder="+56912345678, +56987654321" value={waNumbers} onChange={(e) => setWaNumbers(e.target.value)} />}
                </Field>
              ) : null}
            </fieldset>
            {saveBar}
          </form>
        </TabsContent>

        <TabsContent value="checklist">
          <ChecklistDaySettings tenant={tenant} onSaved={apply} />
        </TabsContent>

        <TabsContent value="gps">
          <form onSubmit={(e) => void save(e, { gpsRules: rules })} className="grid max-w-4xl gap-6">
            <p className="text-ink-muted">{t('gpsRules.intro')}</p>
            <fieldset className="grid gap-4 sm:grid-cols-2">
              <legend className="mb-2 font-display text-lg font-semibold uppercase tracking-wider">{t('gpsRules.alertsTitle')}</legend>
              {GPS_ALERT_RULES.map(ruleField)}
            </fieldset>
            <fieldset className="grid gap-4 sm:grid-cols-2">
              <legend className="mb-1 font-display text-lg font-semibold uppercase tracking-wider">{t('gpsRules.movementTitle')}</legend>
              <p className="text-sm text-ink-muted sm:col-span-2">{t('gpsRules.movementIntro')}</p>
              {GPS_MOVEMENT_RULES.map(ruleField)}
            </fieldset>
            <div className="flex flex-wrap gap-3">
              <Button type="submit" disabled={busy}>{busy ? t('common.saving') : t('common.save')}</Button>
              <Button type="button" variant="outline" onClick={() => setForm((f) => ({ ...f, gpsRules: DEFAULT_GPS_RULES }))}>{t('gpsRules.reset')}</Button>
            </div>
          </form>
        </TabsContent>

        <TabsContent value="documents">
          <DocumentRulesSettings tenant={tenant} onSaved={apply} />
        </TabsContent>

        <TabsContent value="integrations">
          <div className="max-w-3xl">
            <p className="text-ink-muted">{t('integrations.settingsIntro')}</p>
            <Link to="/company/integrations" className={buttonVariants({ className: 'mt-4' })}>
              <PlugZap aria-hidden="true" />
              {t('integrations.manage')}
            </Link>
          </div>
        </TabsContent>

        <TabsContent value="powerbi">
          <ReportingSettings timeZone={tenant.timezone} />
        </TabsContent>

        <TabsContent value="plan">
          <PlanPanel tenant={tenant} onChange={apply} />
        </TabsContent>
      </Tabs>
    </>
  );
}

/**
 * Cancelación simple: un botón, una confirmación, motivo opcional. Sin llamadas, encuestas
 * obligatorias ni pasos de retención. Efectiva al final del período pagado y reversible.
 */
function PlanPanel({ tenant, onChange }: { tenant: Tenant; onChange: (t: Tenant) => void }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const endDate = tenant.currentPeriodEndsAt ? formatDate(tenant.currentPeriodEndsAt, i18n.language, tenant.timezone) : formatDate(new Date().toISOString(), i18n.language);

  const cancel = async () => {
    setBusy(true);
    try {
      onChange(await api.cancelSubscription(reason));
      setConfirming(false);
      setReason('');
      toast(t('settings.cancelScheduled', { date: endDate }));
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };
  const resume = async () => {
    setBusy(true);
    try {
      onChange(await api.resumeSubscription());
      toast(t('settings.resumed'));
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid max-w-3xl gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t('settings.currentPlan')}</CardTitle>
        </CardHeader>
        <CardBody>
          <p className="font-display text-3xl font-bold uppercase">{tenant.plan}</p>
          <p className="text-ink-muted">{t('settings.limits', { vehicles: tenant.maxVehicles, users: tenant.maxUsers })}</p>
          {tenant.currentPeriodEndsAt ? <p className="mt-1">{t('settings.renews', { date: endDate })}</p> : null}
        </CardBody>
      </Card>

      {tenant.dataPurgeAt ? <DataRetentionCard tenant={tenant} /> : null}

      <Card>
        <CardHeader>
          <CardTitle>{t('settings.cancelTitle')}</CardTitle>
        </CardHeader>
        <CardBody>
          {tenant.cancelRequestedAt ? (
            <>
              <Callout tone="warn" role="status" title={t('settings.cancelScheduled', { date: formatDate(tenant.cancelEffectiveAt ?? tenant.cancelRequestedAt, i18n.language, tenant.timezone) })}>
                {t('settings.cancelScheduledBy', { date: formatDate(tenant.cancelRequestedAt, i18n.language, tenant.timezone) })}
              </Callout>
              <Button className="mt-4" variant="dark" onClick={() => void resume()} disabled={busy}>
                {t('settings.resume')}
              </Button>
            </>
          ) : (
            <>
              <p>{t('settings.cancelIntro')}</p>
              <p className="mt-2 text-sm text-ink-muted">{t('settings.retentionNote')}</p>
              <Button className="mt-4" variant="outline" onClick={() => setConfirming(true)}>
                {t('settings.cancelButton')}
              </Button>
            </>
          )}
        </CardBody>
      </Card>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('settings.cancelDialogTitle')}
        description={t('settings.cancelDialogBody', { date: endDate })}
        confirmLabel={t('settings.cancelConfirm')}
        cancelLabel={t('settings.cancelKeep')}
        destructive
        busy={busy}
        onConfirm={() => void cancel()}
      >
        <Field label={t('settings.cancelReason')}>
          {(p) => <Textarea {...p} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      </ConfirmDialog>
    </div>
  );
}

/** Empresa que dejó de pagar: fecha de borrado y descarga de toda su información. */
function DataRetentionCard({ tenant }: { tenant: Tenant }) {
  const { t, i18n } = useTranslation();
  const [info, setInfo] = useState<DataExportInfo | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .getDataExport()
      .then((r) => alive && setInfo(r))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const date = formatDate(tenant.dataPurgeAt!, i18n.language, tenant.timezone);
  const mb = (n: number) => `${Math.max(1, Math.round(n / 1024 / 1024)).toLocaleString(i18n.language)}\u00a0MB`;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.retentionTitle')}</CardTitle>
      </CardHeader>
      <CardBody>
        <Callout tone="danger" role="status" title={t('settings.retentionPurge', { date })}>
          {t('settings.retentionBody')}
        </Callout>
        {info?.parts.length ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {info.parts.map((p, i) => (
              <a key={p.url} href={p.url} className={buttonVariants({ variant: 'dark' })} rel="noreferrer">
                {info.parts.length > 1 ? t('settings.retentionDownloadPart', { n: i + 1, size: mb(p.sizeBytes) }) : t('settings.retentionDownload', { size: mb(p.sizeBytes) })}
              </a>
            ))}
          </div>
        ) : (
          <p className="mt-4 text-ink-muted">{t('settings.retentionPreparing')}</p>
        )}
      </CardBody>
    </Card>
  );
}
