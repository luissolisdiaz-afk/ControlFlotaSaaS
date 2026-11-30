import { Crown, Plus, UserCog } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Checkbox, Input } from '@/components/ui/input';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, PLATFORM_PERMISSIONS, type PlatformPermission, type StaffMember } from '@/lib/api';
import { formatDateTime, fullName } from '@/lib/format';

interface Draft {
  id: string | null;
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
  permissions: PlatformPermission[];
}
const EMPTY: Draft = { id: null, email: '', firstName: '', lastName: '', phone: '', permissions: ['tenants.view', 'tickets.answer'] };

/** Equipo interno de la plataforma: perfiles con privilegios que otorga el dueño. */
export function StaffPage() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const session = useSession();
  const staff = useResource(() => api.listStaff(), []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [promote, setPromote] = useState<StaffMember | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>, ok = t('common.saved')) => {
    setBusy(true);
    try {
      await fn();
      toast(ok);
      void staff.reload();
      return true;
    } catch (err) {
      toast(errorMessage(err), 'danger');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const body = { email: draft.email.trim(), firstName: draft.firstName.trim(), lastName: draft.lastName.trim(), phone: draft.phone.trim() || null, permissions: draft.permissions };
      if (draft.id) await api.updateStaff(draft.id, body);
      else await api.createStaff(body);
      toast(draft.id ? t('common.saved') : t('ops.staff.invited'));
      setDraft(null);
      void staff.reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (p: PlatformPermission) =>
    setDraft((d) => (d ? { ...d, permissions: d.permissions.includes(p) ? d.permissions.filter((x) => x !== p) : [...d.permissions, p] } : d));

  const editing = staff.data?.find((s) => s.id === draft?.id);

  return (
    <>
      <PageHeader
        title={t('ops.staff.title')}
        subtitle={t('ops.staff.subtitle')}
        actions={
          <Button onClick={() => { setError(null); setDraft(EMPTY); }}>
            <Plus aria-hidden="true" />
            {t('ops.staff.add')}
          </Button>
        }
      />
      {staff.loading && !staff.data ? <Spinner /> : null}
      {staff.error ? <Callout tone="danger" role="alert">{errorMessage(staff.error)}</Callout> : null}
      {staff.data?.length === 0 ? <EmptyState>{t('ops.staff.empty')}</EmptyState> : null}
      {staff.data?.length ? (
        <Table label={t('ops.staff.title')} className="rounded-lg border border-line bg-surface">
          <thead>
            <tr>
              <Th>{t('ops.setup.firstName')}</Th>
              <Th>{t('ops.staff.privileges')}</Th>
              <Th>{t('ops.tickets.lastActivity')}</Th>
              <Th>{t('common.actions')}</Th>
            </tr>
          </thead>
          <tbody>
            {staff.data.map((m) => {
              const me = m.id === session.user.id;
              return (
                <Tr key={m.id} className={m.isActive ? undefined : 'opacity-60'}>
                  <Td>
                    <span className="flex items-center gap-2 font-semibold">
                      {m.role === 'SUPERADMIN' ? <Crown aria-hidden="true" className="size-4 text-signal-strong" /> : <UserCog aria-hidden="true" className="size-4 text-ink-muted" />}
                      {fullName(m)}
                      {me ? <Badge tone="info">{t('ops.staff.you')}</Badge> : null}
                      {!m.isActive ? <Badge tone="danger">{t('ops.staff.inactive')}</Badge> : null}
                    </span>
                    <span className="block text-xs text-ink-muted">{m.email}{m.phone ? ` · ${m.phone}` : ''}</span>
                  </Td>
                  <Td>
                    {m.role === 'SUPERADMIN' ? (
                      <Badge tone="signal">{t('ops.staff.admin')}</Badge>
                    ) : (
                      <span className="flex flex-wrap gap-1">
                        {m.permissions.map((p) => <Badge key={p}>{t(`ops.perm.${p}`)}</Badge>)}
                      </span>
                    )}
                  </Td>
                  <Td className="text-sm text-ink-muted">{m.lastLoginAt ? formatDateTime(m.lastLoginAt, i18n.language) : t('ops.staff.neverLoggedIn')}</Td>
                  <Td>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={() => { setError(null); setDraft({ id: m.id, email: m.email, firstName: m.firstName, lastName: m.lastName, phone: m.phone ?? '', permissions: m.permissions }); }}>
                        {t('ops.tenants.edit')}
                      </Button>
                      {!me && m.role === 'STAFF' ? (
                        <Button size="sm" variant="outline" onClick={() => setPromote(m)} disabled={busy}>{t('ops.staff.makeAdmin')}</Button>
                      ) : null}
                      {!me && m.role === 'SUPERADMIN' ? (
                        <Button size="sm" variant="outline" onClick={() => void run(() => api.updateStaff(m.id, { role: 'STAFF' }))} disabled={busy}>{t('ops.staff.removeAdmin')}</Button>
                      ) : null}
                      {!me ? (
                        <Button size="sm" variant="outline" className={m.isActive ? 'text-danger' : undefined} onClick={() => void run(() => api.updateStaff(m.id, { isActive: !m.isActive }))} disabled={busy}>
                          {m.isActive ? t('ops.staff.deactivate') : t('ops.staff.activate')}
                        </Button>
                      ) : null}
                      {!m.lastLoginAt && m.isActive ? (
                        <Button size="sm" variant="ghost" onClick={() => void run(() => api.resendStaffInvitation(m.id), t('ops.staff.invited'))} disabled={busy}>{t('ops.staff.resend')}</Button>
                      ) : null}
                    </div>
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      ) : null}

      <Dialog
        open={draft !== null}
        onOpenChange={(o) => !o && setDraft(null)}
        title={draft?.id ? t('ops.staff.editTitle', { name: editing ? fullName(editing) : '' }) : t('ops.staff.newTitle')}
        description={draft?.id ? undefined : t('ops.staff.inviteNote')}
        size="lg"
        footer={
          <>
            <Button variant="outline" onClick={() => setDraft(null)}>{t('common.cancel')}</Button>
            <Button type="submit" form="staff-form" disabled={busy}>{busy ? t('common.saving') : t('common.save')}</Button>
          </>
        }
      >
        {draft ? (
          <form id="staff-form" onSubmit={save} className="grid gap-4 sm:grid-cols-2">
            {error ? <Callout tone="danger" role="alert" className="sm:col-span-2">{error}</Callout> : null}
            <Field label={t('ops.setup.firstName')} required>
              {(p) => <Input {...p} required value={draft.firstName} onChange={(e) => setDraft({ ...draft, firstName: e.target.value })} />}
            </Field>
            <Field label={t('ops.setup.lastName')} required>
              {(p) => <Input {...p} required value={draft.lastName} onChange={(e) => setDraft({ ...draft, lastName: e.target.value })} />}
            </Field>
            <Field label={t('ops.setup.email')} required>
              {(p) => <Input {...p} type="email" required autoComplete="off" value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} />}
            </Field>
            <Field label={t('ops.account.phone')}>
              {(p) => <Input {...p} type="tel" value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} />}
            </Field>
            {editing?.role === 'SUPERADMIN' ? (
              <Callout tone="info" className="sm:col-span-2">{t('ops.staff.admin')}</Callout>
            ) : (
              <fieldset className="sm:col-span-2">
                <legend className="mb-2 font-display text-lg font-semibold uppercase tracking-wider">{t('ops.staff.privileges')}</legend>
                {PLATFORM_PERMISSIONS.map((p) => (
                  <div key={p} className="flex items-start gap-3 border-b border-line py-2.5 last:border-0">
                    <Checkbox id={`perm-${p}`} className="mt-0.5" checked={draft.permissions.includes(p)} aria-describedby={`perm-${p}-help`} onChange={() => toggle(p)} />
                    <div>
                      <label htmlFor={`perm-${p}`} className="cursor-pointer font-semibold">{t(`ops.perm.${p}`)}</label>
                      <p id={`perm-${p}-help`} className="text-sm text-ink-muted">{t(`ops.permHelp.${p}`)}</p>
                    </div>
                  </div>
                ))}
              </fieldset>
            )}
          </form>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={promote !== null}
        onOpenChange={(o) => !o && setPromote(null)}
        title={t('ops.staff.confirmAdminTitle', { name: promote ? fullName(promote) : '' })}
        description={t('ops.staff.confirmAdminBody')}
        confirmLabel={t('ops.staff.makeAdmin')}
        busy={busy}
        onConfirm={() => promote && void run(() => api.updateStaff(promote.id, { role: 'SUPERADMIN' })).then(() => setPromote(null))}
      />
    </>
  );
}
