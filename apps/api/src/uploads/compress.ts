/**
 * Compresión de archivos al subirlos, para que la información de una empresa quepa por
 * muchos años sin que el almacenamiento se dispare (decisión de Luis, 2026-11-26).
 *
 * - Fotos: lado mayor ≤ 1600 px, JPEG calidad 72, orientación EXIF aplicada y metadatos
 *   (incluida la ubicación del celular) eliminados. Se guarda solo si queda más liviana.
 * - PDF escaneados (sin texto) o muy pesados: cada página se vuelve a dibujar a ~120 dpi
 *   en JPEG. Se hace DESPUÉS de leer los montos y solo si el resultado pesa < 70 %.
 *
 * Usa @napi-rs/canvas (MIT, binario precompilado; ya lo trae pdf.js). Si algo falla se
 * guarda el original: comprimir nunca debe impedir subir una evidencia.
 */
import { Logger } from '@nestjs/common';
import type { PdfJsLike } from '../expenses/pdf-lines';
import { loadPdfJs } from '../expenses/pdf-text';
import { buildImagePdf, type PdfImagePage } from '../expenses/simple-pdf';
import { runPdfJob } from './pdf-jobs';

export const PHOTO_MAX_SIDE = 1600;
export const PHOTO_JPEG_QUALITY = 72;
/** No vale la pena re-codificar fotos pequeñas que ya vienen comprimidas (la app lo hace). */
const PHOTO_SKIP_BELOW_BYTES = 350 * 1024;
/** PDF con texto: solo se rasteriza si pesa más que esto (perdería el texto seleccionable). */
const PDF_TEXT_RASTER_ABOVE_BYTES = 5 * 1024 * 1024;
/** PDF escaneado: se intenta achicar sobre este tamaño. */
const PDF_SCAN_RASTER_ABOVE_BYTES = 400 * 1024;
const PDF_MAX_PAGES = 30;
const PDF_DPI = 120;
const PDF_JPEG_QUALITY = 60;
/** Tiempo máximo para comprimir un PDF (Raspberry Pi incluida); si no alcanza se guarda el original. */
const PDF_COMPRESS_TIMEOUT_MS = 120_000;

const logger = new Logger('Compress');

type Canvas = typeof import('@napi-rs/canvas');
let canvasLib: Canvas | null = null;
function canvas(): Canvas {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  canvasLib ??= require('@napi-rs/canvas') as Canvas;
  return canvasLib;
}

/** Orientación EXIF (1-8) de un JPEG, o 1 si no tiene. */
export function jpegOrientation(buf: Buffer): number {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return 1;
  let o = 2;
  while (o + 4 < buf.length) {
    if (buf[o] !== 0xff) return 1;
    const marker = buf[o + 1];
    const size = buf.readUInt16BE(o + 2);
    if (marker === 0xe1 && buf.toString('ascii', o + 4, o + 8) === 'Exif') {
      const tiff = o + 10;
      const le = buf.toString('ascii', tiff, tiff + 2) === 'II';
      const u16 = (p: number) => (le ? buf.readUInt16LE(p) : buf.readUInt16BE(p));
      const u32 = (p: number) => (le ? buf.readUInt32LE(p) : buf.readUInt32BE(p));
      const ifd = tiff + u32(tiff + 4);
      const entries = u16(ifd);
      for (let i = 0; i < entries; i++) {
        const e = ifd + 2 + i * 12;
        if (e + 12 > buf.length) return 1;
        if (u16(e) === 0x0112) {
          const v = u16(e + 8);
          return v >= 1 && v <= 8 ? v : 1;
        }
      }
      return 1;
    }
    if (marker === 0xda) return 1; // empieza la imagen: no hay EXIF antes
    o += 2 + size;
  }
  return 1;
}

type CompressedPhoto = { buffer: Buffer; mime: 'image/jpeg'; ext: 'jpg' };
/** Una foto de celular se procesa en 1-3 s incluso en una Raspberry Pi; más que esto = no responde. */
const PHOTO_TIMEOUT_MS = 20_000;

/**
 * Si el compresor no responde (se vio en la Raspberry Pi: la foto agotaba el tiempo), se
 * desactiva hasta reiniciar la API para no hacer esperar cada subida. Las fotos y PDF se
 * guardan tal cual; la app del conductor ya envía las fotos achicadas.
 * COMPRESS_UPLOADS=false en deploy/.env lo desactiva desde el arranque.
 */
let compressorDown = process.env.COMPRESS_UPLOADS === 'false';
const compressionEnabled = () => !compressorDown;
function onCompressError(what: string, e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg === 'pdf_timeout' || msg.startsWith('pdf_worker_exit')) {
    if (!compressorDown) logger.error(`El compresor no respondió (${what}): se desactiva hasta reiniciar la API y se guardan los originales.`);
    compressorDown = true;
  } else {
    logger.warn(`No se pudo comprimir ${what}, se guarda el original: ${msg}`);
  }
}
/** Solo para pruebas. */
export function resetCompressorForTests(down = false) {
  compressorDown = down;
}

