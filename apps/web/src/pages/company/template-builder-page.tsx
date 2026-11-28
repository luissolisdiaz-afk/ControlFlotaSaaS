import { ArrowDown, ArrowUp, Plus, Save, Send, ShieldAlert, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { useAuth } from '@/auth/auth-context';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Field } from '@/components/ui/field';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useUnsavedChangesWarning } from '@/hooks/use-unsaved-changes';
import { LOCALE_NAMES, SUPPORTED_LOCALES } from '@/i18n';
import { api, VEHICLE_TYPES, type ChecklistKind, type ChecklistTemplate, type Locale, type TemplateInput, type VehicleType } from '@/lib/api';
import {
  NUMBER_SEMANTICS,
  NUMBER_UNITS,
  QUESTION_TYPES,
  TEMPLATE_SCHEMA_VERSION,
  templateSchema,
  type ChecklistQuestion,
  type ChecklistSection,
  type I18nText,
  type QuestionType,
} from '@/lib/checklist/types';
import { localized } from '@/lib/format';
import { cn } from '@/lib/utils';

type Draft = Omit<TemplateInput, 'schema'> & { sections: ChecklistSection[] };

const slug = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40) || 'item';
const newId = (prefix: string) => `${prefix}_${Math.random().toString(36).slice(2, 8)}`;

function defaultQuestion(type: QuestionType, base: Pick<ChecklistQuestion, 'id' | 'label' | 'required'>): ChecklistQuestion {
  const common = { ...base, isCritical: false };
  switch (type) {
    case 'boolean_tri':
      return { ...common, type, allowNotApplicable: true };
    case 'number':
      return { ...common, type, unit: 'none', decimals: 0 };
    case 'text':
      return { ...common, type, multiline: true, maxLength: 1000 };
    case 'photo':
      return { ...common, type, minPhotos: 1, maxPhotos: 3 };
    case 'signature':
      return { ...common, type };
  }
}

function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list;
  const copy = [...list];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item!);
  return copy;
}

/** Clave de error por ruta zod: "s0.q2.label". */
const pathKey = (path: PropertyKey[]) => {
  const parts: string[] = [];
  for (let i = 0; i < path.length; i++) {
    if (path[i] === 'sections') parts.push(`s${String(path[++i])}`);
    else if (path[i] === 'questions') parts.push(`q${String(path[++i])}`);
    else if (path[i] !== undefined) parts.push(String(path[i]));
  }
  return parts.join('.');
};
const domId = (key: string) => `tb-${key.replace(/\./g, '-')}`;

/**
 * Constructor visual de checklists: secciones y preguntas que se agregan, editan, reordenan
 * (botones Subir/Bajar, accesibles por teclado, en vez de solo arrastrar) y eliminan.
 * Los textos se escriben por idioma. Se valida con el MISMO esquema zod que la API.
 */
