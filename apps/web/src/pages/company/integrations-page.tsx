import { CheckCircle2, Copy, Link2, PlugZap, RefreshCw, Satellite, Unplug, Wand2 } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Plate } from '@/components/domain/plate';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, GPS_PROVIDERS, type GpsIntegration, type GpsProvider } from '@/lib/api';
import { formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';

/** Qué pide cada proveedor para conectarse (la API valida contra el proveedor antes de guardar). */
const PROVIDER_FIELDS: Record<GpsProvider, { baseUrl: boolean; defaultUrl?: string; username: boolean; secretKey: 'password' | 'token' | 'apiKey' }> = {
  TRACCAR: { baseUrl: true, username: true, secretKey: 'password' },
  WIALON: { baseUrl: true, defaultUrl: 'https://hst-api.wialon.com', username: false, secretKey: 'token' },
  PLASPY: { baseUrl: false, username: false, secretKey: 'apiKey' },
  GPSWOX: { baseUrl: true, username: false, secretKey: 'apiKey' },
};
const COMING_SOON: GpsProvider[] = ['GPSWOX'];

function StatusBadge({ integration, comingSoon }: { integration?: GpsIntegration; comingSoon: boolean }) {
  const { t } = useTranslation();
  if (comingSoon) return <Badge tone="info">{t('integrations.comingSoon')}</Badge>;
  if (!integration) return <Badge>{t('integrations.status.NONE')}</Badge>;
  const tone = integration.status === 'CONNECTED' ? 'ok' : integration.status === 'ERROR' ? 'danger' : 'neutral';
  return <Badge tone={tone}>{t(`integrations.status.${integration.status}`)}</Badge>;
}

export function IntegrationsPage() {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const integrations = useResource(() => api.listGpsIntegrations(), []);
  const vehicles = useResource(() => api.listVehicles(), []);
  const [connecting, setConnecting] = useState<GpsProvider | null>(null);
  const [form, setForm] = useState({ baseUrl: '', username: '', secret: '' });
  // Traccar: token de acceso (recomendado) o usuario + contraseña.
  const [authMode, setAuthMode] = useState<'token' | 'password'>('token');
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<GpsIntegration | null>(null);

  const byProvider = useMemo(() => new Map((integrations.data ?? []).map((g) => [g.provider, g])), [integrations.data]);
  const current = integrations.data?.find((g) => g.id === selected) ?? integrations.data?.find((g) => g.status === 'CONNECTED') ?? null;
  const devices = useResource(() => (current ? api.listGpsDevices(current.id) : Promise.resolve([])), [current?.id]);
  // Unidades de todos los proveedores conectados, para elegir la unidad desde cada vehículo
  const connected = useMemo(() => (integrations.data ?? []).filter((g) => g.status !== 'ERROR' || g.deviceCount > 0), [integrations.data]);
  const allDevices = useResource(
    async () => Object.fromEntries(await Promise.all(connected.map(async (g) => [g.id, await api.listGpsDevices(g.id).catch(() => [])] as const))),
    [connected.map((g) => g.id).join(',')],
  );

  const openConnect = (provider: GpsProvider) => {
    const existing = byProvider.get(provider);
    setFormError(null);
    setForm({ baseUrl: existing?.baseUrl ?? PROVIDER_FIELDS[provider].defaultUrl ?? '', username: existing?.username ?? '', secret: '' });
    setAuthMode(existing?.username ? 'password' : 'token');
    setConnecting(provider);
  };

  const allowsToken = connecting === 'TRACCAR';
  const useUsername = !!connecting && PROVIDER_FIELDS[connecting].username && !(allowsToken && authMode === 'token');
  const secretKey = connecting ? (allowsToken && authMode === 'token' ? 'token' : PROVIDER_FIELDS[connecting].secretKey) : 'password';

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    if (!connecting) return;
    setBusy(true);
    setFormError(null);
    try {
      const g = await api.connectGpsIntegration({ provider: connecting, baseUrl: form.baseUrl || null, username: useUsername ? form.username || null : null, secret: form.secret });
      toast(t('integrations.connected', { provider: t(`integrations.provider.${connecting}.name`) }));
      setConnecting(null);
      setSelected(g.id);
      void integrations.reload();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const test = async (g: GpsIntegration) => {
    try {
      const r = await api.testGpsIntegration(g.id);
      toast(r.ok ? t('integrations.testOkDevices', { count: r.deviceCount }) : t('integrations.testFailReason', { reason: r.message }), r.ok ? 'ok' : 'danger');
      void integrations.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    }
  };

  const disconnect = async () => {
    if (!disconnectTarget) return;
    setBusy(true);
    try {
      await api.disconnectGpsIntegration(disconnectTarget.id);
      toast(t('integrations.disconnected'));
      setDisconnectTarget(null);
      setSelected(null);
      void integrations.reload();
      void vehicles.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const link = async (externalId: string, vehicleId: string) => {
    if (!current) return;
    try {
      const prev = vehicles.data?.find((v) => v.externalGpsId === externalId && v.externalGpsProvider === current.provider.toLowerCase());
      if (prev) await api.linkVehicleGps(prev.id, null);
      if (vehicleId) await api.linkVehicleGps(vehicleId, { integrationId: current.id, externalId });
      toast(t('common.saved'));
      void devices.reload();
      void vehicles.reload();
      void allDevices.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    }
  };

  /** Vincula la unidad elegida al vehículo; si estaba en otro vehículo, primero la libera. */
  const linkVehicle = async (vehicleId: string, value: string) => {
    try {
      if (!value) {
        await api.linkVehicleGps(vehicleId, null);
      } else {
        const [integrationId, externalId] = value.split('|') as [string, string];
        const g = connected.find((x) => x.id === integrationId);
        const owner = vehicles.data?.find((o) => o.id !== vehicleId && o.externalGpsId === externalId && o.externalGpsProvider === g?.provider.toLowerCase());
        if (owner) await api.linkVehicleGps(owner.id, null);
        await api.linkVehicleGps(vehicleId, { integrationId, externalId });
      }
      toast(t('common.saved'));
      void vehicles.reload();
      void devices.reload();
      void allDevices.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    }
  };

  const autoLink = async () => {
    if (!current) return;
    setBusy(true);
    try {
      const r = await api.autoLinkGps(current.id);
      const parts = [t('integrations.autoLinked', { count: r.linked.length })];
      if (r.ambiguous.length) parts.push(t('integrations.autoAmbiguous', { count: r.ambiguous.length }));
      if (r.unmatched) parts.push(t('integrations.autoUnmatched', { count: r.unmatched }));
      toast(parts.join(' '), r.linked.length ? 'ok' : undefined);
      void devices.reload();
      void vehicles.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };
  const pendingSuggestions = (devices.data ?? []).filter((d) => !d.linkedVehicleId && (d.suggestedVehicleId || d.suggestionAmbiguous)).length;

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(t('integrations.copied'));
    } catch {
      toast(text);
    }
  };

  const fields = connecting ? PROVIDER_FIELDS[connecting] : null;

  return (
    <>
      <PageHeader title={t('integrations.title')} subtitle={t('integrations.subtitle')} />

      <ol className="mb-6 grid gap-3 sm:grid-cols-3">
        {(['step1', 'step2', 'step3'] as const).map((k, i) => (
          <li key={k} className="flex gap-3 rounded-lg border border-line bg-surface p-4">
            <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full bg-ink font-display text-lg font-bold text-surface">
              {i + 1}
            </span>
            <span>
              <span className="block font-semibold">{t(`integrations.${k}Title`)}</span>
              <span className="text-sm text-ink-muted">{t(`integrations.${k}Body`)}</span>
            </span>
          </li>
        ))}
      </ol>

      {integrations.loading && !integrations.data ? <Spinner /> : null}
      {integrations.error ? <Callout tone="danger" role="alert">{errorMessage(integrations.error)}</Callout> : null}

      <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {GPS_PROVIDERS.map((provider) => {
          const g = byProvider.get(provider);
          const soon = COMING_SOON.includes(provider);
          return (
            <li key={provider}>
              <Card className={cn('flex h-full flex-col', g?.status === 'ERROR' && 'border-danger', soon && 'border-dashed')}>
                <CardBody className="flex flex-1 flex-col gap-3">
                  <div className="flex items-start justify-between gap-2">
                    <span className="flex items-center gap-3">
                      <span aria-hidden="true" className="flex size-11 items-center justify-center rounded-md bg-asphalt text-signal">
                        <Satellite className="size-6" />
                      </span>
                      <span>
                        <span className="block font-display text-xl font-bold uppercase tracking-wide">{t(`integrations.provider.${provider}.name`)}</span>
                        <span className="text-xs text-ink-muted">{t(`integrations.provider.${provider}.kind`)}</span>
                      </span>
                    </span>
                    <StatusBadge integration={g} comingSoon={soon} />
                  </div>
                  <p className="text-sm text-ink-muted">{t(`integrations.provider.${provider}.description`)}</p>
                  {g ? (
                    <dl className="grid grid-cols-2 gap-2 text-sm">
                      <div>
                        <dt className="text-ink-muted">{t('integrations.devices')}</dt>
                        <dd className="font-semibold tabular">{g.deviceCount}</dd>
                      </div>
                      <div>
                        <dt className="text-ink-muted">{t('integrations.lastSync')}</dt>
                        <dd className="font-semibold">{g.lastSyncAt ? formatRelative(g.lastSyncAt, lng) : '—'}</dd>
                      </div>
                    </dl>
                  ) : null}
                  {g?.status === 'ERROR' && g.lastError ? <Callout tone="danger">{g.lastError}</Callout> : null}
                  <div className="mt-auto flex flex-wrap gap-2 pt-2">
                    {soon ? (
                      <p className="text-sm font-semibold text-info">{t('integrations.comingSoonHelp')}</p>
                    ) : !g ? (
                      <Button size="sm" onClick={() => openConnect(provider)}>
                        <PlugZap aria-hidden="true" />
                        {t('integrations.connect')}
                      </Button>
                    ) : (
                      <>
                        {g.status === 'ERROR' ? (
                          <Button size="sm" onClick={() => openConnect(provider)}>
                            <PlugZap aria-hidden="true" />
                            {t('integrations.reconnect')}
                          </Button>
                        ) : (
                          <Button size="sm" variant="outline" onClick={() => setSelected(g.id)} aria-pressed={current?.id === g.id}>
                            <Link2 aria-hidden="true" />
                            {t('integrations.viewDevices')}
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => void test(g)} aria-label={`${t('integrations.test')} ${t(`integrations.provider.${provider}.name`)}`}>
                          <RefreshCw aria-hidden="true" />
                          {t('integrations.test')}
                        </Button>
                        <Button size="sm" variant="ghost" className="text-danger" onClick={() => setDisconnectTarget(g)} aria-label={`${t('integrations.disconnect')} ${t(`integrations.provider.${provider}.name`)}`}>
                          <Unplug aria-hidden="true" />
                          {t('integrations.disconnect')}
                        </Button>
                      </>
                    )}
                  </div>
                </CardBody>
              </Card>
            </li>
          );
        })}
      </ul>

      {current ? (
        <Card className="mt-6">
          <CardHeader className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>{t('integrations.devicesTitle', { provider: t(`integrations.provider.${current.provider}.name`) })}</CardTitle>
              <p className="mt-1 text-sm text-ink-muted">{t('integrations.devicesHelp')}</p>
            </div>
            <Button size="sm" variant={pendingSuggestions ? 'primary' : 'outline'} disabled={busy || !devices.data?.length} onClick={() => void autoLink()}>
              <Wand2 aria-hidden="true" />
              {t('integrations.autoLink')}
            </Button>
          </CardHeader>
          <CardBody>
            {current.webhookUrl ? (
              <details className="mb-4 rounded-lg border border-line bg-surface px-4 py-3 text-sm">
                <summary className="cursor-pointer font-medium text-ink">{t('integrations.webhookTitle')}</summary>
                <p className="mt-2 text-ink-muted">{t('integrations.webhookPolling')}</p>
                <p className="mt-2">{t('integrations.webhookBody')}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <code className="break-all rounded bg-surface px-2 py-1 font-mono text-sm text-ink">{current.webhookUrl}</code>
                  <Button size="sm" variant="outline" onClick={() => void copy(current.webhookUrl!)}>
                    <Copy aria-hidden="true" />
                    {t('integrations.copy')}
                  </Button>
                </div>
              </details>
            ) : null}
            {devices.loading && !devices.data ? <Spinner /> : null}
            {devices.data ? (
              <Table label={t('integrations.devicesTitle', { provider: t(`integrations.provider.${current.provider}.name`) })}>
                <thead>
                  <tr>
                    <Th>{t('integrations.device')}</Th>
                    <Th>{t('integrations.externalId')}</Th>
                    <Th>{t('integrations.lastPosition')}</Th>
                    <Th>{t('integrations.linkedVehicle')}</Th>
                  </tr>
                </thead>
                <tbody>
                  {devices.data.map((d) => {
                    const linked = vehicles.data?.find((v) => v.id === d.linkedVehicleId);
                    const suggested = !linked && d.suggestedVehicleId ? vehicles.data?.find((v) => v.id === d.suggestedVehicleId) : undefined;
                    return (
                      <Tr key={d.externalId}>
                        <Td className="font-semibold">{d.name}</Td>
                        <Td className="font-mono text-sm">{d.externalId}</Td>
                        <Td>{d.lastPositionAt ? formatRelative(d.lastPositionAt, lng) : '—'}</Td>
                        <Td>
                          <div className="flex items-center gap-2">
                            {linked ? <CheckCircle2 aria-hidden="true" className="size-4 shrink-0 text-ok" /> : null}
                            <Select
                              aria-label={t('integrations.linkFor', { device: d.name })}
                              className="max-w-64"
                              value={d.linkedVehicleId ?? ''}
                              onChange={(e) => void link(d.externalId, e.target.value)}
                            >
                              <option value="">{t('integrations.notLinked')}</option>
                              {vehicles.data?.map((v) => (
                                <option key={v.id} value={v.id}>
                                  {v.identifier} · {v.brand} {v.model}
                                </option>
                              ))}
                            </Select>
                          </div>
                          {suggested ? (
                            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-muted">
                              {t('integrations.suggested')} <Plate size="sm">{suggested.identifier}</Plate>
                              <Button size="sm" variant="link" onClick={() => void link(d.externalId, suggested.id)} aria-label={t('integrations.useSuggestionFor', { device: d.name, plate: suggested.identifier })}>
                                {t('integrations.useSuggestion')}
                              </Button>
                            </p>
                          ) : !linked && d.suggestionAmbiguous ? (
                            <p className="mt-1 text-sm text-warn">{t('integrations.ambiguous')}</p>
                          ) : null}
                        </Td>
                      </Tr>
                    );
                  })}
                </tbody>
              </Table>
            ) : null}
          </CardBody>
        </Card>
      ) : null}

      {vehicles.data ? (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>{t('integrations.byVehicleTitle')}</CardTitle>
            <p className="mt-1 text-sm text-ink-muted">{t('integrations.byVehicleHelp')}</p>
          </CardHeader>
          <CardBody>
            {!connected.length ? (
              <p className="text-ink-muted">{t('integrations.byVehicleNone')}</p>
            ) : (
              <Table label={t('integrations.byVehicleTitle')}>
                <thead>
                  <tr>
                    <Th>{t('integrations.vehicle')}</Th>
                    <Th>{t('integrations.gpsUnit')}</Th>
                    <Th>{t('integrations.lastPosition')}</Th>
                  </tr>
                </thead>
                <tbody>
                  {vehicles.data.map((v) => {
                    const g = v.externalGpsProvider ? connected.find((x) => x.provider.toLowerCase() === v.externalGpsProvider) : undefined;
                    const unit = g ? allDevices.data?.[g.id]?.find((d) => d.externalId === v.externalGpsId) : undefined;
                    const value = g && v.externalGpsId ? `${g.id}|${v.externalGpsId}` : '';
                    return (
                      <Tr key={v.id}>
                        <Td>
                          <div className="flex flex-wrap items-center gap-2">
                            <Plate size="sm">{v.identifier}</Plate>
                            <span className="text-sm">{v.brand} {v.model}</span>
                          </div>
                        </Td>
                        <Td>
                          <div className="flex items-center gap-2">
                            {value ? <CheckCircle2 aria-hidden="true" className="size-4 shrink-0 text-ok" /> : null}
                            <Select
                              aria-label={t('integrations.unitFor', { plate: v.identifier })}
                              className="max-w-80"
                              value={value}
                              onChange={(e) => void linkVehicle(v.id, e.target.value)}
                            >
                              <option value="">{t('integrations.noGps')}</option>
                              {connected.map((ci) => (
                                <optgroup key={ci.id} label={t(`integrations.provider.${ci.provider}.name`)}>
                                  {(allDevices.data?.[ci.id] ?? []).map((d) => {
                                    const owner = vehicles.data?.find((o) => o.id !== v.id && o.externalGpsId === d.externalId && o.externalGpsProvider === ci.provider.toLowerCase());
                                    return (
                                      <option key={d.externalId} value={`${ci.id}|${d.externalId}`}>
                                        {d.name} · {d.externalId}
                                        {owner ? ` (${t('integrations.inUseBy', { plate: owner.identifier })})` : ''}
                                      </option>
                                    );
                                  })}
                                </optgroup>
                              ))}
                            </Select>
                          </div>
                        </Td>
                        <Td className="text-sm text-ink-muted">{unit?.lastPositionAt ? formatRelative(unit.lastPositionAt, lng) : '—'}</Td>
                      </Tr>
                    );
                  })}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>
      ) : null}

      <Dialog
        open={connecting !== null}
        onOpenChange={(o) => !o && setConnecting(null)}
        title={connecting ? t('integrations.connectTitle', { provider: t(`integrations.provider.${connecting}.name`) }) : ''}
        description={connecting ? t(`integrations.provider.${connecting}.howTo`) : undefined}
        footer={
          <>
            <Button variant="outline" onClick={() => setConnecting(null)}>{t('common.cancel')}</Button>
            <Button type="submit" form="gps-form" disabled={busy}>{busy ? t('integrations.validating') : t('integrations.connect')}</Button>
          </>
        }
      >
        {fields ? (
          <form id="gps-form" onSubmit={connect} className="grid gap-4">
            {formError ? <Callout tone="danger" role="alert">{formError}</Callout> : null}
            {fields.baseUrl ? (
              <Field label={t('integrations.baseUrl')} required hint={t(`integrations.provider.${connecting!}.urlHint`)}>
                {(p) => <Input {...p} type="url" required inputMode="url" placeholder="https://" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} />}
              </Field>
            ) : null}
            {allowsToken ? (
              <fieldset className="grid gap-2">
                <legend className="mb-1 text-sm font-medium text-ink">{t('integrations.authMode')}</legend>
                {(['token', 'password'] as const).map((m) => (
                  <label key={m} className="flex items-start gap-2 text-sm text-ink">
                    <input type="radio" name="gps-auth" className="mt-1" checked={authMode === m} onChange={() => setAuthMode(m)} />
                    <span>
                      {t(`integrations.authModes.${m}`)}
                      <span className="block text-ink-muted">{t(`integrations.authModes.${m}Hint`)}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            ) : null}
            {useUsername ? (
              <Field label={t('integrations.username')} required>
                {(p) => <Input {...p} required autoComplete="off" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />}
              </Field>
            ) : null}
            <Field label={t(`integrations.secret.${secretKey}`)} required hint={t('integrations.secretHint')}>
              {(p) => <Input {...p} type="password" required autoComplete="new-password" value={form.secret} onChange={(e) => setForm({ ...form, secret: e.target.value })} />}
            </Field>
          </form>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={disconnectTarget !== null}
        onOpenChange={(o) => !o && setDisconnectTarget(null)}
        title={disconnectTarget ? t('integrations.disconnectTitle', { provider: t(`integrations.provider.${disconnectTarget.provider}.name`) }) : ''}
        description={t('integrations.disconnectBody')}
        confirmLabel={t('integrations.disconnect')}
        destructive
        busy={busy}
        onConfirm={() => void disconnect()}
      />
    </>
  );
}
