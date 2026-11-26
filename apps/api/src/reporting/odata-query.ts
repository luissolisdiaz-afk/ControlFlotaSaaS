import { Prisma } from '@prisma/client';
import { ApiError } from '../common/api-error';
import type { ColumnDef, DatasetDef } from './datasets';

/**
 * Subconjunto de OData v4 que necesita Power BI / Excel para leer y filtrar en origen
 * ("query folding"):
 *
 * - `$select=A,B`  `$orderby=A desc,B`  `$top`  `$skip`  `$count=true`  `$skiptoken`
 * - `$filter` con `eq ne gt ge lt le`, `and or not`, paréntesis y `contains / startswith /
 *   endswith(Columna,'texto')`. Literales: números, 'texto', true/false, null, fechas
 *   (2026-01-31), fechas-hora (2026-01-31T00:00:00Z) y GUID.
 *
 * Todo lo que no se reconoce responde 400 con un mensaje claro (nunca se ignora un filtro:
 * ignorarlo devolvería datos de más sin avisar). Los nombres de columna salen de la lista
 * blanca del conjunto y los valores van siempre como parámetros SQL.
 */

export const MAX_PAGE_SIZE = 5000;

export class ODataError extends ApiError {
  constructor(message: string) {
    super('odata_bad_request', 400, message);
  }
}

// ---------------------------------------------------------------------------------------
// Tokenizador
// ---------------------------------------------------------------------------------------

type Token =
  | { k: 'ident'; v: string }
  | { k: 'str'; v: string }
  | { k: 'num'; v: string }
  | { k: 'datetime'; v: string }
  | { k: 'date'; v: string }
  | { k: 'guid'; v: string }
  | { k: 'lp' }
  | { k: 'rp' }
  | { k: 'comma' };

const RE_GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;
const RE_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})/;
const RE_DATE = /^\d{4}-\d{2}-\d{2}(?![\dT:])/;
const RE_NUM = /^-?\d+(\.\d+)?([eE][+-]?\d+)?[mMdDfFlL]?(?![\w-])/;
const RE_IDENT = /^[A-Za-z_][A-Za-z0-9_]*/;

export function tokenize(input: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++;
      continue;
    }
    if (ch === '(') { out.push({ k: 'lp' }); i++; continue; }
    if (ch === ')') { out.push({ k: 'rp' }); i++; continue; }
    if (ch === ',') { out.push({ k: 'comma' }); i++; continue; }
    if (ch === "'") {
      let s = '';
      i++;
      for (;;) {
        if (i >= input.length) throw new ODataError('Texto sin cerrar en $filter');
        if (input[i] === "'") {
          if (input[i + 1] === "'") { s += "'"; i += 2; continue; }
          i++;
          break;
        }
        s += input[i++];
      }
      out.push({ k: 'str', v: s });
      continue;
    }
    const rest = input.slice(i);
    let m: RegExpExecArray | null;
    // El orden importa: un GUID o una fecha empiezan con dígitos, igual que un número.
    if ((m = RE_GUID.exec(rest))) { out.push({ k: 'guid', v: m[0].toLowerCase() }); i += m[0].length; continue; }
    if ((m = RE_DATETIME.exec(rest))) { out.push({ k: 'datetime', v: m[0] }); i += m[0].length; continue; }
    if ((m = RE_DATE.exec(rest))) { out.push({ k: 'date', v: m[0] }); i += m[0].length; continue; }
    if ((m = RE_NUM.exec(rest))) { out.push({ k: 'num', v: m[0].replace(/[mMdDfFlL]$/, '') }); i += m[0].length; continue; }
    if ((m = RE_IDENT.exec(rest))) {
      // Literales con prefijo de tipo (OData v3 / algunos clientes): datetimeoffset'…', guid'…'
      if (rest[m[0].length] === "'" && /^(datetime|datetimeoffset|guid|date)$/i.test(m[0])) {
        i += m[0].length;
        continue; // el texto entre comillas se tokeniza y tipa como literal en el paso siguiente
      }
      out.push({ k: 'ident', v: m[0] });
      i += m[0].length;
      continue;
    }
    throw new ODataError(`Carácter no válido en $filter: "${ch}"`);
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Parser → SQL parametrizado
// ---------------------------------------------------------------------------------------

