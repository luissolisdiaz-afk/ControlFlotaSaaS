import { extractInvoice, type ExtractOptions, type InvoiceExtraction } from './invoice-extract';
import { pdfToLines, type PdfJsLike } from './pdf-lines';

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

const TIMEOUT_MS = 10_000;

/**
 * Lee la factura. Nunca lanza: un PDF dañado, cifrado o muy lento termina como FAILED y la
 * persona ingresa los montos a mano.
 */
export async function extractInvoiceFromPdf(data: Buffer, opts: ExtractOptions): Promise<InvoiceExtraction> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const lines = await Promise.race([
      loadPdfJs().then((pdfjs) => pdfToLines(pdfjs, new Uint8Array(data))),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('pdf_timeout')), TIMEOUT_MS);
      }),
    ]);
    return extractInvoice(lines, opts);
  } catch {
    const empty = extractInvoice([], opts);
    return { ...empty, warnings: ['no_text'] };
  } finally {
    clearTimeout(timer);
  }
}
