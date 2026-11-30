/**
 * Lectura de montos de una factura de proveedor (PDF) a partir de su texto.
 *
 * Pensado para las facturas electrónicas chilenas (DTE del SII): el recuadro de totales
 * trae "MONTO NETO", "MONTO EXENTO", "I.V.A. 19%", impuestos adicionales y "TOTAL", y el
 * recuadro rojo de arriba trae el RUT del emisor, el tipo de documento y el folio.
 * También funciona con boletas y con facturas de otros formatos parecidos.
 *
 * Es código puro y sin dependencias: lo usan la API (NestJS) y el modo demo de la web.
 * Si un monto no aparece, se calcula a partir de los otros y se marca como CALCULATED,
 * y la persona siempre puede corregirlo a mano antes de confirmar.
 */

export type ExpenseDocumentType = 'FACTURA' | 'FACTURA_EXENTA' | 'BOLETA' | 'NOTA_CREDITO' | 'OTHER';
/** MANUAL = foto de la boleta o factura: no se lee, los datos se ingresan a mano. */
export type ExtractionStatus = 'EXTRACTED' | 'PARTIAL' | 'FAILED' | 'MANUAL';
export type AmountField = 'netAmount' | 'exemptAmount' | 'taxAmount' | 'otherTaxesAmount' | 'totalAmount';
export type AmountSource = 'PDF' | 'CALCULATED';

/** Códigos estables de advertencia (la web los traduce: `expenses.warnings.<code>`). */
export type ExtractionWarning =
  | 'no_text' // PDF escaneado o sin texto: hay que ingresar los montos a mano
  | 'total_not_found'
  | 'amounts_estimated_from_total' // Solo se encontró el total: neto e IVA calculados con la tasa
  | 'tax_rate_mismatch' // El IVA no corresponde a la tasa sobre el neto
  | 'totals_do_not_add_up' // Neto + exento + IVA + otros ≠ total
  | 'credit_note' // Nota de crédito: resta del gasto del mes
  | 'date_not_found'
  | 'supplier_not_found';

export interface InvoiceExtraction {
  status: ExtractionStatus;
  documentType: ExpenseDocumentType;
  documentNumber: string | null;
  supplierName: string | null;
  /** RUT normalizado `76543210-3` (sin puntos, DV en mayúscula). */
  supplierTaxId: string | null;
  /** `YYYY-MM-DD` */
  issueDate: string | null;
  netAmount: number | null;
  exemptAmount: number | null;
  taxAmount: number | null;
  otherTaxesAmount: number | null;
  totalAmount: number | null;
  sources: Partial<Record<AmountField, AmountSource>>;
  warnings: ExtractionWarning[];
}

export interface ExtractOptions {
  /** Tasa de IVA (Chile 0.19). */
  taxRate: number;
  /** Decimales de la moneda (CLP 0). */
  decimals: number;
  /** RUT de la propia empresa (receptor), para no confundirlo con el del proveedor. */
  ownTaxId?: string | null;
}

// --- Utilidades ------------------------------------------------------------------------------

/** Mayúsculas, sin tildes y con espacios simples (conserva los tabuladores entre celdas). */
export function normalizeText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[  ]+/g, ' ')
    .trim();
}

export function roundTo(value: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * f) / f;
}

/**
 * Convierte "$ 1.234.567", "1.234,50", "1,234.50" o "119000" en número.
 * Con moneda sin decimales (CLP) un separador seguido de 3 dígitos siempre es de miles.
 */
