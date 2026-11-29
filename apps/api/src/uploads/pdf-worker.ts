/**
 * Hilo aparte para leer el texto de un PDF con pdf.js. En Node, pdf.js trabaja en el hilo
 * que lo llama: un PDF pesado o mal formado podía dejar la API entera sin responder (error
 * 502 en la web). Aquí, si tarda demasiado, el hilo se termina y la API sigue atendiendo.
 * Ver pdf-jobs.ts.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { loadPdfJs } from '../expenses/pdf-text';
import { pdfToLines } from '../expenses/pdf-lines';
import type { PdfJob } from './pdf-jobs';

async function run(job: PdfJob): Promise<string[]> {
  return pdfToLines(await loadPdfJs(), new Uint8Array(job.data), job.maxPages);
}

run(workerData as PdfJob).then(
  (result) => parentPort?.postMessage({ ok: true, result }),
  (e: unknown) => parentPort?.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) }),
);
