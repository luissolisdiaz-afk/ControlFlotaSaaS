import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useErrorMessage } from '@/hooks/use-error-message';
import { api } from '@/lib/api';
import { AuthCardLayout } from './auth-card-layout';

/** Destino del enlace de invitación (`&invite=1`) y del de recuperación de contraseña. */
export function ResetPasswordPage() {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const invite = params.get('invite') === '1';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mismatch = confirm.length > 0 && confirm !== password;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) return setError(t('ops.setup.mismatch'));
    setBusy(true);
    setError(null);
    try {
      await api.resetPassword(token, password);
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCardLayout title={t(invite ? 'ops.reset.inviteTitle' : 'ops.reset.resetTitle')} subtitle={t(invite ? 'ops.reset.inviteHelp' : 'ops.reset.resetHelp')}>
      {!token ? (
        <Callout tone="danger" role="alert">{t('ops.reset.missingToken')}</Callout>
      ) : done ? (
        <div className="grid gap-4">
          <Callout tone="ok" role="status">{t('ops.reset.done')}</Callout>
          <Button asChild size="lg">
            <Link to="/login">{t('ops.reset.toLogin')}</Link>
          </Button>
        </div>
      ) : (
        <form onSubmit={submit} className="grid gap-4">
          {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
          <Field label={t('ops.account.newPassword')} hint={t('ops.setup.passwordHelp')} required>
            {(p) => <Input {...p} type="password" required minLength={10} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
          </Field>
          <Field label={t('ops.account.confirmPassword')} required error={mismatch ? t('ops.setup.mismatch') : null}>
            {(p) => <Input {...p} type="password" required autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
          </Field>
          <Button type="submit" size="lg" disabled={busy}>{t('ops.reset.submit')}</Button>
          <Link to="/login" className="text-sm">{t('ops.reset.toLogin')}</Link>
        </form>
      )}
    </AuthCardLayout>
  );
}
