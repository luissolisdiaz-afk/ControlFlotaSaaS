#!/usr/bin/env node
/**
 * Inventario de licencias de las dependencias de PRODUCCIÓN de la web (las que llegan al
 * navegador o a la app móvil). Genera src/generated/licenses.json para la página
 * /legal/licencias y, con --check, falla si aparece una licencia no permitida.
 *
 * Permitidas: permisivas (MIT, ISC, BSD, Apache-2.0, 0BSD, Unlicense, CC0, BlueOak),
 * OFL-1.1 (fuentes) y MPL-2.0 (copyleft por archivo: se usan sin modificar).
 * Bloqueadas: GPL, AGPL, LGPL, SSPL, BUSL, licencias "no comerciales" o desconocidas.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const webDir = fileURLToPath(new URL('../', import.meta.url));
const outDir = join(webDir, 'src/generated');
const check = process.argv.includes('--check');

const ALLOWED = new Set([
  'MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'Unlicense', 'CC0-1.0',
  'BlueOak-1.0.0', 'OFL-1.1', 'MPL-2.0',
]);
// Licencias "éticas" no OSI (p. ej. Hippocratic, que usa react-leaflet) quedan fuera: el
// mapa usa Leaflet (BSD-2-Clause) directamente.
const REVIEW = new Set();

function normalize(license) {
  if (!license) return 'UNKNOWN';
  if (typeof license === 'object') license = license.type;
  return String(license).replace(/^\((.*)\)$/, '$1');
}

/** "MIT OR Apache-2.0" → permitida si alguna opción lo es; "A AND B" → todas deben serlo. */
function isAllowed(expr) {
  if (expr.includes(' OR ')) return expr.split(' OR ').some((p) => isAllowed(p.trim()));
  if (expr.includes(' AND ')) return expr.split(' AND ').every((p) => isAllowed(p.trim()));
  return ALLOWED.has(expr) && !REVIEW.has(expr);
}

function findPackageJson(name, fromDir) {
  const req = createRequire(join(fromDir, 'noop.js'));
  try {
    return req.resolve(`${name}/package.json`);
  } catch {
    // Paquetes con "exports" que no exponen package.json: subir por node_modules
    let dir = fromDir;
    while (true) {
      const candidate = join(dir, 'node_modules', name, 'package.json');
      if (existsSync(candidate)) return candidate;
      const parent = dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  }
}

const seen = new Map();
function walk(name, fromDir) {
  const pkgPath = findPackageJson(name, fromDir);
  if (!pkgPath) return;
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const key = `${pkg.name}@${pkg.version}`;
  if (seen.has(key)) return;
  const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  seen.set(key, {
    name: pkg.name,
    version: pkg.version,
    license: normalize(pkg.license ?? pkg.licenses?.[0]),
    repository: repo ? repo.replace(/^git\+/, '').replace(/\.git$/, '').replace(/^git:\/\//, 'https://') : null,
  });
  const dir = dirname(pkgPath);
  for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) walk(dep, dir);
  for (const [dep, meta] of Object.entries(pkg.peerDependencies ?? {})) {
    if (!pkg.peerDependenciesMeta?.[dep]?.optional) walk(dep, dir);
  }
}

const webPkg = JSON.parse(readFileSync(join(webDir, 'package.json'), 'utf8'));
for (const dep of Object.keys(webPkg.dependencies ?? {})) walk(dep, webDir);

const packages = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
const blocked = packages.filter((p) => !isAllowed(p.license));

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'licenses.json'), JSON.stringify(packages, null, 2));

const summary = packages.reduce((acc, p) => ((acc[p.license] = (acc[p.license] ?? 0) + 1), acc), {});
console.log(`licencias: ${packages.length} paquetes de producción`, summary);
if (blocked.length) {
  console.error('Licencias no permitidas o desconocidas:');
  for (const p of blocked) console.error(`  ✗ ${p.name}@${p.version}: ${p.license}`);
  if (check) process.exit(1);
}
