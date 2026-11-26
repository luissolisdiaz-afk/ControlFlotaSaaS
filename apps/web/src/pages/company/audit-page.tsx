import { CloudOff, Download, MapPin } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { EvidenceImage } from '@/components/domain/evidence-image';
import { Plate } from '@/components/domain/plate';
import { SubmissionStatusBadge } from '@/components/domain/status';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/input';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, ApiError, DEFAULT_GPS_RULES, type ChecklistSubmission, type GeoFix, type User, type Vehicle } from '@/lib/api';
import { DEFAULT_REGIONAL, formatDateTime, formatDistance, fullName, localized } from '@/lib/format';

/** Tabla de auditoría (Admin/Subadmin) e historial personal (Trabajador, `mine`). */
export function SubmissionsTable({ mine = false }: { mine?: boolean }) {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const tz = session.tenant?.timezone;
  const regional = session.tenant ?? DEFAULT_REGIONAL;
  const [vehicleId, setVehicleId] = useState('');
  const [driverId, setDriverId] = useState('');
  const [detail, setDetail] = useState<ChecklistSubmission | null>(null);
  const subs = useResource(() => api.listSubmissions({ mine, vehicleId: vehicleId || undefined, driverId: driverId || undefined, limit: 200 }), [mine, vehicleId, driverId]);
  const refs = useResource<{ vehicles: Vehicle[]; users: User[] }>(
    async () => (mine ? { vehicles: (await api.getWorkerHome()).vehicles, users: [session.user] } : { vehicles: await api.listVehicles(), users: await api.listUsers() }),
    [mine],
  );
  const plateOf = (id: string) => refs.data?.vehicles.find((v) => v.id === id)?.identifier ?? '—';
  const nameOf = (id: string) => {
    const u = refs.data?.users.find((x) => x.id === id);
    return u ? fullName(u) : '—';
  };

  return (
    <>
      {!mine ? (
        <div className="mb-4 grid max-w-xl gap-3 sm:grid-cols-2">
          <Field label={t('company.vehicle')}>
            {(p) => (
              <Select {...p} value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}>
                <option value="">{t('common.all')}</option>
                {refs.data?.vehicles.map((v) => <option key={v.id} value={v.id}>{v.identifier}</option>)}
              </Select>
            )}
          </Field>
          <Field label={t('company.driver')}>
            {(p) => (
              <Select {...p} value={driverId} onChange={(e) => setDriverId(e.target.value)}>
                <option value="">{t('common.all')}</option>
                {refs.data?.users.filter((u) => u.role === 'WORKER').map((u) => <option key={u.id} value={u.id}>{fullName(u)}</option>)}
              </Select>
            )}
          </Field>
        </div>
      ) : null}
      {subs.loading && !subs.data ? <Spinner /> : null}
      {subs.data?.items.length === 0 ? <EmptyState>{mine ? t('history.empty') : t('alerts.empty')}</EmptyState> : null}
      {subs.data?.items.length ? (
        <Table label={mine ? t('history.title') : t('audit.title')} className="rounded-lg border border-line bg-surface">
          <thead>
            <tr>
              <Th>{t('audit.date')}</Th>
              <Th>{t('company.vehicle')}</Th>
              {!mine ? <Th>{t('company.driver')}</Th> : null}
              <Th>{t('audit.template')}</Th>
              <Th>{t('audit.result')}</Th>
              <Th>{t('company.odometer')}</Th>
              <Th>{t('audit.gps')}</Th>
              <Th><span className="sr-only">{t('common.actions')}</span></Th>
            </tr>
          </thead>
          <tbody>
            {subs.data.items.map((s) => (
              <Tr key={s.id}>
                <Td className="whitespace-nowrap">
                  {formatDateTime(s.start.timestampUtc, i18n.language, tz)}
                  {s.capturedOffline ? (
                    <Badge tone="info" className="ml-1.5" title={t('audit.offline')}>
                      <CloudOff aria-hidden="true" />
                      <span className="sr-only">{t('audit.offline')}</span>
                    </Badge>
                  ) : null}
                </Td>
                <Td><Plate size="sm">{plateOf(s.vehicleId)}</Plate></Td>
                {!mine ? <Td>{nameOf(s.driverId)}</Td> : null}
                <Td>{s.templateName} <span className="text-xs text-ink-muted">v{s.templateVersion}</span></Td>
                <Td><SubmissionStatusBadge status={s.status} /></Td>
                <Td className="tabular whitespace-nowrap">{s.odometerKm !== null ? formatDistance(s.odometerKm, regional, i18n.language) : '—'}</Td>
                <Td className="text-xs">
                  {s.start.address ?? `${s.start.latitude.toFixed(4)}, ${s.start.longitude.toFixed(4)}`}
                  <span className="block text-ink-muted">{t('audit.accuracy', { m: s.start.accuracyM })}</span>
                </Td>
                <Td>
                  <Button size="sm" variant="outline" onClick={() => setDetail(s)} aria-label={`${t('audit.view')}: ${plateOf(s.vehicleId)} ${formatDateTime(s.start.timestampUtc, i18n.language, tz)}`}>
                    {t('audit.view')}
                  </Button>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : null}
      <SubmissionDetail submission={detail} onClose={() => setDetail(null)} plate={detail ? plateOf(detail.vehicleId) : ''} />
    </>
  );
}

function GeoBlock({ title, fix }: { title: string; fix: GeoFix }) {
  const { t, i18n } = useTranslation();
  return (
    <div className="rounded-md border border-line p-3 text-sm">
      <h3 className="font-sans text-sm font-bold normal-case tracking-normal">{title}</h3>
      <p className="mt-1 flex items-start gap-1.5">
        <MapPin aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span>
          {fix.address ?? '—'}
          <span className="block font-mono text-xs text-ink-muted">
            {fix.latitude.toFixed(5)}, {fix.longitude.toFixed(5)} · {t('audit.accuracy', { m: fix.accuracyM })}
          </span>
        </span>
      </p>
      <p className="mt-1 text-xs text-ink-muted">
        {formatDateTime(fix.timestampUtc, i18n.language, fix.timezone)} · {t('audit.timezone', { tz: fix.timezone })}
      </p>
    </div>
  );
}

function SubmissionDetail({ submission, onClose, plate }: { submission: ChecklistSubmission | null; onClose: () => void; plate: string }) {
  const { t, i18n } = useTranslation();
  const template = useResource(() => (submission ? api.getTemplate(submission.templateId).catch(() => null) : Promise.resolve(null)), [submission?.templateId]);
  const sections = useMemo(() => template.data?.schema.sections ?? [], [template.data]);
  const lng = i18n.language;
  const session = useSession();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [downloading, setDownloading] = useState(false);
  const maxDistance = session.tenant?.settings.gpsRules?.phoneToVehicleMaxM ?? DEFAULT_GPS_RULES.phoneToVehicleMaxM;
  // Fotos de todas las respuestas más la firma dibujada (la firma escrita no es un archivo)
  const photoCount = submission
    ? sections
        .flatMap((sec) => sec.questions)
        .reduce((n, q) => {
          const a = submission.answers[q.id];
          const signed = q.type === 'signature' && typeof a?.value === 'string' && !a.value.startsWith('typed:');
          return n + (a?.photoKeys?.length ?? 0) + (signed ? 1 : 0);
        }, 0)
    : 0;

  const downloadZip = async () => {
    if (!submission) return;
    setDownloading(true);
    try {
      const blob = await api.downloadSubmissionPhotos(submission.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `checklist-${plate}-${submission.start.timestampUtc.slice(0, 10)}.zip`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      toast(err instanceof ApiError && err.code === 'no_attachments' ? t('audit.noAttachments') : errorMessage(err), 'danger');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Dialog open={submission !== null} onOpenChange={(o) => !o && onClose()} title={t('audit.detailTitle', { vehicle: plate })} size="xl">
      {submission ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <SubmissionStatusBadge status={submission.status} />
            {submission.capturedOffline ? <Badge tone="info">{t('audit.offline')}</Badge> : null}
            {submission.phoneToVehicleDistanceM !== null ? (
              <Badge tone={maxDistance > 0 && submission.phoneToVehicleDistanceM > maxDistance ? 'warn' : 'neutral'}>
                {t('audit.distance')}: {t('audit.distanceValue', { m: submission.phoneToVehicleDistanceM })}
              </Badge>
            ) : null}
          </div>
          {photoCount ? (
            <Button variant="outline" size="sm" className="mt-4" disabled={downloading} onClick={() => void downloadZip()}>
              <Download aria-hidden="true" />
              {downloading ? t('audit.preparingZip') : t('audit.downloadZip', { count: photoCount })}
            </Button>
          ) : null}
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <GeoBlock title={t('audit.start')} fix={submission.start} />
            <GeoBlock title={t('audit.end')} fix={submission.end} />
          </div>
          <h3 className="mt-6 font-display text-xl font-semibold uppercase">{t('audit.answers')}</h3>
          {template.loading ? <Spinner /> : null}
          {sections.map((section) => (
            <section key={section.id} className="mt-4">
              <h4 className="border-b-2 border-ink pb-1 font-display text-lg font-semibold uppercase">{localized(section.title, lng)}</h4>
              <dl className="divide-y divide-line">
                {section.questions.map((q) => {
                  const a = submission.answers[q.id];
                  const label = localized(q.label, lng);
                  let value: React.ReactNode = '—';
                  if (q.type === 'boolean_tri' && a?.value) {
                    value = (
                      <Badge tone={a.value === 'PASS' ? 'ok' : a.value === 'FAIL' ? 'danger' : 'neutral'}>
                        {a.value === 'PASS' ? t('checklist.pass') : a.value === 'FAIL' ? t('checklist.fail') : t('checklist.na')}
                      </Badge>
                    );
                  } else if (q.type === 'signature' && typeof a?.value === 'string') {
                    value = a.value.startsWith('typed:') ? (
                      <span className="font-serif text-lg italic">{t('audit.typedSignature', { name: a.value.slice(6) })}</span>
                    ) : (
                      <EvidenceImage fileKey={a.value} alt={t('audit.signatureAlt')} className="h-20 w-48 bg-surface object-contain" />
                    );
                  } else if (a?.value !== undefined && a.value !== null && a.value !== '') value = String(a.value);
                  return (
                    <div key={q.id} className="grid gap-1 py-2 sm:grid-cols-[1fr_auto]">
                      <dt className="text-sm">
                        {label}
                        {q.isCritical ? <Badge tone="danger" className="ml-2">{t('checklist.critical')}</Badge> : null}
                      </dt>
                      <dd className="sm:text-right">{value}</dd>
                      {a?.comment ? <dd className="text-sm sm:col-span-2"><span className="font-semibold">{t('audit.comment')}:</span> {a.comment}</dd> : null}
                      {a?.photoKeys?.length ? (
                        <dd className="flex flex-wrap gap-2 sm:col-span-2">
                          {a.photoKeys.map((k, i) => (
                            <EvidenceImage key={k + i} fileKey={k} alt={`${t('audit.photoAlt', { label })} (${i + 1})`} className="h-24 w-32" />
                          ))}
                        </dd>
                      ) : null}
                    </div>
                  );
                })}
              </dl>
            </section>
          ))}
        </>
      ) : null}
    </Dialog>
  );
}

export function AuditPage() {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader title={t('audit.title')} subtitle={t('audit.subtitle')} />
      <SubmissionsTable />
    </>
  );
}
