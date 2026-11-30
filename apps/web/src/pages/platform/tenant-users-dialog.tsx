import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, type TenantWithUsage, type User } from '@/lib/api';
import { fullName } from '@/lib/format';

/** Soporte: usuarios de una empresa cliente (activar, reenviar invitación, corregir correo). */
export function TenantUsersDialog({ tenant, canEdit, onClose }: { tenant: TenantWithUsage | null; canEdit: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const users = useResource(() => (tenant ? api.listTenantUsers(tenant.id) : Promise.resolve([] as User[])), [tenant?.id]);
  const [emailEdit, setEmailEdit] = useState<{ id: string; value: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<unknown>, ok = t('common.saved')) => {
    setBusy(true);
    try {
      await fn();
      toast(ok);
      void users.reload();
      return true;
    } catch (err) {
      toast(errorMessage(err), 'danger');
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={tenant !== null} onOpenChange={(o) => !o && onClose()} title={t('ops.tenants.usersTitle', { name: tenant?.name ?? '' })} description={t('ops.tenants.usersHelp')} size="xl">
      {users.loading && !users.data ? <Spinner /> : null}
      {users.error ? <Callout tone="danger" role="alert">{errorMessage(users.error)}</Callout> : null}
      {users.data && tenant ? (
        <Table label={t('ops.tenants.users')}>
          <thead>
            <tr>
              <Th>{t('ops.setup.firstName')}</Th>
              <Th>{t('ops.setup.email')}</Th>
              <Th>{t('common.status')}</Th>
              {canEdit ? <Th>{t('common.actions')}</Th> : null}
            </tr>
          </thead>
          <tbody>
            {users.data.map((u) => (
              <Tr key={u.id}>
                <Td>
                  <span className="font-semibold">{fullName(u)}</span>
                  <span className="block text-xs text-ink-muted">{t(`enums.role.${u.role}`)}{u.phone ? ` · ${u.phone}` : ''}</span>
                </Td>
                <Td className="break-all">
                  {emailEdit?.id === u.id ? (
                    <form
                      className="flex gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void run(() => api.updateTenantUser(tenant.id, u.id, { email: emailEdit.value.trim() })).then((ok) => ok && setEmailEdit(null));
                      }}
                    >
                      <Input aria-label={t('ops.tenants.newEmail')} type="email" required value={emailEdit.value} onChange={(e) => setEmailEdit({ id: u.id, value: e.target.value })} />
                      <Button type="submit" size="sm" disabled={busy}>{t('common.save')}</Button>
                    </form>
                  ) : (
                    u.email
                  )}
                </Td>
                <Td>
                  {u.isActive ? (
                    u.lastLoginAt ? <Badge tone="ok">{t('enums.tenantStatus.ACTIVE')}</Badge> : <Badge tone="warn">{t('ops.tenants.pendingInvite')}</Badge>
                  ) : (
                    <Badge tone="danger">{t('ops.staff.inactive')}</Badge>
                  )}
                </Td>
                {canEdit ? (
                  <Td>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={() => void run(() => api.updateTenantUser(tenant.id, u.id, { isActive: !u.isActive }))} disabled={busy}>
                        {u.isActive ? t('ops.staff.deactivate') : t('ops.staff.activate')}
                      </Button>
                      {u.isActive ? (
                        <Button size="sm" variant="outline" onClick={() => void run(() => api.resendTenantInvitation(tenant.id, u.id), t('ops.staff.invited'))} disabled={busy}>
                          {t('ops.staff.resend')}
                        </Button>
                      ) : null}
                      <Button size="sm" variant="ghost" onClick={() => setEmailEdit(emailEdit?.id === u.id ? null : { id: u.id, value: u.email })}>{t('ops.tenants.changeEmail')}</Button>
                    </div>
                  </Td>
                ) : null}
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : null}
    </Dialog>
  );
}
