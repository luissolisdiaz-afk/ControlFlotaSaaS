#!/usr/bin/env node
// Genera THIRD_PARTY_NOTICES.md a partir de package-lock.json y de los archivos
// LICENSE de node_modules. Incluye solo dependencias de PRODUCCIÓN (las que se
// ejecutan en el servidor o se empaquetan en la web/app), que son las que obligan
// a reproducir avisos de copyright (MIT, BSD, Apache-2.0 §4, ISC…).
//
// Uso:  npm ci && node scripts/generate-third-party-notices.mjs [--check]
//   --check  falla (exit 1) si hay una licencia fuera de la lista permitida o si
//            THIRD_PARTY_NOTICES.md está desactualizado. Pensado para CI.
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'THIRD_PARTY_NOTICES.md');
const check = process.argv.includes('--check');

// Licencias permisivas aceptadas sin revisión. Cualquier otra (GPL, AGPL, LGPL,
// SSPL, BUSL, CC-BY-NC, "sin licencia"…) debe revisarse antes de entrar.
const ALLOWED = new Set([
  'MIT', 'MIT-0', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD',
  'BlueOak-1.0.0', 'Python-2.0', 'CC0-1.0', 'Unlicense', 'CC-BY-4.0',
  // Fuentes de la web (@fontsource): permitidas por la auditoría de licencias.
  'OFL-1.1',
]);

const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));

function licenseOf(meta, dir) {
  if (meta.license) return typeof meta.license === 'string' ? meta.license : meta.license.type;
  // package-lock omite el campo cuando el package.json usa el formato antiguo `licenses: []`.
  const pkgPath = join(dir, 'package.json');
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    if (pkg.license) return typeof pkg.license === 'string' ? pkg.license : pkg.license.type;
    if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l) => l.type ?? l).join(' OR ');
  }
  return 'UNKNOWN';
}

function licenseText(dir) {
  if (!existsSync(dir)) return null;
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying|notice)(\.|-|$)/i.test(f) && !/\.(js|ts|json)$/i.test(f));
  return file ? readFileSync(join(dir, file), 'utf8').trim() : null;
}

// Una expresión SPDX "A OR B" es aceptable si alguna opción lo es; "A AND B" si todas.
function allowed(expr) {
  const clean = expr.replace(/[()]/g, '');
  if (clean.includes(' OR ')) return clean.split(' OR ').some((x) => ALLOWED.has(x.trim()));
  return clean.split(' AND ').every((x) => ALLOWED.has(x.trim()));
}

const entries = new Map();
for (const [path, meta] of Object.entries(lock.packages)) {
  if (!path.includes('node_modules/') || meta.dev || meta.link) continue;
  const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
  if (name.startsWith('@controlflota/')) continue; // Código propio
  const dir = join(root, path);
  const key = `${name}@${meta.version}`;
  if (entries.has(key)) continue;
  entries.set(key, { name, version: meta.version, license: licenseOf(meta, dir), text: licenseText(dir) });
}

const list = [...entries.values()].sort((a, b) => a.name.localeCompare(b.name));
const problems = list.filter((e) => !allowed(e.license)).map((e) => `${e.name}@${e.version}: ${e.license}`);
const missingText = list.filter((e) => !e.text).map((e) => `${e.name}@${e.version}`);

const summary = {};
for (const e of list) summary[e.license] = (summary[e.license] ?? 0) + 1;

let md = `# Avisos de terceros (Third-Party Notices)

ControlFlota SaaS incluye software de código abierto de terceros. Este archivo
reproduce sus avisos de copyright y licencias, como exigen esas licencias.

> Archivo generado por \`scripts/generate-third-party-notices.mjs\` a partir de
> \`package-lock.json\`. No lo edites a mano: vuelve a ejecutar el script tras cambiar
> dependencias.

Dependencias de producción: **${list.length}**

| Licencia | Paquetes |
|---|---|
${Object.entries(summary).sort((a, b) => b[1] - a[1]).map(([l, n]) => `| ${l} | ${n} |`).join('\n')}

Componentes que no son paquetes npm (imágenes Docker, motores de Prisma) se
listan en [docs/compliance/auditoria-licencias-y-sdks.md](docs/compliance/auditoria-licencias-y-sdks.md).

---
`;
for (const e of list) {
  md += `\n## ${e.name} ${e.version}\n\nLicencia: ${e.license}\n\n`;
  md += e.text ? '```text\n' + e.text.replace(/```/g, "'''") + '\n```\n' : '_El paquete no incluye archivo de licencia; se aplica la licencia declarada en su package.json._\n';
}

if (problems.length) console.error('Licencias que requieren revisión:\n  ' + problems.join('\n  '));
if (missingText.length) console.warn(`Paquetes sin archivo de licencia (${missingText.length}): ${missingText.join(', ')}`);

if (check) {
  const current = existsSync(out) ? readFileSync(out, 'utf8') : '';
  if (current !== md) { console.error('THIRD_PARTY_NOTICES.md está desactualizado: ejecuta npm run licenses:notices'); process.exit(1); }
  if (problems.length) process.exit(1);
  console.log(`OK: ${list.length} dependencias de producción con licencias permitidas.`);
} else {
  writeFileSync(out, md);
  console.log(`THIRD_PARTY_NOTICES.md: ${list.length} dependencias de producción.`);
}
