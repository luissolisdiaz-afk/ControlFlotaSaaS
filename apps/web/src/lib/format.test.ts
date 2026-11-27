import { describe, expect, it } from 'vitest';
import { kmToUnit, localized, unitToKm, unitToLiters } from './format';

describe('formato regional', () => {
  it('convierte km↔mi y gal→L', () => {
    expect(Math.round(kmToUnit(160.9344, 'MI'))).toBe(100);
    expect(unitToKm(100, 'KM')).toBe(100);
    expect(unitToKm(1, 'MI')).toBeCloseTo(1.609344);
    expect(unitToLiters(1, 'GALLONS')).toBeCloseTo(3.7854);
  });
  it('elige el idioma del usuario y luego el del tenant', () => {
    expect(localized({ es: 'Frenos', en: 'Brakes' }, 'en-US')).toBe('Brakes');
    expect(localized({ es: 'Frenos', en: 'Brakes' }, 'pt', 'en')).toBe('Brakes');
    expect(localized({ es: 'Frenos' }, 'pt')).toBe('Frenos');
  });
});
