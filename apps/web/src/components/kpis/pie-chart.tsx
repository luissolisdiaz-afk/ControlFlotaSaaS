import type { KpiChartKind } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * Gráfico de torta, dona o barras para repartos (parte de un todo), dibujado en SVG sin
 * librerías. Sigue las reglas habituales de visualización de datos:
 * - máximo 6 porciones (la API ya junta las menores en "Otros"), de mayor a menor, empezando
 *   a las 12 y en sentido horario;
 * - la dona deja el total al centro;
 * - la leyenda siempre muestra nombre, valor y %: el color nunca es la única pista;
 * - las porciones se separan con una línea del color de la tarjeta, sin "explotarlas".
 */

export interface PieDatum {
  key: string;
  label: string;
  value: number;
  /** Color CSS (variable del tema o hex). */
  color: string;
}

/** Paleta categórica (6 tonos distinguibles sobre blanco, sin rojo/verde que se confundan con estados). */
export const CATEGORY_COLORS = ['#1d4f91', '#d99a00', '#0d5c63', '#7a3e9d', '#c2410c', '#5b6b2f'] as const;
export const OTHER_COLOR = '#9aa0a8';

/** Colores con significado (gravedad, estado) para que se lean igual que en el resto de la app. */
export const SEMANTIC_COLORS: Record<string, string> = {
  // Estados de KPI
  MET: 'var(--color-ok)',
  AT_RISK: 'var(--color-signal-strong)',
  MISSED: 'var(--color-danger)',
  NO_DATA: OTHER_COLOR,
  // Gravedad de alertas y multas
  CRITICAL: 'var(--color-danger)',
  HIGH: '#c2410c',
  MEDIUM: 'var(--color-signal-strong)',
  LOW: 'var(--color-info)',
  GRAVISIMA: 'var(--color-danger)',
  GRAVE: '#c2410c',
  MENOS_GRAVE: 'var(--color-signal-strong)',
  LEVE: 'var(--color-info)',
  // Resultado de checklists
  APPROVED: 'var(--color-ok)',
  APPROVED_WITH_OBSERVATIONS: 'var(--color-signal-strong)',
  REJECTED_CRITICAL: 'var(--color-danger)',
  // Estado de vehículos
  OPERATIONAL: 'var(--color-ok)',
  IN_ROUTE: 'var(--color-info)',
  MAINTENANCE_REQUIRED: 'var(--color-signal-strong)',
  IN_MAINTENANCE: '#c2410c',
  OUT_OF_SERVICE: 'var(--color-danger)',
};

/** Color de cada porción: el semántico si la clave lo tiene, si no la paleta en orden. */
export function colorFor(key: string, index: number, semantic: boolean): string {
  if (key === 'OTHER' || key === 'NONE') return OTHER_COLOR;
  if (semantic && SEMANTIC_COLORS[key]) return SEMANTIC_COLORS[key]!;
  return CATEGORY_COLORS[index % CATEGORY_COLORS.length]!;
}

const TAU = Math.PI * 2;

/** Trazo SVG de una porción (anillo si `inner` > 0) entre dos ángulos, con 0 = las 12. */
export function arcPath(cx: number, cy: number, outer: number, inner: number, start: number, end: number): string {
  // Una sola porción del 100 %: dos medias vueltas (un arco de 360° no se dibuja).
  if (end - start >= TAU - 1e-6) {
    const half = start + Math.PI;
    return `${arcPath(cx, cy, outer, inner, start, half)} ${arcPath(cx, cy, outer, inner, half, start + TAU - 1e-6)}`;
  }
  const pt = (r: number, a: number) => `${(cx + r * Math.sin(a)).toFixed(3)} ${(cy - r * Math.cos(a)).toFixed(3)}`;
  const large = end - start > Math.PI ? 1 : 0;
  if (inner <= 0) return `M ${cx} ${cy} L ${pt(outer, start)} A ${outer} ${outer} 0 ${large} 1 ${pt(outer, end)} Z`;
  return `M ${pt(outer, start)} A ${outer} ${outer} 0 ${large} 1 ${pt(outer, end)} L ${pt(inner, end)} A ${inner} ${inner} 0 ${large} 0 ${pt(inner, start)} Z`;
}

