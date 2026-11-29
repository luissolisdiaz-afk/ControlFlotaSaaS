import { extractInvoice, type ExtractOptions, type InvoiceExtraction } from './invoice-extract';
import { type PdfJsLike } from './pdf-lines';
import { pdfLinesIsolated } from '../uploads/pdf-jobs';

let cached: PdfJsLike | null = null;

/**
 * pdf.js solo se publica como módulo ES. Node ≥ 22.12 permite `require()` de ESM sin
 * banderas, así que la API (CommonJS) lo carga igual. Se carga la primera vez que se usa.
 */
export async function loadPdfJs(): Promise<PdfJsLike> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  cached ??= require('pdfjs-dist/legacy/build/pdf.mjs') as PdfJsLike;
  return cached;
}

const TIMEOUT_MS = 20_000;

/**
 * Lee la factura en un hilo aparte con tiempo máximo (ver uploads/pdf-jobs.ts). Nunca lanza:
 * un PDF dañado, cifrado o muy lento termina como FAILED y la persona ingresa los montos a
 * mano, sin dejar la API colgada.
 */
export async function extractInvoiceFromPdf(data: Buffer, opts: ExtractOptions): Promise<InvoiceExtraction> {
  try {
    const lines = await pdfLinesIsolated(data, 3, TIMEOUT_MS);
    return extractInvoice(lines, opts);
  } catch {
    const empty = extractInvoice([], opts);
    return { ...empty, warnings: ['no_text'] };
  }
}