const COMPARISON: Record<string, string> = { eq: '=', ne: '<>', gt: '>', ge: '>=', lt: '<', le: '<=' };
const STRING_FUNCS = new Set(['contains', 'startswith', 'endswith']);

type Operand = { kind: 'col'; col: ColumnDef } | { kind: 'lit'; tok: Token } | { kind: 'null' };

class FilterParser {
  private pos = 0;
  constructor(
    private readonly tokens: Token[],
    private readonly cols: Map<string, ColumnDef>,
  ) {}

  parse(): Prisma.Sql {
    const sql = this.orExpr();
    if (this.pos < this.tokens.length) throw new ODataError('Sobra texto al final de $filter');
    return sql;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }
  private isWord(w: string): boolean {
    const t = this.peek();
    return t?.k === 'ident' && t.v.toLowerCase() === w;
  }
  private expect(k: Token['k']): Token {
    const t = this.tokens[this.pos++];
    if (!t || t.k !== k) throw new ODataError('$filter mal formado');
    return t;
  }

  private orExpr(): Prisma.Sql {
    let left = this.andExpr();
    while (this.isWord('or')) {
      this.pos++;
      left = Prisma.sql`(${left} OR ${this.andExpr()})`;
    }
    return left;
  }

  private andExpr(): Prisma.Sql {
    let left = this.notExpr();
    while (this.isWord('and')) {
      this.pos++;
      left = Prisma.sql`(${left} AND ${this.notExpr()})`;
    }
    return left;
  }

  private notExpr(): Prisma.Sql {
    if (this.isWord('not')) {
      this.pos++;
      // NOT sobre un valor NULL daría NULL: COALESCE lo trata como "no cumple".
      return Prisma.sql`(NOT COALESCE(${this.notExpr()}, false))`;
    }
    return this.primary();
  }

  private primary(): Prisma.Sql {
    const t = this.peek();
    if (!t) throw new ODataError('$filter incompleto');
    if (t.k === 'lp') {
      this.pos++;
      const inner = this.orExpr();
      this.expect('rp');
      return inner;
    }
    if (t.k === 'ident' && STRING_FUNCS.has(t.v.toLowerCase()) && this.tokens[this.pos + 1]?.k === 'lp') {
      return this.stringFunc();
    }
    const left = this.operand();
    // Columna booleana sola: `Activo` equivale a `Activo eq true`.
    const op = this.peek();
    if (left.kind === 'col' && left.col.type === 'Edm.Boolean' && (!op || op.k !== 'ident' || !COMPARISON[op.v.toLowerCase()])) {
      return Prisma.sql`(${Prisma.raw(left.col.sql)} = true)`;
    }
    if (!op || op.k !== 'ident' || !COMPARISON[op.v.toLowerCase()]) throw new ODataError('Se esperaba un operador (eq, ne, gt, ge, lt, le)');
    this.pos++;
    const right = this.operand();
    return this.comparison(left, op.v.toLowerCase(), right);
  }

  private stringFunc(): Prisma.Sql {
    const fn = (this.expect('ident') as { v: string }).v.toLowerCase();
    this.expect('lp');
    const col = this.operand();
    this.expect('comma');
    const lit = this.operand();
    this.expect('rp');
    if (col.kind !== 'col' || col.col.type !== 'Edm.String') throw new ODataError(`${fn}() necesita una columna de texto`);
    if (lit.kind !== 'lit' || lit.tok.k !== 'str') throw new ODataError(`${fn}() necesita un texto entre comillas`);
    const escaped = lit.tok.v.replace(/[\\%_]/g, (m) => `\\${m}`);
    const pattern = fn === 'contains' ? `%${escaped}%` : fn === 'startswith' ? `${escaped}%` : `%${escaped}`;
    return Prisma.sql`(${Prisma.raw(col.col.sql)} LIKE ${pattern})`;
  }

  private operand(): Operand {
    const t = this.tokens[this.pos++];
    if (!t) throw new ODataError('$filter incompleto');
    if (t.k === 'ident') {
      const w = t.v.toLowerCase();
      if (w === 'null') return { kind: 'null' };
      if (w === 'true' || w === 'false') return { kind: 'lit', tok: t };
      const col = this.cols.get(t.v);
      if (!col) throw new ODataError(`La columna "${t.v}" no existe en este conjunto de datos`);
      return { kind: 'col', col };
    }
    if (t.k === 'lp' || t.k === 'rp' || t.k === 'comma') throw new ODataError('$filter mal formado');
    return { kind: 'lit', tok: t };
  }

