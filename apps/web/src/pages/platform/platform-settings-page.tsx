import { Mail, MessageCircle, Send, Wifi } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { BankTransferCard } from '@/components/payments/bank-transfer-card';
import { BrandingCard } from './branding-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, ApiError, type SmtpInput, type SmtpSecurity, type WhatsappInput } from '@/lib/api';

const DEFAULT_PORT: Record<SmtpSecurity, number> = { TLS: 465, STARTTLS: 587, NONE: 25 };
type TestResult = { tone: 'ok' | 'warn' | 'danger'; text: string } | null;

function StatusBadge({ configured, enabled }: { configured: boolean; enabled: boolean }) {
  const { t } = useTranslation();
  if (!configured) return <Badge>{t('platformSettings.notConfigured')}</Badge>;
  return enabled ? <Badge tone="ok">{t('platformSettings.active')}</Badge> : <Badge tone="warn">{t('platformSettings.paused')}</Badge>;
}

function SectionHeader({ icon, title, help, badge }: { icon: ReactNode; title: string; help: string; badge: ReactNode }) {
  return (
    <CardHeader className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-md bg-asphalt text-signal">{icon}</span>
        <div>
          <CardTitle>{title}</CardTitle>
          <p className="mt-1 max-w-2xl text-sm text-ink-muted">{help}</p>
        </div>
      </div>
      {badge}
    </CardHeader>
  );
}

/** Correo saliente (SMTP) y WhatsApp central "Control Flota" que usa la plataforma para todas las empresas. */
export function PlatformSettingsPage() {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader title={t('platformSettings.title')} subtitle={t('platformSettings.subtitle')} />
      <div className="grid gap-6">
        <BrandingCard />
        <SmtpCard />
        <WhatsappCard />
        <BankTransferCard />
      </div>
    </>
  );
}

