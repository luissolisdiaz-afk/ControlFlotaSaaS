import { Pencil, Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth, useSession } from '@/auth/auth-context';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { LOCALE_NAMES, SUPPORTED_LOCALES } from '@/i18n';
import { api, type User, type UserInput } from '@/lib/api';
import { daysUntil, formatDate, formatRelative, fullName } from '@/lib/format';

const EMPTY: UserInput = { role: 'WORKER', email: '', firstName: '', lastName: '', phone: '', nationalId: '', locale: 'es', driverLicenseNumber: '', driverLicenseClass: '', driverLicenseExpiresAt: '' };

export function UsersPage() {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const { can } = useAuth();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const users = useResource(() => api.listUsers(), []);
  const isAdmin = session.user.role === 'ADMIN';
  const canWrite = isAdmin || can('users.write');
  const [editing, setEditing] = useState<User | 'new' | null>(null);
  const [form, setForm] = useState<UserInput>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = <K extends keyof UserInput>(k: K, v: UserInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  const editable = (u: User) => canWrite && u.role !== 'ADMIN' && (isAdmin || u.role === 'WORKER');

  const openForm = (u: User | 'new') => {
    setError(null);
    setEditing(u);
    setForm(
      u === 'new'
        ? { ...EMPTY, locale: session.tenant?.defaultLocale ?? 'es' }
        : {
            role: u.role === 'SUBADMIN' ? 'SUBADMIN' : 'WORKER',
            email: u.email,
            firstName: u.firstName,
            lastName: u.lastName,
            phone: u.phone ?? '',
            nationalId: u.nationalId ?? '',
            locale: u.locale,
            driverLicenseNumber: u.driverLicenseNumber ?? '',
            driverLicenseClass: u.driverLicenseClass ?? '',
            driverLicenseExpiresAt: u.driverLicenseExpiresAt?.slice(0, 10) ?? '',
          },
    );
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setBusy(true);
    setError(null);
    const clean: UserInput = {
      ...form,
      phone: form.phone || null,
      nationalId: form.nationalId || null,
      driverLicenseNumber: form.driverLicenseNumber || null,
      driverLicenseClass: form.driverLicenseClass || null,
      driverLicenseExpiresAt: form.driverLicenseExpiresAt || null,
    };
    try {
      if (editing === 'new') {
        await api.createUser(clean);
        toast(t('users.invited'));
      } else {
        await api.updateUser(editing.id, clean);
        toast(t('common.saved'));
      }
      setEditing(null);
      void users.reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async (u: User) => {
    try {
      await api.updateUser(u.id, { isActive: !u.isActive });
      toast(t('common.saved'));
      void users.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    }
  };

  return (
    <>
      <PageHeader
        title={t('users.title')}
        subtitle={t('users.subtitle')}
        actions={
          canWrite ? (
            <Button onClick={() => openForm('new')}>
              <Plus aria-hidden="true" />
              {t('users.newUser')}
            </Button>
          ) : null
        }
      />
      {users.loading && !users.data ? <Spinner /> : null}
      {users.data ? (
        <Table label={t('users.title')} className="rounded-lg border border-line bg-surface">
          <thead>
            <tr>
              <Th>{t('users.name')}</Th>
              <Th>{t('users.role')}</Th>
              <Th>{t('users.phone')}</Th>
              <Th>{t('users.licenseExpires')}</Th>
              <Th>{t('users.lastLogin')}</Th>
              <Th>{t('common.actions')}</Th>
            </tr>
          </thead>
          <tbody>
            {users.data.map((u) => {
              const days = u.driverLicenseExpiresAt ? daysUntil(u.driverLicenseExpiresAt) : null;
              return (
                <Tr key={u.id} className={u.isActive ? undefined : 'opacity-70'}>
                  <Td>
                    <span className="font-semibold">{fullName(u)}</span>
                    {!u.isActive ? <Badge className="ml-2">{t('users.inactive')}</Badge> : null}
                    <span className="block text-xs text-ink-muted">{u.email}</span>
                  </Td>
                  <Td>{t(`enums.role.${u.role}`)}</Td>
                  <Td className="whitespace-nowrap">{u.phone ?? '—'}</Td>
                  <Td className={days !== null && days <= 30 ? 'font-semibold text-warn' : undefined}>
                    {u.driverLicenseExpiresAt ? formatDate(u.driverLicenseExpiresAt, i18n.language) : '—'}
                  </Td>
                  <Td>{u.lastLoginAt ? formatRelative(u.lastLoginAt, i18n.language) : t('users.never')}</Td>
                  <Td>
                    {editable(u) ? (
                      <div className="flex flex-wrap gap-1.5">
                        <Button size="sm" variant="outline" onClick={() => openForm(u)} aria-label={`${t('common.edit')} ${fullName(u)}`}>
                          <Pencil aria-hidden="true" />
                          {t('common.edit')}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => void toggleActive(u)} aria-label={`${u.isActive ? t('users.deactivate') : t('users.activate')} ${fullName(u)}`}>
                          {u.isActive ? t('users.deactivate') : t('users.activate')}
                        </Button>
                      </div>
                    ) : null}
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      ) : null}

      <Dialog
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing === 'new' ? t('users.newUser') : t('users.editUser')}
        size="lg"
        footer={
          <>
            <Button variant="outline" onClick={() => setEditing(null)}>{t('common.cancel')}</Button>
            <Button type="submit" form="user-form" disabled={busy}>{busy ? t('common.saving') : t('common.save')}</Button>
          </>
        }
      >
        <form id="user-form" onSubmit={save} className="grid gap-4 sm:grid-cols-2">
          {error ? <Callout tone="danger" role="alert" className="sm:col-span-2">{error}</Callout> : null}
          <Field label={t('users.role')}>
            {(p) => (
              <Select {...p} value={form.role} disabled={!isAdmin || editing !== 'new'} onChange={(e) => set('role', e.target.value as UserInput['role'])}>
                <option value="WORKER">{t('enums.role.WORKER')}</option>
                {isAdmin ? <option value="SUBADMIN">{t('enums.role.SUBADMIN')}</option> : null}
              </Select>
            )}
          </Field>
          <Field label={t('users.email')} required>
            {(p) => <Input {...p} type="email" required autoComplete="off" value={form.email} onChange={(e) => set('email', e.target.value)} />}
          </Field>
          <Field label={t('users.firstName')} required>
            {(p) => <Input {...p} required autoComplete="off" value={form.firstName} onChange={(e) => set('firstName', e.target.value)} />}
          </Field>
          <Field label={t('users.lastName')} required>
            {(p) => <Input {...p} required autoComplete="off" value={form.lastName} onChange={(e) => set('lastName', e.target.value)} />}
          </Field>
          <Field label={t('users.phone')} hint={t('users.phoneHelp')}>
            {(p) => <Input {...p} type="tel" inputMode="tel" value={form.phone ?? ''} onChange={(e) => set('phone', e.target.value)} />}
          </Field>
          <Field label={t('users.nationalId')}>
            {(p) => <Input {...p} value={form.nationalId ?? ''} onChange={(e) => set('nationalId', e.target.value)} />}
          </Field>
          <Field label={t('users.locale')}>
            {(p) => (
              <Select {...p} value={form.locale} onChange={(e) => set('locale', e.target.value as UserInput['locale'])}>
                {SUPPORTED_LOCALES.map((l) => (
                  <option key={l} value={l}>{LOCALE_NAMES[l]}</option>
                ))}
              </Select>
            )}
          </Field>
          {form.role === 'WORKER' ? (
            <>
              <Field label={t('users.licenseNumber')}>
                {(p) => <Input {...p} value={form.driverLicenseNumber ?? ''} onChange={(e) => set('driverLicenseNumber', e.target.value)} />}
              </Field>
              <Field label={t('users.licenseClass')}>
                {(p) => <Input {...p} value={form.driverLicenseClass ?? ''} onChange={(e) => set('driverLicenseClass', e.target.value)} />}
              </Field>
              <Field label={t('users.licenseExpires')}>
                {(p) => <Input {...p} type="date" value={form.driverLicenseExpiresAt ?? ''} onChange={(e) => set('driverLicenseExpiresAt', e.target.value)} />}
              </Field>
            </>
          ) : null}
        </form>
      </Dialog>
    </>
  );
}
