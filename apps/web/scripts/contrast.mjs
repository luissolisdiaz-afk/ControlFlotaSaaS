#!/usr/bin/env node
/**
 * Verifica el contraste WCAG 2.2 de los pares de color que usa la interfaz.
 * Lee los tokens de src/styles.css y falla (exit 1) si algún par no alcanza su mínimo:
 *   - 4.5:1 texto normal (AA 1.4.3)
 *   - 3:1   texto grande, bordes de controles, iconos e indicador de foco (AA 1.4.11)
 */
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const tokens = Object.fromEntries([...css.matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]));

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

// [primer plano, fondo, mínimo, uso]
const pairs = [
  ['ink', 'paper', 4.5, 'Texto principal'],
  ['ink', 'surface', 4.5, 'Texto en tarjetas'],
  ['ink', 'sunken', 4.5, 'Texto en zonas hundidas'],
  ['ink-muted', 'paper', 4.5, 'Texto secundario'],
  ['ink-muted', 'surface', 4.5, 'Texto secundario en tarjetas'],
  ['ink-muted', 'sunken', 4.5, 'Texto secundario en zonas hundidas'],
  ['link', 'paper', 4.5, 'Enlaces'],
  ['link', 'surface', 4.5, 'Enlaces en tarjetas'],
  ['on-asphalt', 'asphalt', 4.5, 'Navegación'],
  ['on-asphalt-muted', 'asphalt', 4.5, 'Navegación secundaria'],
  ['on-asphalt', 'asphalt-3', 4.5, 'Elemento de navegación activo'],
  ['on-asphalt-muted', 'asphalt-2', 4.5, 'Pie de navegación'],
  ['on-signal', 'signal', 4.5, 'Botón primario'],
  ['on-signal', 'signal-strong', 4.5, 'Botón primario (hover)'],
  ['signal', 'asphalt', 3, 'Acento sobre navegación'],
  ['ok', 'ok-soft', 4.5, 'Insignia operativo'],
  ['warn', 'warn-soft', 4.5, 'Insignia advertencia'],
  ['danger', 'danger-soft', 4.5, 'Insignia crítica'],
  ['info', 'info-soft', 4.5, 'Insignia informativa'],
  ['ok', 'surface', 4.5, 'Texto operativo'],
  ['warn', 'surface', 4.5, 'Texto advertencia'],
  ['danger', 'surface', 4.5, 'Texto de error'],
  ['danger', 'paper', 4.5, 'Texto de error sobre fondo'],
  ['surface', 'danger', 4.5, 'Botón destructivo'],
  ['surface', 'ink', 4.5, 'Botón secundario oscuro'],
  ['line-strong', 'surface', 3, 'Borde de campos de formulario'],
  ['line-strong', 'paper', 3, 'Borde de campos sobre fondo'],
  ['focus', 'surface', 3, 'Indicador de foco'],
  ['focus', 'paper', 3, 'Indicador de foco sobre fondo'],
  ['signal', 'asphalt-2', 3, 'Foco sobre navegación'],
];

let failed = 0;
for (const [fg, bg, min, use] of pairs) {
  if (!tokens[fg] || !tokens[bg]) {
    console.error(`✗ Token inexistente: ${fg} / ${bg}`);
    failed++;
    continue;
  }
  const r = ratio(tokens[fg], tokens[bg]);
  const ok = r >= min;
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${r.toFixed(2).padStart(5)}:1 (mín ${min}) ${fg} sobre ${bg} — ${use}`);
}
if (failed) {
  console.error(`\n${failed} par(es) no cumplen WCAG AA`);
  process.exit(1);
}
console.log('\nTodos los pares cumplen WCAG 2.2 AA');
