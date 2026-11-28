import { dueDateMismatch, regimeFor, suggestDueDate, type RenewableDocumentType } from '@documents/prt-rules';
import { Camera, FileText, ImagePlus, Lightbulb, TriangleAlert, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { api, type Vehicle } from '@/lib/api';
import { hasNativeCamera } from '@/lib/device/camera';
import { prepareDocument, takeDocumentPhoto, type PreparedDocument } from '@/lib/device/document-capture';
import { formatDate } from '@/lib/format';
import { MONTHS_ES_INDEX, useDocumentContext, useDocumentError } from './doc-ui';

const MAX_FILES = 3;

interface Picked extends PreparedDocument {
  id: string;
  preview: string | null;
  name: string;
}

/**
 * El conductor sube el certificado renovado: PDF de la planta (lo más claro) o foto del
 * papel a alta resolución, con control de tamaño y nitidez antes de enviar. La fecha de
 * vencimiento se propone según la patente y la periodicidad del vehículo; manda la que dice
 * el certificado, y el supervisor la verifica al aprobar.
 */
export function RenewalUploadDialog({
  vehicle,
  type,
  onClose,
  onDone,
}: {
  vehicle: Pick<Vehicle, 'id' | 'identifier' | 'type' | 'inspectionRegime' | 'emissionsRegime'> | null;
  type: RenewableDocumentType | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const errorMessage = useDocumentError();
  const { rules, today, tenant } = useDocumentContext();
  const cameraId = useId();
  const fileId = useId();
  const cameraInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<Picked[]>([]);
  const [issuedAt, setIssuedAt] = useState(today);
  const [expiresAt, setExpiresAt] = useState('');
  const [expiresTouched, setExpiresTouched] = useState(false);
  const [number, setNumber] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pickButton = useRef<HTMLButtonElement>(null);
  const [rejectedPick, setRejectedPick] = useState<string | null>(null);
  const open = vehicle !== null && type !== null;

  const suggestion = useMemo(() => {
    if (!vehicle || (type !== 'TECHNICAL_INSPECTION' && type !== 'EMISSIONS') || !issuedAt) return null;
    const v = { identifier: vehicle.identifier, type: vehicle.type, inspectionRegime: vehicle.inspectionRegime ?? null, emissionsRegime: vehicle.emissionsRegime ?? null };
    return suggestDueDate({ regime: regimeFor(v, type, rules), identifier: vehicle.identifier, inspectedOn: issuedAt });
  }, [vehicle, type, issuedAt, rules]);

  // Propone el vencimiento sugerido mientras el conductor no lo haya escrito a mano.
  useEffect(() => {
    if (!expiresTouched) setExpiresAt(suggestion?.dueOn ?? '');
  }, [suggestion, expiresTouched]);

  const reset = () => {
    files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
    setFiles([]);
    setIssuedAt(today);
    setExpiresAt('');
    setExpiresTouched(false);
    setNumber('');
    setError(null);
    setRejectedPick(null);
  };
  const close = () => {
    reset();
    onClose();
  };

  const add = async (blobs: Blob[]) => {
    setRejectedPick(null);
    const room = MAX_FILES - files.length;
    const out: Picked[] = [];
    for (const blob of blobs.slice(0, room)) {
      if (!['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'].includes(blob.type)) {
        setRejectedPick(t('documents.upload.badType'));
        continue;
      }
      const prepared = await prepareDocument(blob);
      if (prepared.issues.includes('too_small')) {
        setRejectedPick(t('documents.upload.tooSmall', { width: prepared.width ?? 0, height: prepared.height ?? 0 }));
        continue;
      }
      out.push({ ...prepared, id: crypto.randomUUID(), preview: prepared.kind === 'image' ? URL.createObjectURL(prepared.file) : null, name: blob instanceof File ? blob.name : 'foto.jpg' });
    }
    if (out.length) setFiles((f) => [...f, ...out]);
  };

  const remove = (id: string) =>
    setFiles((list) => {
      const f = list.find((x) => x.id === id);
      if (f?.preview) URL.revokeObjectURL(f.preview);
      return list.filter((x) => x.id !== id);
    });

  const mismatch = !!expiresAt && dueDateMismatch(expiresAt, suggestion?.dueOn ?? null);
  const blurry = files.some((f) => f.issues.includes('blurry'));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!vehicle || !type) return;
    if (!files.length) {
      setRejectedPick(t('documents.upload.needFile'));
      pickButton.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // PDF primero: es lo que el supervisor abre por defecto.
      const ordered = [...files].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'pdf' ? -1 : 1));
      const keys: string[] = [];
      for (const f of ordered) keys.push((await api.uploadFile(f.file, 'DOCUMENT')).key);
      await api.createRenewal({ vehicleId: vehicle.id, type, fileKeys: keys, issuedAt, expiresAt, number: number.trim() || null });
      toast(t('documents.upload.sent'));
      reset();
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const basis = suggestion?.dueOn
    ? suggestion.basis === 'PLATE_CALENDAR'
      ? t('documents.upload.suggestedPlate', {
          date: formatDate(suggestion.dueOn, i18n.language, 'UTC'),
          digit: vehicle?.identifier.replace(/\D/g, '').at(-1) ?? '',
          month: MONTHS_ES_INDEX(suggestion.plateMonth!, i18n.language),
          regime: t(`documents.regime.${suggestion.regime}`),
        })
      : t('documents.upload.suggestedPeriod', { date: formatDate(suggestion.dueOn, i18n.language, 'UTC'), regime: t(`documents.regime.${suggestion.regime}`) })
    : null;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && close()}
      size="lg"
      title={type ? t('documents.upload.title', { doc: t(`enums.docType.${type}`) }) : ''}
      description={vehicle ? t('documents.upload.subtitle', { vehicle: vehicle.identifier, label: tenant?.vehicleIdentifierLabel ?? 'Patente' }) : undefined}
      footer={
        <>
          <Button variant="outline" onClick={close}>{t('common.cancel')}</Button>
          <Button type="submit" form="renewal-form" disabled={busy}>
            {busy ? t('documents.upload.sending') : t('documents.upload.submit')}
          </Button>
        </>
      }
    >
      <form id="renewal-form" onSubmit={submit} className="flex flex-col gap-4">
        {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
        <Callout tone="info">
          <span className="flex items-start gap-2">
            <Lightbulb aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>{t('documents.upload.tips')}</span>
          </span>
        </Callout>

        <section aria-labelledby="renewal-files">
          <h3 id="renewal-files" className="mb-2 font-semibold">{t('documents.upload.filesTitle', { max: MAX_FILES })}</h3>
          {files.length ? (
            <ul className="mb-3 grid gap-2 sm:grid-cols-3">
              {files.map((f, i) => (
                <li key={f.id} className="relative overflow-hidden rounded-md border border-line bg-surface">
                  {f.preview ? (
                    <img src={f.preview} alt={t('documents.upload.fileAlt', { n: i + 1 })} className="h-32 w-full object-cover" />
                  ) : (
                    <div className="flex h-32 flex-col items-center justify-center gap-1 text-ink-muted">
                      <FileText aria-hidden="true" className="size-10" />
                      <span className="max-w-full truncate px-2 text-xs">{f.name}</span>
                    </div>
                  )}
                  <div className="border-t border-line px-2 py-1 text-xs">
                    {f.kind === 'pdf' ? 'PDF' : `${f.width} × ${f.height} px`}
                    {f.issues.includes('blurry') ? <span className="ml-1 font-semibold text-warn">· {t('documents.upload.blurryShort')}</span> : null}
                  </div>
                  <Button variant="dark" size="icon" className="absolute right-1 top-1 size-9 rounded-full" aria-label={t('documents.upload.removeFile', { n: i + 1 })} onClick={() => remove(f.id)}>
                    <X aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          {rejectedPick ? <Callout tone="danger" role="alert" className="mb-3">{rejectedPick}</Callout> : null}
          {blurry ? (
            <Callout tone="warn" className="mb-3">
              <span className="flex items-start gap-2">
                <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span>{t('documents.upload.blurry')}</span>
              </span>
            </Callout>
          ) : null}
          {files.length < MAX_FILES ? (
            <div className="flex flex-wrap gap-2">
              {hasNativeCamera() ? (
                <Button variant="outline" onClick={async () => { const b = await takeDocumentPhoto(); if (b) await add([b]); }}>
                  <Camera aria-hidden="true" />
                  {t('documents.upload.takePhoto')}
                </Button>
              ) : (
                <>
                  <input ref={cameraInput} id={cameraId} type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ''; }} />
                  <Button variant="outline" onClick={() => cameraInput.current?.click()}>
                    <Camera aria-hidden="true" />
                    {t('documents.upload.takePhoto')}
                  </Button>
                </>
              )}
              <input ref={fileInput} id={fileId} type="file" accept="application/pdf,.pdf,image/jpeg,image/png" multiple className="sr-only" onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ''; }} />
              <Button ref={pickButton} variant="outline" onClick={() => fileInput.current?.click()}>
                <ImagePlus aria-hidden="true" />
                {t('documents.upload.pickFile')}
              </Button>
            </div>
          ) : null}
        </section>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('documents.upload.issuedAt')} hint={t('documents.upload.issuedAtHint')} required>
            {(p) => <Input {...p} type="date" required max={today} value={issuedAt} onChange={(e) => setIssuedAt(e.target.value)} />}
          </Field>
          <Field label={t('documents.upload.expiresAt')} hint={basis ?? t('documents.upload.expiresAtHint')} required>
            {(p) => (
              <Input
                {...p}
                type="date"
                required
                min={today}
                value={expiresAt}
                onChange={(e) => {
                  setExpiresTouched(true);
                  setExpiresAt(e.target.value);
                }}
              />
            )}
          </Field>
          <Field label={t('documents.upload.number')} hint={t('documents.upload.numberHint')}>
            {(p) => <Input {...p} value={number} maxLength={80} onChange={(e) => setNumber(e.target.value)} />}
          </Field>
        </div>
        {mismatch ? <Callout tone="warn">{t('documents.upload.mismatch', { date: formatDate(suggestion!.dueOn!, i18n.language, 'UTC') })}</Callout> : null}
        <p className="text-sm text-ink-muted">{t('documents.upload.reviewNote')}</p>
      </form>
    </Dialog>
  );
}
