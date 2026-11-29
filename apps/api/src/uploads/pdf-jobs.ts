/**
 * Ejecuta el trabajo con pdf.js en un hilo aparte (pdf-worker.ts) con tiempo máximo.
 *
 * Antes se hacía en el hilo principal: un PDF pesado o mal formado podía bloquear la API
 * durante horas (se vio en la Raspberry Pi al subir una factura). Ahora:
 *  - si el hilo no termina a tiempo se mata con `terminate()` y la API sigue atendiendo;
 *  - los trabajos van de a uno (un equipo de 4 GB no aguanta varias páginas dibujándose a la vez);
 *  - quien llama decide qué hacer si falla (leer montos a mano, guardar el PDF original).
 */
import { extname, join } from 'node:path';
import { Worker } from 'node:worker_threads';

export type PdfJob =
  | { kind: 'lines'; data: Uint8Array; maxPages: number }
  | { kind: 'compress'; data: Uint8Array; hasText: boolean }
  | { kind: 'photo'; data: Uint8Array; mime: string };

/** Memoria JS máxima del hilo (las imágenes de @napi-rs/canvas van aparte). */
const WORKER_HEAP_MB = 192;

let queue: Promise<unknown> = Promise.resolve();

function spawn<T>(job: PdfJob, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const ext = extname(__filename); // .js compilado; .ts en las pruebas (tsx)
    const worker = new Worker(join(__dirname, `pdf-worker${ext}`), {
      workerData: job,
      execArgv: ext === '.ts' ? ['--import', 'tsx'] : undefined,
      resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new Error('pdf_timeout'))), timeoutMs);
    worker.once('message', (m: { ok: boolean; result?: T; error?: string }) =>
      finish(() => (m.ok ? resolve(m.result as T) : reject(new Error(m.error ?? 'pdf_error')))),
    );
    worker.once('error', (e) => finish(() => reject(e)));
    worker.once('exit', (code) => finish(() => reject(new Error(`pdf_worker_exit_${code}`))));
  });
}

/** Encola el trabajo y lo ejecuta en un hilo aparte. Rechaza con `pdf_timeout` si se pasa del tiempo. */
export function runPdfJob<T>(job: PdfJob, timeoutMs: number): Promise<T> {
  const run = () => spawn<T>(job, timeoutMs);
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}

/** Renglones de texto de las primeras páginas (en un hilo aparte). */
export function pdfLinesIsolated(data: Buffer, maxPages: number, timeoutMs = 20_000): Promise<string[]> {
  return runPdfJob<string[]>({ kind: 'lines', data: new Uint8Array(data), maxPages }, timeoutMs);
}