/**
 * Re-codifica una foto. Devuelve null si no conviene (pequeña, formato no soportado como HEIC,
 * o el resultado no es más liviano). Se hace en un hilo aparte con tiempo máximo (pdf-jobs.ts)
 * para no frenar la API mientras se procesan las fotos de un checklist.
 */
export async function compressPhoto(buf: Buffer, mime: string, timeoutMs = PHOTO_TIMEOUT_MS): Promise<CompressedPhoto | null> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime) || !compressionEnabled()) return null;
  try {
    const r = await runPdfJob<{ buffer: Uint8Array; mime: 'image/jpeg'; ext: 'jpg' } | null>({ kind: 'photo', data: new Uint8Array(buf), mime }, timeoutMs);
    return r ? { ...r, buffer: Buffer.from(r.buffer.buffer, r.buffer.byteOffset, r.buffer.byteLength) } : null;
  } catch (e) {
    onCompressError(`la foto (${mime})`, e);
    return null;
  }
}

/** Lo que hace compressPhoto, en el hilo actual. Solo para pdf-worker.ts y pruebas. */
export async function compressPhotoInProcess(buf: Buffer, mime: string): Promise<CompressedPhoto | null> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) return null;
  try {
    const { loadImage, createCanvas } = canvas();
    const img = await loadImage(buf);
    const orientation = mime === 'image/jpeg' ? jpegOrientation(buf) : 1;
    const big = Math.max(img.width, img.height) > PHOTO_MAX_SIDE;
    if (!big && buf.length < PHOTO_SKIP_BELOW_BYTES && orientation === 1) return null;
    const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    // loadImage ya aplica la orientación EXIF: se dibuja tal cual y el JPEG nuevo sale derecho y sin EXIF.
    const c = createCanvas(w, h);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff'; // PNG con transparencia → fondo blanco
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const out = c.toBuffer('image/jpeg', PHOTO_JPEG_QUALITY);
    // Con una rotación pendiente se guarda igual (si no, la foto se vería girada sin EXIF).
    if (out.length >= buf.length && orientation === 1) return null;
    return { buffer: out, mime: 'image/jpeg', ext: 'jpg' };
  } catch (e) {
    logger.warn(`No se pudo comprimir la foto (${mime}): ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

const worthCompressing = (buf: Buffer, hasText: boolean) =>
  buf.length >= (hasText ? PDF_TEXT_RASTER_ABOVE_BYTES : PDF_SCAN_RASTER_ABOVE_BYTES);

/**
 * Achica un PDF dibujando cada página como JPEG. `hasText` = el PDF tiene capa de texto
 * (se leyó algo con pdf.js); en ese caso solo se hace si es muy pesado. Se ejecuta en un
 * hilo aparte con tiempo máximo (pdf-jobs.ts): nunca bloquea la API.
 */
export async function compressPdf(buf: Buffer, hasText: boolean, timeoutMs = PDF_COMPRESS_TIMEOUT_MS): Promise<Buffer | null> {
  if (!worthCompressing(buf, hasText) || !compressionEnabled()) return null;
  try {
    const out = await runPdfJob<Uint8Array | null>({ kind: 'compress', data: new Uint8Array(buf), hasText }, timeoutMs);
    return out ? Buffer.from(out.buffer, out.byteOffset, out.byteLength) : null;
  } catch (e) {
    onCompressError('el PDF', e);
    return null;
  }
}

/** Lo que hace compressPdf, en el hilo actual. Solo para pdf-worker.ts y pruebas. */
export async function compressPdfInProcess(buf: Buffer, hasText: boolean, pdfjsArg?: PdfJsLike): Promise<Buffer | null> {
  if (!worthCompressing(buf, hasText)) return null;
  const pdfjs = (pdfjsArg ?? (await loadPdfJs())) as unknown as RenderPdfJs;
  const task = pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  try {
    const doc = await task.promise;
    if (doc.numPages > PDF_MAX_PAGES) return null;
    const { createCanvas } = canvas();
    const pages: PdfImagePage[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: PDF_DPI / 72 });
      const c = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvas: c as unknown, canvasContext: ctx as unknown, viewport }).promise;
      pages.push({ jpeg: c.toBuffer('image/jpeg', PDF_JPEG_QUALITY), widthPx: c.width, heightPx: c.height, widthPt: base.width, heightPt: base.height });
      page.cleanup();
    }
    const out = Buffer.from(buildImagePdf(pages));
    return out.length < buf.length * 0.7 ? out : null;
  } catch (e) {
    logger.warn(`No se pudo comprimir el PDF: ${e instanceof Error ? e.message : e}`);
    return null;
  } finally {
    await task.destroy();
  }
}

interface RenderPdfJs {
  getDocument(src: object): {
    promise: Promise<{
      numPages: number;
      getPage(n: number): Promise<{
        getViewport(o: { scale: number }): { width: number; height: number };
        render(o: object): { promise: Promise<void> };
        cleanup(): void;
      }>;
    }>;
    destroy(): Promise<void>;
  };
}
