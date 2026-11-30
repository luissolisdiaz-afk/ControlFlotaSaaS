import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select, Textarea } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { api, type LeaveRequest, type User } from '@/lib/api';
import { formatDate, fullName } from '@/lib/format';
import { LeaveDays, ViewLeaveFile, useLeaveError, type LeaveAction } from './leave-ui';

/**
 * Aprobar, rechazar y retirar / anular / terminar hoy una solicitud. Devuelve el manejador
 * para `LeaveCard` y los diálogos que hay que dibujar en la página.
 */
export function useLeaveActions(onChanged: () => void, supervisors: User[] = []) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const session = useSession();
  const toast = useToast();
  const errorMessage = useLeaveError();
  const [target, setTarget] = useState<{ action: LeaveAction; leave: LeaveRequest } | null>(null);
  const [note, setNote] = useState('');
  const [substituteId, setSubstituteId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onAction = (action: LeaveAction, leave: LeaveRequest) => {
    setNote('');
    setSubstituteId('');
    setError(null);
    setTarget({ action, leave });
  };
  const close = () => setTarget(null);

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      toast(done);
      close();
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const leave = target?.leave;
  const kindLower = leave ? t(`vacations.kindLower.${leave.kind}`) : '';
  const canPickSubstitute = session.user.role === 'ADMIN' && leave?.userRole === 'SUBADMIN';
  const subs = supervisors.filter((u) => u.role === 'SUBADMIN' && u.isActive && u.id !== leave?.userId);

  const submitReview = (e: FormEvent) => {
    e.preventDefault();
    if (!leave) return;
    if (target?.action === 'approve') void run(() => api.approveLeave(leave.id, { note: note.trim() || null, substituteId: substituteId || null }), t('leaves.review.approved'));
    else void run(() => api.rejectLeave(leave.id, note.trim()), t('leaves.review.rejected'));
  };

  const cancelTitle = !leave
    ? ''
    : leave.status === 'PENDING'
      ? t('leaves.review.confirmWithdraw')
      : leave.phase === 'ONGOING'
        ? t('leaves.review.confirmEnd')
        : t('leaves.review.confirmAnnul');

  const dialogs = (
    <>
      <Dialog
        open={target?.action === 'approve' || target?.action === 'reject'}
        onOpenChange={(o) => !o && close()}
        title={leave ? t(target?.action === 'approve' ? 'leaves.review.approveTitle' : 'leaves.review.rejectTitle', { kind: kindLower, name: leave.userName }) : ''}
        description={leave ? t('leaves.period', { from: formatDate(leave.startsOn, lng), to: formatDate(leave.endsOn, lng) }) : undefined}
        footer={
          <>
            <Button variant="outline" onClick={close}>{t('common.back')}</Button>
            <Button type="submit" form="leave-review" variant={target?.action === 'reject' ? 'danger' : undefined} disabled={busy}>
              {target?.action === 'approve' ? t('leaves.actions.approve') : t('leaves.actions.reject')}
            </Button>
          </>
        }
      >
        {leave ? (
          <form id="leave-review" onSubmit={submitReview} className="grid gap-4">
            {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
            <LeaveDays days={leave.days} business={leave.businessDays} />
            {leave.folio ? <p className="text-sm">{t('leaves.card.folio', { folio: leave.folio })}</p> : null}
            {leave.note ? <p className="text-sm">{t('leaves.card.note', { note: leave.note })}</p> : null}
            {leave.manuallyEdited ? <Callout tone="warn">{t('leaves.card.editedByHand')}</Callout> : null}
            {leave.fileKey ? (
              <div>
                <ViewLeaveFile fileKey={leave.fileKey} />
              </div>
            ) : null}
            {target?.action === 'approve' && canPickSubstitute && subs.length ? (
              <Field label={t('leaves.review.substitute')} hint={t('leaves.review.substituteHint')}>
                {(p) => (
                  <Select {...p} value={substituteId} onChange={(e) => setSubstituteId(e.target.value)}>
                    <option value="">{t('leaves.review.noSubstitute')}</option>
                    {subs.map((u) => (
                      <option key={u.id} value={u.id}>{fullName(u)}</option>
                    ))}
                  </Select>
                )}
              </Field>
            ) : null}
            {target?.action === 'approve' ? (
              <Field label={t('leaves.review.approveNote')}>
                {(p) => <Input {...p} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
              </Field>
            ) : (
              <Field label={t('leaves.review.rejectReason', { name: leave.userName })} required>
                {(p) => <Textarea {...p} required minLength={3} maxLength={500} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />}
              </Field>
            )}
          </form>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={target?.action === 'cancel'}
        onOpenChange={(o) => !o && close()}
        title={cancelTitle}
        description={leave?.phase === 'ONGOING' && leave.userId !== session.user.id ? t('leaves.review.confirmEndBody', { name: leave.userName }) : t('leaves.review.confirmBody')}
        confirmLabel={leave?.status === 'PENDING' ? t('leaves.actions.withdraw') : leave?.phase === 'ONGOING' ? t('leaves.actions.endToday') : t('leaves.actions.annul')}
        cancelLabel={t('common.back')}
        destructive
        busy={busy}
        onConfirm={() => leave && void run(() => api.cancelLeave(leave.id), t('leaves.review.done'))}
      >
        {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
      </ConfirmDialog>
    </>
  );

  return { onAction, dialogs };
}
