/**
 * Lectura de una licencia médica en PDF a partir de su texto, para autorrellenar el
 * formulario (pedido de Luis: "si están en PDF se autorrellenan; si es imagen, a mano").
 *
 * Pensado para el comprobante de la Licencia Médica Electrónica chilena (I-Med, Medipass y
 * similares) y para PDF generados por las mutuales: busca el folio / N.º de licencia, la
 * fecha de inicio del reposo, la cantidad de días y la fecha de término. Funciona con
 * "Etiqueta: valor" en la misma línea, con el valor en la línea siguiente y con tablas
 * (encabezados en una fila y valores en la de abajo).
 *
 * Privacidad: NUNCA se lee el diagnóstico ni otros datos de salud; las líneas que los
 * mencionan se descartan antes de buscar. Del PDF solo salen fechas, días y folio.
 *
 * Código puro (sin dependencias): lo usan la API y el modo demo de la web.
 */
import { findDate, normalizeText } from '../expenses/invoice-extract';
import { calendarDays, endFromDays } from './leave-rules';

export type LeaveExtractionStatus = 'EXTRACTED' | 'PARTIAL' | 'FAILED' | 'MANUAL';
export type LeaveExtractionField = 'startsOn' | 'endsOn' | 'days' | 'folio' | 'issuedOn';

/** Códigos estables de advertencia (la web los traduce: `leaves.warnings.<code>`). */
export type LeaveExtractionWarning =
  | 'no_text' // PDF escaneado o sin texto
  | 'image' // Foto: se rellena a mano
  | 'start_not_found'
  | 'days_not_found'
  | 'days_mismatch' // Inicio + días no calza con la fecha de término impresa
  | 'end_calculated'; // La fecha de término se calculó con inicio + días

export interface LeaveExtraction {
  status: LeaveExtractionStatus;
  startsOn: string | null;
  endsOn: string | null;
  days: number | null;
  folio: string | null;
  issuedOn: string | null;
  /** De dónde salió cada dato: impreso en el PDF o calculado. */
  sources: Partial<Record<LeaveExtractionField, 'PDF' | 'CALCULATED'>>;
  warnings: LeaveExtractionWarning[];
}

export const MANUAL_EXTRACTION: LeaveExtraction = {
  status: 'MANUAL',
  startsOn: null,
  endsOn: null,
  days: null,
  folio: null,
  issuedOn: null,
  sources: {},
  warnings: ['image'],
};

/** Datos de salud que nunca se leen: la línea entera se ignora. */
const SENSITIVE = /DIAGNOSTICO|CIE[- ]?10|PATOLOGIA|ENFERMEDAD|ANTECEDENTES|SINTOMA|CODIGO DIAG/;

const START = /INICIO|A CONTAR|DESDE|COMIENZ/;
const END = /TERMINO|HASTA|FIN DEL REPOSO|FIN REPOSO|FECHA FIN|VENCE/;
const ISSUED = /EMISION|EMITIDA|OTORGAMIENTO|FECHA DE OTORG|FECHA LICENCIA|FECHA DE LA LICENCIA/;
const DAYS = /\bN[°ºO.]*\s*(?:DE\s+)?DIAS\b|\bDIAS\s+DE\s+REPOSO\b|\bCANTIDAD\s+DE\s+DIAS\b|\bTOTAL\s+DE\s+DIAS\b|\bDIAS\b/;
const FOLIO = /\bFOLIO\b|\bN[°ºO.]*\s*(?:DE\s+)?LICENCIA\b|\bNUMERO\s+(?:DE\s+)?LICENCIA\b|\bLICENCIA\s+N[°ºO.]*/;

/** Par etiqueta → valor sacado del documento. */
interface Pair {
  label: string;
  value: string;
}

/**
 * Convierte los renglones en pares etiqueta/valor:
 * - "Inicio reposo: 03/11/2026" → { label: "INICIO REPOSO", value: "03/11/2026" }
 * - Renglón de encabezados con tabuladores y renglón de valores con la misma cantidad de celdas.
 * - Etiqueta sola en un renglón y el valor en el siguiente.
 */
