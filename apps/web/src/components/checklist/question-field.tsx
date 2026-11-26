import { ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Input, Textarea } from '@/components/ui/input';
import type { Tenant } from '@/lib/api';
import type { AnswerError } from '@/lib/checklist/rules';
import type { Answer, ChecklistQuestion, TriStateValue } from '@/lib/checklist/types';
import { formatDistance, kmToUnit, litersToUnit, localized, unitToKm, unitToLiters } from '@/lib/format';
import { cn } from '@/lib/utils';
import { PhotoCapture } from './photo-capture';
import { SignaturePad } from './signature-pad';
import { TriStateField } from './tri-state';

interface Props {
  question: ChecklistQuestion;
  answer: Answer | undefined;
  onChange: (answer: Answer) => void;
  error: AnswerError | null;
  showError: boolean;
  regional: Pick<Tenant, 'distanceUnit' | 'volumeUnit' | 'timezone'>;
  lastOdometerKm: number;
  /** Texto crudo del input numérico (para no perder decimales al convertir unidades). */
  raw?: string;
  onRaw?: (raw: string) => void;
}

export const questionDomId = (id: string) => `q-${id}`;

/** Renderiza una pregunta del checklist según su tipo, con la regla de evidencia condicional. */
export function QuestionField({ question, answer, onChange, error, showError, regional, lastOdometerKm, raw, onRaw }: Props) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const id = questionDomId(question.id);
  const label = localized(question.label, lng);
  const help = localized(question.help, lng);
  const errText = showError && error ? t(`checklist.errors.${error}`) : null;
  const errId = `${id}-error`;
  const helpId = `${id}-help`;
  const describedBy = [help || question.isCritical ? helpId : null, errText ? errId : null].filter(Boolean).join(' ') || undefined;
  const failing = question.type === 'boolean_tri' && answer?.value === 'FAIL';

  const header = (
    <div className="mb-2 flex flex-wrap items-start gap-2">
      <span id={`${id}-label`} className="flex-1 font-semibold leading-snug">
        {label}
        {question.required ? <span aria-hidden="true" className="text-danger"> *</span> : null}
        {question.required ? <span className="sr-only"> ({t('common.requiredMark')})</span> : null}
      </span>
      {question.isCritical ? (
        <Badge tone="danger">
          <ShieldAlert aria-hidden="true" />
          {t('checklist.critical')}
        </Badge>
      ) : null}
    </div>
  );
  const helpBlock =
    help || question.isCritical ? (
      <p id={helpId} className="mb-2 text-sm text-ink-muted">
        {help}
        {help && question.isCritical ? ' ' : ''}
        {question.isCritical ? t('checklist.criticalHint') : ''}
      </p>
    ) : null;
  const errorBlock = errText ? (
    <p id={errId} className="mt-2 text-sm font-semibold text-danger">
      {errText}
    </p>
  ) : null;

  let control: React.ReactNode = null;
  switch (question.type) {
    case 'boolean_tri':
      control = (
        <>
          <TriStateField
            name={id}
            value={answer?.value as TriStateValue | undefined}
            allowNA={question.allowNotApplicable}
            labelledBy={`${id}-label`}
            describedBy={describedBy}
            invalid={!!errText}
            onChange={(v) => onChange({ ...answer, value: v })}
          />
          {failing ? (
            <div className="mt-3 rounded-md border-l-4 border-danger bg-danger-soft/60 p-3" role="group" aria-label={t('checklist.evidenceRequired')}>
              <p className="mb-2 text-sm font-semibold text-danger">{t('checklist.evidenceRequired')}</p>
              <label htmlFor={`${id}-comment`} className="text-sm font-semibold">
                {t('checklist.comment')}
              </label>
              <Textarea
                id={`${id}-comment`}
                rows={2}
                className="mt-1"
                aria-invalid={showError && error === 'failNeedsComment' ? true : undefined}
                value={answer?.comment ?? ''}
                onChange={(e) => onChange({ ...answer, value: 'FAIL', comment: e.target.value })}
              />
              <p className="mb-1 mt-3 text-sm font-semibold">{t('checklist.photos')}</p>
              <PhotoCapture keys={answer?.photoKeys ?? []} max={3} label={label} onChange={(photoKeys) => onChange({ ...answer, value: 'FAIL', photoKeys })} />
            </div>
          ) : null}
        </>
      );
      break;
    case 'number': {
      const toDisplay = (n: number) =>
        question.unit === 'distance' ? kmToUnit(n, regional.distanceUnit) : question.unit === 'volume' ? litersToUnit(n, regional.volumeUnit) : n;
      const fromDisplay = (n: number) =>
        question.unit === 'distance' ? unitToKm(n, regional.distanceUnit) : question.unit === 'volume' ? unitToLiters(n, regional.volumeUnit) : n;
      const unitLabel =
        question.unit === 'distance' ? t(`units.${regional.distanceUnit}`) : question.unit === 'volume' ? t(`units.${regional.volumeUnit}`) : t(`units.${question.unit}`);
      const shown = raw ?? (typeof answer?.value === 'number' ? String(Math.round(toDisplay(answer.value) * 10 ** question.decimals) / 10 ** question.decimals) : '');
      control = (
        <div className="flex items-center gap-2">
          <Input
            id={id}
            type="number"
            inputMode={question.decimals ? 'decimal' : 'numeric'}
            step={question.decimals ? 1 / 10 ** question.decimals : 1}
            min={question.min}
            max={question.max}
            aria-labelledby={`${id}-label`}
            aria-describedby={[describedBy, question.semantic === 'odometer' ? `${id}-last` : null].filter(Boolean).join(' ') || undefined}
            aria-invalid={errText ? true : undefined}
            className="max-w-48 text-lg tabular"
            value={shown}
            onChange={(e) => {
              onRaw?.(e.target.value);
              const n = e.target.value === '' ? null : fromDisplay(Number(e.target.value));
              onChange({ value: n === null ? null : question.unit === 'distance' ? Math.round(n) : n });
            }}
          />
          {unitLabel ? <span className="font-semibold text-ink-muted">{unitLabel}</span> : null}
        </div>
      );
      if (question.semantic === 'odometer') {
        control = (
          <>
            {control}
            <p id={`${id}-last`} className="mt-1 text-sm text-ink-muted">
              {t('checklist.lastOdometer', { value: formatDistance(lastOdometerKm, regional, lng) })}
            </p>
          </>
        );
      }
      break;
    }
    case 'text':
      control = question.multiline ? (
        <Textarea
          id={id}
          aria-labelledby={`${id}-label`}
          aria-describedby={describedBy}
          aria-invalid={errText ? true : undefined}
          maxLength={question.maxLength}
          value={(answer?.value as string) ?? ''}
          onChange={(e) => onChange({ value: e.target.value })}
        />
      ) : (
        <Input
          id={id}
          aria-labelledby={`${id}-label`}
          aria-describedby={describedBy}
          aria-invalid={errText ? true : undefined}
          maxLength={question.maxLength}
          value={(answer?.value as string) ?? ''}
          onChange={(e) => onChange({ value: e.target.value })}
        />
      );
      break;
    case 'photo':
      control = <PhotoCapture keys={answer?.photoKeys ?? []} max={question.maxPhotos} label={label} describedBy={describedBy} onChange={(photoKeys) => onChange({ photoKeys })} />;
      break;
    case 'signature':
      control = <SignaturePad value={(answer?.value as string) ?? undefined} onChange={(v) => onChange({ value: v ?? null })} />;
      break;
  }

  return (
    <div
      id={question.type === 'boolean_tri' || question.type === 'photo' || question.type === 'signature' ? id : undefined}
      tabIndex={question.type === 'boolean_tri' || question.type === 'photo' || question.type === 'signature' ? -1 : undefined}
      className={cn('scroll-mt-24 rounded-lg border bg-surface p-4 outline-none', errText ? 'border-2 border-danger' : 'border-line', failing && question.isCritical && 'border-danger')}
    >
      {header}
      {helpBlock}
      {control}
      {errorBlock}
    </div>
  );
}
