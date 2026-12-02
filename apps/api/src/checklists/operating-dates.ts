/**
 * Días de operación de un móvil por fechas concretas: calendario personalizado o planilla Excel.
 * Módulo puro (sin dependencias): lo usan la API y el frontend (alias `@contract`).
 *
 * Cada móvil tiene UN solo modo activo (`scheduleMode`):
 * - COMPANY: los días y feriados de la empresa (Configuración > Checklist diario).
 * - WEEKLY: días fijos de la semana propios del móvil (`operatingDays`); feriados de la empresa valen.
 * - CALENDAR: fechas marcadas a mano en un calendario (semanas distintas con días distintos).
 * - IMPORT: fechas cargadas desde una planilla con dos columnas, fecha y patente.
 * En CALENDAR e IMPORT el cliente eligió cada fecha, así que mandan aunque sea feriado de la empresa.
 * Las fechas de cada modo se guardan aparte (origen CALENDAR o IMPORT) y no se mezclan.
 */

export const SCHEDULE_MODES = ['COMPANY', 'WEEKLY', 'CALENDAR', 'IMPORT'] as const;
export type ScheduleMode = (typeof SCHEDULE_MODES)[number];
export type DateSource = 'CALENDAR' | 'IMPORT';

/**
 * Modo que queda guardado (uno a la vez). Sin `scheduleMode` explícito, `operatingDays` se
 * interpreta como antes del calendario: con días = semanal, vacío = empresa (solo si el móvil no
 * está en calendario o planilla, para no sacarlo de ahí). Semanal sin días = los de la empresa.
 */
export function resolveScheduleMode<M extends string>(
  input: { scheduleMode?: M; operatingDays?: number[] },
  current?: { scheduleMode?: M | null; operatingDays?: number[] | null },
): M | 'COMPANY' | 'WEEKLY' | undefined {
  let mode: M | 'COMPANY' | 'WEEKLY' | undefined = input.scheduleMode;
  const cur = current?.scheduleMode ?? 'COMPANY';
  if (!mode && input.operatingDays !== undefined && (!current || cur === 'COMPANY' || cur === 'WEEKLY')) {
    mode = input.operatingDays.length ? 'WEEKLY' : 'COMPANY';
  }
  if (mode === 'WEEKLY' && !(input.operatingDays ?? current?.operatingDays ?? []).length) mode = 'COMPANY';
  return mode;
}

/** Fechas de calendario guardadas por móvil (hacia adelante). */
export const MAX_CALENDAR_DATES = 400;
/** Hasta cuántos días hacia adelante se aceptan fechas. */
export const MAX_FUTURE_DAYS = 400;
/** Filas por planilla. */
export const MAX_IMPORT_ROWS = 10_000;

const ISO_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const DMY_RE = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/;
const YMD_SLASH_RE = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/;

const pad = (n: number) => String(n).padStart(2, '0');

