import { checklistRulesOf } from '@contract/daily-requirement';
import { businessDays, calendarDays, endFromDays, LEAVE_KINDS } from '@leaves/leave-rules';
import { Camera, FileText, HeartPulse, ImagePlus, Palmtree, ShieldAlert, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { api, type LeaveExtraction, type LeaveKind, type User } from '@/lib/api';
import { hasNativeCamera } from '@/lib/device/camera';
import { prepareDocument, takeDocumentPhoto } from '@/lib/device/document-capture';
import { fullName } from '@/lib/format';
import { cn } from '@/lib/utils';
import { LeaveDays, useLeaveError } from './leave-ui';

const KIND_ICON = { VACATION: Palmtree, MEDICAL_LEAVE: HeartPulse } as const;
const todayIn = (tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());

interface Picked {
  key: string;
  name: string;
  kind: 'pdf' | 'image';
  preview: string | null;
}

type ReadState = 'idle' | 'reading' | LeaveExtraction['status'];

/**
 * Pedir vacaciones o subir una licencia médica. La licencia en PDF se lee y rellena las
 * fechas, los días y el folio; si es foto, se completa a mano (pedido de Luis). Con
 * `people`, un supervisor o el gerente registra la ausencia de otra persona y queda aprobada.
 */
export function LeaveRequestDialog({
  kind: initialKind,
  people,
  onClose,
  onDone,
}: {
  /** null = cerrado */
  kind: LeaveKind | null;
  /** Personas para registrar en su nombre (si viene, se muestra el selector) */
  people?: User[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const session = useSession();
  const toast = useToast();
  const errorMessage = useLeaveError();
  const tz = session.tenant?.timezone ?? 'UTC';
  const today = todayIn(tz);
  const holidays = useMemo(() => checklistRulesOf(session.tenant?.settings).holidays, [session.tenant]);
  const onBehalf = !!people;
  const fileInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);

  const [kind, setKind] = useState<LeaveKind>('VACATION');
  const [userId, setUserId] = useState('');
  const [startsOn, setStartsOn] = useState(today);
  const [endsOn, setEndsOn] = useState(today);
  const [days, setDays] = useState('');
  const [folio, setFolio] = useState('');
  const [note, setNote] = useState('');
  const [file, setFile] = useState<Picked | null>(null);
  const [read, setRead] = useState<ReadState>('idle');
  const [fileError, setFileError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!initialKind) return;
    setKind(initialKind);
    setUserId('');
    setStartsOn(today);
    setEndsOn(today);
    setDays('');
    setFolio('');
    setNote('');
    setFile(null);
    setRead('idle');
    setFileError(null);
    setError(null);
  }, [initialKind, today]);

  const close = () => {
    if (file?.preview) URL.revokeObjectURL(file.preview);
    onClose();
  };

  const validRange = startsOn && endsOn && endsOn >= startsOn;
  const medical = kind === 'MEDICAL_LEAVE';

  const setDaysAndEnd = (value: string, start = startsOn) => {
    setDays(value);
    const n = Number(value);
    if (start && Number.isInteger(n) && n >= 1 && n <= 366) setEndsOn(endFromDays(start, n));
  };
  const setEnd = (value: string) => {
    setEndsOn(value);
    if (medical && startsOn && value >= startsOn) setDays(String(calendarDays(startsOn, value)));
  };
  const setStart = (value: string) => {
    setStartsOn(value);
    if (medical && days) setDaysAndEnd(days, value);
    else if (value > endsOn) setEndsOn(value);
  };

  const pick = async (blob: Blob | undefined) => {
    if (!blob) return;
    setFileError(null);
    if (!['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'].includes(blob.type)) {
      setFileError(t('leaves.form.badType'));
      return;
    }
    const prepared = await prepareDocument(blob);
    if (prepared.issues.includes('too_small')) {
      setFileError(t('leaves.form.tooSmall', { width: prepared.width ?? 0, height: prepared.height ?? 0 }));
      return;
    }
    setRead('reading');
    try {
      const { key } = await api.uploadFile(prepared.file, 'DOCUMENT');
      setFile({ key, name: blob instanceof File ? blob.name : 'licencia.jpg', kind: prepared.kind, preview: prepared.kind === 'image' ? URL.createObjectURL(prepared.file) : null });
      const ex = await api.extractLeave(key);
      setRead(ex.status);
      if (ex.startsOn) setStartsOn(ex.startsOn);
      if (ex.endsOn) setEndsOn(ex.endsOn);
      if (ex.days) setDays(String(ex.days));
      else if (ex.startsOn && ex.endsOn) setDays(String(calendarDays(ex.startsOn, ex.endsOn)));
      if (ex.folio) setFolio(ex.folio);
    } catch (e) {
      setRead('idle');
      setFileError(errorMessage(e));
    }
  };

  const removeFile = () => {
    if (file?.preview) URL.revokeObjectURL(file.preview);
    setFile(null);
    setRead('idle');
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (medical && !file) {
      setFileError(t('leaves.form.needFile'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.createLeave({ kind, startsOn, endsOn, fileKey: file?.key ?? null, folio: folio.trim() || null, note: note.trim() || null, userId: onBehalf ? userId : null });
      toast(onBehalf ? t('leaves.form.registered') : t('leaves.form.sent'));
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const readMessage =
    read === 'EXTRACTED' ? (
      <Callout tone="ok">{t('leaves.form.autofilled')}</Callout>
    ) : read === 'PARTIAL' ? (
      <Callout tone="warn">{t('leaves.form.partial')}</Callout>
    ) : read === 'MANUAL' ? (
      <Callout tone="info">{t('leaves.form.manualImage')}</Callout>
    ) : read === 'FAILED' ? (
      <Callout tone="warn">{t('leaves.form.manualFailed')}</Callout>
    ) : null;

  const title = onBehalf ? t('leaves.form.titleOnBehalf') : medical ? t('leaves.form.titleMedical') : t('leaves.form.titleVacation');
  const reviewHint = onBehalf ? t('leaves.form.onBehalfHint') : t(`leaves.form.reviewBy.${session.user.role === 'SUBADMIN' ? 'SUBADMIN' : 'WORKER'}`);

  return (
    <Dialog
      open={initialKind !== null}
      onOpenChange={(o) => !o && close()}
      size="lg"
      title={title}
      footer={
        <>
          <Button variant="outline" onClick={close}>{t('common.cancel')}</Button>
          <Button type="submit" form="leave-form" disabled={busy || read === 'reading'}>
            {busy ? t('leaves.form.sending') : onBehalf ? t('leaves.form.submitOnBehalf') : t('leaves.form.submit')}
          </Button>
        </>
      }
    >
      <form id="leave-form" onSubmit={submit} className="flex flex-col gap-4">
        {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}

        {onBehalf ? (
          <>
            <Field label={t('leaves.form.person')} required>
              {(p) => (
                <Select {...p} required value={userId} onChange={(e) => setUserId(e.target.value)}>
                  <option value="">{t('leaves.form.pick')}</option>
                  {people!.map((u) => (
                    <option key={u.id} value={u.id}>
                      {fullName(u)} · {t(`enums.role.${u.role}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-sm font-semibold">{t('leaves.form.kindLabel')}</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {LEAVE_KINDS.map((k) => {
                  const Icon = KIND_ICON[k];
                  return (
                    <label key={k} className={cn('flex min-h-11 cursor-pointer items-center gap-3 rounded-md border-2 px-3 py-2', kind === k ? 'border-ink bg-sunken' : 'border-line')}>
                      <input type="radio" name="leave-kind" className="size-5 accent-[var(--color-ink)]" checked={kind === k} onChange={() => setKind(k)} />
                      <Icon aria-hidden="true" className="size-5" />
                      <span className="font-semibold">{t(`leaves.kind.${k}`)}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          </>
        ) : null}

        {medical ? (
          <section aria-labelledby="leave-file" className="grid gap-2">
            <h3 id="leave-file" className="font-semibold">{t('leaves.form.fileTitle')}</h3>
            <p className="text-sm text-ink-muted">{t('leaves.form.fileHelp')}</p>
            {file ? (
              <div className="flex items-center gap-3 rounded-md border border-line bg-surface p-2">
                {file.preview ? (
                  <img src={file.preview} alt="" className="size-16 rounded object-cover" />
                ) : (
                  <FileText aria-hidden="true" className="size-10 text-ink-muted" />
                )}
                <span className="min-w-0 flex-1 truncate text-sm">{file.name}</span>
                <Button variant="ghost" size="icon" aria-label={t('leaves.form.removeFile')} onClick={removeFile}>
                  <X aria-hidden="true" />
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {hasNativeCamera() ? (
                  <Button variant="outline" disabled={read === 'reading'} onClick={async () => void pick((await takeDocumentPhoto()) ?? undefined)}>
                    <Camera aria-hidden="true" />
                    {t('leaves.form.takePhoto')}
                  </Button>
                ) : (
                  <>
                    <input ref={cameraInput} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
                    <Button variant="outline" disabled={read === 'reading'} onClick={() => cameraInput.current?.click()}>
                      <Camera aria-hidden="true" />
                      {t('leaves.form.takePhoto')}
                    </Button>
                  </>
                )}
                <input ref={fileInput} type="file" accept="application/pdf,.pdf,image/jpeg,image/png" className="sr-only" tabIndex={-1} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
                <Button variant="outline" disabled={read === 'reading'} onClick={() => fileInput.current?.click()}>
                  <ImagePlus aria-hidden="true" />
                  {t('leaves.form.pickFile')}
                </Button>
              </div>
            )}
            {read === 'reading' ? <p role="status" className="text-sm text-ink-muted">{t('leaves.form.reading')}</p> : null}
            {fileError ? <Callout tone="danger" role="alert">{fileError}</Callout> : null}
            {readMessage}
          </section>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('leaves.form.startsOn')} required>
            {(p) => <Input {...p} type="date" required min={!onBehalf && !medical ? today : undefined} value={startsOn} onChange={(e) => setStart(e.target.value)} />}
          </Field>
          {medical ? (
            <Field label={t('leaves.form.days')} hint={t('leaves.form.daysHint')}>
              {(p) => <Input {...p} type="number" inputMode="numeric" min={1} max={184} value={days} onChange={(e) => setDaysAndEnd(e.target.value)} />}
            </Field>
          ) : null}
          <Field label={t('leaves.form.endsOn')} required>
            {(p) => <Input {...p} type="date" required min={startsOn} value={endsOn} onChange={(e) => setEnd(e.target.value)} />}
          </Field>
          {medical ? (
            <Field label={t('leaves.form.folio')}>
              {(p) => <Input {...p} maxLength={40} value={folio} onChange={(e) => setFolio(e.target.value)} />}
            </Field>
          ) : null}
        </div>
        {validRange ? <LeaveDays days={calendarDays(startsOn, endsOn)} business={businessDays(startsOn, endsOn, holidays)} /> : null}
        <Field label={t('leaves.form.note')}>
          {(p) => <Input {...p} maxLength={500} placeholder={medical ? undefined : t('leaves.form.notePlaceholder')} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        {medical ? (
          <p className="flex items-start gap-2 text-sm text-ink-muted">
            <ShieldAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {t('leaves.form.privacy')}
          </p>
        ) : null}
        <p className="text-sm text-ink-muted">{reviewHint}</p>
      </form>
    </Dialog>
  );
}
