import { CheckCircle2, TriangleAlert, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth, useSession } from '@/auth/auth-context';
import { Plate } from '@/components/domain/plate';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Textarea } from '@/components/ui/input';
import { Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api, type DocumentRenewalDetail } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';
import { RenewalStatusBadge, useDocumentError } from './doc-ui';
import { DocumentViewer } from './document-viewer';

const QUICK_REASONS = ['blurry', 'plate', 'date', 'notApproved', 'incomplete'] as const;

/**
 * El supervisor revisa el certificado (con zoom) contra lo que declaró el conductor y la
 * fecha sugerida por patente. Puede corregir la fecha y el folio antes de aprobar; al
 * rechazar, el motivo es obligatorio y lo ve el conductor.
 */
export function RenewalReviewDialog({ renewalId, onClose, onDone }: { renewalId: string | null; onClose: () => void; onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const { can } = useAuth();
  const toast = useToast();
  const errorMessage = useDocumentError();
  const [detail, setDetail] = useState<DocumentRenewalDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState('');
  const [number, setNumber] = useState('');
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canReview = session.user.role === 'ADMIN' || can('documents.review');
  const date = (d: string | null) => (d ? formatDate(d, i18n.language, 'UTC') : '—');

  useEffect(() => {
    if (!renewalId) return;
    let alive = true;
    setDetail(null);
    setLoadError(null);
    setError(null);
    setRejecting(false);
    setReason('');
    setReasonError(false);
    setNote('');
    api
      .getRenewal(renewalId)
      .then((d) => {
        if (!alive) return;
        setDetail(d);
        setExpiresAt(d.expiresAt);
        setNumber(d.number ?? '');
      })
      .catch((e) => alive && setLoadError(errorMessage(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renewalId]);

  const approve = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      await api.approveRenewal(detail.id, {
        ...(expiresAt !== detail.expiresAt ? { expiresAt } : {}),
        ...((number.trim() || null) !== detail.number ? { number: number.trim() || null } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      toast(t('documents.review.approvedToast', { vehicle: detail.vehicleIdentifier, date: date(expiresAt) }));
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const reject = async () => {
    if (!detail) return;
    if (reason.trim().length < 3) {
      setReasonError(true);
      document.getElementById('renewal-reject-reason')?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.rejectRenewal(detail.id, reason.trim());
      toast(t('documents.review.rejectedToast'), 'info');
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const pending = detail?.status === 'PENDING';
  const docLabel = detail ? t(`enums.docType.${detail.type}`) : '';

  return (
    <Dialog
      open={renewalId !== null}
      onOpenChange={(o) => !o && onClose()}
      size="xl"
      title={detail ? t('documents.review.title', { doc: docLabel }) : t('documents.review.loading')}
      description={detail ? t('documents.review.subtitle', { name: detail.submittedByName, date: formatDateTime(detail.createdAt, i18n.language, session.tenant?.timezone) }) : undefined}
      footer={
        pending && canReview ? (
          rejecting ? (
            <>
              <Button variant="outline" onClick={() => setRejecting(false)}>{t('common.back')}</Button>
              <Button variant="danger" disabled={busy} onClick={() => void reject()}>
                <XCircle aria-hidden="true" />
                {t('documents.review.confirmReject')}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => setRejecting(true)}>
                <XCircle aria-hidden="true" />
                {t('documents.review.reject')}
              </Button>
              <Button disabled={busy || !expiresAt} onClick={() => void approve()}>
                <CheckCircle2 aria-hidden="true" />
                {t('documents.review.approve')}
              </Button>
            </>
          )
        ) : (
          <Button variant="outline" onClick={onClose}>{t('common.close')}</Button>
        )
      }
    >
      {loadError ? <Callout tone="danger" role="alert">{loadError}</Callout> : null}
      {!detail && !loadError ? <Spinner /> : null}
      {detail ? (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <DocumentViewer files={detail.files} label={t('documents.review.viewerLabel', { doc: docLabel, vehicle: detail.vehicleIdentifier })} />
          <div className="flex flex-col gap-4">
            {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
            <div className="flex flex-wrap items-center gap-2">
              <Plate>{detail.vehicleIdentifier}</Plate>
              <RenewalStatusBadge status={detail.status} />
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-ink-muted">{t('documents.review.current')}</dt>
              <dd>{date(detail.currentDocument?.expiresAt ?? detail.previousExpiresAt)}</dd>
              <dt className="text-ink-muted">{t('documents.review.inspectedOn')}</dt>
              <dd>{date(detail.issuedAt)}</dd>
              <dt className="text-ink-muted">{t('documents.review.declared')}</dt>
              <dd className="font-semibold">{date(detail.expiresAt)}</dd>
              {detail.suggestedExpiresAt ? (
                <>
                  <dt className="text-ink-muted">{t('documents.review.suggested')}</dt>
                  <dd>{date(detail.suggestedExpiresAt)}</dd>
                </>
              ) : null}
              <dt className="text-ink-muted">{t('documents.review.number')}</dt>
              <dd>{detail.number ?? '—'}</dd>
              {detail.reviewedByName ? (
                <>
                  <dt className="text-ink-muted">{t('documents.review.reviewedBy')}</dt>
                  <dd>{detail.reviewedByName} · {detail.reviewedAt ? formatDateTime(detail.reviewedAt, i18n.language, session.tenant?.timezone) : ''}</dd>
                </>
              ) : null}
              {detail.approvedExpiresAt ? (
                <>
                  <dt className="text-ink-muted">{t('documents.review.approvedDate')}</dt>
                  <dd className="font-semibold">{date(detail.approvedExpiresAt)}</dd>
                </>
              ) : null}
              {detail.reviewNote ? (
                <>
                  <dt className="text-ink-muted">{t('documents.review.note')}</dt>
                  <dd>{detail.reviewNote}</dd>
                </>
              ) : null}
            </dl>
            {detail.dateMismatch ? (
              <Callout tone="warn">
                <span className="flex items-start gap-2">
                  <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  <span>{t('documents.review.mismatch')}</span>
                </span>
              </Callout>
            ) : null}

            {pending && canReview && !rejecting ? (
              <div className="flex flex-col gap-3 rounded-md border border-line p-3">
                <p className="text-sm">{t('documents.review.checklist')}</p>
                <Field label={t('documents.review.approveDate')} hint={t('documents.review.approveDateHint')} required>
                  {(p) => <Input {...p} type="date" required value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />}
                </Field>
                <Field label={t('documents.review.number')}>
                  {(p) => <Input {...p} value={number} maxLength={80} onChange={(e) => setNumber(e.target.value)} />}
                </Field>
                <Field label={t('documents.review.noteOptional')}>
                  {(p) => <Input {...p} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />}
                </Field>
              </div>
            ) : null}
            {pending && canReview && rejecting ? (
              <div className="flex flex-col gap-3 rounded-md border border-danger p-3">
                <p className="text-sm font-semibold">{t('documents.review.rejectHelp')}</p>
                <div className="flex flex-wrap gap-1">
                  {QUICK_REASONS.map((r) => (
                    <Button key={r} size="sm" variant="outline" onClick={() => { setReason(t(`documents.review.reasons.${r}`)); setReasonError(false); }}>
                      {t(`documents.review.reasons.${r}`)}
                    </Button>
                  ))}
                </div>
                <Field id="renewal-reject-reason" label={t('documents.review.reason')} required error={reasonError ? t('common.minChars', { n: 3 }) : null}>
                  {(p) => <Textarea {...p} rows={3} required maxLength={500} value={reason} onChange={(e) => { setReason(e.target.value); setReasonError(false); }} />}
                </Field>
              </div>
            ) : null}
            {pending && !canReview ? <Callout tone="info">{t('documents.review.noPermission')}</Callout> : null}
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
