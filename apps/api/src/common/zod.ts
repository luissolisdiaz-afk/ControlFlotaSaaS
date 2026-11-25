import { z } from 'zod';
import { unprocessable } from './api-error';

/** Valida un cuerpo/consulta con zod y lanza 422 `validation_failed` con los detalles. */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (!result.success) throw unprocessable('validation_failed', result.error.issues, 'Datos inválidos');
  return result.data;
}

export const uuid = z.string().uuid();

/** Texto opcional que se guarda como NULL si viene vacío. */
export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

/** Fecha sin hora `YYYY-MM-DD` (columnas @db.Date). */
export const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato YYYY-MM-DD');

export const isoDateTime = z.string().datetime({ offset: true });

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const timeZone = z.string().max(64).refine(isValidTimeZone, 'Zona horaria IANA inválida');

/** Posición GPS que envía el dispositivo al iniciar / terminar un checklist o una ruta. */
export const geoFixSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracyM: z.number().min(0).max(100_000),
  timestampUtc: isoDateTime,
  timezone: timeZone,
  address: optionalText(500),
});
export type GeoFixInput = z.infer<typeof geoFixSchema>;
