/** Distancia en metros entre dos coordenadas (fórmula del haversine). */
export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

/** Fecha local `YYYY-MM-DD` de un instante en una zona horaria IANA. */
export function localDateKey(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

/**
 * Inicio (UTC) del día local que contiene `date` en `timeZone`. Sirve para filtrar
 * "checklists de hoy" con un índice por fecha sin traer todas las filas.
 */
export function startOfLocalDay(date: Date, timeZone: string): Date {
  const key = localDateKey(date, timeZone);
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  // Medianoche UTC de ese día y corrección por el desfase de la zona en ese instante.
  const guess = Date.UTC(y, m - 1, d);
  const offset = tzOffsetMs(new Date(guess), timeZone);
  let start = guess - offset;
  // Si cruzamos un cambio de horario, recalcula con el desfase del instante resultante.
  const offset2 = tzOffsetMs(new Date(start), timeZone);
  if (offset2 !== offset) start = guess - offset2;
  return new Date(start);
}

function tzOffsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}
