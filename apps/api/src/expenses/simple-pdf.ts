/**
 * Generador mínimo de PDF con texto (Helvetica, WinAnsi), sin dependencias.
 * Sirve para las pruebas del lector de facturas y para las facturas de ejemplo del modo
 * demo. No es un generador de documentos tributarios.
 */

export interface PdfText {
  x: number;
  y: number;
  text: string;
  size?: number;
  bold?: boolean;
}
export interface PdfRect {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Color del borde en RGB 0-1 */
  color?: [number, number, number];
}

const enc = (s: string) => {
  let out = '';
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    if (ch === '(' || ch === ')' || ch === '\\') out += `\\${ch}`;
    else if (code >= 32 && code < 127) out += ch;
    else if (code < 256) out += `\\${code.toString(8).padStart(3, '0')}`;
    else out += '?';
  }
  return out;
};

/** Página A4 (595 × 842 pt) con textos y rectángulos. */
export function buildSimplePdf(texts: PdfText[], rects: PdfRect[] = []): Uint8Array {
  const ops: string[] = [];
  for (const r of rects) {
    const [cr, cg, cb] = r.color ?? [0, 0, 0];
    ops.push(`${cr} ${cg} ${cb} RG 1.5 w ${r.x} ${r.y} ${r.w} ${r.h} re S`);
  }
  for (const t of texts) {
    ops.push(`BT /${t.bold ? 'F2' : 'F1'} ${t.size ?? 10} Tf ${t.x} ${t.y} Td (${enc(t.text)}) Tj ET`);
  }
  const content = ops.join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  // Todo es ASCII (los acentos van como escapes octales), así que 1 carácter = 1 byte.
  const bytes = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i);
  return bytes;
}

export interface DemoInvoice {
  supplierName: string;
  supplierGiro: string;
  supplierAddress: string;
  supplierTaxId: string; // "76.543.210-3"
  documentNumber: string;
  /** YYYY-MM-DD */
  issueDate: string;
  customerName: string;
  customerTaxId: string;
  items: { description: string; quantity: number; unitPrice: number }[];
  exempt?: number;
  taxRate?: number;
}

const MONTHS_ES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const clp = (n: number) => `$ ${Math.round(n).toLocaleString('es-CL').replace(/,/g, '.')}`;

