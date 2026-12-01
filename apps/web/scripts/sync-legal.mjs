#!/usr/bin/env node
/**
 * Copia los documentos legales del repositorio (docs/legal/*.md, fuente única de verdad)
 * a src/generated/legal-docs.json para que la web los muestre en /legal/<slug>.
 * Si un documento no existe todavía, la página muestra un aviso en vez de fallar el build.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const outDir = fileURLToPath(new URL('../src/generated/', import.meta.url));

/** slug de la ruta web → archivo en docs/legal */
const DOCS = {
  terminos: 'terminos-y-condiciones.md',
  privacidad: 'politica-de-privacidad.md',
  cookies: 'politica-de-cookies.md',
  sla: 'sla-disponibilidad.md',
};
const FILE_TO_SLUG = Object.fromEntries(Object.entries(DOCS).map(([slug, file]) => [file, slug]));
/** Datos de la empresa para los marcadores {{CLAVE}} (el seed de la API usa el mismo archivo). */
const COMPANY = JSON.parse(readFileSync(`${root}docs/legal/datos-empresa.json`, 'utf8'));

const result = {};
for (const [slug, file] of Object.entries(DOCS)) {
  const path = `${root}docs/legal/${file}`;
  if (!existsSync(path)) continue;
  let markdown = readFileSync(path, 'utf8').replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => {
    if (typeof COMPANY[key] !== 'string') throw new Error(`docs/legal/datos-empresa.json no tiene ${key} (usado en ${file})`);
    return COMPANY[key];
  });
  const version = markdown.match(/\*\*Versi[oó]n:\*\*\s*(V[0-9]+|[0-9]{4}-[0-9]{2}-[0-9]{2})/)?.[1] ?? null;
  // Enlaces entre documentos → rutas de la web; enlaces a otros archivos del repo → texto plano
  markdown = markdown.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (match, text, href) => {
    if (/^(https?:|mailto:|#|\/)/.test(href)) return match;
    const target = href.split('#')[0].split('/').pop();
    return FILE_TO_SLUG[target] ? `[${text}](/legal/${FILE_TO_SLUG[target]})` : text;
  });
  result[slug] = { file, version, markdown };
}

mkdirSync(outDir, { recursive: true });
writeFileSync(`${outDir}legal-docs.json`, JSON.stringify(result, null, 2));
console.log(`legal: ${Object.keys(result).length}/${Object.keys(DOCS).length} documentos (${Object.keys(result).join(', ') || 'ninguno'})`);