export function TemplateBuilderPage({ scope }: { scope: 'global' | 'tenant' }) {
  const { t, i18n } = useTranslation();
  const { id } = useParams();
  const navigate = useNavigate();
  const { session, can } = useAuth();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const base = scope === 'global' ? '/platform/templates' : '/company/templates';
  const isNew = !id || id === 'new';

  const [template, setTemplate] = useState<ChecklistTemplate | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [lang, setLang] = useState<Locale>((session?.tenant?.defaultLocale ?? (i18n.resolvedLanguage as Locale)) || 'es');
  const [errors, setErrors] = useState<{ key: string; message: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const summaryRef = useRef<HTMLDivElement>(null);
  /** Copia serializada del borrador tal como se cargó o se guardó por última vez */
  const savedSnapshot = useRef<string | null>(null);
  const serialized = useMemo(() => (draft ? JSON.stringify(draft) : null), [draft]);
  useEffect(() => {
    if (serialized && savedSnapshot.current === null) savedSnapshot.current = serialized;
  }, [serialized]);
  useUnsavedChangesWarning(!!serialized && savedSnapshot.current !== null && serialized !== savedSnapshot.current);

  useEffect(() => {
    savedSnapshot.current = null;
    if (isNew) {
      setDraft({
        name: '',
        description: '',
        kind: 'PRE_TRIP',
        vehicleTypes: [],
        sections: [{ id: newId('section'), title: { [lang]: '' }, questions: [defaultQuestion('boolean_tri', { id: newId('q'), label: { [lang]: '' }, required: true })] }],
      });
      return;
    }
    api
      .getTemplate(id)
      .then((tpl) => {
        setTemplate(tpl);
        setDraft({ name: tpl.name, description: tpl.description ?? '', kind: tpl.kind, vehicleTypes: tpl.vehicleTypes, sections: structuredClone(tpl.schema.sections) });
      })
      .catch(setLoadError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const readOnly = useMemo(() => {
    if (scope === 'global') return false;
    if (!can('templates.write')) return true;
    return template !== null && template.tenantId === null; // predefinida: solo clonar
  }, [scope, template, can]);

  const errorFor = (key: string) => errors.find((e) => e.key === key)?.message ?? null;
  const errorsUnder = (prefix: string) => errors.filter((e) => e.key === prefix || e.key.startsWith(`${prefix}.`));

  if (loadError) return <Callout tone="danger" role="alert">{errorMessage(loadError)}</Callout>;
  if (!draft) return <Spinner />;

  const update = (fn: (d: Draft) => Draft) => setDraft((d) => (d ? fn(d) : d));
  const updateSection = (s: number, fn: (sec: ChecklistSection) => ChecklistSection) =>
    update((d) => ({ ...d, sections: d.sections.map((sec, i) => (i === s ? fn(sec) : sec)) }));
  const updateQuestion = (s: number, q: number, fn: (qq: ChecklistQuestion) => ChecklistQuestion) =>
    updateSection(s, (sec) => ({ ...sec, questions: sec.questions.map((qq, i) => (i === q ? fn(qq) : qq)) }));
  const setText = (text: I18nText, value: string): I18nText => {
    const next = { ...text, [lang]: value };
    if (!value) delete next[lang];
    return next;
  };

  const validate = (): TemplateInput | null => {
    const local: { key: string; message: string }[] = [];
    if (!draft.name.trim()) local.push({ key: 'name', message: t('checklist.errors.required') });
    const parsed = templateSchema.safeParse({ schemaVersion: TEMPLATE_SCHEMA_VERSION, sections: draft.sections });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) local.push({ key: pathKey(issue.path), message: issue.message });
    }
    setErrors(local);
    if (local.length) {
      requestAnimationFrame(() => summaryRef.current?.focus());
      return null;
    }
    return { name: draft.name.trim(), description: draft.description?.trim() || null, kind: draft.kind, vehicleTypes: draft.vehicleTypes, schema: parsed.data! };
  };

  const save = async (publish: boolean, e?: FormEvent) => {
    e?.preventDefault();
    const input = validate();
    if (!input) return;
    setBusy(true);
    try {
      let saved = isNew ? await api.createTemplate(input) : await api.updateTemplate(template!.id, input);
      if (publish) saved = await api.publishTemplate(saved.id);
      savedSnapshot.current = serialized;
      toast(publish ? t('templates.published', { version: saved.version }) : t('builder.savedDraft'));
      if (isNew) navigate(`${base}/${saved.id}`, { replace: true });
      setTemplate(saved);
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const questionNumber = (s: number, q: number) => draft.sections.slice(0, s).reduce((acc, sec) => acc + sec.questions.length, 0) + q + 1;

  return (
    <>
      <PageHeader
        title={isNew ? t('builder.newTitle') : draft.name || t('builder.title')}
        subtitle={t('builder.title')}
        actions={
          readOnly ? null : (
            <>
              <Button variant="outline" onClick={() => void save(false)} disabled={busy}>
                <Save aria-hidden="true" />
                {t('builder.saveDraft')}
              </Button>
              <Button onClick={() => void save(true)} disabled={busy}>
                <Send aria-hidden="true" />
                {t('builder.saveAndPublish')}
              </Button>
            </>
          )
        }
      />

      {readOnly ? <Callout tone="info" className="mb-4">{t('builder.readOnly')}</Callout> : null}
      {template?.status === 'PUBLISHED' && !readOnly ? (
        <Callout tone="warn" className="mb-4">{t('builder.publishedNotice', { next: template.version + 1 })}</Callout>
      ) : null}
      <Callout tone="info" className="mb-6">{t('builder.evidenceRule')}</Callout>

      {errors.length ? (
        <div ref={summaryRef} tabIndex={-1} role="alert" className="mb-6 rounded-md border-2 border-danger bg-danger-soft px-4 py-3 outline-none">
          <h2 className="font-bold text-danger">{t('builder.errorsTitle', { count: errors.length })}</h2>
          <ul className="mt-2 list-disc pl-5 text-sm">
            {errors.slice(0, 10).map((err, i) => (
              <li key={i}>
                <a
                  href={`#${domId(err.key.split('.').slice(0, 2).join('.'))}`}
                  onClick={(ev) => {
                    ev.preventDefault();
                    const target = document.getElementById(domId(err.key)) ?? document.getElementById(domId(err.key.split('.').slice(0, 2).join('.')));
                    target?.focus();
                  }}
                >
                  {err.key} — {err.message}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <form onSubmit={(e) => void save(false, e)} noValidate>
        <fieldset disabled={readOnly} className="contents">
          {/* Datos generales */}
          <div className="grid gap-4 rounded-lg border border-line bg-surface p-5 md:grid-cols-2">
            <Field label={t('builder.name')} required error={errorFor('name')} id={domId('name')}>
              {(p) => <Input {...p} value={draft.name} onChange={(e) => update((d) => ({ ...d, name: e.target.value }))} />}
            </Field>
            <Field label={t('builder.kind')}>
              {(p) => (
                <Select {...p} value={draft.kind} onChange={(e) => update((d) => ({ ...d, kind: e.target.value as ChecklistKind }))}>
                  <option value="PRE_TRIP">{t('enums.kind.PRE_TRIP')}</option>
                  <option value="POST_TRIP">{t('enums.kind.POST_TRIP')}</option>
                </Select>
              )}
            </Field>
            <Field label={t('builder.description')} className="md:col-span-2">
              {(p) => <Textarea {...p} rows={2} value={draft.description ?? ''} onChange={(e) => update((d) => ({ ...d, description: e.target.value }))} />}
            </Field>
            <fieldset className="md:col-span-2">
              <legend className="mb-2 text-sm font-semibold">{t('builder.vehicleTypes')}</legend>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                {VEHICLE_TYPES.map((vt) => (
                  <label key={vt} className="flex min-h-11 items-center gap-2 cursor-pointer">
                    <Checkbox
                      checked={draft.vehicleTypes.includes(vt)}
                      onChange={(e) =>
                        update((d) => ({ ...d, vehicleTypes: e.target.checked ? [...d.vehicleTypes, vt] : d.vehicleTypes.filter((x: VehicleType) => x !== vt) }))
                      }
                    />
                    {t(`enums.vehicleType.${vt}`)}
                  </label>
                ))}
              </div>
            </fieldset>
          </div>

          {/* Idioma de edición */}
          <div className="sticky top-14 z-20 mt-6 flex flex-wrap items-center gap-3 rounded-lg border border-line bg-paper/95 px-4 py-3 backdrop-blur lg:top-0">
            <span id="lang-label" className="font-semibold">{t('builder.translations')}:</span>
            <div role="radiogroup" aria-labelledby="lang-label" className="flex gap-1">
              {SUPPORTED_LOCALES.map((l) => (
                <label key={l} className={cn('flex min-h-11 cursor-pointer items-center rounded-md border px-3 font-semibold', lang === l ? 'border-ink bg-ink text-surface' : 'border-line-strong bg-surface')}>
                  <input type="radio" name="edit-lang" value={l} checked={lang === l} onChange={() => setLang(l)} className="sr-only" />
                  {LOCALE_NAMES[l]}
                </label>
              ))}
            </div>
            <span className="text-sm text-ink-muted">{t('builder.translationsHelp')}</span>
          </div>

          {/* Secciones */}
          <h2 className="mt-8 font-display text-2xl font-semibold uppercase tracking-wider">{t('builder.sections')}</h2>
          <ol className="mt-4 flex flex-col gap-6">
            {draft.sections.map((section, s) => {
              const sKey = `s${s}`;
              const sectionTitle = localized(section.title, lang) || t('builder.section', { n: s + 1 });
              return (
                <li key={section.id} className={cn('rounded-lg border-2 bg-surface', errorsUnder(sKey).length ? 'border-danger' : 'border-ink')}>
                  <div className="flex flex-wrap items-end gap-3 border-b-2 border-ink bg-sunken px-4 py-3">
                    <span aria-hidden="true" className="font-display text-3xl font-bold text-ink-muted">{String(s + 1).padStart(2, '0')}</span>
                    <Field label={t('builder.sectionTitle')} className="min-w-56 flex-1" error={errorFor(`${sKey}.title`)} required>
                      {(p) => (
                        <Input
                          {...p}
                          id={domId(sKey)}
                          lang={lang}
                          value={section.title[lang] ?? ''}
                          placeholder={localized(section.title, 'es')}
                          onChange={(e) => updateSection(s, (sec) => ({ ...sec, title: setText(sec.title, e.target.value) }))}
                        />
                      )}
                    </Field>
                    <div className="flex gap-1">
                      <Button variant="ghost" size="icon" aria-label={t('builder.moveSectionUp', { n: s + 1 })} disabled={s === 0} onClick={() => update((d) => ({ ...d, sections: move(d.sections, s, s - 1) }))}>
                        <ArrowUp aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="icon" aria-label={t('builder.moveSectionDown', { n: s + 1 })} disabled={s === draft.sections.length - 1} onClick={() => update((d) => ({ ...d, sections: move(d.sections, s, s + 1) }))}>
                        <ArrowDown aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="icon" className="text-danger" aria-label={t('builder.removeSection', { n: s + 1 })} disabled={draft.sections.length === 1} onClick={() => update((d) => ({ ...d, sections: d.sections.filter((_, i) => i !== s) }))}>
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </div>
                  </div>

                  <ol className="divide-y divide-line" aria-label={sectionTitle}>
                    {section.questions.map((question, q) => {
                      const qKey = `${sKey}.q${q}`;
                      const n = questionNumber(s, q);
                      const qErrors = errorsUnder(qKey);
                      return (
                        <li key={question.id} className={cn('px-4 py-4', qErrors.length && 'bg-danger-soft/40')}>
                          <div className="flex flex-wrap items-start gap-3">
                            <span className="mt-8 min-w-8 font-mono text-sm font-semibold text-ink-muted" aria-hidden="true">{n}.</span>
                            <div className="grid min-w-0 flex-1 gap-3 md:grid-cols-[1fr_14rem]">
                              <Field label={t('builder.question', { n })} error={errorFor(`${qKey}.label`)} required>
                                {(p) => (
                                  <Input
                                    {...p}
                                    id={domId(qKey)}
                                    lang={lang}
                                    value={question.label[lang] ?? ''}
                                    placeholder={localized(question.label, 'es')}
                                    onChange={(e) =>
                                      updateQuestion(s, q, (qq) => {
                                        const label = setText(qq.label, e.target.value);
                                        // Pregunta nueva sin texto previo: derivar un id legible del texto
                                        const id = /^q_[a-z0-9]{6}$/.test(qq.id) && lang === 'es' && e.target.value.length > 3 ? `${slug(e.target.value)}_${qq.id.slice(2)}` : qq.id;
                                        return { ...qq, id, label };
                                      })
                                    }
                                  />
                                )}
                              </Field>
                              <Field label={t('builder.questionType')}>
                                {(p) => (
                                  <Select
                                    {...p}
                                    value={question.type}
                                    onChange={(e) => updateQuestion(s, q, (qq) => defaultQuestion(e.target.value as QuestionType, { id: qq.id, label: qq.label, required: qq.required }))}
                                  >
                                    {QUESTION_TYPES.map((qt) => (
                                      <option key={qt} value={qt}>{t(`enums.questionType.${qt}`)}</option>
                                    ))}
                                  </Select>
                                )}
                              </Field>

                              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 md:col-span-2">
                                <label className="flex min-h-11 items-center gap-2 cursor-pointer">
                                  <Checkbox checked={question.required} onChange={(e) => updateQuestion(s, q, (qq) => ({ ...qq, required: e.target.checked }))} />
                                  {t('builder.required')}
                                </label>
                                {question.type === 'boolean_tri' ? (
                                  <>
                                    <label className="flex min-h-11 items-center gap-2 font-semibold text-danger cursor-pointer">
                                      <Checkbox
                                        checked={question.isCritical}
                                        aria-describedby={`${domId(qKey)}-crit`}
                                        onChange={(e) => updateQuestion(s, q, (qq) => ({ ...qq, isCritical: e.target.checked }))}
                                      />
                                      <ShieldAlert aria-hidden="true" className="size-4" />
                                      {t('builder.critical')}
                                    </label>
                                    <span id={`${domId(qKey)}-crit`} className="sr-only">{t('builder.criticalHelp')}</span>
                                    <label className="flex min-h-11 items-center gap-2 cursor-pointer">
                                      <Checkbox
                                        checked={question.allowNotApplicable}
                                        onChange={(e) => updateQuestion(s, q, (qq) => (qq.type === 'boolean_tri' ? { ...qq, allowNotApplicable: e.target.checked } : qq))}
                                      />
                                      {t('builder.allowNA')}
                                    </label>
                                  </>
                                ) : null}
                                {question.isCritical ? <Badge tone="danger">{t('builder.critical')}</Badge> : null}
                              </div>

                              {question.type === 'number' ? (
                                <div className="grid gap-3 sm:grid-cols-4 md:col-span-2">
                                  <Field label={t('builder.unit')}>
                                    {(p) => (
                                      <Select {...p} value={question.unit} onChange={(e) => updateQuestion(s, q, (qq) => (qq.type === 'number' ? { ...qq, unit: e.target.value as typeof qq.unit } : qq))}>
                                        {NUMBER_UNITS.map((u) => (
                                          <option key={u} value={u}>{t(`enums.numberUnit.${u}`)}</option>
                                        ))}
                                      </Select>
                                    )}
                                  </Field>
                                  <Field label={t('builder.semantic')} error={errorFor('sections')}>
                                    {(p) => (
                                      <Select
                                        {...p}
                                        value={question.semantic ?? ''}
                                        onChange={(e) =>
                                          updateQuestion(s, q, (qq) => {
                                            if (qq.type !== 'number') return qq;
                                            const { semantic: _old, ...rest } = qq;
                                            return e.target.value ? { ...rest, semantic: e.target.value as NonNullable<typeof qq.semantic> } : rest;
                                          })
                                        }
                                      >
                                        <option value="">{t('builder.semanticNone')}</option>
                                        {NUMBER_SEMANTICS.map((sem) => (
                                          <option key={sem} value={sem}>{t(`enums.semantic.${sem}`)}</option>
                                        ))}
                                      </Select>
                                    )}
                                  </Field>
                                  <Field label={t('builder.min')} error={errorFor(`${qKey}.min`)}>
                                    {(p) => (
                                      <Input
                                        {...p}
                                        type="number"
                                        value={question.min ?? ''}
                                        onChange={(e) => updateQuestion(s, q, (qq) => (qq.type === 'number' ? { ...qq, min: e.target.value === '' ? undefined : Number(e.target.value) } : qq))}
                                      />
                                    )}
                                  </Field>
                                  <Field label={t('builder.max')}>
                                    {(p) => (
                                      <Input
                                        {...p}
                                        type="number"
                                        value={question.max ?? ''}
                                        onChange={(e) => updateQuestion(s, q, (qq) => (qq.type === 'number' ? { ...qq, max: e.target.value === '' ? undefined : Number(e.target.value) } : qq))}
                                      />
                                    )}
                                  </Field>
                                </div>
                              ) : null}
                              {question.type === 'photo' ? (
                                <div className="grid gap-3 sm:grid-cols-2 md:col-span-2 md:max-w-md">
                                  <Field label={t('builder.minPhotos')} error={errorFor(`${qKey}.minPhotos`)}>
                                    {(p) => (
                                      <Input {...p} type="number" min={1} max={10} value={question.minPhotos} onChange={(e) => updateQuestion(s, q, (qq) => (qq.type === 'photo' ? { ...qq, minPhotos: Number(e.target.value) } : qq))} />
                                    )}
                                  </Field>
                                  <Field label={t('builder.maxPhotos')}>
                                    {(p) => (
                                      <Input {...p} type="number" min={1} max={10} value={question.maxPhotos} onChange={(e) => updateQuestion(s, q, (qq) => (qq.type === 'photo' ? { ...qq, maxPhotos: Number(e.target.value) } : qq))} />
                                    )}
                                  </Field>
                                </div>
                              ) : null}
                              {qErrors
                                .filter((er) => !['label', 'min', 'minPhotos'].includes(er.key.slice(qKey.length + 1)))
                                .map((er, i) => (
                                  <p key={i} className="text-sm font-semibold text-danger md:col-span-2">{er.message}</p>
                                ))}
                            </div>
                            <div className="flex gap-1 md:mt-7 md:flex-col">
                              <Button variant="ghost" size="icon" aria-label={t('builder.moveQuestionUp', { n })} disabled={q === 0} onClick={() => updateSection(s, (sec) => ({ ...sec, questions: move(sec.questions, q, q - 1) }))}>
                                <ArrowUp aria-hidden="true" />
                              </Button>
                              <Button variant="ghost" size="icon" aria-label={t('builder.moveQuestionDown', { n })} disabled={q === section.questions.length - 1} onClick={() => updateSection(s, (sec) => ({ ...sec, questions: move(sec.questions, q, q + 1) }))}>
                                <ArrowDown aria-hidden="true" />
                              </Button>
                              <Button variant="ghost" size="icon" className="text-danger" aria-label={t('builder.removeQuestion', { n })} disabled={section.questions.length === 1} onClick={() => updateSection(s, (sec) => ({ ...sec, questions: sec.questions.filter((_, i) => i !== q) }))}>
                                <Trash2 aria-hidden="true" />
                              </Button>
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                  {!readOnly ? (
                    <div className="border-t border-line px-4 py-3">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => updateSection(s, (sec) => ({ ...sec, questions: [...sec.questions, defaultQuestion('boolean_tri', { id: newId('q'), label: {}, required: true })] }))}
                      >
                        <Plus aria-hidden="true" />
                        {t('builder.addQuestion')}
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
          {!readOnly ? (
            <Button
              variant="dark"
              className="mt-6"
              onClick={() =>
                update((d) => ({
                  ...d,
                  sections: [...d.sections, { id: newId('section'), title: {}, questions: [defaultQuestion('boolean_tri', { id: newId('q'), label: {}, required: true })] }],
                }))
              }
            >
              <Plus aria-hidden="true" />
              {t('builder.addSection')}
            </Button>
          ) : null}
        </fieldset>
      </form>
    </>
  );
}
