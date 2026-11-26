import { documentState, regimeFor } from '@documents/prt-rules';
import { Eye, FileCheck2, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { ExpiryBadge, RenewalStatusBadge, useDocumentContext, useDocumentError } from '@/components/documents/doc-ui';
import { DocumentViewer } from '@/components/documents/document-viewer';
import { RenewalReviewDialog } from '@/components/documents/renewal-review-dialog';
import { Plate } from '@/components/domain/plate';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useResource } from '@/hooks/use-resource';
import { api, type DocumentRenewal, type Vehicle, type VehicleDocument } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';

/**
 * Documentos del vehículo: renovaciones que suben los conductores (por revisar e historial)
 * y vencimientos de revisión técnica y de gases de la flota, cada una con su periodicidad.
 */
export function DocumentsPage() {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const errorMessage = useDocumentError();
  const idLabel = session.tenant?.vehicleIdentifierLabel ?? 'ID';
  const pending = useResource(() => api.listRenewals({ status: 'PENDING' }), []);
  const history = useResource(() => api.listRenewals({ limit: 200 }), []);
  const vehicles = useResource(() => api.listVehicles(), []);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [certificate, setCertificate] = useState<{ vehicle: Vehicle; doc: VehicleDocument } | null>(null);
  const date = (d: string | null) => (d ? formatDate(d, i18n.language, 'UTC') : '—');
  const reload = () => {
    void pending.reload();
    void history.reload();
    void vehicles.reload();
  };

  const renewalRows = (list: DocumentRenewal[], showStatus: boolean) => (
    <Table label={t('documents.page.title')} className="rounded-lg border border-line bg-surface">
      <thead>
        <tr>
          <Th>{idLabel}</Th>
          <Th>{t('documents.page.document')}</Th>
          <Th>{t('documents.page.driver')}</Th>
          <Th>{t('documents.page.uploaded')}</Th>
          <Th>{t('documents.page.current')}</Th>
          <Th>{t('documents.page.declared')}</Th>
          {showStatus ? <Th>{t('common.status')}</Th> : null}
          <Th>{t('common.actions')}</Th>
        </tr>
      </thead>
      <tbody>
        {list.map((r) => (
          <Tr key={r.id}>
            <Td><Plate size="sm">{r.vehicleIdentifier}</Plate></Td>
            <Td>{t(`enums.docType.${r.type}`)}</Td>
            <Td>{r.submittedByName}</Td>
            <Td className="whitespace-nowrap">{formatDateTime(r.createdAt, i18n.language, session.tenant?.timezone)}</Td>
            <Td>{date(r.previousExpiresAt)}</Td>
            <Td>
              <span className="font-semibold">{date(r.approvedExpiresAt ?? r.expiresAt)}</span>
              {r.dateMismatch && r.status === 'PENDING' ? (
                <Badge tone="warn" className="ml-2">
                  <TriangleAlert aria-hidden="true" className="mr-1 inline size-3" />
                  {t('documents.page.mismatch')}
                </Badge>
              ) : null}
            </Td>
            {showStatus ? <Td><RenewalStatusBadge status={r.status} /></Td> : null}
            <Td>
              <Button size="sm" variant={r.status === 'PENDING' ? 'primary' : 'outline'} onClick={() => setReviewing(r.id)}>
                {r.status === 'PENDING' ? <FileCheck2 aria-hidden="true" /> : <Eye aria-hidden="true" />}
                {r.status === 'PENDING' ? t('documents.page.review') : t('documents.page.view')}
              </Button>
            </Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  );

  return (
    <>
      <PageHeader title={t('documents.page.title')} subtitle={t('documents.page.subtitle')} />
      <Tabs defaultValue="pending">
        <TabsList className="mb-4">
          <TabsTrigger value="pending">
            {t('documents.page.tabPending')}
            {pending.data?.length ? <Badge tone="signal" className="ml-2">{pending.data.length}</Badge> : null}
          </TabsTrigger>
          <TabsTrigger value="expiry">{t('documents.page.tabExpiry')}</TabsTrigger>
          <TabsTrigger value="history">{t('documents.page.tabHistory')}</TabsTrigger>
        </TabsList>
        <TabsContent value="pending">
          {pending.error ? <Callout tone="danger" role="alert">{errorMessage(pending.error)}</Callout> : null}
          {pending.loading && !pending.data ? <Spinner /> : null}
          {pending.data?.length === 0 ? <EmptyState>{t('documents.page.noPending')}</EmptyState> : null}
          {pending.data?.length ? renewalRows(pending.data, false) : null}
        </TabsContent>
        <TabsContent value="expiry">
          <ExpiryTable vehicles={vehicles.data} loading={vehicles.loading} onView={(vehicle, doc) => setCertificate({ vehicle, doc })} />
        </TabsContent>
        <TabsContent value="history">
          {history.loading && !history.data ? <Spinner /> : null}
          {history.data?.length === 0 ? <EmptyState>{t('documents.page.noHistory')}</EmptyState> : null}
          {history.data?.length ? renewalRows(history.data, true) : null}
        </TabsContent>
      </Tabs>

      <RenewalReviewDialog
        renewalId={reviewing}
        onClose={() => setReviewing(null)}
        onDone={() => {
          setReviewing(null);
          reload();
        }}
      />
      <Dialog
        open={certificate !== null}
        onOpenChange={(o) => !o && setCertificate(null)}
        size="xl"
        title={certificate ? `${t(`enums.docType.${certificate.doc.type}`)} · ${certificate.vehicle.identifier}` : ''}
      >
        {certificate?.doc.fileKey ? (
          <DocumentViewer files={[{ key: certificate.doc.fileKey, mimeType: /pdf/i.test(certificate.doc.fileKey) ? 'application/pdf' : 'image/jpeg', sizeBytes: 0 }]} label={t(`enums.docType.${certificate.doc.type}`)} />
        ) : null}
      </Dialog>
    </>
  );
}

function ExpiryTable({ vehicles, loading, onView }: { vehicles: Vehicle[] | null; loading: boolean; onView: (v: Vehicle, d: VehicleDocument) => void }) {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const { rules, warnDays, today } = useDocumentContext();
  const idLabel = session.tenant?.vehicleIdentifierLabel ?? 'ID';
  if (loading && !vehicles) return <Spinner />;
  const list = (vehicles ?? []).filter((v) => !v.archivedAt);
  const cell = (v: Vehicle, type: 'TECHNICAL_INSPECTION' | 'EMISSIONS') => {
    const regime = regimeFor({ identifier: v.identifier, type: v.type, inspectionRegime: v.inspectionRegime ?? null, emissionsRegime: v.emissionsRegime ?? null }, type, rules);
    const doc = v.documents.filter((d) => d.type === type).sort((a, b) => b.expiresAt.localeCompare(a.expiresAt))[0];
    return (
      <Td>
        <p className="text-xs text-ink-muted">{t(`documents.regime.${regime}`)}</p>
        {regime === 'NOT_REQUIRED' ? null : doc ? (
          <div className="flex flex-wrap items-center gap-2">
            <span>{formatDate(doc.expiresAt, i18n.language, 'UTC')}</span>
            <ExpiryBadge expiresAt={doc.expiresAt} today={today} warnDays={warnDays} />
            {doc.fileKey ? (
              <Button size="sm" variant="ghost" onClick={() => onView(v, doc)} aria-label={t('documents.page.viewCertificate', { vehicle: v.identifier })}>
                <Eye aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        ) : (
          <Badge tone="danger">{t('documents.driver.missing')}</Badge>
        )}
      </Td>
    );
  };
  const urgency = (v: Vehicle) =>
    Math.min(...v.documents.filter((d) => d.type === 'TECHNICAL_INSPECTION' || d.type === 'EMISSIONS').map((d) => (documentState(d.expiresAt, today, warnDays) === 'VALID' ? 2 : 0) + Date.parse(d.expiresAt) / 1e13), 9);
  return (
    <>
      <p className="mb-3 text-sm text-ink-muted">{t('documents.page.expiryHelp')}</p>
      <Table label={t('documents.page.tabExpiry')} className="rounded-lg border border-line bg-surface">
        <thead>
          <tr>
            <Th>{idLabel}</Th>
            <Th>{t('fleet.type')}</Th>
            <Th>{t('enums.docType.TECHNICAL_INSPECTION')}</Th>
            <Th>{t('enums.docType.EMISSIONS')}</Th>
          </tr>
        </thead>
        <tbody>
          {[...list].sort((a, b) => urgency(a) - urgency(b)).map((v) => (
            <Tr key={v.id}>
              <Td><Plate size="sm">{v.identifier}</Plate></Td>
              <Td>{t(`enums.vehicleType.${v.type}`)}</Td>
              {cell(v, 'TECHNICAL_INSPECTION')}
              {cell(v, 'EMISSIONS')}
            </Tr>
          ))}
        </tbody>
      </Table>
    </>
  );
}
