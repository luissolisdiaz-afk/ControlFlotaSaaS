import { Pencil, Plus } from 'lucide-react';
import { Plate } from '@/components/domain/plate';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth, useSession } from '@/auth/auth-context';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { LOCALE_NAMES, SUPPORTED_LOCALES } from '@/i18n';
import { api, SUBADMIN_PERMISSIONS, type SubadminPermission, type User, type UserInput } from '@/lib/api';
import { daysUntil, formatDate, formatRelative, fullName } from '@/lib/format';

const EMPTY: UserInput = { role: 'WORKER', email: '', firstName: '', lastName: '', phone: '', nationalId: '', locale: 'es', driverLicenseNumber: '', driverLicenseClass: '', driverLicenseExpiresAt: '' };

export function UsersPage() {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const { can } = useAuth();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const isAdmin = session.user.role === 'ADMIN';
  const users = useResource(() => api.listUsers(), []);
  const vehicles = useResource(() => api.listVehicles(), []);
  const groups = useResource(() => (isAdmin ? api.listVehicleGroups() : Promise.resolve({ groups: [], ungroupedVehicleCount: 0 })), [isAdmin]);
  const substitutions = useResource(() => (isAdmin ? api.listSubstitutions() : Promise.resolve([])), [isAdmin]);
  const [roleFilter, setRoleFilter] = useState<'' | 'SUBADMIN' | 'WORKER'>('');
  const defaultPerms = session.tenant?.settings.subadminPermissions ?? [];
  // Altas: solo el Admin. El supervisor con users.write edita datos de sus conductores.
  const canEditDrivers = isAdmin || can('users.write');
  const [editing, setEditing] = useState<User | 'new' | null>(null);
  const [form, setForm] = useState<UserInput>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = <K extends keyof UserInput>(k: K, v: UserInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  const editable = (u: User) => (isAdmin ? u.role !== 'ADMIN' : canEditDrivers && u.role === 'WORKER');
  const drivers = (users.data ?? []).filter((u) => u.role === 'WORKER' && u.isActive);
  const activeSubs = (substitutions.data ?? []).filter((s) => s.status === 'ACTIVE');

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
            permissions: u.permissions,
            vehicleScope: u.vehicleScope,
            driverScope: u.driverScope,
            groupScope: u.groupScope ?? null,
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
      permissions: form.role === 'SUBADMIN' ? (form.permissions ?? null) : null,
      vehicleScope: form.role === 'SUBADMIN' ? (form.vehicleScope ?? null) : null,
      driverScope: form.role === 'SUBADMIN' ? (form.driverScope ?? null) : null,
      groupScope: form.role === 'SUBADMIN' ? (form.groupScope ?? null) : null,
    };
    // El supervisor no envía alcance ni permisos (solo los define el Admin).
    if (!isAdmin) {
      delete clean.permissions;
      delete clean.vehicleScope;
      delete clean.driverScope;
      delete clean.groupScope;
    }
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
          isAdmin ? (
            <Button onClick={() => openForm('new')}>
              <Plus aria-hidden="true" />
              {t('users.newUser')}
            </Button>
          ) : null
        }
      />
      {!isAdmin ? <Callout tone="info" className="mb-4">{t('scope.adminOnlyCreate')}</Callout> : null}
      <Callout tone="info" className="mb-4" title={t('roles.title')}>
        <ul className="mt-1 grid gap-1 text-sm sm:grid-cols-3">
          <li><strong>{t('enums.role.ADMIN')}:</strong> {t('roles.ADMIN')}</li>
          <li><strong>{t('enums.role.SUBADMIN')}:</strong> {t('roles.SUBADMIN')}</li>
          <li><strong>{t('enums.role.WORKER')}:</strong> {t('roles.WORKER')}</li>
        </ul>
      </Callout>
      <Field label={t('roles.filter')} className="mb-4 max-w-xs">
        {(p) => (
          <Select {...p} value={roleFilter} onChange={(e) => setRoleFilter(e.target.value as typeof roleFilter)}>
            <option value="">{t('roles.all')}</option>
            <option value="SUBADMIN">{t('roles.supervisors')}</option>
            <option value="WORKER">{t('roles.drivers')}</option>
          </Select>
        )}
      </Field>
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
            {users.data.filter((u) => !roleFilter || u.role === roleFilter).map((u) => {
              const days = u.driverLicenseExpiresAt ? daysUntil(u.driverLicenseExpiresAt) : null;
              return (
                <Tr key={u.id} className={u.isActive ? undefined : 'opacity-70'}>
                  <Td>
                    <span className="font-semibold">{fullName(u)}</span>
                    {!u.isActive ? <Badge className="ml-2">{t('users.inactive')}</Badge> : null}
                    <span className="block text-xs text-ink-muted">{u.email}</span>
                  </Td>
                  <Td>
                    {t(`enums.role.${u.role}`)}
                    {u.role === 'SUBADMIN' ? (
                      <span className="block text-xs text-ink-muted">
                        {u.groupScope ? `${t('groups.scopeSome', { count: u.groupScope.length })} + ` : ''}
                        {u.vehicleScope ? t('scope.someVehicles', { count: u.vehicleScope.length }) : u.groupScope ? t('scope.someVehicles', { count: 0 }) : t('scope.allVehicles')} ·{' '}
                        {u.driverScope ? t('scope.someDrivers', { count: u.driverScope.length }) : t('scope.allDrivers')} ·{' '}
                        {u.permissions ? t('scope.customPerms', { count: u.permissions.length }) : t('scope.defaultPerms')}
                      </span>
                    ) : null}
                    {activeSubs.filter((x) => x.absentId === u.id).map((x) => (
                      <Badge key={x.id} tone="signal" className="mt-1 normal-case">
                        {t(x.kind === 'MEDICAL_LEAVE' ? 'vacations.onLeaveBadge' : 'vacations.onVacationBadge', { name: x.substituteName, date: formatDate(x.endsOn, i18n.language) })}
                      </Badge>
                    ))}
                    {activeSubs.filter((x) => x.substituteId === u.id).map((x) => (
                      <Badge key={x.id} tone="info" className="mt-1 normal-case">
                        {t('vacations.coveringBadge', { name: x.absentName, date: formatDate(x.endsOn, i18n.language) })}
                      </Badge>
                    ))}
                  </Td>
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
                        {isAdmin ? (
                          <Button size="sm" variant="ghost" onClick={() => void toggleActive(u)} aria-label={`${u.isActive ? t('users.deactivate') : t('users.activate')} ${fullName(u)}`}>
                            {u.isActive ? t('users.deactivate') : t('users.activate')}
                          </Button>
                        ) : null}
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
            {(p) => <Input {...p} spellCheck={false} value={form.nationalId ?? ''} onChange={(e) => set('nationalId', e.target.value)} />}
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
                {(p) => <Input {...p} spellCheck={false} value={form.driverLicenseNumber ?? ''} onChange={(e) => set('driverLicenseNumber', e.target.value)} />}
              </Field>
              <Field label={t('users.licenseClass')}>
                {(p) => <Input {...p} value={form.driverLicenseClass ?? ''} onChange={(e) => set('driverLicenseClass', e.target.value)} />}
              </Field>
              <Field label={t('users.licenseExpires')}>
                {(p) => <Input {...p} type="date" value={form.driverLicenseExpiresAt ?? ''} onChange={(e) => set('driverLicenseExpiresAt', e.target.value)} />}
              </Field>
            </>
          ) : null}
          {form.role === 'SUBADMIN' && isAdmin ? (
            <>
              {groups.data?.groups.length ? (
                <ScopePicker
                  name="group-scope"
                  title={t('groups.scopeLabel')}
                  help={t('groups.scopeHelp')}
                  allLabel={t('groups.scopeNone')}
                  allHelp={t('scope.allVehiclesHelp')}
                  someLabel={t('scope.onlySome')}
                  listLabel={t('groups.scopeLabel')}
                  value={form.groupScope ?? null}
                  // Con grupos, "todos los vehículos" ya no aplica: suma solo los marcados uno a uno.
                  onChange={(v) => setForm((f) => ({ ...f, groupScope: v, ...(v && f.vehicleScope == null ? { vehicleScope: [] } : {}) }))}
                  options={groups.data.groups.map((g) => ({
                    id: g.id,
                    label: (
                      <span className="text-sm">
                        <span className="font-semibold">{g.name}</span> · {t(`groups.kindLabel.${g.kind}`)} · {t('groups.vehicles', { count: g.vehicleCount ?? 0 })}
                      </span>
                    ),
                  }))}
                />
              ) : null}
              <ScopePicker
                name="vehicle-scope"
                title={t('scope.vehiclesTitle')}
                help={t('scope.vehiclesHelp')}
                allLabel={t('scope.allVehicles')}
                allHelp={t('scope.allVehiclesHelp')}
                someLabel={t('scope.onlySome')}
                listLabel={t('scope.pickVehicles')}
                value={form.vehicleScope ?? null}
                onChange={(v) => set('vehicleScope', v)}
                options={(vehicles.data ?? []).map((v) => ({
                  id: v.id,
                  label: (
                    <>
                      <Plate size="sm">{v.identifier}</Plate>
                      <span className="text-sm">{v.brand} {v.model}</span>
                    </>
                  ),
                }))}
              />
              <ScopePicker
                name="driver-scope"
                title={t('scope.driversTitle')}
                help={t('scope.driversHelp')}
                allLabel={t('scope.allDrivers')}
                allHelp={t('scope.allDriversHelp')}
                someLabel={t('scope.onlySomeDrivers')}
                listLabel={t('scope.pickDrivers')}
                emptyText={t('scope.noDriversYet')}
                value={form.driverScope ?? null}
                onChange={(v) => set('driverScope', v)}
                options={drivers.map((d) => ({ id: d.id, label: <span className="text-sm">{fullName(d)}</span> }))}
              />
              <fieldset className="grid gap-2 border-t border-line pt-4 sm:col-span-2">
                <legend className="font-display text-lg font-semibold uppercase tracking-wider">{t('scope.permsTitle')}</legend>
                <label className="flex min-h-11 items-center gap-3">
                  <input type="radio" name="perms" className="size-5 accent-[var(--color-ink)]" checked={!form.permissions} onChange={() => set('permissions', null)} />
                  {t('scope.useDefault')}
                </label>
                <label className="flex min-h-11 items-center gap-3">
                  <input type="radio" name="perms" className="size-5 accent-[var(--color-ink)]" checked={!!form.permissions} onChange={() => set('permissions', form.permissions ?? [...defaultPerms])} />
                  {t('scope.customize')}
                </label>
                <ul className="grid gap-2 pl-8 sm:grid-cols-2">
                  {SUBADMIN_PERMISSIONS.map((perm: SubadminPermission) => {
                    const list = form.permissions ?? defaultPerms;
                    const checked = list.includes(perm);
                    return (
                      <li key={perm}>
                        <label className={form.permissions ? 'flex min-h-11 items-center gap-3' : 'flex min-h-11 items-center gap-3 text-ink-muted'}>
                          <Checkbox
                            checked={checked}
                            disabled={!form.permissions}
                            onChange={() => set('permissions', checked ? list.filter((x) => x !== perm) : [...list, perm])}
                          />
                          {t(`enums.permission.${perm}`)}
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </fieldset>
            </>
          ) : null}
        </form>
      </Dialog>
    </>
  );
}

interface ScopePickerProps {
  name: string;
  title: string;
  help: string;
  allLabel: string;
  allHelp: string;
  someLabel: string;
  listLabel: string;
  emptyText?: string;
  /** null = todos (incluidos los que se agreguen después). */
  value: string[] | null;
  onChange: (value: string[] | null) => void;
  options: { id: string; label: ReactNode }[];
}

/** "Todos" o "solo algunos" con casillas, para vehículos y conductores del supervisor. */
function ScopePicker({ name, title, help, allLabel, allHelp, someLabel, listLabel, emptyText, value, onChange, options }: ScopePickerProps) {
  const { t } = useTranslation();
  return (
    <fieldset className="grid gap-2 border-t border-line pt-4 sm:col-span-2">
      <legend className="font-display text-lg font-semibold uppercase tracking-wider">{title}</legend>
      <p className="text-sm text-ink-muted">{help}</p>
      <label className="flex min-h-11 items-center gap-3">
        <input type="radio" name={name} className="size-5 accent-[var(--color-ink)]" checked={!value} onChange={() => onChange(null)} />
        <span>
          {allLabel}
          <span className="block text-xs text-ink-muted">{allHelp}</span>
        </span>
      </label>
      <label className="flex min-h-11 items-center gap-3">
        <input type="radio" name={name} className="size-5 accent-[var(--color-ink)]" checked={!!value} onChange={() => onChange(value ?? [])} />
        {someLabel}
      </label>
      {value ? (
        <div className="grid gap-2 pl-8">
          {options.length ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-ink-muted">{t('scope.selected', { count: value.length, total: options.length })}</span>
              <Button type="button" size="sm" variant="ghost" onClick={() => onChange(options.map((o) => o.id))}>{t('scope.selectAll')}</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => onChange([])}>{t('scope.selectNone')}</Button>
            </div>
          ) : (
            <p className="text-sm text-ink-muted">{emptyText}</p>
          )}
          <ul className="grid gap-2 sm:grid-cols-2" aria-label={listLabel}>
            {options.map((o) => {
              const checked = value.includes(o.id);
              return (
                <li key={o.id}>
                  <label className="flex min-h-11 items-center gap-3">
                    <Checkbox checked={checked} onChange={() => onChange(checked ? value.filter((x) => x !== o.id) : [...value, o.id])} />
                    {o.label}
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </fieldset>
  );
}