  private comparison(left: Operand, op: string, right: Operand): Prisma.Sql {
    // Normaliza a "columna op valor".
    if (left.kind !== 'col' && right.kind === 'col') {
      const flip: Record<string, string> = { gt: 'lt', ge: 'le', lt: 'gt', le: 'ge', eq: 'eq', ne: 'ne' };
      return this.comparison(right, flip[op], left);
    }
    if (left.kind !== 'col') throw new ODataError('Cada comparación debe incluir una columna');
    const colSql = Prisma.raw(left.col.sql);
    if (right.kind === 'null') {
      if (op === 'eq') return Prisma.sql`(${colSql} IS NULL)`;
      if (op === 'ne') return Prisma.sql`(${colSql} IS NOT NULL)`;
      throw new ODataError('Con null solo se puede usar eq o ne');
    }
    const sqlOp = Prisma.raw(COMPARISON[op]);
    if (right.kind === 'col') {
      if (right.col.type !== left.col.type) throw new ODataError('No se pueden comparar columnas de distinto tipo');
      return Prisma.sql`(${colSql} ${sqlOp} ${Prisma.raw(right.col.sql)})`;
    }
    return Prisma.sql`(${colSql} ${sqlOp} ${literalFor(left.col, right.tok)})`;
  }
}

/** Convierte el literal al tipo de la columna (parámetro SQL con cast explícito). */
function literalFor(col: ColumnDef, tok: Token): Prisma.Sql {
  const bad = () => new ODataError(`Valor no válido para la columna ${col.name} (${col.type})`);
  const v = 'v' in tok ? tok.v : '';
  switch (col.type) {
    case 'Edm.String':
      if (tok.k !== 'str') throw bad();
      return Prisma.sql`${v}`;
    case 'Edm.Guid':
      if (tok.k !== 'guid' && !(tok.k === 'str' && RE_GUID.test(v) && v.length === 36)) throw bad();
      return Prisma.sql`${v.toLowerCase()}::uuid`;
    case 'Edm.Int32':
      if (tok.k !== 'num' || !/^-?\d+$/.test(v) || Math.abs(Number(v)) > 2_147_483_647) throw bad();
      return Prisma.sql`${Number(v)}::int`;
    case 'Edm.Decimal':
    case 'Edm.Double':
      if (tok.k !== 'num' || !Number.isFinite(Number(v))) throw bad();
      return col.type === 'Edm.Decimal' ? Prisma.sql`${v}::numeric` : Prisma.sql`${Number(v)}::float8`;
    case 'Edm.Boolean':
      if (tok.k !== 'ident') throw bad();
      return Prisma.sql`${tok.v.toLowerCase() === 'true'}::boolean`;
    case 'Edm.DateTimeOffset': {
      const raw = tok.k === 'str' ? v : tok.k === 'datetime' || tok.k === 'date' ? v : null;
      if (!raw) throw bad();
      // Fecha sola = medianoche UTC. Se recortan fracciones de más de 3 decimales (Power BI envía 7).
      const iso = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00Z` : raw.replace(/(\.\d{3})\d+/, '$1');
      const d = new Date(iso);
      if (!RE_DATETIME.test(iso) || Number.isNaN(d.getTime())) throw bad();
      return Prisma.sql`${d.toISOString()}::timestamptz`;
    }
    case 'Edm.Date': {
      const raw = tok.k === 'date' || tok.k === 'str' ? v : tok.k === 'datetime' ? v.slice(0, 10) : null;
      if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`))) throw bad();
      return Prisma.sql`${raw}::date`;
    }
  }
}

export function parseFilter(filter: string, ds: DatasetDef): Prisma.Sql {
  if (filter.length > 4000) throw new ODataError('$filter demasiado largo');
  const cols = new Map(ds.columns.map((c) => [c.name, c]));
  return new FilterParser(tokenize(filter), cols).parse();
}

// ---------------------------------------------------------------------------------------
// Opciones de consulta
// ---------------------------------------------------------------------------------------

export interface ODataQuery {
  select: ColumnDef[];
  filter: Prisma.Sql | null;
  orderBy: { col: ColumnDef; desc: boolean }[];
  top: number | null;
  skip: number;
  count: boolean;
  skipToken: SkipToken | null;
  pageSize: number;
}