function pairsOf(lines: string[]): Pair[] {
  const out: Pair[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const cells = line.split('\t').map((c) => c.trim()).filter(Boolean);
    const next = lines[i + 1];
    const nextCells = next?.split('\t').map((c) => c.trim()).filter(Boolean) ?? [];
    // Tabla: encabezados sin números y valores con la misma cantidad de celdas.
    if (cells.length >= 2 && nextCells.length === cells.length && !/\d/.test(cells.join(' ')) && /\d/.test(nextCells.join(' '))) {
      cells.forEach((c, k) => out.push({ label: c, value: nextCells[k] }));
      i++;
      continue;
    }
    for (const cell of cells) {
      const m = cell.match(/^([^:]{2,60}):\s*(.*)$/);
      if (m) out.push({ label: m[1].trim(), value: m[2].trim() });
      else out.push({ label: cell, value: cell });
    }
    // Etiqueta sin valor ("Fecha de inicio") y el dato en el renglón siguiente.
    const last = cells.at(-1) ?? '';
    if (next !== undefined && !/\d/.test(last) && nextCells.length === 1 && /\d/.test(nextCells[0])) {
      out.push({ label: last.replace(/:$/, ''), value: nextCells[0] });
    }
  }
  return out;
}

function daysIn(value: string): number | null {
  // "7", "07 DIAS", "7 (SIETE)"; se descartan fechas y RUT.
  if (findDate(value)) return null;
  const m = value.match(/(?:^|[^\d.\-/])(\d{1,3})(?![\d.\-/])/);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= 366 ? n : null;
}

function folioIn(value: string): string | null {
  const m = value.match(/\b(\d[\d.\-]{3,18}[\dK])\b/);
  if (!m || findDate(m[1])) return null;
  return m[1].replace(/\./g, '').slice(0, 40);
}

export function extractMedicalLeave(rawLines: string[]): LeaveExtraction {
  const lines = rawLines.map(normalizeText).filter((l) => l && !SENSITIVE.test(l));
  if (!lines.length) return { ...MANUAL_EXTRACTION, status: 'FAILED', warnings: ['no_text'] };
  const pairs = pairsOf(lines);
  const sources: LeaveExtraction['sources'] = {};
  const warnings: LeaveExtractionWarning[] = [];

  const first = <T>(test: RegExp, read: (v: string) => T | null, exclude?: RegExp): T | null => {
    for (const p of pairs) {
      if (!test.test(p.label) || exclude?.test(p.label)) continue;
      // Sin dos puntos, el valor es lo que sigue a la etiqueta ("DESDE 03/11 HASTA 09/11").
      const m = p.value === p.label ? p.label.match(test) : null;
      const v = read(m ? p.label.slice(m.index! + m[0].length) : p.value);
      if (v !== null) return v;
    }
    return null;
  };

  let startsOn = first(START, findDate, ISSUED);
  let endsOn = first(END, findDate);
  let days = first(DAYS, daysIn, /FECHA/);
  const folio = first(FOLIO, folioIn, /FECHA|DIAS/);
  const issuedOn = first(ISSUED, findDate);

  if (startsOn) sources.startsOn = 'PDF';
  if (endsOn) sources.endsOn = 'PDF';
  if (days) sources.days = 'PDF';
  if (folio) sources.folio = 'PDF';
  if (issuedOn) sources.issuedOn = 'PDF';

  // Sin fecha de inicio explícita, muchos comprobantes dicen "reposo desde la fecha de emisión".
  if (!startsOn && issuedOn && days) {
    startsOn = issuedOn;
    sources.startsOn = 'CALCULATED';
  }
  if (startsOn && endsOn && endsOn < startsOn) endsOn = null;
  if (startsOn && days && !endsOn) {
    endsOn = endFromDays(startsOn, days);
    sources.endsOn = 'CALCULATED';
    warnings.push('end_calculated');
  } else if (startsOn && endsOn && !days) {
    days = calendarDays(startsOn, endsOn);
    sources.days = 'CALCULATED';
  } else if (startsOn && endsOn && days && calendarDays(startsOn, endsOn) !== days) {
    warnings.push('days_mismatch');
  }
  if (!startsOn) warnings.push('start_not_found');
  if (!days && !endsOn) warnings.push('days_not_found');

  const status: LeaveExtractionStatus = startsOn && endsOn ? 'EXTRACTED' : startsOn || endsOn || days || folio ? 'PARTIAL' : 'FAILED';
  if (status === 'FAILED' && !warnings.includes('no_text')) warnings.push('no_text');
  return { status, startsOn, endsOn, days, folio, issuedOn, sources, warnings };
}
