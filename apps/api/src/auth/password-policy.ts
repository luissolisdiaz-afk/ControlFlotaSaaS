import { z } from 'zod';

/** Contraseña: 10-128 caracteres con letras y números (NIST 800-63B: largo antes que complejidad). */
export const newPasswordSchema = z
  .string()
  .min(10, 'Mínimo 10 caracteres')
  .max(128)
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), 'Debe tener letras y números');
