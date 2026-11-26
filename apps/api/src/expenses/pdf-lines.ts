/**
 * Texto de un PDF como renglones, usando pdf.js (Apache-2.0). Compartido por la API y el
 * modo demo de la web; cada lado pasa su propia carga de pdf.js.
 *
 * Los fragmentos se agrupan por altura (renglón) y se ordenan de izquierda a derecha. Entre
 * dos fragmentos muy separados se pone un `\t`, así "MONTO NETO   $ 100.000" y las celdas
 * del encabezado se pueden distinguir.
 */

/** Lo mínimo de pdf.js que se usa (evita depender de sus tipos en ambos proyectos). */
export interface PdfJsLike {
  getDocument(src: {
    data: Uint8Array;
    isEvalSupported?: boolean;
    disableFontFace?: boolean;
    useSystemFonts?: boolean;
    stopAtErrors?: boolean;
    verbosity?: number;
  }): { promise: Promise<PdfDocLike>; destroy(): Promise<void> };
}
interface PdfDocLike {
  numPages: number;
  getPage(n: number): Promise<{ getTextContent(): Promise<{ items: unknown[] }> }>;
}
interface TextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
}

const isTextItem = (x: unknown): x is TextItem =>
  typeof x === 'object' && x !== null && typeof (x as TextItem).str === 'string' && Array.isArray((x as TextItem).transform);

/** Agrupa los fragmentos de una página en renglones de arriba hacia abajo. */
export function itemsToLines(items: TextItem[]): string[] {
  const rows: { y: number; h: number; items: TextItem[] }[] = [];
  for (const it of items) {
    if (!it.str.trim()) continue;
    const y = it.transform[5];
    const h = Math.max(1, Math.abs(it.height) || Math.abs(it.transform[3]) || 10);
    const row = rows.find((r) => Math.abs(r.y - y) <= Math.max(2, Math.min(r.h, h) * 0.45));
    if (row) row.items.push(it);
    else rows.push({ y, h, items: [it] });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => {
    const sorted = r.items.sort((a, b) => a.transform[4] - b.transform[4]);
    let out = '';
    let prevEnd: number | null = null;
    for (const it of sorted) {
      const x = it.transform[4];
      if (prevEnd !== null) {
        const gap = x - prevEnd;
        out += gap > r.h * 2 ? '\t' : gap > r.h * 0.15 && !out.endsWith(' ') && !it.str.startsWith(' ') ? ' ' : '';
      }
      out += it.str;
      prevEnd = x + it.width;
    }
    return out.replace(/ +/g, ' ').trim();
  });
}

/**
 * Lee las primeras `maxPages` páginas. Un PDF escaneado (solo imagen) devuelve [] y la
 * persona ingresa los montos a mano.
 */
export async function pdfToLines(pdfjs: PdfJsLike, data: Uint8Array, maxPages = 3): Promise<string[]> {
  // isEvalSupported: false evita ejecutar código generado a partir de fuentes del PDF.
  // Copia: pdf.js transfiere el buffer al worker y lo deja inutilizable para quien llama.
  const task = pdfjs.getDocument({ data: data.slice(), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  try {
    const doc = await task.promise;
    const lines: string[] = [];
    for (let p = 1; p <= Math.min(doc.numPages, maxPages); p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      lines.push(...itemsToLines(content.items.filter(isTextItem)));
    }
    return lines;
  } finally {
    await task.destroy();
  }
}
