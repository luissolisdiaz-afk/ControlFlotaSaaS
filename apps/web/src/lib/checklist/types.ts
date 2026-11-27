/**
 * Tipos del motor de checklists en la web. El esquema de plantilla es el MISMO contrato zod
 * que usa la API (apps/api/src/checklists/template-schema.ts), importado vía el alias @contract.
 */
export type {
  ChecklistTemplateSchema,
  ChecklistSection,
  ChecklistQuestion,
  I18nText,
  QuestionType,
  TriStateValue,
} from '@contract/template-schema';
export {
  QUESTION_TYPES,
  NUMBER_UNITS,
  NUMBER_SEMANTICS,
  TEMPLATE_SCHEMA_VERSION,
  templateSchema,
  iterateQuestions,
} from '@contract/template-schema';

/**
 * Respuesta a una pregunta, tal como se guarda en `checklist_submissions.answers`.
 * - boolean_tri: value = PASS | FAIL | NA (+ comment y photoKeys obligatorios si FAIL)
 * - number: value numérico, en unidades canónicas (km, litros)
 * - text: value string
 * - photo: photoKeys
 * - signature: value = clave del PNG de la firma (o "typed:<nombre>" si se firmó con teclado)
 *
 * Las claves que empiezan con `local:` son archivos guardados en el dispositivo que aún no
 * se subieron (modo offline); la cola de sincronización las reemplaza por claves de S3.
 */
export interface Answer {
  value?: string | number | null;
  comment?: string;
  photoKeys?: string[];
}
export type AnswerMap = Record<string, Answer>;