function validYmd(y: number, m: number, d: number): string | null {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Número de serie de fecha de Excel → `YYYY-MM-DD` (sistema 1900 o 1904). */
export function excelSerialToDate(serial: number, date1904 = false): string | null {
  if (!Number.isFinite(serial)) return null;
  const days = Math.floor(serial);
  // 1900: el día 0 es 1899-12-30 (Excel cuenta el 29-02-1900 que no existió). 1904: 1904-01-01.
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const dt = new Date(base + days * 86_400_000);
  return validYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/**
 * Lee la fecha de una celda. Acepta lo que suele venir en una planilla chilena:
 * fecha de Excel (número de serie), `05-12-2026`, `05/12/2026`, `5.12.26`, `2026-12-05`,
 * `2026/12/05` o un ISO con hora. Día primero cuando es ambiguo (formato de Chile).
 */
export function parseOperationDate(raw: unknown, opts: { date1904?: boolean } = {}): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return raw >= 1 && raw < 100_000 ? excelSerialToDate(raw, opts.date1904) : null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : validYmd(raw.getUTCFullYear(), raw.getUTCMonth() + 1, raw.getUTCDate());
  if (typeof raw !== 'string') return null;
  const s = raw.trim().replace(/T.*$/, '').replace(/\s+\d{1,2}:\d{2}(:\d{2})?$/, '');
  if (!s) return null;
  let m = ISO_RE.exec(s) ?? YMD_SLASH_RE.exec(s);
  if (m) return validYmd(Number(m[1]), Number(m[2]), Number(m[3]));
  m = DMY_RE.exec(s);
  if (m) {
    const y = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return validYmd(y, Number(m[2]), Number(m[1]));
  }
  if (/^\d+(\.\d+)?$/.test(s)) return parseOperationDate(Number(s), opts);
  return null;
}

/** Patente comparable: mayúsculas, sin espacios, puntos ni guiones ("ab-cd 12" = "ABCD12"). */
export function normalizePlate(raw: unknown): string {
  return String(raw ?? '')
    .normalize('NFKD')
    .replace(/[^0-9A-Za-z]/g, '')
    .toUpperCase();
}

export interface ImportRow {
  /** N.º de fila en la planilla (1 = primera fila), para que el cliente la ubique. */
  row: number;
  date: string | number | null;
  plate: string | null;
}

const DATE_HEADER = /^(fecha|date|dia|día|data|f\.? ?operaci[oó]n|fecha ?de ?operaci[oó]n|fecha ?ruta)$/i;
const PLATE_HEADER = /^(patente|placa|ppu|plate|matr[ií]cula|m[oó]vil|vehiculo|vehículo|license ?plate)$/i;

/**
 * Convierte la tabla leída de la planilla (filas de celdas) en filas fecha + patente.
 * Si la primera fila trae encabezados reconocibles ("Fecha", "Patente"…) se usan esas columnas
 * en cualquier orden; si no, la columna A es la fecha y la B la patente. Filas vacías se ignoran.
 */
export function rowsFromTable(table: unknown[][]): ImportRow[] {
  let dateCol = 0;
  let plateCol = 1;
  let start = 0;
  const first = (table[0] ?? []).map((c) => String(c ?? '').trim());
  const d = first.findIndex((c) => DATE_HEADER.test(c));
  const p = first.findIndex((c) => PLATE_HEADER.test(c));
  if (d >= 0 && p >= 0 && d !== p) {
    dateCol = d;
    plateCol = p;
    start = 1;
  } else if (first.length && parseOperationDate(table[0]![0]) === null && /[a-záéíóúñ]{3,}/i.test(first[0] ?? '')) {
    // Encabezado con otros nombres (p. ej. "Día de ruta" / "Móvil asignado"): se salta.
    start = 1;
  }
  const out: ImportRow[] = [];
  for (let i = start; i < table.length; i++) {
    const r = table[i] ?? [];
    const date = r[dateCol];
    const plate = r[plateCol];
    const empty = (v: unknown) => v === null || v === undefined || String(v).trim() === '';
    if (empty(date) && empty(plate)) continue;
    out.push({
      row: i + 1,
      date: typeof date === 'number' ? date : empty(date) ? null : String(date).trim(),
      plate: empty(plate) ? null : String(plate).trim(),
    });
  }
  return out;
}

export type ImportRowStatus = 'OK' | 'DUPLICATE' | 'INVALID_DATE' | 'MISSING_PLATE' | 'UNKNOWN_PLATE' | 'PAST_DATE' | 'TOO_FAR';

export interface ImportRowResult {
  row: number;
  /** Fecha leída (`YYYY-MM-DD`) o lo que venía en la celda si no se pudo leer. */
  date: string | null;
  rawDate: string | null;
  plate: string | null;
  status: ImportRowStatus;
  vehicleId: string | null;
  identifier: string | null;
}

export interface ImportPlan {
  rows: ImportRowResult[];
  /** Fechas válidas por vehículo. */
  byVehicle: Map<string, Set<string>>;
  /** Rango de fechas válidas de la planilla (lo que se reemplaza en modo REPLACE). */
  from: string | null;
  to: string | null;
}

/** Suma días a una fecha `YYYY-MM-DD`. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Valida cada fila contra los vehículos que el usuario puede editar. Las patentes se comparan
 * normalizadas; una patente que no está (o que no es de su alcance) se informa como desconocida.
 * Fechas pasadas no se cargan (ya no sirven para pedir el checklist) y se informan.
 */
export function planImport(rows: ImportRow[], vehicles: { id: string; identifier: string }[], today: string, opts: { date1904?: boolean } = {}): ImportPlan {
  const byPlate = new Map<string, { id: string; identifier: string }>();
  for (const v of vehicles) byPlate.set(normalizePlate(v.identifier), v);
  const limit = addDays(today, MAX_FUTURE_DAYS);
  const byVehicle = new Map<string, Set<string>>();
  let from: string | null = null;
  let to: string | null = null;
  const results = rows.map((r): ImportRowResult => {
    const rawDate = r.date === null ? null : String(r.date);
    const date = parseOperationDate(r.date, opts);
    const plate = r.plate?.trim() || null;
    const base = { row: r.row, date: date ?? rawDate, rawDate, plate, vehicleId: null, identifier: null };
    if (!date) return { ...base, status: 'INVALID_DATE' };
    if (!plate) return { ...base, status: 'MISSING_PLATE' };
    const v = byPlate.get(normalizePlate(plate));
    if (!v) return { ...base, status: 'UNKNOWN_PLATE' };
    const found = { ...base, vehicleId: v.id, identifier: v.identifier };
    if (date < today) return { ...found, status: 'PAST_DATE' };
    if (date > limit) return { ...found, status: 'TOO_FAR' };
    const set = byVehicle.get(v.id) ?? new Set<string>();
    if (set.has(date)) return { ...found, status: 'DUPLICATE' };
    set.add(date);
    byVehicle.set(v.id, set);
    if (!from || date < from) from = date;
    if (!to || date > to) to = date;
    return { ...found, status: 'OK' };
  });
  return { rows: results, byVehicle, from, to };
}

/** Ejemplo para la planilla descargable: lunes, miércoles y viernes de las próximas dos semanas. */
export function sampleImportRows(plates: string[], today: string): { date: string; plate: string }[] {
  const list = plates.length ? plates.slice(0, 3) : ['ABCD12', 'EFGH34'];
  // Próximo lunes (si hoy es lunes, el de hoy).
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
  const monday = addDays(today, (8 - (dow === 0 ? 7 : dow)) % 7);
  const out: { date: string; plate: string }[] = [];
  list.forEach((plate, i) => {
    // Cada móvil con su propia ruta: L-Mi-V, Ma-J, y L-Ma-V.
    const patterns = [[0, 2, 4, 7, 9, 11], [1, 3, 8, 10], [0, 1, 4, 7, 8, 11]];
    for (const off of patterns[i % patterns.length]!) out.push({ date: addDays(monday, off), plate });
  });
  return out.sort((a, b) => (a.date === b.date ? a.plate.localeCompare(b.plate) : a.date.localeCompare(b.date)));
}
