import { useRef, useState, type FormEvent } from 'react';
import { BarChart3, Copy, KeyRound, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Checkbox, Input } from '@/components/ui/input';
import { EmptyState, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, ApiError, type ApiKey, type CreatedApiKey } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';

/** Fin del día elegido en la zona del navegador, como ISO-8601. */
const endOfDay = (ymd: string) => new Date(`${ymd}T23:59:59`).toISOString();

function keyState(k: ApiKey): 'active' | 'revoked' | 'expired' {
  if (k.revokedAt) return 'revoked';
  if (k.expiresAt && Date.parse(k.expiresAt) <= Date.now()) return 'expired';
  return 'active';
}

/**
 * Configuración → Power BI: URL del feed OData, pasos para conectar Power BI / Excel,
 * claves de acceso (crear, ver uso, revocar) y catálogo de tablas. Admin (todas las claves) o
 * supervisor autorizado por el gerente (solo las suyas, que leen su alcance).
 */
export function ReportingSettings({ timeZone }: { timeZone: string }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const baseError = useErrorMessage();
  const overview = useResource(() => api.getReporting(), []);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [tablesError, setTablesError] = useState(false);
  const firstTable = useRef<HTMLInputElement>(null);
  const [tables, setTables] = useState<string[]>([]);
  const [expires, setExpires] = useState('');
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);

  const errorMessage = (err: unknown) => {
    if (err instanceof ApiError && (err.code === 'feature_not_in_plan' || err.code === 'too_many_api_keys')) return t(`reporting.errors.${err.code}`);
    return baseError(err);
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(t('reporting.copied'));
    } catch {
      toast(text);
    }
  };

  const data = overview.data;
  if (overview.loading && !data) return <Spinner />;
  if (!data) return <Callout tone="danger">{errorMessage(overview.error)}</Callout>;

  const allNames = data.datasets.map((d) => d.name);
  const titleOf = (n: string) => data.datasets.find((d) => d.name === n)?.title ?? n;
  const activeCount = data.keys.filter((k) => keyState(k) === 'active').length;

  const openCreate = () => {
    setName('');
    setTables(allNames);
    setExpires('');
    setTablesError(false);
    setCreating(true);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (tables.length === 0) {
      setTablesError(true);
      firstTable.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const result = await api.createApiKey({
        name: name.trim(),
        // Todas marcadas = sin restricción (también verá tablas que se agreguen en el futuro).
        datasets: tables.length === allNames.length ? [] : tables,
        expiresAt: expires ? endOfDay(expires) : null,
      });
      setCreating(false);
      setCreated(result);
      void overview.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (!revoking) return;
    setBusy(true);
    try {
      await api.revokeApiKey(revoking.id);
      toast(t('reporting.revokedToast'));
      setRevoking(null);
      void overview.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const copyRow = (label: string, value: string) => (
    <div className="grid gap-1">
      <span className="text-sm font-semibold">{label}</span>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-sm bg-sunken px-3 py-2 font-mono text-sm">{value}</code>
        <Button variant="outline" size="icon" aria-label={`${t('reporting.copy')}: ${label}`} onClick={() => void copy(value)}>
          <Copy aria-hidden />
        </Button>
      </div>
    </div>
  );

  return (
    <div className="grid max-w-5xl grid-cols-[minmax(0,1fr)] gap-6">
      {data.scoped ? <Callout tone="info">{t('reporting.scopedNote')}</Callout> : null}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <BarChart3 aria-hidden className="size-5" />
            {t('reporting.title')}
          </CardTitle>
        </CardHeader>
        <CardBody className="grid gap-4">
          <p>{t('reporting.intro')}</p>
          {!data.enabled ? (
            <Callout tone="warn" title={t('reporting.notInPlanTitle')}>
              {t('reporting.notInPlan')}
            </Callout>
          ) : (
            <>
              {copyRow(t('reporting.feedUrl'), data.odataUrl)}
              <div>
                <h3 className="font-semibold">{t('reporting.stepsTitle')}</h3>
                <ol className="mt-2 list-decimal space-y-1 pl-5">
                  {(['s1', 's2', 's3', 's4'] as const).map((s) => (
                    <li key={s}>{t(`reporting.steps.${s}`)}</li>
                  ))}
                </ol>
              </div>
              <Callout tone="info">{t('reporting.incrementalTip')}</Callout>
              <p className="text-ink-muted text-sm">{t('reporting.payrollTip')}</p>
            </>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle>{t('reporting.keysTitle')}</CardTitle>
          <Button onClick={openCreate} disabled={!data.enabled || activeCount >= data.maxActiveKeys}>
            <Plus aria-hidden />
            {t('reporting.newKey')}
          </Button>
        </CardHeader>
        <CardBody>
          {data.keys.length === 0 ? (
            <EmptyState>{t('reporting.keysEmpty')}</EmptyState>
          ) : (
            <Table label={t('reporting.keysTitle')}>
              <thead>
                <tr>
                  <Th>{t('reporting.name')}</Th>
                  <Th>{t('reporting.user')}</Th>
                  <Th>{t('reporting.tables')}</Th>
                  <Th>{t('reporting.lastUsed')}</Th>
                  <Th>{t('reporting.expires')}</Th>
                  <Th>{t('reporting.status')}</Th>
                  <Th>
                    <span className="sr-only">{t('reporting.revoke')}</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {data.keys.map((k) => {
                  const state = keyState(k);
                  return (
                    <Tr key={k.id} className={state === 'active' ? undefined : 'text-ink-muted'}>
                      <Td>
                        <span className="font-semibold">{k.name}</span>
                        <div className="text-xs text-ink-muted">
                          {t('reporting.created')} {formatDate(k.createdAt, i18n.language, timeZone)}
                          {k.createdByName ? ` · ${k.createdByName}` : ''}
                        </div>
                      </Td>
                      <Td>
                        <code className="font-mono text-xs">{k.keyId}</code>
                      </Td>
                      <Td className="max-w-56">{k.datasets.length === 0 ? t('reporting.allTables') : k.datasets.map(titleOf).join(', ')}</Td>
                      <Td className="whitespace-nowrap">{k.lastUsedAt ? formatDateTime(k.lastUsedAt, i18n.language, timeZone) : t('reporting.never')}</Td>
                      <Td className="whitespace-nowrap">{k.expiresAt ? formatDate(k.expiresAt, i18n.language, timeZone) : t('reporting.noExpiry')}</Td>
                      <Td>
                        <Badge tone={state === 'active' ? 'ok' : state === 'expired' ? 'warn' : 'neutral'}>{t(`reporting.${state}`)}</Badge>
                      </Td>
                      <Td className="text-right">
                        {state !== 'revoked' ? (
                          <Button variant="outline" size="sm" onClick={() => setRevoking(k)}>
                            {t('reporting.revoke')}
                          </Button>
                        ) : null}
                      </Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
          )}
          <p className="mt-3 text-sm text-ink-muted">{t('reporting.maxKeys', { max: data.maxActiveKeys })}</p>
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('reporting.catalogTitle')}</CardTitle>
        </CardHeader>
        <CardBody className="grid gap-2">
          <p className="text-ink-muted">{t('reporting.catalogHelp')}</p>
          {data.datasets.map((d) => (
            <details key={d.name} className="rounded-md border border-line px-4 py-3">
              <summary className="cursor-pointer">
                <span className="font-semibold">{d.title}</span> <code className="font-mono text-xs text-ink-muted">{d.name}</code>
                <div className="text-sm text-ink-muted">{d.description}</div>
              </summary>
              <p className="mt-3 text-sm">{t('reporting.incrementalColumn', { column: d.incrementalColumn })}</p>
              <Table label={`${t('reporting.columns')}: ${d.title}`} className="mt-2">
                <tbody>
                  {d.columns.map((c) => (
                    <Tr key={c.name}>
                      <Td className="whitespace-nowrap font-mono text-xs">{c.name}</Td>
                      <Td className="whitespace-nowrap text-xs text-ink-muted">{c.type.replace('Edm.', '')}</Td>
                      <Td className="text-sm">{c.description}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            </details>
          ))}
        </CardBody>
      </Card>

      <Dialog
        open={creating}
        onOpenChange={setCreating}
        title={t('reporting.createTitle')}
        description={t('reporting.createHelp')}
        size="lg"
        footer={
          <Button type="submit" form="api-key-form" disabled={busy}>
            <KeyRound aria-hidden />
            {busy ? t('reporting.creating') : t('reporting.create')}
          </Button>
        }
      >
        <form id="api-key-form" onSubmit={submit} className="grid gap-4">
          <Field label={t('reporting.name')} required>
            {(p) => <Input {...p} required minLength={2} maxLength={80} placeholder={t('reporting.namePlaceholder')} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <fieldset aria-describedby={tablesError ? 'api-key-tables-error' : undefined}>
            <legend className="text-sm font-semibold">{t('reporting.tablesLabel')}</legend>
            <p className="text-sm text-ink-muted">{t('reporting.tablesHelp')}</p>
            {tablesError ? (
              <p id="api-key-tables-error" role="alert" className="mt-1 text-sm font-semibold text-danger">
                {t('reporting.tablesError')}
              </p>
            ) : null}
            <div className="mt-2 grid gap-x-6 sm:grid-cols-2">
              {data.datasets.map((d, i) => (
                <label key={d.name} className="flex min-h-11 cursor-pointer items-center gap-3">
                  <Checkbox
                    ref={i === 0 ? firstTable : undefined}
                    checked={tables.includes(d.name)}
                    onChange={(e) => {
                      setTablesError(false);
                      setTables((cur) => (e.target.checked ? [...cur, d.name] : cur.filter((x) => x !== d.name)));
                    }}
                  />
                  {d.title}
                </label>
              ))}
            </div>
          </fieldset>
          <Field label={t('reporting.expiresLabel')}>
            {(p) => <Input {...p} type="date" min={new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)} value={expires} onChange={(e) => setExpires(e.target.value)} />}
          </Field>
        </form>
      </Dialog>

      <Dialog
        open={!!created}
        onOpenChange={(open) => !open && setCreated(null)}
        title={t('reporting.secretTitle')}
        size="lg"
        footer={<Button onClick={() => setCreated(null)}>{t('reporting.done')}</Button>}
      >
        {created ? (
          <div className="grid gap-4">
            <Callout tone="warn" role="alert">
              {t('reporting.secretWarning')}
            </Callout>
            {copyRow(t('reporting.feedUrl'), data.odataUrl)}
            {copyRow(t('reporting.user'), created.key.keyId)}
            {copyRow(t('reporting.password'), created.secret)}
            {copyRow(t('reporting.bearer'), created.token)}
          </div>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={!!revoking}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={t('reporting.revokeTitle', { name: revoking?.name ?? '' })}
        description={t('reporting.revokeBody')}
        confirmLabel={t('reporting.revoke')}
        destructive
        busy={busy}
        onConfirm={() => void revoke()}
      />
    </div>
  );
}
