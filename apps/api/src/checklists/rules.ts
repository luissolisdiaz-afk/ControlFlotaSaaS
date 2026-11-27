/**
 * Reglas del motor de checklists, compartidas por la API y la web (alias @contract/rules).
 * La web las usa para avisar antes de enviar y en modo offline; la API las aplica siempre
 * al recibir el envío (nunca se confía en el cálculo del cliente).
 */
export type ChecklistSubmissionStatus = 'APPROVED' | 'APPROVED_WITH_OBSERVATIONS' | 'REJECTED_CRITICAL';
import { iterateQuestions, type ChecklistQuestion, type ChecklistTemplateSchema } from './template-schema';

/** Respuesta a una pregunta (`checklist_submissions.answers[questionId]`). */
export interface Answer {
  value?: string | number | null;
  comment?: string;
  photoKeys?: string[];
}
export type AnswerMap = Record<string, Answer>;

/** Códigos de error de validación (se traducen con i18n: `checklist.errors.<code>`). */
export type AnswerError =
  | 'required'
  | 'notApplicableNotAllowed'
  | 'failNeedsComment'
  | 'failNeedsPhoto'
  | 'belowMin'
  | 'aboveMax'
  | 'odometerBelowLast'
  | 'notANumber'
  | 'tooFewPhotos'
  | 'tooManyPhotos'
  | 'tooLong';

export interface ValidationContext {
  /** Último odómetro registrado del vehículo, en km. */
  lastOdometerKm: number;
}

export const MIN_FAIL_COMMENT_LENGTH = 3;

/** Regla de evidencia condicional: "No Cumple" exige foto + comentario. */
export function requiresEvidence(question: ChecklistQuestion, answers: AnswerMap): boolean {
  return question.type === 'boolean_tri' && answers[question.id]?.value === 'FAIL';
}

export function validateQuestion(
  question: ChecklistQuestion,
  answers: AnswerMap,
  ctx: ValidationContext,
): AnswerError | null {
  const answer = answers[question.id];
  const value = answer?.value;
  const empty = value === undefined || value === null || value === '';

  switch (question.type) {
    case 'boolean_tri': {
      if (empty) return question.required ? 'required' : null;
      if (value === 'NA' && !question.allowNotApplicable) return 'notApplicableNotAllowed';
      if (value === 'FAIL') {
        if ((answer?.comment ?? '').trim().length < MIN_FAIL_COMMENT_LENGTH) return 'failNeedsComment';
        if ((answer?.photoKeys ?? []).length === 0) return 'failNeedsPhoto';
      }
      return null;
    }
    case 'number': {
      if (empty) return question.required ? 'required' : null;
      const n = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(n)) return 'notANumber';
      if (question.min !== undefined && n < question.min) return 'belowMin';
      if (question.max !== undefined && n > question.max) return 'aboveMax';
      if (question.semantic === 'odometer' && n < ctx.lastOdometerKm) return 'odometerBelowLast';
      return null;
    }
    case 'text': {
      const text = typeof value === 'string' ? value.trim() : '';
      if (!text) return question.required ? 'required' : null;
      if (text.length > question.maxLength) return 'tooLong';
      return null;
    }
    case 'photo': {
      const count = answer?.photoKeys?.length ?? 0;
      if (count === 0) return question.required ? 'required' : null;
      if (count < question.minPhotos) return 'tooFewPhotos';
      if (count > question.maxPhotos) return 'tooManyPhotos';
      return null;
    }
    case 'signature':
      return empty ? (question.required ? 'required' : null) : null;
  }
}

export function validateAnswers(
  template: ChecklistTemplateSchema,
  answers: AnswerMap,
  ctx: ValidationContext,
): Record<string, AnswerError> {
  const errors: Record<string, AnswerError> = {};
  for (const { question } of iterateQuestions(template)) {
    const error = validateQuestion(question, answers, ctx);
    if (error) errors[question.id] = error;
  }
  return errors;
}

export interface Evaluation {
  status: ChecklistSubmissionStatus;
  nonCompliantCount: number;
  criticalFailCount: number;
  failedItems: { questionId: string; isCritical: boolean; comment?: string }[];
  odometerKm: number | null;
  fuelLevelPercent: number | null;
}

/**
 * Regla de bloqueo por falla crítica: si una pregunta `isCritical` queda "No Cumple" el
 * envío es REJECTED_CRITICAL y el vehículo pasa a MAINTENANCE_REQUIRED (lo aplica la API;
 * la web lo calcula también para avisar al conductor antes de enviar y en modo offline).
 */
export function evaluateSubmission(template: ChecklistTemplateSchema, answers: AnswerMap): Evaluation {
  const failedItems: Evaluation['failedItems'] = [];
  let odometerKm: number | null = null;
  let fuelLevelPercent: number | null = null;

  for (const { question } of iterateQuestions(template)) {
    const answer = answers[question.id];
    if (question.type === 'boolean_tri' && answer?.value === 'FAIL') {
      failedItems.push({ questionId: question.id, isCritical: question.isCritical, comment: answer.comment });
    }
    if (question.type === 'number' && answer?.value !== undefined && answer.value !== null && answer.value !== '') {
      const n = Number(answer.value);
      if (question.semantic === 'odometer') odometerKm = Math.round(n);
      if (question.semantic === 'fuel_level') fuelLevelPercent = Math.round(n);
    }
  }

  const criticalFailCount = failedItems.filter((f) => f.isCritical).length;
  const status: ChecklistSubmissionStatus =
    criticalFailCount > 0 ? 'REJECTED_CRITICAL' : failedItems.length > 0 ? 'APPROVED_WITH_OBSERVATIONS' : 'APPROVED';

  return { status, nonCompliantCount: failedItems.length, criticalFailCount, failedItems, odometerKm, fuelLevelPercent };
}

/** Progreso (0-1) para la barra del asistente de checklist. */
export function completion(template: ChecklistTemplateSchema, answers: AnswerMap, ctx: ValidationContext): number {
  let total = 0;
  let done = 0;
  for (const { question } of iterateQuestions(template)) {
    if (!question.required) continue;
    total++;
    if (!validateQuestion(question, answers, ctx)) done++;
  }
  return total === 0 ? 1 : done / total;
}