export function PieChart({
  data,
  kind,
  format,
  centerLabel,
  centerValue,
  label,
  onSelect,
}: {
  data: PieDatum[];
  kind: KpiChartKind;
  format(n: number): string;
  /** Dona: texto bajo el número central (p. ej. "Total"). */
  centerLabel: string;
  /** Dona: número central (por defecto, el total formateado). */
  centerValue?: string;
  /** Descripción para lectores de pantalla. */
  label: string;
  onSelect?(key: string): void;
}) {
  const total = data.reduce((n, d) => n + Math.max(0, d.value), 0);
  const pct = (v: number) => (total > 0 ? Math.round((v / total) * 1000) / 10 : 0);
  const summary = `${label}: ${data.map((d) => `${d.label} ${format(d.value)} (${pct(d.value)} %)`).join('; ')}`;

  const legend = (
    <ul className="grid min-w-0 flex-1 gap-1.5 text-sm">
      {data.map((d) => {
        const body = (
          <>
            <span className="size-3 shrink-0 rounded-sm" style={{ background: d.color }} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate" title={d.label}>{d.label}</span>
            <span className="shrink-0 tabular-nums font-semibold">{format(d.value)}</span>
            <span className="w-14 shrink-0 text-right tabular-nums text-ink-muted">{pct(d.value)} %</span>
          </>
        );
        return (
          <li key={d.key}>
            {onSelect ? (
              <button type="button" onClick={() => onSelect(d.key)} className="flex w-full cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-sunken focus-visible:bg-sunken">
                {body}
              </button>
            ) : (
              <span className="flex items-center gap-2 px-1 py-0.5">{body}</span>
            )}
          </li>
        );
      })}
    </ul>
  );

  if (kind === 'BAR') {
    const max = Math.max(...data.map((d) => d.value), 1);
    return (
      <figure>
        <figcaption className="sr-only">{summary}</figcaption>
        <ul className="grid gap-2.5" aria-hidden="true">
          {data.map((d) => (
            <li key={d.key} className="grid gap-1">
              <span className="flex justify-between gap-2 text-sm">
                <span className="min-w-0 truncate font-semibold" title={d.label}>{d.label}</span>
                <span className="shrink-0 tabular-nums">
                  {format(d.value)} <span className="text-ink-muted">· {pct(d.value)} %</span>
                </span>
              </span>
              <span className="block h-3 rounded-sm bg-sunken">
                <span className="block h-3 rounded-sm" style={{ width: `${(Math.max(0, d.value) / max) * 100}%`, background: d.color }} />
              </span>
            </li>
          ))}
        </ul>
      </figure>
    );
  }

  const size = 160;
  const c = size / 2;
  const outer = c - 2;
  const inner = kind === 'DONUT' ? outer * 0.62 : 0;
  let angle = 0;
  const arcs = data.map((d) => {
    const start = angle;
    angle += total > 0 ? (Math.max(0, d.value) / total) * TAU : 0;
    return { ...d, path: arcPath(c, c, outer, inner, start, angle) };
  });

  return (
    <figure className="flex flex-wrap items-center gap-5">
      <svg viewBox={`0 0 ${size} ${size}`} className={cn('size-40 shrink-0')} role="img" aria-label={summary}>
        {arcs.map((a) => (
          <path key={a.key} d={a.path} fill={a.color} stroke="var(--color-surface)" strokeWidth={total > 0 && arcs.length > 1 ? 2 : 0} strokeLinejoin="round">
            <title>{`${a.label}: ${format(a.value)} (${pct(a.value)} %)`}</title>
          </path>
        ))}
        {kind === 'DONUT' ? (
          <g aria-hidden="true">
            <text x={c} y={c - 2} textAnchor="middle" className="fill-ink font-display font-semibold" style={{ fontSize: (centerValue ?? format(total)).length > 9 ? 15 : 22 }}>
              {centerValue ?? format(total)}
            </text>
            <text x={c} y={c + 16} textAnchor="middle" className="fill-ink-muted" style={{ fontSize: 11 }}>
              {centerLabel}
            </text>
          </g>
        ) : null}
      </svg>
      {legend}
    </figure>
  );
}
