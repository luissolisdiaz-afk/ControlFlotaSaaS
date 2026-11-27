import { renewalWindowOpen, RENEWABLE_DOCUMENT_TYPES, type RenewableDocumentType } from '@documents/prt-rules';
import { Clock, FileUp, XCircle } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import { api, type WorkerHome } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { ExpiryBadge, useDocumentContext, useDocumentError } from './doc-ui';

type HomeVehicle = WorkerHome['vehicles'][number];

/** Revisión técnica y gases siempre se muestran (aunque falten); el resto, si existen. */
const ALWAYS: RenewableDocumentType[] = ['TECHNICAL_INSPECTION', 'EMISSIONS'];

/**
 * Documentos del vehículo en el inicio del conductor: vencimiento, estado y la renovación
 * en curso. Cuando un documento entra en la ventana de renovación aparece "Subir renovación".
 */
export function VehicleDocuments({ vehicle, onRenew, onChanged }: { vehicle: HomeVehicle; onRenew: (type: RenewableDocumentType) => void; onChanged: () => void }) {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const toast = useToast();
  const errorMessage = useDocumentError();
  const { rules, warnDays, today } = useDocumentContext();
  const [busy, setBusy] = useState<string | null>(null);

  const types = RENEWABLE_DOCUMENT_TYPES.filter((ty) => ALWAYS.includes(ty) || vehicle.documents.some((d) => d.type === ty));
  const rows = types.map((type) => {
    const doc = vehicle.documents.filter((d) => d.type === type).sort((a, b) => b.expiresAt.localeCompare(a.expiresAt))[0] ?? null;
    const renewal = vehicle.renewals?.find((r) => r.type === type) ?? null;
    return { type, doc, renewal };
  });

  const cancel = async (id: string) => {
    setBusy(id);
    try {
      await api.cancelRenewal(id);
      toast(t('documents.driver.cancelled'));
      onChanged();
    } catch (e) {
      toast(errorMessage(e), 'danger');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mt-4 border-t border-line pt-3">
      <h3 className="mb-2 text-sm font-semibold uppercase tracking-wider text-ink-muted">{t('documents.driver.title')}</h3>
      <ul className="flex flex-col gap-2">
        {rows.map(({ type, doc, renewal }) => {
          const pending = renewal?.status === 'PENDING';
          const rejected = renewal?.status === 'REJECTED';
          const approved = renewal?.status === 'APPROVED';
          const canRenew = !pending && renewalWindowOpen(doc?.expiresAt ?? null, today, rules.renewalWindowDays);
          return (
            <li key={type} className="rounded-md border border-line px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-semibold">{t(`enums.docType.${type}`)}</p>
                  <p className="text-sm text-ink-muted">
                    {doc ? t('documents.driver.expiresOn', { date: formatDate(doc.expiresAt, i18n.language, 'UTC') }) : t('documents.driver.missing')}
                  </p>
                </div>
                {doc ? <ExpiryBadge expiresAt={doc.expiresAt} today={today} warnDays={warnDays} /> : null}
              </div>
              {pending ? (
                <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-info">
                  <Clock aria-hidden="true" className="size-4" />
                  {t('documents.driver.pending', { date: formatDate(renewal.expiresAt, i18n.language, 'UTC') })}
                  {renewal.submittedById === session.user.id ? (
                    <Button variant="link" size="sm" disabled={busy === renewal.id} onClick={() => void cancel(renewal.id)}>
                      {t('documents.driver.cancel')}
                    </Button>
                  ) : null}
                </p>
              ) : null}
              {rejected ? (
                <p className="mt-2 flex items-start gap-2 text-sm text-danger">
                  <XCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  <span>{t('documents.driver.rejected', { reason: renewal.reviewNote ?? '' })}</span>
                </p>
              ) : null}
              {approved ? <p className="mt-2 text-sm text-ok">{t('documents.driver.approved', { date: formatDate(renewal.approvedExpiresAt ?? renewal.expiresAt, i18n.language, 'UTC') })}</p> : null}
              {canRenew ? (
                <Button size="sm" variant={rejected || !doc || doc.expiresAt < today ? 'primary' : 'outline'} className="mt-2" onClick={() => onRenew(type)} aria-label={`${t('documents.driver.renew')}: ${t(`enums.docType.${type}`)} ${vehicle.identifier}`}>
                  <FileUp aria-hidden="true" />
                  {rejected ? t('documents.driver.renewAgain') : t('documents.driver.renew')}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
