/**
 * Vinculación equipo GPS ↔ vehículo por patente. Funciona igual para todos los proveedores:
 * cada adaptador entrega el nombre de la unidad (Wialon `nm`, Traccar `name`, Plaspy `name`,
 * GPSWOX `name` cuando se integre) y aquí se busca la patente normalizada dentro de ese nombre.
 *
 * Ejemplos que coinciden con la patente "BBCL-45": "BBCL45", "Camión 12 - BB·CL·45", "bbcl 45 (Juan)".
 */

/** Mayúsculas, sin acentos y solo letras/dígitos: "bb·cl-45" → "BBCL45". */
export function normalizePlate(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/** Largo mínimo de patente normalizada para evitar coincidencias triviales ("12", "ABC"). */
const MIN_PLATE_LENGTH = 5;

/** true si la patente aparece dentro del nombre de la unidad (ambos normalizados). */
export function nameContainsPlate(unitName: string, plate: string): boolean {
  const p = normalizePlate(plate);
  if (p.length < MIN_PLATE_LENGTH) return false;
  return normalizePlate(unitName).includes(p);
}

export interface PlateCandidate {
  id: string;
  identifier: string;
}

/**
 * Vehículo que coincide con el nombre de la unidad. Devuelve `ambiguous` si hay más de uno
 * (p. ej. patentes "ABCD12" y "BCD12"): esos casos se vinculan a mano.
 */
export function matchUnitToVehicle<T extends PlateCandidate>(unitName: string, vehicles: T[]): { match: T | null; ambiguous: boolean } {
  const hits = vehicles.filter((v) => nameContainsPlate(unitName, v.identifier));
  if (hits.length === 1) return { match: hits[0]!, ambiguous: false };
  return { match: null, ambiguous: hits.length > 1 };
}
