import { ArrowLeft, ArrowRight, CheckCircle2, CloudOff, Crosshair, MapPin, OctagonAlert, RotateCw, Send, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { useSession } from '@/auth/auth-context';
import { QuestionField, questionDomId } from '@/components/checklist/question-field';
import { Plate } from '@/components/domain/plate';
import { Button, buttonVariants } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Spinner } from '@/components/ui/misc';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, ApiError, type GeoFix, type SubmitChecklistInput } from '@/lib/api';
import { captureFix, GeoError } from '@/lib/device/geolocation';
import { completion, evaluateSubmission, validateAnswers, type AnswerError } from '@/lib/checklist/rules';
import type { Answer, AnswerMap } from '@/lib/checklist/types';
import { DEFAULT_REGIONAL, localized } from '@/lib/format';
import { isLocalKey, missingLocalFiles, submitOrQueue } from '@/lib/offline/outbox';
import { kv } from '@/lib/storage';
import { cn } from '@/lib/utils';
import { SkipLink } from '@/components/layout/skip-link';

type Result = { kind: 'sent'; status: string } | { kind: 'queued'; critical: boolean };
interface Draft {
  clientSubmissionId: string;
  answers: AnswerMap;
  start: GeoFix | null;
  step: number;
}

/**
 * Ejecución del checklist por el conductor, paso a paso:
 *   0) ubicación de inicio (obligatoria) → 1..N) una sección por paso → revisión y envío.
 * El borrador se guarda en el dispositivo en cada cambio (sobrevive a cierres de la app) y el
 * envío pasa por la cola offline: sin señal queda guardado y se sincroniza solo.
 */