/** Continuación de página: por Id (rápido, sin $orderby) o por desplazamiento. */
export type SkipToken = { k: string; r?: number } | { o: number; r?: number };

const KNOWN_OPTIONS = new Set(['$select', '$filter', '$orderby', '$top', '$skip', '$count', '$skiptoken', '$format']);

function int(name: string, raw: string, max: number): number {
  if (!/^\d+$/.test(raw)) throw new ODataError(`${name} debe ser un entero`);
  const n = Number(raw);
  if (n > max) throw new ODataError(`${name} no puede superar ${max}`);
  return n;
}

export function encodeSkipToken(t: SkipToken): string {
  return Buffer.from(JSON.stringify(t)).toString('base64url');
}

function decodeSkipToken(raw: string): SkipToken {
  try {
    const t = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Record<string, unknown>;
    const r = t.r === undefined ? undefined : Number(t.r);
    if (r !== undefined && (!Number.isInteger(r) || r < 0)) throw new Error();
    if (typeof t.k === 'string' && RE_GUID.test(t.k) && t.k.length === 36) return { k: t.k.toLowerCase(), r };
    if (typeof t.o === 'number' && Number.isInteger(t.o) && t.o >= 0) return { o: t.o, r };
  } catch {
    /* cae al error */
  }
  throw new ODataError('$skiptoken no válido');
}

/** Lee las opciones `$…` de la URL. `prefer` es el header Prefer (odata.maxpagesize). */
export function parseQuery(ds: DatasetDef, q: Record<string, unknown>, prefer?: string): ODataQuery {
  const get = (k: string): string | undefined => {
    const v = q[k];
    if (v === undefined) return undefined;
    if (typeof v !== 'string') throw new ODataError(`${k} aparece más de una vez`);
    return v;
  };
  for (const k of Object.keys(q)) {
    if (k.startsWith('$') && !KNOWN_OPTIONS.has(k)) throw new ODataError(`La opción ${k} no está soportada`);
  }
  const format = get('$format');
  if (format && !/^json$|^application\/json/i.test(format)) throw new ODataError('Solo se soporta $format=json');

  const byName = new Map(ds.columns.map((c) => [c.name, c]));
  const colOf = (name: string, opt: string) => {
    const col = byName.get(name);
    if (!col) throw new ODataError(`${opt}: la columna "${name}" no existe en ${ds.name}`);
    return col;
  };

  const selectRaw = get('$select');
  const select =
    selectRaw && selectRaw.trim() !== '*'
      ? [...new Set(selectRaw.split(',').map((s) => s.trim()).filter(Boolean))].map((n) => colOf(n, '$select'))
      : [...ds.columns];

  const filterRaw = get('$filter');
  const filter = filterRaw?.trim() ? parseFilter(filterRaw, ds) : null;

  const orderRaw = get('$orderby');
  const orderBy = orderRaw?.trim()
    ? orderRaw.split(',').map((part) => {
        const [name, dir, extra] = part.trim().split(/\s+/);
        if (extra || (dir && !/^(asc|desc)$/i.test(dir))) throw new ODataError('$orderby mal formado');
        return { col: colOf(name, '$orderby'), desc: dir?.toLowerCase() === 'desc' };
      })
    : [];

  const topRaw = get('$top');
  const skipRaw = get('$skip');
  const countRaw = get('$count');
  if (countRaw && !/^(true|false)$/i.test(countRaw)) throw new ODataError('$count debe ser true o false');
  const tokenRaw = get('$skiptoken');

  let pageSize = MAX_PAGE_SIZE;
  const m = prefer ? /odata\.maxpagesize\s*=\s*(\d+)/i.exec(prefer) : null;
  if (m) pageSize = Math.max(1, Math.min(MAX_PAGE_SIZE, Number(m[1])));

  return {
    select,
    filter,
    orderBy,
    top: topRaw === undefined ? null : int('$top', topRaw, 10_000_000),
    skip: skipRaw === undefined ? 0 : int('$skip', skipRaw, 100_000_000),
    count: countRaw?.toLowerCase() === 'true',
    skipToken: tokenRaw ? decodeSkipToken(tokenRaw) : null,
    pageSize,
  };
}
