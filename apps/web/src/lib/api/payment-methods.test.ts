import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PAYMENT_METHODS } from './types';

// "Registrar pago" mandaba method: 'TRANSFER' y la API solo acepta su enum → 422 "Datos inválidos".
describe('medios de pago', () => {
  it('coinciden con el enum PaymentMethod de la API', () => {
    const schema = readFileSync(fileURLToPath(new URL('../../../../api/prisma/schema.prisma', import.meta.url)), 'utf8');
    const block = /enum PaymentMethod \{([^}]*)\}/.exec(schema)?.[1] ?? '';
    const apiValues = block
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^[A-Z_]+$/.test(l));
    expect(apiValues.length).toBeGreaterThan(0);
    expect([...PAYMENT_METHODS].sort()).toEqual(apiValues.sort());
  });

  it('la pantalla de facturación envía un medio de pago válido', () => {
    const page = readFileSync(fileURLToPath(new URL('../../pages/platform/billing-page.tsx', import.meta.url)), 'utf8');
    const sent = [...page.matchAll(/method:\s*'([A-Z_]+)'/g)].map((m) => m[1]);
    expect(sent.length).toBeGreaterThan(0);
    for (const m of sent) expect(PAYMENT_METHODS as readonly string[]).toContain(m);
  });
});
