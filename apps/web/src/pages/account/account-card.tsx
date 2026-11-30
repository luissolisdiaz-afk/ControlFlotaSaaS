import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth, useSession } from '@/auth/auth-context';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { api } from '@/lib/api';

/**
 * Mi cuenta: cualquier usuario cambia su teléfono y su contraseña. El correo (usuario de
 * acceso) solo lo cambian el dueño de la plataforma y el gerente, confirmando su contraseña.
 */
export function AccountCard() {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const session = useSession();
  const { setSession, logout } = useAuth();
  const canEditEmail = session.user.role === 'SUPERADMIN' || session.user.role === 'ADMIN';
  const [phone, setPhone] = useState(session.user.phone ?? '');
  const [email, setEmail] = useState(session.user.email);
  const [emailPassword, setEmailPassword] = useState('');
  const [pwd, setPwd] = useState({ current: '', next: '', confirm: '' });
  const [busy, setBusy] = useState<'contact' | 'password' | null>(null);
  const emailChanged = email.trim().toLowerCase() !== session.user.email;
  const mismatch = pwd.confirm.length > 0 && pwd.confirm !== pwd.next;

  const saveContact = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('contact');
    try {
      const next = await api.updateAccount({ phone: phone.trim() || null, ...(emailChanged ? { email: email.trim(), currentPassword: emailPassword } : {}) });
      setSession(next);
      setEmailPassword('');
      toast(t('common.saved'));
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(null);
    }
  };

  const changePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (pwd.next !== pwd.confirm) return toast(t('ops.setup.mismatch'), 'danger');
    setBusy('password');
    try {
      await api.changePassword(pwd.current, pwd.next);
      toast(t('ops.account.passwordChanged'));
      // La API cierra todas las sesiones al cambiar la contraseña.
      await logout();
    } catch (err) {
      toast(errorMessage(err), 'danger');
      setBusy(null);
    }
  };

  return (
    <Card>
      <CardHeader><CardTitle>{t('ops.account.title')}</CardTitle></CardHeader>
      <CardBody className="grid gap-8">
        <form onSubmit={saveContact} className="grid gap-4 sm:grid-cols-2">
          <Field label={t('ops.account.email')} hint={canEditEmail ? undefined : t('ops.account.emailLocked')}>
            {(p) => <Input {...p} type="email" autoComplete="username" readOnly={!canEditEmail} value={email} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
          <Field label={t('ops.account.phone')} hint={t('ops.account.phoneHelp')}>
            {(p) => <Input {...p} type="tel" autoComplete="tel" maxLength={32} value={phone} onChange={(e) => setPhone(e.target.value)} />}
          </Field>
          {canEditEmail && emailChanged ? (
            <Field label={t('ops.account.emailCurrentPassword')} required className="sm:col-span-2">
              {(p) => <Input {...p} type="password" required autoComplete="current-password" value={emailPassword} onChange={(e) => setEmailPassword(e.target.value)} />}
            </Field>
          ) : null}
          <div className="sm:col-span-2">
            <Button type="submit" disabled={busy !== null}>{t('ops.account.saveContact')}</Button>
          </div>
        </form>

        <form onSubmit={changePassword} className="grid gap-4 border-t border-line pt-6 sm:grid-cols-3">
          <h3 className="font-display text-lg font-semibold uppercase sm:col-span-3">{t('ops.account.passwordTitle')}</h3>
          <Field label={t('ops.account.currentPassword')} required>
            {(p) => <Input {...p} type="password" required autoComplete="current-password" value={pwd.current} onChange={(e) => setPwd({ ...pwd, current: e.target.value })} />}
          </Field>
          <Field label={t('ops.account.newPassword')} hint={t('ops.setup.passwordHelp')} required>
            {(p) => <Input {...p} type="password" required minLength={10} autoComplete="new-password" value={pwd.next} onChange={(e) => setPwd({ ...pwd, next: e.target.value })} />}
          </Field>
          <Field label={t('ops.account.confirmPassword')} required error={mismatch ? t('ops.setup.mismatch') : null}>
            {(p) => <Input {...p} type="password" required autoComplete="new-password" value={pwd.confirm} onChange={(e) => setPwd({ ...pwd, confirm: e.target.value })} />}
          </Field>
          <div className="sm:col-span-3">
            <Button type="submit" variant="outline" disabled={busy !== null}>{t('ops.account.changePassword')}</Button>
          </div>
        </form>
      </CardBody>
    </Card>
  );
}