export function parseAmount(raw: string, decimals: number): number | null {
  let s = raw.replace(/[$\s]/g, '').replace(/^CLP/i, '');
  const negative = /^-|^\(.*\)$/.test(s);
  s = s.replace(/[-()]/g, '');
  if (!/^\d[\d.,]*$/.test(s)) return null;
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  let intPart = s;
  let frac = '';
  if (lastDot >= 0 && lastComma >= 0) {
    const sep = lastDot > lastComma ? '.' : ',';
    const i = s.lastIndexOf(sep);
    intPart = s.slice(0, i);
    frac = s.slice(i + 1);
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? '.' : ',';
    const parts = s.split(sep);
    const tail = parts[parts.length - 1];
    const thousands = parts.length > 2 || tail.length === 3 || decimals === 0;
    if (!thousands) {
      intPart = parts.slice(0, -1).join('');
      frac = tail;
    }
  }
  intPart = intPart.replace(/[.,]/g, '');
  if (!intPart) return null;
  const n = Number(frac ? `${intPart}.${frac}` : intPart);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

/** Valida el dígito verificador (módulo 11) y devuelve el RUT como `12345678-K`. */
export function normalizeRut(raw: string): string | null {
  const m = raw.replace(/[.\s]/g, '').toUpperCase().match(/^(\d{6,8})-?([\dK])$/);
  if (!m) return null;
  const [, body, dv] = m;
  let sum = 0;
  let mul = 2;
  for (let i = body.length - 1; i >= 0; i--) {
    sum += Number(body[i]) * mul;
    mul = mul === 7 ? 2 : mul + 1;
  }
  const r = 11 - (sum % 11);
  const expected = r === 11 ? '0' : r === 10 ? 'K' : String(r);
  return expected === dv ? `${Number(body)}-${dv}` : null;
}

const MONTHS: Record<string, number> = {
  ENERO: 1, FEBRERO: 2, MARZO: 3, ABRIL: 4, MAYO: 5, JUNIO: 6, JULIO: 7, AGOSTO: 8,
  SEPTIEMBRE: 9, SETIEMBRE: 9, OCTUBRE: 10, NOVIEMBRE: 11, DICIEMBRE: 12,
};

function isoDate(y: number, m: number, d: number): string | null {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1) return null;
  return date.toISOString().slice(0, 10);
}

/** Primera fecha de la línea normalizada: "12 DE NOVIEMBRE DEL 2026", "12-11-2026", "2026-11-12". */
export function findDate(line: string): string | null {
  let m = line.match(/\b(\d{1,2})\s+DE\s+([A-Z]+)\s+(?:DE|DEL)\s+(\d{4})\b/);
  if (m && MONTHS[m[2]]) return isoDate(Number(m[3]), MONTHS[m[2]], Number(m[1]));
  m = line.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = line.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/);
  if (m) return isoDate(Number(m[3]), Number(m[2]), Number(m[1]));
  return null;
}

// --- Etiquetas del recuadro de totales -----------------------------------------------------------

type Label = { field: AmountField; re: RegExp };

