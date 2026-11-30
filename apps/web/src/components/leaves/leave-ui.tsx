import { FileText, HeartPulse, Palmtree, UserCheck } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody } from '@/components/ui/card';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { api, ApiError, type LeaveKind, type LeaveRequest, type LeaveStatus } from '@/lib/api';
import { formatDate } from '@/lib/format';

const KIND_ICON = { VACATION: Palmtree, MEDICAL_LEAVE: HeartPulse } as const;
const STATUS_TONE: Record<LeaveStatus, BadgeTone> = { PENDING: 'warn', APPROVED: 'ok', REJECTED: 'danger', CANCELLED: 'neutral' };

/** Traduce los errores propios (`leaves.errors.*`) y cae en el mensaje general. */
export function useLeaveError() {
  const { t, i18n } = useTranslation();
  const generic = useErrorMessage();
  return (e: unknown) => {
    if (e instanceof ApiError && i18n.exists(`leaves.errors.${e.code}`)) return t(`leaves.errors.${e.code}` as 'leaves.errors.leave_overlap');
    return generic(e);
  };
}

export function LeaveKindBadge({ kind }: { kind: LeaveKind }) {
  const { t } = useTranslation();
  const Icon = KIND_ICON[kind];
  return (
    <Badge tone={kind === 'MEDICAL_LEAVE' ? 'info' : 'ok'}>
      <Icon aria-hidden="true" />
      {t(`leaves.kind.${kind}`)}
    </Badge>
  );
}

export function LeaveStatusBadge({ leave }: { leave: Pick<LeaveRequest, 'status' | 'phase'> }) {
  const { t } = useTranslation();
  if (leave.status === 'APPROVED' && leave.phase === 'ONGOING') return <Badge tone="signal">{t('leaves.phase.ONGOING')}</Badge>;
  return <Badge tone={STATUS_TONE[leave.status]}>{t(`leaves.status.${leave.status}`)}</Badge>;
}

/** "7 días corridos · 5 hábiles" */
export function LeaveDays({ days, business }: { days: number; business: number }) {
  const { t } = useTranslation();
  return (
    <span className="text-sm text-ink-muted tabular-nums">
      {t('leaves.form.summary', { days: t('leaves.calendarDays', { count: days }), business: t('leaves.businessDays', { count: business }) })}
    </span>
  );
}

/** Abre el archivo de la licencia (URL temporal de 5 minutos). */
export function ViewLeaveFile({ fileKey }: { fileKey: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={async () => {
        // Se abre la pestaña antes de esperar la URL para que el navegador no la bloquee.
        const win = window.open('', '_blank', 'noopener');
        setBusy(true);
        try {
          const url = await api.fileUrl(fileKey);
          if (url && win) win.location.href = url;
          else if (url) window.open(url, '_blank', 'noopener');
          else win?.close();
        } catch (e) {
          win?.close();
          toast(errorMessage(e), 'danger');
        } finally {
          setBusy(false);
        }
      }}
    >
      <FileText aria-hidden="true" />
      {t('leaves.card.viewFile')}
    </Button>
  );
}

export type LeaveAction = 'approve' | 'reject' | 'cancel';

/** Una solicitud con sus datos, quién la revisó y las acciones que el usuario puede hacer. */
export function LeaveCard({ leave, showPerson, onAction }: { leave: LeaveRequest; showPerson: boolean; onAction: (action: LeaveAction, leave: LeaveRequest) => void }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const cancelLabel = leave.status === 'PENDING' ? t('leaves.actions.withdraw') : leave.phase === 'ONGOING' ? t('leaves.actions.endToday') : t('leaves.actions.annul');
  const source = leave.extraction
    ? leave.extraction.status === 'MANUAL' || leave.extraction.status === 'FAILED'
      ? t('leaves.card.typedByHand')
      : leave.manuallyEdited
        ? t('leaves.card.editedByHand')
        : t('leaves.card.readFromPdf')
    : null;
  return (
    <Card className={leave.status === 'APPROVED' && leave.phase === 'ONGOING' ? 'border-2 border-signal' : undefined}>
      <CardBody className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex flex-wrap gap-1.5">
            <LeaveStatusBadge leave={leave} />
            <LeaveKindBadge kind={leave.kind} />
            {leave.status === 'APPROVED' && leave.phase === 'UPCOMING' ? <Badge tone="info">{t('leaves.phase.UPCOMING')}</Badge> : null}
          </span>
          <span className="text-sm font-semibold tabular-nums">{t('leaves.period', { from: formatDate(leave.startsOn, lng), to: formatDate(leave.endsOn, lng) })}</span>
        </div>
        {showPerson ? (
          <p className="text-lg font-semibold">
            {leave.userName}
            <span className="ml-2 text-sm font-normal text-ink-muted">{t(`enums.role.${leave.userRole}`)}</span>
          </p>
        ) : null}
        <LeaveDays days={leave.days} business={leave.businessDays} />
        {leave.folio ? <p className="text-sm">{t('leaves.card.folio', { folio: leave.folio })}</p> : null}
        {leave.note ? <p className="text-sm">{t('leaves.card.note', { note: leave.note })}</p> : null}
        {source ? (
          <p className={leave.manuallyEdited ? 'text-sm font-semibold text-warn' : 'text-sm text-ink-muted'}>{source}</p>
        ) : null}
        {leave.substitution && !leave.substitution.cancelled ? (
          <p className="flex items-center gap-1.5 text-sm">
            <UserCheck aria-hidden="true" className="size-4" />
            {t('leaves.card.substitution', { name: leave.substitution.substituteName })}
          </p>
        ) : null}
        {leave.reviewNote ? <p className="rounded-md bg-sunken px-3 py-2 text-sm">{t('leaves.card.reviewNote', { note: leave.reviewNote })}</p> : null}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-ink-muted">
            {leave.onBehalf && leave.submittedByName
              ? t('leaves.card.onBehalfBy', { name: leave.submittedByName })
              : leave.status === 'APPROVED' && leave.reviewedByName
                ? t('leaves.card.approvedBy', { name: leave.reviewedByName })
                : leave.status === 'REJECTED' && leave.reviewedByName
                  ? t('leaves.card.rejectedBy', { name: leave.reviewedByName })
                  : leave.status === 'CANCELLED' && leave.cancelledByName
                    ? t('leaves.card.cancelledBy', { name: leave.cancelledByName })
                    : t('leaves.card.requestedAt', { date: formatDate(leave.createdAt, lng) })}
          </span>
          <span className="flex flex-wrap gap-1.5">
            {leave.fileKey ? <ViewLeaveFile fileKey={leave.fileKey} /> : null}
            {leave.canCancel ? (
              <Button size="sm" variant="ghost" onClick={() => onAction('cancel', leave)}>
                {cancelLabel}
              </Button>
            ) : null}
            {leave.canReview ? (
              <>
                <Button size="sm" variant="outline" onClick={() => onAction('reject', leave)}>
                  {t('leaves.actions.reject')}
                </Button>
                <Button size="sm" onClick={() => onAction('approve', leave)}>
                  {t('leaves.actions.approve')}
                </Button>
              </>
            ) : null}
          </span>
        </div>
      </CardBody>
    </Card>
  );
}
