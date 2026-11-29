/**
 * Hilo aparte para todo el trabajo con pdf.js (leer el texto de una factura y comprimir
 * escaneos). En Node, pdf.js decodifica y dibuja en el mismo hilo que lo llama: un PDF
 * pesado o mal formado podía dejar la API entera sin responder (error 502 en la web).
 * Aquí, si tarda demasiado, el hilo se termina y la API sigue atendiendo. Ver pdf-jobs.ts.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { loadPdfJs } from '../expenses/pdf-text';
import { pdfToLines } from '../expenses/pdf-lines';
import { compressPdfInProcess } from './compress';
import type { PdfJob } from './pdf-jobs';

async function run(job: PdfJob): Promise<unknown> {
  const data = Buffer.from(job.data.buffer, job.data.byteOffset, job.data.byteLength);
  if (job.kind === 'lines') return pdfToLines(await loadPdfJs(), new Uint8Array(data), job.maxPages);
  const out = await compressPdfInProcess(data, job.hasText);
  return out ? new Uint8Array(out.buffer, out.byteOffset, out.byteLength) : null;
}

run(workerData as PdfJob).then(
  (result) => parentPort?.postMessage({ ok: true, result }),
  (e: unknown) => parentPort?.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) }),
);
