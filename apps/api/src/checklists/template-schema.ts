import { z } from 'zod';

/**
 * Estructura JSONB de una plantilla de checklist (columna `checklist_templates.schema`).
 *
 * - Las secciones y preguntas se ordenan por su posición en el arreglo: reordenar en el
 *   constructor visual es simplemente mover elementos.
 * - Los `id` de pregunta son estables: las respuestas del checklist
 *   (`checklist_submissions.answers`) se indexan por ese id.
 * - Los textos son multi-idioma (es / en / pt). Debe existir al menos uno; la UI usa el
 *   idioma del usuario y, si falta, el idioma por defecto del tenant.
 *
 * Reglas de negocio asociadas (las aplica el motor de ejecución del Paso 3):
 * - `boolean_tri` marcado "No Cumple" exige SIEMPRE foto + comentario.
 * - `isCritical: true` + "No Cumple" => envío REJECTED_CRITICAL, vehículo
 *   MAINTENANCE_REQUIRED, ruta bloqueada y alerta inmediata.
 * - `number` con `semantic: "odometer"` no puede ser menor al último odómetro registrado.
 */

export const TEMPLATE_SCHEMA_VERSION = 1 as const;

export const QUESTION_TYPES = ['boolean_tri', 'number', 'text', 'photo', 'signature'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

/** Valores posibles de una respuesta `boolean_tri`. */
export const TRI_STATE_VALUES = ['PASS', 'FAIL', 'NA'] as const;
export type TriStateValue = (typeof TRI_STATE_VALUES)[number];

const idSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/, 'Usa snake_case en minúsculas (a-z, 0-9, _)')
  .max(80);

export const i18nTextSchema = z
  .object({
    es: z.string().trim().min(1).max(300).optional(),
    en: z.string().trim().min(1).max(300).optional(),
    pt: z.string().trim().min(1).max(300).optional(),
  })
  .strict()
  .refine((t) => Boolean(t.es ?? t.en ?? t.pt), { message: 'Se requiere al menos un idioma' });
export type I18nText = z.infer<typeof i18nTextSchema>;

const questionBase = {
  id: idSchema,
  label: i18nTextSchema,
  help: i18nTextSchema.optional(),
  required: z.boolean().default(true),
  isCritical: z.boolean().default(false),
};

export const booleanTriQuestionSchema = z
  .object({
    ...questionBase,
    type: z.literal('boolean_tri'),
    allowNotApplicable: z.boolean().default(true),
  })
  .strict();

export const NUMBER_UNITS = ['distance', 'volume', 'percent', 'pressure_psi', 'hours', 'none'] as const;
export const NUMBER_SEMANTICS = ['odometer', 'fuel_level', 'engine_hours'] as const;

export const numberQuestionSchema = z
  .object({
    ...questionBase,
    type: z.literal('number'),
    /** `distance` y `volume` se muestran en la unidad configurada por el tenant (km/mi, L/gal). */
    unit: z.enum(NUMBER_UNITS).default('none'),
    /** Significado especial para el motor: validaciones y columnas desnormalizadas. */
    semantic: z.enum(NUMBER_SEMANTICS).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    decimals: z.number().int().min(0).max(3).default(0),
  })
  .strict()
  .refine((q) => q.min === undefined || q.max === undefined || q.min <= q.max, {
    message: '`min` no puede ser mayor que `max`',
    path: ['min'],
  });

export const textQuestionSchema = z
  .object({
    ...questionBase,
    type: z.literal('text'),
    multiline: z.boolean().default(true),
    maxLength: z.number().int().min(1).max(5000).default(1000),
  })
  .strict();

export const photoQuestionSchema = z
  .object({
    ...questionBase,
    type: z.literal('photo'),
    minPhotos: z.number().int().min(1).max(10).default(1),
    maxPhotos: z.number().int().min(1).max(10).default(3),
  })
  .strict()
  .refine((q) => q.minPhotos <= q.maxPhotos, {
    message: '`minPhotos` no puede ser mayor que `maxPhotos`',
    path: ['minPhotos'],
  });

export const signatureQuestionSchema = z
  .object({
    ...questionBase,
    type: z.literal('signature'),
  })
  .strict();

export const questionSchema = z.discriminatedUnion('type', [
  booleanTriQuestionSchema,
  numberQuestionSchema,
  textQuestionSchema,
  photoQuestionSchema,
  signatureQuestionSchema,
]);
export type ChecklistQuestion = z.infer<typeof questionSchema>;

export const sectionSchema = z
  .object({
    id: idSchema,
    title: i18nTextSchema,
    description: i18nTextSchema.optional(),
    questions: z.array(questionSchema).min(1).max(100),
  })
  .strict();
export type ChecklistSection = z.infer<typeof sectionSchema>;

export const templateSchema = z
  .object({
    schemaVersion: z.literal(TEMPLATE_SCHEMA_VERSION),
    sections: z.array(sectionSchema).min(1).max(30),
  })
  .strict()
  .superRefine((tpl, ctx) => {
    const sectionIds = new Set<string>();
    const questionIds = new Set<string>();
    const semanticCount = new Map<string, number>();
    let signatures = 0;

    tpl.sections.forEach((section, s) => {
      if (sectionIds.has(section.id)) {
        ctx.addIssue({ code: 'custom', message: `Sección duplicada: ${section.id}`, path: ['sections', s, 'id'] });
      }
      sectionIds.add(section.id);

      section.questions.forEach((question, q) => {
        const path = ['sections', s, 'questions', q];
        if (questionIds.has(question.id)) {
          ctx.addIssue({ code: 'custom', message: `Pregunta duplicada: ${question.id}`, path: [...path, 'id'] });
        }
        questionIds.add(question.id);

        if (question.type === 'number' && question.semantic) {
          semanticCount.set(question.semantic, (semanticCount.get(question.semantic) ?? 0) + 1);
        }
        if (question.type === 'signature') signatures += 1;
        if (question.isCritical && question.type !== 'boolean_tri') {
          ctx.addIssue({
            code: 'custom',
            message: 'Solo las preguntas boolean_tri pueden ser críticas',
            path: [...path, 'isCritical'],
          });
        }
      });
    });

    for (const [semantic, count] of semanticCount) {
      if (count > 1) {
        ctx.addIssue({ code: 'custom', message: `Solo puede haber una pregunta con semantic "${semantic}"`, path: ['sections'] });
      }
    }
    if (signatures > 1) {
      ctx.addIssue({ code: 'custom', message: 'Solo puede haber una pregunta de firma', path: ['sections'] });
    }
  });
export type ChecklistTemplateSchema = z.infer<typeof templateSchema>;

/** Valida y normaliza (aplica defaults) un JSON de plantilla. Lanza ZodError si es inválido. */
export function parseTemplateSchema(input: unknown): ChecklistTemplateSchema {
  return templateSchema.parse(input);
}

/** Recorre todas las preguntas de una plantilla en orden. */
export function* iterateQuestions(
  tpl: ChecklistTemplateSchema,
): Generator<{ section: ChecklistSection; question: ChecklistQuestion }> {
  for (const section of tpl.sections) {
    for (const question of section.questions) {
      yield { section, question };
    }
  }
}