export function ChecklistRunPage() {
  const { t, i18n } = useTranslation();
  const { vehicleId = '' } = useParams();
  const session = useSession();
  const errorMessage = useErrorMessage();
  const regional = session.tenant ?? DEFAULT_REGIONAL;
  const lng = i18n.language;
  const draftKey = `cf_draft_${vehicleId}`;

  const home = useResource(() => api.getWorkerHome(), []);
  const vehicle = home.data?.vehicles.find((v) => v.id === vehicleId);
  const template = vehicle?.template ?? null;

  const [draft, setDraft] = useState<Draft | null>(null);
  const [gps, setGps] = useState<'idle' | 'capturing' | 'ok' | 'denied' | 'unavailable' | 'timeout'>('idle');
  const [gpsCached, setGpsCached] = useState(false);
  const [touched, setTouched] = useState<Set<number>>(new Set());
  const [raw, setRaw] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const stepHeading = useRef<HTMLHeadingElement>(null);

  // Restaurar borrador o crear uno nuevo
  useEffect(() => {
    void kv.get<Draft>(draftKey).then((saved) => setDraft(saved ?? { clientSubmissionId: crypto.randomUUID(), answers: {}, start: null, step: 0 }));
  }, [draftKey]);
  useEffect(() => {
    if (draft && !result) void kv.set(draftKey, draft);
  }, [draft, draftKey, result]);

  const getStart = useCallback(async () => {
    setGps('capturing');
    try {
      const fix = await captureFix();
      setGpsCached(fix.cached);
      const { cached: _c, ...clean } = fix;
      setDraft((d) => (d ? { ...d, start: clean } : d));
      setGps('ok');
    } catch (e) {
      setGps(e instanceof GeoError ? e.code : 'unavailable');
    }
  }, []);

  useEffect(() => {
    if (draft && !draft.start && gps === 'idle') void getStart();
    if (draft?.start && gps === 'idle') setGps('ok');
  }, [draft, gps, getStart]);

  const sections = template?.schema.sections ?? [];
  const totalSteps = sections.length + 2; // ubicación + secciones + revisión
  const step = draft?.step ?? 0;
  const ctx = useMemo(() => ({ lastOdometerKm: vehicle?.lastOdometerKm ?? 0 }), [vehicle]);
  const errors = useMemo<Record<string, AnswerError>>(() => (template && draft ? validateAnswers(template.schema, draft.answers, ctx) : {}), [template, draft, ctx]);
  const evaluation = useMemo(() => (template && draft ? evaluateSubmission(template.schema, draft.answers) : null), [template, draft]);
  const progress = template && draft ? completion(template.schema, draft.answers, ctx) : 0;

  const goTo = (next: number) => {
    setDraft((d) => (d ? { ...d, step: next } : d));
    requestAnimationFrame(() => {
      window.scrollTo({ top: 0 });
      stepHeading.current?.focus();
    });
  };

  const sectionErrors = (s: number) => sections[s]?.questions.filter((q) => errors[q.id]) ?? [];

  const next = () => {
    if (step >= 1 && step <= sections.length) {
      const idx = step - 1;
      setTouched((tt) => new Set(tt).add(idx));
      const bad = sectionErrors(idx);
      if (bad.length) {
        document.getElementById(questionDomId(bad[0]!.id))?.focus();
        return;
      }
    }
    goTo(step + 1);
  };

  const setAnswer = (qid: string, answer: Answer) => setDraft((d) => (d ? { ...d, answers: { ...d.answers, [qid]: answer } } : d));

  /**
   * Una foto del borrador ya no está en el dispositivo (el navegador la borró, o se usó en
   * otro envío): se quita de la respuesta y se lleva al conductor a esa pregunta para que la
   * vuelva a tomar, en vez de dejarlo con un error sin salida.
   */
  const dropMissingPhotos = async () => {
    if (!draft) return;
    const keys = Object.values(draft.answers).flatMap((a) => [...(a.photoKeys ?? []), ...(typeof a.value === 'string' ? [a.value] : [])]).filter(isLocalKey);
    const missing = new Set(await missingLocalFiles(keys));
    const answers: AnswerMap = {};
    const affected: string[] = [];
    for (const [qid, a] of Object.entries(draft.answers)) {
      const photos = a.photoKeys?.filter((k) => !missing.has(k));
      const lostValue = typeof a.value === 'string' && missing.has(a.value);
      if ((a.photoKeys && photos!.length !== a.photoKeys.length) || lostValue) affected.push(qid);
      answers[qid] = { ...a, ...(a.photoKeys ? { photoKeys: photos } : {}), ...(lostValue ? { value: null } : {}) };
    }
    setDraft({ ...draft, answers });
    setTouched(new Set(sections.map((_, i) => i)));
    setSubmitError(t('checklist.retakePhoto'));
    const idx = sections.findIndex((sec) => sec.questions.some((q) => affected.includes(q.id)));
    if (idx >= 0) goTo(idx + 1);
  };

  const submit = async () => {
    if (!template || !vehicle || !draft?.start) return;
    const allBad = sections.map((_, i) => i).filter((i) => sectionErrors(i).length);
    if (allBad.length) {
      setTouched(new Set(sections.map((_, i) => i)));
      goTo(allBad[0]! + 1);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      let end: GeoFix;
      try {
        const { cached: _c, ...fix } = await captureFix();
        end = fix;
      } catch {
        end = { ...draft.start, timestampUtc: new Date().toISOString() };
      }
      if (navigator.onLine) {
        const [startAddr, endAddr] = await Promise.all([api.reverseGeocode(draft.start.latitude, draft.start.longitude), api.reverseGeocode(end.latitude, end.longitude)]);
        draft.start.address = startAddr;
        end.address = endAddr;
      }
      const payload: SubmitChecklistInput = {
        clientSubmissionId: draft.clientSubmissionId,
        templateId: template.id,
        templateVersion: template.version,
        vehicleId: vehicle.id,
        kind: 'PRE_TRIP',
        answers: draft.answers,
        start: draft.start,
        end,
        capturedOffline: !navigator.onLine,
        deviceInfo: { platform: navigator.userAgent.includes('Android') ? 'android' : /iPhone|iPad/.test(navigator.userAgent) ? 'ios' : 'web', appVersion: '0.1.0' },
      };
      const outcome = await submitOrQueue(api, {
        id: draft.clientSubmissionId,
        kind: 'checklist',
        payload,
        summary: { vehicleIdentifier: vehicle.identifier, title: template.name },
      });
      await kv.remove(draftKey);
      setResult(outcome.status === 'sent' ? { kind: 'sent', status: outcome.result?.submission.status ?? 'APPROVED' } : { kind: 'queued', critical: (evaluation?.criticalFailCount ?? 0) > 0 });
      requestAnimationFrame(() => stepHeading.current?.focus());
    } catch (e) {
      if (e instanceof ApiError && e.code === 'local_file_missing') {
        await dropMissingPhotos();
        return;
      }
      setSubmitError(errorMessage(e));
      if (e instanceof ApiError && e.code === 'invalid_answers') setTouched(new Set(sections.map((_, i) => i)));
    } finally {
      setSubmitting(false);
    }
  };

  // --- Render ------------------------------------------------------------------------------
  if (home.loading || !draft) return <Shell><Spinner /></Shell>;
  if (home.error) return <Shell><Callout tone="danger" role="alert">{errorMessage(home.error)}</Callout></Shell>;
  if (!vehicle) return <Shell><Callout tone="warn">{t('errors.vehicle_not_assigned')}</Callout></Shell>;
  if (!result && (vehicle.status === 'MAINTENANCE_REQUIRED' || vehicle.status === 'IN_MAINTENANCE' || vehicle.status === 'OUT_OF_SERVICE'))
    return <Shell plate={vehicle.identifier}><Callout tone="danger" role="alert">{t('worker.blocked')}</Callout></Shell>;
  if (!result && home.data?.activeTrip) return <Shell plate={vehicle.identifier}><Callout tone="warn">{t('worker.otherTripActive')}</Callout></Shell>;
  if (!template) return <Shell plate={vehicle.identifier}><Callout tone="warn">{t('worker.noTemplate')}</Callout></Shell>;

  if (result) {
    const tone = result.kind === 'queued' ? (result.critical ? 'danger' : 'warn') : result.status === 'REJECTED_CRITICAL' ? 'danger' : result.status === 'APPROVED_WITH_OBSERVATIONS' ? 'warn' : 'ok';
    const Icon = result.kind === 'queued' ? CloudOff : tone === 'danger' ? OctagonAlert : tone === 'warn' ? TriangleAlert : CheckCircle2;
    const message =
      result.kind === 'queued'
        ? result.critical
          ? t('checklist.resultQueuedCritical')
          : t('checklist.resultQueued')
        : result.status === 'REJECTED_CRITICAL'
          ? t('checklist.resultRejected')
          : result.status === 'APPROVED_WITH_OBSERVATIONS'
            ? t('checklist.resultObservations')
            : t('checklist.resultApproved');
    return (
      <Shell plate={vehicle.identifier}>
        <div className={cn('overflow-hidden rounded-lg border-2 bg-surface text-center', tone === 'danger' ? 'border-danger' : tone === 'warn' ? 'border-warn' : 'border-ok')}>
          {tone === 'danger' ? <div aria-hidden="true" className="hazard-stripes h-3" /> : null}
          <div className="px-6 py-10">
            <Icon aria-hidden="true" className={cn('mx-auto size-16', tone === 'danger' ? 'text-danger' : tone === 'warn' ? 'text-warn' : 'text-ok')} />
            <div role="status">
              <h1 ref={stepHeading} tabIndex={-1} className="mx-auto mt-4 max-w-lg font-sans text-xl font-bold normal-case tracking-normal outline-none">
                {message}
              </h1>
            </div>
            <Link to="/driver" className={cn(buttonVariants({ size: 'lg' }), 'mt-8')}>
              {t('checklist.backHome')}
            </Link>
          </div>
        </div>
      </Shell>
    );
  }

  const stepLabel = step === 0 ? t('checklist.stepLocation') : step <= sections.length ? localized(sections[step - 1]!.title, lng, session.tenant?.defaultLocale) : t('checklist.stepReview');

  return (
    <Shell plate={vehicle.identifier}>
      {/* Progreso */}
      <div className="mb-5">
        <div className="flex items-center justify-between text-sm font-semibold">
          <span>{t('checklist.sectionOf', { current: step + 1, total: totalSteps })}</span>
          <span>{t('checklist.progress', { percent: Math.round(progress * 100) })}</span>
        </div>
        <div className="mt-1 h-3 overflow-hidden rounded-full bg-sunken" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} aria-label={t('checklist.progress', { percent: Math.round(progress * 100) })}>
          <div className="h-full bg-signal transition-[width]" style={{ width: `${progress * 100}%` }} />
        </div>
      </div>

      <h1 ref={stepHeading} tabIndex={-1} className="mb-4 font-display text-3xl font-bold uppercase tracking-wide outline-none">
        {stepLabel}
      </h1>
      {submitError && step >= 1 && step <= sections.length ? (
        <Callout tone="danger" role="alert" className="mb-4">
          {submitError}
        </Callout>
      ) : null}

      {step === 0 ? (
        <div className="rounded-lg border border-line bg-surface p-5">
          <p className="text-ink-muted">{t('checklist.gpsHelp')}</p>
          <div className="mt-4" aria-live="polite">
            {gps === 'capturing' ? (
              <p className="flex items-center gap-2 font-semibold">
                <Crosshair aria-hidden="true" className="size-5 animate-pulse" />
                {t('checklist.gpsCapturing')}
              </p>
            ) : gps === 'ok' && draft.start ? (
              <div>
                <p className="flex items-center gap-2 font-semibold text-ok">
                  <MapPin aria-hidden="true" className="size-5" />
                  {t('checklist.gpsCaptured', { m: draft.start.accuracyM })}
                </p>
                <p className="mt-1 font-mono text-sm text-ink-muted">
                  {draft.start.latitude.toFixed(5)}, {draft.start.longitude.toFixed(5)} · {draft.start.timezone}
                </p>
                {gpsCached ? <p className="mt-1 text-sm text-warn">{t('checklist.gpsCached')}</p> : null}
              </div>
            ) : gps === 'denied' || gps === 'unavailable' || gps === 'timeout' ? (
              <Callout tone="danger" role="alert">
                {gps === 'denied' ? t('checklist.gpsDenied') : gps === 'timeout' ? t('checklist.gpsTimeout') : t('checklist.gpsUnavailable')}
              </Callout>
            ) : null}
          </div>
          {gps !== 'capturing' ? (
            <Button variant="outline" className="mt-4" onClick={() => void getStart()}>
              <RotateCw aria-hidden="true" />
              {t('common.retry')}
            </Button>
          ) : null}
        </div>
      ) : step <= sections.length ? (
        <div className="flex flex-col gap-3">
          {sections[step - 1]!.questions.map((q) => (
            <QuestionField
              key={q.id}
              question={q}
              answer={draft.answers[q.id]}
              onChange={(a) => setAnswer(q.id, a)}
              error={errors[q.id] ?? null}
              showError={touched.has(step - 1)}
              regional={regional}
              lastOdometerKm={vehicle.lastOdometerKm}
              raw={raw[q.id]}
              onRaw={(v) => setRaw((r) => ({ ...r, [q.id]: v }))}
            />
          ))}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {Object.keys(errors).length ? (
            <Callout tone="warn" title={t('checklist.fixErrors', { count: Object.keys(errors).length })}>
              <Button
                variant="link"
                onClick={() => {
                  const first = sections.findIndex((_, i) => sectionErrors(i).length);
                  setTouched(new Set(sections.map((_, i) => i)));
                  goTo(first + 1);
                }}
              >
                {t('checklist.goToError')}
              </Button>
            </Callout>
          ) : null}
          {evaluation && evaluation.criticalFailCount > 0 ? (
            <Callout tone="danger" role="alert" title={t('checklist.criticalWarningTitle')}>
              {t('checklist.criticalWarning', { count: evaluation.criticalFailCount })}
            </Callout>
          ) : null}
          {evaluation && evaluation.nonCompliantCount - evaluation.criticalFailCount > 0 ? (
            <Callout tone="warn">{t('checklist.observations', { count: evaluation.nonCompliantCount - evaluation.criticalFailCount })}</Callout>
          ) : null}
          {evaluation && evaluation.nonCompliantCount === 0 && !Object.keys(errors).length ? <Callout tone="ok">{t('checklist.allGood')}</Callout> : null}
          {!navigator.onLine ? <Callout tone="info">{t('layout.offline')}</Callout> : null}
          {submitError ? <Callout tone="danger" role="alert">{submitError}</Callout> : null}
        </div>
      )}

      {/* Navegación del asistente */}
      <div className="sticky bottom-0 -mx-4 mt-6 flex justify-between gap-3 border-t border-line bg-paper/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur sm:mx-0 sm:rounded-lg sm:border">
        <Button variant="outline" size="lg" onClick={() => goTo(step - 1)} disabled={step === 0 || submitting}>
          <ArrowLeft aria-hidden="true" />
          {t('common.previous')}
        </Button>
        {step < totalSteps - 1 ? (
          <Button size="lg" onClick={next} disabled={step === 0 && !draft.start}>
            {t('common.next')}
            <ArrowRight aria-hidden="true" />
          </Button>
        ) : (
          <Button size="lg" variant={evaluation?.criticalFailCount ? 'danger' : 'primary'} onClick={() => void submit()} disabled={submitting}>
            <Send aria-hidden="true" />
            {submitting ? t('checklist.submitting') : t('checklist.submit')}
          </Button>
        )}
      </div>
    </Shell>
  );
}

/** Marco de pantalla completa (modo foco) para el checklist en terreno. */
function Shell({ children, plate }: { children: React.ReactNode; plate?: string }) {
  const { t } = useTranslation();
  return (
    <div className="min-h-dvh">
      <SkipLink />
      <header className="on-dark sticky top-0 z-30 bg-asphalt pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-3 px-4 py-2">
          <Link to="/driver" className={cn(buttonVariants({ variant: 'nav', size: 'sm' }), 'no-underline')}>
            <ArrowLeft aria-hidden="true" />
            {t('checklist.backHome')}
          </Link>
          {plate ? <Plate>{plate}</Plate> : null}
        </div>
        <div aria-hidden="true" className="hazard-stripes h-1.5" />
      </header>
      <main id="main" tabIndex={-1} className="mx-auto max-w-2xl px-4 py-6 outline-none">
        {children}
      </main>
    </div>
  );
}
