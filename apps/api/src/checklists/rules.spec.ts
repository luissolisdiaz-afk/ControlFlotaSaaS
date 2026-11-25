import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { evaluateSubmission, validateAnswers, validateQuestion, type AnswerMap } from './rules';
import { iterateQuestions, templateSchema } from './template-schema';

const tpl = templateSchema.parse(JSON.parse(readFileSync(join(__dirname, '../../prisma/seed/templates/light-vehicle.json'), 'utf8')));
const questions = [...iterateQuestions(tpl)].map((x) => x.question);
const critical = questions.find((q) => q.type === 'boolean_tri' && q.isCritical)!;
const nonCritical = questions.find((q) => q.type === 'boolean_tri' && !q.isCritical)!;
const odometer = questions.find((q) => q.type === 'number' && q.semantic === 'odometer')!;
const ctx = { lastOdometerKm: 48_250 };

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

describe('reglas del checklist', () => {
  it('todo cumple → APPROVED, sin errores y con odómetro desnormalizado', () => {
    const answers = allPass();
    assert.deepEqual(validateAnswers(tpl, answers, ctx), {});
    const ev = evaluateSubmission(tpl, answers);
    assert.equal(ev.status, 'APPROVED');
    assert.equal(ev.odometerKm, 50_000);
  });

  it('"No cumple" exige comentario y foto', () => {
    const answers = allPass();
    answers[nonCritical.id] = { value: 'FAIL' };
    assert.equal(validateQuestion(nonCritical, answers, ctx), 'failNeedsComment');
    answers[nonCritical.id] = { value: 'FAIL', comment: 'Roto' };
    assert.equal(validateQuestion(nonCritical, answers, ctx), 'failNeedsPhoto');
    answers[nonCritical.id] = { value: 'FAIL', comment: 'Roto', photoKeys: ['k'] };
    assert.equal(validateQuestion(nonCritical, answers, ctx), null);
    assert.equal(evaluateSubmission(tpl, answers).status, 'APPROVED_WITH_OBSERVATIONS');
  });

  it('falla crítica → REJECTED_CRITICAL', () => {
    const answers = allPass();
    answers[critical.id] = { value: 'FAIL', comment: 'Sin frenos', photoKeys: ['k'] };
    const ev = evaluateSubmission(tpl, answers);
    assert.equal(ev.status, 'REJECTED_CRITICAL');
    assert.equal(ev.criticalFailCount, 1);
  });

  it('el odómetro no puede bajar', () => {
    assert.equal(validateQuestion(odometer, allPass(40_000), ctx), 'odometerBelowLast');
  });

  it('falta una respuesta obligatoria', () => {
    const answers = allPass();
    delete answers[critical.id];
    assert.equal(validateAnswers(tpl, answers, ctx)[critical.id], 'required');
  });
});
