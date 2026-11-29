/**
 * Hilo aparte para el trabajo pesado con archivos: pdf.js (leer el texto de una factura,
 * comprimir escaneos) y re-codificar fotos de checklists. En Node, pdf.js decodifica y dibuja en el mismo hilo que lo llama: un PDF
 * pesado o mal formado podía dejar la API entera sin responder (error 502 en la web).
 * Aquí, si tarda demasiado, el hilo se termina y la API sigue atendiendo. Ver pdf-jobs.ts.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { loadPdfJs } from '../expenses/pdf-text';
import { pdfToLines } from '../expenses/pdf-lines';
import { compressPdfInProcess, compressPhotoInProcess } from './compress';
import type { PdfJob } from './pdf-jobs';

async function run(job: PdfJob): Promise<unknown> {
  const data = Buffer.from(job.data.buffer, job.data.byteOffset, job.data.byteLength);
  if (job.kind === 'photo') {
    const r = await compressPhotoInProcess(data, job.mime);
    return r ? { ...r, buffer: new Uint8Array(r.buffer.buffer, r.buffer.byteOffset, r.buffer.byteLength) } : null;
  }
  if (job.kind === 'lines') return pdfToLines(await loadPdfJs(), new Uint8Array(data), job.maxPages);
  const out = await compressPdfInProcess(data, job.hasText);
  return out ? new Uint8Array(out.buffer, out.byteOffset, out.byteLength) : null;
}

run(workerData as PdfJob).then(
  (result) => parentPort?.postMessage({ ok: true, result }),
  (e: unknown) => parentPort?.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) }),
);