/** Factura electrónica de ejemplo con la disposición habitual de un DTE chileno. */
export function buildDemoInvoicePdf(inv: DemoInvoice): Uint8Array {
  const rate = inv.taxRate ?? 0.19;
  const net = inv.items.reduce((s, it) => s + Math.round(it.quantity * it.unitPrice), 0);
  const tax = Math.round(net * rate);
  const exempt = inv.exempt ?? 0;
  const total = net + tax + exempt;
  const [y, m, d] = inv.issueDate.split('-').map(Number);
  const red: [number, number, number] = [0.8, 0.1, 0.1];
  const t: PdfText[] = [
    { x: 40, y: 790, text: inv.supplierName, size: 13, bold: true },
    { x: 40, y: 772, text: `Giro: ${inv.supplierGiro}`, size: 9 },
    { x: 40, y: 758, text: inv.supplierAddress, size: 9 },
    { x: 380, y: 792, text: `R.U.T.: ${inv.supplierTaxId}`, size: 11, bold: true },
    { x: 380, y: 774, text: 'FACTURA ELECTRÓNICA', size: 11, bold: true },
    { x: 380, y: 756, text: `N° ${inv.documentNumber}`, size: 11, bold: true },
    { x: 400, y: 728, text: 'S.I.I. - SANTIAGO CENTRO', size: 8 },
    { x: 40, y: 700, text: `Fecha Emisión: ${d} de ${MONTHS_ES[m - 1]} del ${y}`, size: 9 },
    { x: 40, y: 684, text: `SEÑOR(ES): ${inv.customerName}`, size: 9 },
    { x: 330, y: 684, text: `R.U.T.: ${inv.customerTaxId}`, size: 9 },
    { x: 40, y: 650, text: 'Descripción', size: 9, bold: true },
    { x: 330, y: 650, text: 'Cantidad', size: 9, bold: true },
    { x: 400, y: 650, text: 'Precio', size: 9, bold: true },
    { x: 490, y: 650, text: 'Valor', size: 9, bold: true },
  ];
  inv.items.forEach((it, i) => {
    const yy = 632 - i * 16;
    t.push({ x: 40, y: yy, text: it.description, size: 9 });
    t.push({ x: 345, y: yy, text: String(it.quantity), size: 9 });
    t.push({ x: 400, y: yy, text: clp(it.unitPrice), size: 9 });
    t.push({ x: 490, y: yy, text: clp(it.quantity * it.unitPrice), size: 9 });
  });
  const rows: [string, number][] = [['MONTO NETO', net], ...(exempt ? ([['MONTO EXENTO', exempt]] as [string, number][]) : []), [`I.V.A. ${Math.round(rate * 100)}%`, tax], ['TOTAL', total]];
  rows.forEach(([label, value], i) => {
    const yy = 300 - i * 18;
    t.push({ x: 380, y: yy, text: label, size: 10, bold: label === 'TOTAL' });
    t.push({ x: 490, y: yy, text: clp(value), size: 10, bold: label === 'TOTAL' });
  });
  t.push({ x: 40, y: 230, text: 'Timbre Electrónico SII', size: 8 });
  t.push({ x: 40, y: 218, text: 'Res. 80 de 2014 - Verifique documento: www.sii.cl', size: 8 });
  return buildSimplePdf(t, [
    { x: 370, y: 720, w: 190, h: 90, color: red },
    { x: 370, y: 300 - (rows.length - 1) * 18 - 8, w: 190, h: rows.length * 18 + 6 },
  ]);
}

export interface PdfImagePage {
  /** JPEG de la página */
  jpeg: Uint8Array;
  /** Píxeles del JPEG */
  widthPx: number;
  heightPx: number;
  /** Tamaño de la página en puntos (1/72") */
  widthPt: number;
  heightPt: number;
}

/**
 * PDF con una imagen JPEG por página (DCTDecode, sin recomprimir). Se usa para achicar PDF
 * escaneados: cada página se vuelve a dibujar a menor resolución.
 */
export function buildImagePdf(pages: PdfImagePage[]): Uint8Array {
  const ascii = (s: string) => {
    const b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
    return b;
  };
  const chunks: Uint8Array[] = [];
  let length = 0;
  const push = (c: Uint8Array) => {
    chunks.push(c);
    length += c.length;
  };
  const offsets: number[] = [];
  const obj = (n: number, head: string, stream?: Uint8Array) => {
    offsets[n] = length;
    push(ascii(`${n} 0 obj\n${head}\n`));
    if (stream) {
      push(ascii('stream\n'));
      push(stream);
      push(ascii('\nendstream\n'));
    }
    push(ascii('endobj\n'));
  };
  push(ascii('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'));
  // 1 catálogo, 2 páginas, luego por página: página, imagen, contenido.
  const kids = pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  pages.forEach((p, i) => {
    const pageN = 3 + i * 3;
    const w = p.widthPt.toFixed(2);
    const h = p.heightPt.toFixed(2);
    const content = ascii(`q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`);
    obj(pageN, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${pageN + 1} 0 R >> >> /Contents ${pageN + 2} 0 R >>`);
    obj(pageN + 1, `<< /Type /XObject /Subtype /Image /Width ${p.widthPx} /Height ${p.heightPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>`, p.jpeg);
    obj(pageN + 2, `<< /Length ${content.length} >>`, content);
  });
  const count = 3 + pages.length * 3;
  const xref = length;
  let tail = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let n = 1; n < count; n++) tail += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  tail += `trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  push(ascii(tail));
  const out = new Uint8Array(length);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}