function SmtpCard() {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const current = useResource(() => api.getSmtpSettings(), []);
  const [form, setForm] = useState<SmtpInput>({ enabled: true, host: '', port: 587, security: 'STARTTLS', username: '', fromEmail: '', fromName: 'Control Flota', replyTo: '' });
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [to, setTo] = useState('');
  const [result, setResult] = useState<TestResult>(null);

  useEffect(() => {
    const s = current.data;
    if (s) setForm({ enabled: s.enabled, host: s.host, port: s.port, security: s.security, username: s.username ?? '', fromEmail: s.fromEmail, fromName: s.fromName, replyTo: s.replyTo ?? '' });
  }, [current.data]);

  const set = <K extends keyof SmtpInput>(k: K, v: SmtpInput[K]) => setForm((f) => ({ ...f, [k]: v }));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.saveSmtpSettings({ ...form, ...(password ? { password } : {}) });
      setPassword('');
      toast(t('common.saved'));
      void current.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const test = async (e: FormEvent) => {
    e.preventDefault();
    setResult(null);
    setBusy(true);
    try {
      await api.testSmtp(to.trim());
      setResult({ tone: 'ok', text: t('platformSettings.smtpTestOk', { to: to.trim() }) });
    } catch (err) {
      const text =
        err instanceof ApiError && err.code === 'smtp_error'
          ? t('platformSettings.smtpTestFail', { message: err.message ?? '' })
          : err instanceof ApiError && err.code === 'smtp_not_configured'
            ? t('platformSettings.saveFirst')
            : errorMessage(err);
      setResult({ tone: 'danger', text });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <SectionHeader
        icon={<Mail className="size-5" />}
        title={t('platformSettings.smtpTitle')}
        help={t('platformSettings.smtpHelp')}
        badge={current.data !== undefined ? <StatusBadge configured={!!current.data} enabled={!!current.data?.enabled} /> : null}
      />
      <CardBody>
        {current.loading && current.data === undefined ? <Spinner /> : null}
        <form onSubmit={save} className="grid gap-4 md:grid-cols-6">
          <label className="flex min-h-11 items-center gap-3 md:col-span-6">
            <Checkbox checked={form.enabled} onChange={(e) => set('enabled', e.target.checked)} />
            <span className="font-semibold">{t('platformSettings.smtpEnabled')}</span>
          </label>
          <Field label={t('platformSettings.host')} required className="md:col-span-3">
            {(p) => <Input {...p} required autoComplete="off" spellCheck={false} placeholder="smtp.ejemplo.com…" value={form.host} onChange={(e) => set('host', e.target.value)} />}
          </Field>
          <Field label={t('platformSettings.security')} className="md:col-span-2">
            {(p) => (
              <Select {...p} value={form.security} onChange={(e) => { const sec = e.target.value as SmtpSecurity; setForm((f) => ({ ...f, security: sec, port: DEFAULT_PORT[sec] })); }}>
                {(['STARTTLS', 'TLS', 'NONE'] as const).map((s) => <option key={s} value={s}>{t(`platformSettings.securityOption.${s}`)}</option>)}
              </Select>
            )}
          </Field>
          <Field label={t('platformSettings.port')} required className="md:col-span-1">
            {(p) => <Input {...p} required type="number" min={1} max={65535} className="tabular" value={form.port} onChange={(e) => set('port', Number(e.target.value))} />}
          </Field>
          <Field label={t('platformSettings.username')} className="md:col-span-3">
            {(p) => <Input {...p} autoComplete="off" value={form.username ?? ''} onChange={(e) => set('username', e.target.value)} />}
          </Field>
          <Field label={t('platformSettings.password')} hint={current.data?.hasPassword ? t('platformSettings.secretKept') : undefined} className="md:col-span-3">
            {(p) => <Input {...p} type="password" autoComplete="new-password" placeholder={current.data?.hasPassword ? '••••••••' : ''} value={password} onChange={(e) => setPassword(e.target.value)} />}
          </Field>
          <Field label={t('platformSettings.fromEmail')} required className="md:col-span-2">
            {(p) => <Input {...p} required type="email" value={form.fromEmail} onChange={(e) => set('fromEmail', e.target.value)} />}
          </Field>
          <Field label={t('platformSettings.fromName')} required className="md:col-span-2">
            {(p) => <Input {...p} required value={form.fromName} onChange={(e) => set('fromName', e.target.value)} />}
          </Field>
          <Field label={t('platformSettings.replyTo')} className="md:col-span-2">
            {(p) => <Input {...p} type="email" value={form.replyTo ?? ''} onChange={(e) => set('replyTo', e.target.value)} />}
          </Field>
          <div className="md:col-span-6">
            <Button type="submit" disabled={busy}>{busy ? t('common.saving') : t('common.save')}</Button>
          </div>
        </form>

        <form onSubmit={test} className="mt-6 border-t border-line pt-5">
          <h3 className="font-display text-lg font-semibold uppercase tracking-wider">{t('platformSettings.testTitle')}</h3>
          <div className="mt-2 flex flex-wrap items-end gap-3">
            <Field label={t('platformSettings.testTo')} className="w-full max-w-sm">
              {(p) => <Input {...p} required type="email" value={to} onChange={(e) => setTo(e.target.value)} />}
            </Field>
            <Button type="submit" variant="outline" disabled={busy || !current.data}>
              <Send aria-hidden="true" />
              {t('platformSettings.sendTest')}
            </Button>
          </div>
          <div aria-live="polite">{result ? <Callout tone={result.tone} className="mt-3">{result.text}</Callout> : null}</div>
        </form>
      </CardBody>
    </Card>
  );
}

function WhatsappCard() {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const current = useResource(() => api.getWhatsappSettings(), []);
  const [form, setForm] = useState<WhatsappInput>({ enabled: true, baseUrl: '', instance: 'controlflota' });
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [to, setTo] = useState('');
  const [result, setResult] = useState<TestResult>(null);

  useEffect(() => {
    const s = current.data;
    if (s) setForm({ enabled: s.enabled, baseUrl: s.baseUrl, instance: s.instance });
  }, [current.data]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.saveWhatsappSettings({ ...form, ...(apiKey ? { apiKey } : {}) });
      setApiKey('');
      toast(t('common.saved'));
      void current.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const test = async (e: FormEvent) => {
    e.preventDefault();
    setResult(null);
    setBusy(true);
    try {
      const r = await api.testWhatsapp(to.trim() || undefined);
      setResult(
        r.state === 'open'
          ? { tone: 'ok', text: to.trim() ? t('platformSettings.waTestSent', { to: to.trim() }) : t('platformSettings.waTestOk') }
          : { tone: 'warn', text: t('platformSettings.waNotOpen', { state: r.state }) },
      );
    } catch (err) {
      const text =
        err instanceof ApiError && err.code === 'whatsapp_error'
          ? t('platformSettings.waTestFail', { message: err.message ?? '' })
          : err instanceof ApiError && err.code === 'whatsapp_not_configured'
            ? t('platformSettings.saveFirst')
            : errorMessage(err);
      setResult({ tone: 'danger', text });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <SectionHeader
        icon={<MessageCircle className="size-5" />}
        title={t('platformSettings.waTitle')}
        help={t('platformSettings.waHelp')}
        badge={current.data !== undefined ? <StatusBadge configured={!!current.data} enabled={!!current.data?.enabled} /> : null}
      />
      <CardBody>
        {current.loading && current.data === undefined ? <Spinner /> : null}
        <form onSubmit={save} className="grid gap-4 md:grid-cols-2">
          <label className="flex min-h-11 items-center gap-3 md:col-span-2">
            <Checkbox checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
            <span className="font-semibold">{t('platformSettings.waEnabled')}</span>
          </label>
          <Field label={t('platformSettings.waBaseUrl')} required hint={t('platformSettings.waBaseUrlHint')}>
            {(p) => <Input {...p} required type="url" inputMode="url" placeholder="https://evolution.ejemplo.com" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} />}
          </Field>
          <Field label={t('platformSettings.waInstance')} required hint={t('platformSettings.waInstanceHint')}>
            {(p) => <Input {...p} required autoComplete="off" value={form.instance} onChange={(e) => setForm({ ...form, instance: e.target.value })} />}
          </Field>
          <Field label={t('platformSettings.waApiKey')} required={!current.data?.hasApiKey} hint={current.data?.hasApiKey ? t('platformSettings.secretKept') : undefined}>
            {(p) => <Input {...p} type="password" required={!current.data?.hasApiKey} autoComplete="new-password" placeholder={current.data?.hasApiKey ? '••••••••' : ''} value={apiKey} onChange={(e) => setApiKey(e.target.value)} />}
          </Field>
          <div className="md:col-span-2">
            <Button type="submit" disabled={busy}>{busy ? t('common.saving') : t('common.save')}</Button>
          </div>
        </form>

        <form onSubmit={test} className="mt-6 border-t border-line pt-5">
          <h3 className="font-display text-lg font-semibold uppercase tracking-wider">{t('platformSettings.testTitle')}</h3>
          <p className="mt-1 text-sm text-ink-muted">{t('platformSettings.waTestHelp')}</p>
          <div className="mt-2 flex flex-wrap items-end gap-3">
            <Field label={t('platformSettings.waTestTo')} className="w-full max-w-sm">
              {(p) => <Input {...p} type="tel" inputMode="tel" placeholder="+56912345678" pattern="\+[0-9]{8,15}" value={to} onChange={(e) => setTo(e.target.value)} />}
            </Field>
            <Button type="submit" variant="outline" disabled={busy || !current.data}>
              <Wifi aria-hidden="true" />
              {to.trim() ? t('platformSettings.waSendTest') : t('platformSettings.waCheck')}
            </Button>
          </div>
          <div aria-live="polite">{result ? <Callout tone={result.tone} className="mt-3">{result.text}</Callout> : null}</div>
        </form>
      </CardBody>
    </Card>
  );
}
