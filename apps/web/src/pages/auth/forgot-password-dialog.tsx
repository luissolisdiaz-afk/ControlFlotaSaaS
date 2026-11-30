import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useErrorMessage } from '@/hooks/use-error-message';
import { api } from '@/lib/api';

/** Pide el enlace de recuperación. La API responde igual exista o no el correo. */
export function ForgotPasswordDialog({ open, onOpenChange, initialEmail }: { open: boolean; onOpenChange: (o: boolean) => void; initialEmail: string }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const [email, setEmail] = useState(initialEmail);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setEmail(initialEmail);
      setSent(false);
      setError(null);
    }
  }, [open, initialEmail]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.requestPasswordReset(email.trim());
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('ops.forgot.title')}
      description={t('ops.forgot.help')}
      footer={
        sent ? (
          <Button onClick={() => onOpenChange(false)}>{t('common.close')}</Button>
        ) : (
          <>
            <Button variant="outline" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
            <Button type="submit" form="forgot-form" disabled={busy}>{t('ops.forgot.submit')}</Button>
          </>
        )
      }
    >
      {sent ? (
        <Callout tone="ok" role="status">{t('ops.forgot.sent')}</Callout>
      ) : (
        <form id="forgot-form" onSubmit={submit} className="grid gap-4">
          {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
          <Field label={t('auth.email')} required>
            {(p) => <Input {...p} type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
        </form>
      )}
    </Dialog>
  );
}
