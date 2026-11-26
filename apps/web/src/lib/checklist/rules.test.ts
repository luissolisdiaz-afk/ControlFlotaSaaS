import { describe, expect, it } from 'vitest';
import lightVehicle from '@seed/templates/light-vehicle.json';
import { evaluateSubmission, validateAnswers, validateQuestion } from './rules';
import { iterateQuestions, templateSchema, type AnswerMap } from './types';

const tpl = templateSchema.parse(lightVehicle);
const questions = [...iterateQuestions(tpl)].map((x) => x.question);
const critical = questions.find((q) => q.type === 'boolean_tri' && q.isCritical)!;
const nonCritical = questions.find((q) => q.type === 'boolean_tri' && !q.isCritical)!;
const odometer = questions.find((q) => q.type === 'number' && q.semantic === 'odometer')!;

function allPass(odo = 50_000): AnswerMap {
  const a: AnswerMap = {};
  for (const q of questions) {
    if (q.type === 'boolean_tri') a[q.id] = { value: 'PASS' };
    if (q.type === 'number') a[q.id] = { value: q.semantic === 'odometer' ? odo : (q.min ?? 50) };
    if (q.type === 'photo') a[q.id] = { photoKeys: Array.from({ length: q.minPhotos }, (_, i) => `k${i}`) };
    if (q.type === 'signature') a[q.id] = { value: 'typed:Juan Pérez' };
    if (q.type === 'text') a[q.id] = { value: 'ok' };
  }
  return a;
}
const ctx = { lastOdometerKm: 48_250 };

describe('reglas del checklist', () => {
  it('todo cumple → APPROVED sin errores', () => {
    const answers = allPass();
    expect(validateAnswers(tpl, answers, ctx)).toEqual({});
    expect(evaluateSubmission(tpl, answers)).toMatchObject({ status: 'APPROVED', nonCompliantCount: 0, criticalFailCount: 0, odometerKm: 50_000 });
  });

  it('"No cumple" exige comentario y foto (evidencia condicional)', () => {
    const answers = allPass();
    answers[nonCritical.id] = { value: 'FAIL' };
    expect(validateQuestion(nonCritical, answers, ctx)).toBe('failNeedsComment');
    answers[nonCritical.id] = { value: 'FAIL', comment: 'Roto' };
    expect(validateQuestion(nonCritical, answers, ctx)).toBe('failNeedsPhoto');
    answers[nonCritical.id] = { value: 'FAIL', comment: 'Roto', photoKeys: ['local:1'] };
    expect(validateQuestion(nonCritical, answers, ctx)).toBeNull();
    expect(evaluateSubmission(tpl, answers).status).toBe('APPROVED_WITH_OBSERVATIONS');
  });

  it('falla crítica → REJECTED_CRITICAL', () => {
    const answers = allPass();
    answers[critical.id] = { value: 'FAIL', comment: 'Sin frenos', photoKeys: ['k'] };
    const ev = evaluateSubmission(tpl, answers);
    expect(ev.status).toBe('REJECTED_CRITICAL');
    expect(ev.criticalFailCount).toBe(1);
  });

  it('el odómetro no puede ser menor al último registrado', () => {
    const answers = allPass(40_000);
    expect(validateQuestion(odometer, answers, ctx)).toBe('odometerBelowLast');
  });

  it('N/A se rechaza donde no está permitido', () => {
    const noNa = questions.find((q) => q.type === 'boolean_tri' && !q.allowNotApplicable)!;
    const answers = allPass();
    answers[noNa.id] = { value: 'NA' };
    expect(validateQuestion(noNa, answers, ctx)).toBe('notApplicableNotAllowed');
  });
});
