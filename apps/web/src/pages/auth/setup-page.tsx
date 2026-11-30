import { Loader2, Rocket } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate } from 'react-router';
import { homePathFor, useAuth } from '@/auth/auth-context';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { api } from '@/lib/api';
import { setBrandName, useSetupStatus } from '@/lib/branding';
import { AuthCardLayout } from './auth-card-layout';

/**
 * Asistente de primera instalación (marca blanca). Solo aparece mientras la plataforma no
 * tiene administrador: crea al dueño con el correo y la contraseña que elija y entra al panel.
 */
export function SetupPage() {
  const { t } = useTranslation();
  const toast = useToast();
  const navigate = useNavigate();
  const errorMessage = useErrorMessage();
  const { setSession } = useAuth();
  const status = useSetupStatus();
  const [form, setForm] = useState({ setupCode: '', platformName: 'ControlFlota', firstName: '', lastName: '', email: '', phone: '', password: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  if (!status) return <Spinner className="m-10" />;
  if (!status.needsSetup) return <Navigate to="/login" replace />;

  const mismatch = form.confirm.length > 0 && form.confirm !== form.password;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (form.password !== form.confirm) return setError(t('ops.setup.mismatch'));
    setBusy(true);
    setError(null);
    try {
      const { confirm: _c, phone, setupCode, ...rest } = form;
      const session = await api.runSetup({ ...rest, phone: phone.trim() || undefined, setupCode: setupCode.trim() || undefined });
      setBrandName(form.platformName.trim());
      setSession(session);
      toast(t('ops.setup.done'));
      navigate(homePathFor(session.user.role, session.platformPermissions), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <AuthCardLayout title={t('ops.setup.title')} subtitle={t('ops.setup.subtitle')} wide>
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error ? <Callout tone="danger" role="alert" className="sm:col-span-2">{error}</Callout> : null}
        {status.requiresCode ? (
          <Field label={t('ops.setup.code')} hint={t('ops.setup.codeHelp')} required className="sm:col-span-2">
            {(p) => <Input {...p} required autoComplete="one-time-code" spellCheck={false} autoCapitalize="characters" value={form.setupCode} onChange={(e) => set('setupCode', e.target.value.toUpperCase())} />}
          </Field>
        ) : null}
        <Field label={t('ops.setup.platformName')} hint={t('ops.setup.platformNameHelp')} required className="sm:col-span-2">
          {(p) => <Input {...p} required minLength={2} maxLength={60} value={form.platformName} onChange={(e) => set('platformName', e.target.value)} />}
        </Field>
        <h2 className="mt-2 font-display text-xl font-semibold uppercase tracking-wider sm:col-span-2">{t('ops.setup.adminTitle')}</h2>
        <Field label={t('ops.setup.firstName')} required>
          {(p) => <Input {...p} required autoComplete="given-name" value={form.firstName} onChange={(e) => set('firstName', e.target.value)} />}
        </Field>
        <Field label={t('ops.setup.lastName')} required>
          {(p) => <Input {...p} required autoComplete="family-name" value={form.lastName} onChange={(e) => set('lastName', e.target.value)} />}
        </Field>
        <Field label={t('ops.setup.email')} required>
          {(p) => <Input {...p} type="email" required autoComplete="username" value={form.email} onChange={(e) => set('email', e.target.value)} />}
        </Field>
        <Field label={t('ops.setup.phone')}>
          {(p) => <Input {...p} type="tel" autoComplete="tel" value={form.phone} onChange={(e) => set('phone', e.target.value)} />}
        </Field>
        <Field label={t('ops.setup.password')} hint={t('ops.setup.passwordHelp')} required>
          {(p) => <Input {...p} type="password" required minLength={10} autoComplete="new-password" value={form.password} onChange={(e) => set('password', e.target.value)} />}
        </Field>
        <Field label={t('ops.setup.confirm')} required error={mismatch ? t('ops.setup.mismatch') : null}>
          {(p) => <Input {...p} type="password" required autoComplete="new-password" value={form.confirm} onChange={(e) => set('confirm', e.target.value)} />}
        </Field>
        <Button type="submit" size="lg" className="sm:col-span-2" disabled={busy} aria-busy={busy || undefined}>
          {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Rocket aria-hidden="true" />}
          {busy ? t('ops.setup.submitting') : t('ops.setup.submit')}
        </Button>
      </form>
    </AuthCardLayout>
  );
}