// El orden importa: las etiquetas largas primero para que "TOTAL NETO" no se lea como "TOTAL".
const LABELS: Label[] = [
  { field: 'netAmount', re: /\b(?:MONTO|TOTAL|SUB\s?TOTAL|VALOR)\s+NETO\b|\bNETO\b|\bMONTO\s+AFECTO\b|\bAFECTO\b/g },
  { field: 'exemptAmount', re: /\b(?:MONTO|TOTAL|VALOR)\s+EXENTO\b|\bEXENTO\b/g },
  { field: 'taxAmount', re: /\bI\.?\s?V\.?\s?A\.?(?=[\s:(\d%$]|$)/g },
  { field: 'otherTaxesAmount', re: /\bIMP(?:UESTO|\.)?\s+(?:ESPECIFICO|ADICIONAL|ADIC\.?)\b|\bI\.?L\.?A\.?(?=\s)/g },
  { field: 'totalAmount', re: /\b(?:MONTO\s+TOTAL|TOTAL\s+A\s+PAGAR|TOTAL\s+FACTURA|TOTAL)\b/g },
];

// Montos: "$ 1.234.567", "1.234,50", "119000". Los porcentajes ("19%") se quitan antes.
const AMOUNT_RE = /-?\$?\s?\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|-?\$?\s?\d+(?:[.,]\d{1,2})?/g;

interface Candidate {
  field: AmountField;
  value: number;
  line: number;
}

function amountsIn(segment: string, decimals: number): number[] {
  const cleaned = segment.replace(/\(?\d{1,2}(?:[.,]\d+)?\s?%\)?/g, ' ');
  const out: number[] = [];
  for (const m of cleaned.matchAll(AMOUNT_RE)) {
    const v = parseAmount(m[0], decimals);
    if (v !== null) out.push(v);
  }
  return out;
}

/** Busca cada etiqueta y el primer monto que la sigue en la misma línea (o en la siguiente). */
function findCandidates(lines: string[], decimals: number): Candidate[] {
  const out: Candidate[] = [];
  lines.forEach((line, idx) => {
    if (/\b(?:DESCUENTO|RECARGO)\b/.test(line)) return;
    const hits: { field: AmountField; start: number; end: number }[] = [];
    for (const { field, re } of LABELS) {
      re.lastIndex = 0;
      for (const m of line.matchAll(re)) {
        const start = m.index ?? 0;
        const end = start + m[0].length;
        if (hits.some((h) => start < h.end && end > h.start)) continue;
        hits.push({ field, start, end });
      }
    }
    hits.sort((a, b) => a.start - b.start);
    hits.forEach((h, i) => {
      const segment = line.slice(h.end, hits[i + 1]?.start ?? line.length);
      let values = amountsIn(segment, decimals);
      // Etiqueta sola en su línea: el valor está en la línea siguiente.
      if (!values.length && i === hits.length - 1 && line.slice(h.end).trim().length < 3 && lines[idx + 1]) {
        const next = lines[idx + 1];
        if (!LABELS.some((l) => new RegExp(l.re.source).test(next))) values = amountsIn(next, decimals);
      }
      // Encabezado de tabla ("Cant. Precio Total"): nada de montos cerca, se ignora.
      if (values.length) out.push({ field: h.field, value: Math.abs(values[0]), line: idx });
    });
  });
  return out;
}

// --- Encabezado: tipo, folio, RUT, fecha, proveedor -------------------------------------------------

function documentTypeOf(text: string): ExpenseDocumentType {
  if (/NOTA\s+DE\s+CREDITO/.test(text)) return 'NOTA_CREDITO';
  if (/FACTURA\s+(?:NO\s+AFECTA|EXENTA)/.test(text)) return 'FACTURA_EXENTA';
  if (/\bFACTURA\b/.test(text)) return 'FACTURA';
  if (/\bBOLETA\b/.test(text)) return 'BOLETA';
  return 'OTHER';
}

const RUT_RE = /\b\d{1,2}\.?\d{3}\.?\d{3}\s?-\s?[\dK]\b/g;
const HEADER_WORDS =
  /\b(?:R\.?\s?U\.?\s?T|RUT|FACTURA|BOLETA|NOTA DE|ELECTRONICA|S\.?I\.?I|GIRO|DIRECCION|COMUNA|CIUDAD|FECHA|SENOR|TELEFONO|FONO|EMAIL|CORREO|PAGINA|TIMBRE|N[°O]|FOLIO)\b/;

function findSupplier(lines: string[], ownTaxId: string | null): { taxId: string | null; name: string | null } {
  let taxId: string | null = null;
  let rutLine = -1;
  for (let i = 0; i < lines.length && !taxId; i++) {
    // El RUT del receptor viene junto a "SEÑOR(ES)" / "RUT CLIENTE": se salta.
    if (/\bSENOR|\bCLIENTE\b|\bRECEPTOR\b/.test(lines[i])) continue;
    for (const m of lines[i].matchAll(RUT_RE)) {
      const rut = normalizeRut(m[0]);
      if (rut && rut !== ownTaxId) {
        taxId = rut;
        rutLine = i;
        break;
      }
    }
  }
  // Razón social: la primera celda con letras del encabezado que no es una etiqueta.
  let name: string | null = null;
  const limit = Math.min(lines.length, Math.max(rutLine + 2, 8));
  for (let i = 0; i < limit && !name; i++) {
    for (const cell of lines[i].split('\t')) {
      const c = cell.replace(RUT_RE, '').replace(/[:|]/g, ' ').replace(/\s+/g, ' ').trim();
      if (c.length >= 4 && /[A-Z]{3,}/.test(c) && !HEADER_WORDS.test(c) && !/^\d/.test(c)) {
        name = c;
        break;
      }
    }
  }
  return { taxId, name };
}

function findDocumentNumber(lines: string[]): string | null {
  const titleIdx = lines.findIndex((l) => /\b(?:FACTURA|BOLETA|NOTA DE CREDITO)\b/.test(l));
  const re = /(?:\bN\s?[°ºO]\.?|\bNRO\.?|\bFOLIO|\bNUMERO)\s*:?\s*(\d{1,10})\b/;
  const order = titleIdx >= 0 ? [...lines.slice(titleIdx, titleIdx + 4), ...lines] : lines;
  for (const l of order) {
    const m = l.replace(/[º°]/g, '°').match(re);
    if (m) return String(Number(m[1]));
  }
  return null;
}

function findIssueDate(lines: string[]): string | null {
  const labeled = lines.find((l) => /FECHA\s*(?:DE\s*)?EMISION/.test(l) && findDate(l));
  if (labeled) return findDate(labeled);
  for (const l of lines) {
    if (/VENCIMIENTO|RESOLUCION|RES\.|VERIFIQUE/.test(l)) continue;
    const d = findDate(l);
    if (d) return d;
  }
  return null;
}

// --- Montos: elige la combinación que cuadra -------------------------------------------------------

function pick(cands: Candidate[], field: AmountField): number[] {
  // Último primero: el recuadro de totales va al final del documento.
  const vals = cands.filter((c) => c.field === field).sort((a, b) => b.line - a.line).map((c) => c.value);
  return [...new Set(vals)];
}

const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

/**
 * Extrae los datos de una factura desde sus líneas de texto (una línea por renglón del PDF,
 * con `\t` entre celdas separadas). Ver `pdfToLines`.
 */
export function extractInvoice(rawLines: string[], opts: ExtractOptions): InvoiceExtraction {
  const { taxRate, decimals } = opts;
  // RUT propio sin puntos (se compara aunque su dígito verificador esté mal escrito).
  const own = opts.ownTaxId ? opts.ownTaxId.replace(/[.\s]/g, '').toUpperCase().replace(/^0+/, '') : null;
  const lines = rawLines.map(normalizeText).filter((l) => l.length > 0);
  const text = lines.join('\n');
  const warnings: ExtractionWarning[] = [];
  const sources: InvoiceExtraction['sources'] = {};
  const tol = decimals === 0 ? 1 : 0.02;
  const round = (n: number) => roundTo(n, decimals);

  const documentType = documentTypeOf(text);
  const supplier = findSupplier(lines, own);
  const base = {
    documentType,
    documentNumber: findDocumentNumber(lines),
    supplierName: supplier.name,
    supplierTaxId: supplier.taxId,
    issueDate: findIssueDate(lines),
  };
  if (!base.issueDate && lines.length) warnings.push('date_not_found');
  if (!base.supplierTaxId && !base.supplierName && lines.length) warnings.push('supplier_not_found');
  if (documentType === 'NOTA_CREDITO') warnings.push('credit_note');

  if (!lines.length) {
    return {
      ...base, status: 'FAILED', netAmount: null, exemptAmount: null, taxAmount: null, otherTaxesAmount: null, totalAmount: null,
      sources, warnings: ['no_text'],
    };
  }

  const cands = findCandidates(lines, decimals);
  const nets = pick(cands, 'netAmount');
  const exempts = pick(cands, 'exemptAmount');
  const taxes = pick(cands, 'taxAmount');
  const others = pick(cands, 'otherTaxesAmount');
  const totals = pick(cands, 'totalAmount');

  // 1) Busca una combinación neto + exento + IVA + otros = total entre los candidatos.
  let N: number | null = null;
  let E: number | null = null;
  let I: number | null = null;
  let O: number | null = null;
  let T: number | null = null;
  search: for (const t of totals) {
    for (const n of nets.length ? nets : [0]) {
      for (const e of exempts.length ? exempts : [0]) {
        for (const i of taxes.length ? taxes : [0]) {
          for (const o of others.length ? others : [0]) {
            if ((n || e) && near(n + e + i + o, t, tol)) {
              N = nets.length ? n : null;
              E = exempts.length ? e : null;
              I = taxes.length ? i : null;
              O = others.length ? o : null;
              T = t;
              break search;
            }
          }
        }
      }
    }
  }
  // 2) Si nada cuadra, el último valor de cada etiqueta.
  if (T === null) {
    N = nets[0] ?? null;
    E = exempts[0] ?? null;
    I = taxes[0] ?? null;
    O = others[0] ?? null;
    T = totals.find((t) => t >= (N ?? 0)) ?? totals[0] ?? null;
  }
  for (const [f, v] of [['netAmount', N], ['exemptAmount', E], ['taxAmount', I], ['otherTaxesAmount', O], ['totalAmount', T]] as const) {
    if (v !== null) sources[f] = 'PDF';
  }

  // 3) Completa lo que falta.
  const exenta = documentType === 'FACTURA_EXENTA';
  E ??= 0;
  O ??= 0;
  if (exenta) {
    if (T !== null && N === null && I === null) {
      if (!sources.exemptAmount) {
        E = round(T - O);
        sources.exemptAmount = 'CALCULATED';
      }
      N = 0;
      I = 0;
    }
  }
  if (T === null && N !== null) {
    if (I === null) {
      I = round(N * taxRate);
      sources.taxAmount = 'CALCULATED';
    }
    T = round(N + E + I + O);
    sources.totalAmount = 'CALCULATED';
  } else if (T !== null && N === null && I !== null) {
    N = round(T - E - I - O);
    sources.netAmount = 'CALCULATED';
  } else if (T !== null && N !== null && I === null) {
    I = round(T - N - E - O);
    sources.taxAmount = 'CALCULATED';
  } else if (T !== null && N === null && I === null) {
    const taxable = T - E - O;
    N = round(taxable / (1 + taxRate));
    I = round(taxable - N);
    sources.netAmount = 'CALCULATED';
    sources.taxAmount = 'CALCULATED';
    if (!exenta) warnings.push('amounts_estimated_from_total');
  }

  if (T === null || N === null || I === null) {
    warnings.push('total_not_found');
    return {
      ...base, status: 'FAILED', netAmount: N, exemptAmount: sources.exemptAmount ? E : null, taxAmount: I,
      otherTaxesAmount: sources.otherTaxesAmount ? O : null, totalAmount: T, sources, warnings,
    };
  }

  // 4) Verificaciones.
  if (!near(N + E + I + O, T, tol)) warnings.push('totals_do_not_add_up');
  if (N > 0 && !near(I, round(N * taxRate), Math.max(tol, N * 0.0005))) warnings.push('tax_rate_mismatch');

  const allFromPdf = sources.totalAmount === 'PDF' && (exenta || (sources.netAmount === 'PDF' && sources.taxAmount === 'PDF'));
  const blocking = warnings.some((w) => w === 'totals_do_not_add_up' || w === 'tax_rate_mismatch' || w === 'amounts_estimated_from_total');
  return {
    ...base,
    status: allFromPdf && !blocking ? 'EXTRACTED' : 'PARTIAL',
    netAmount: N,
    exemptAmount: E,
    taxAmount: I,
    otherTaxesAmount: O,
    totalAmount: T,
    sources,
    warnings,
  };
}
