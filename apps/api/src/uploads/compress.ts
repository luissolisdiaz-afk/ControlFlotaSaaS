/**
 * Compresión de archivos al subirlos, para que la información de una empresa quepa por
 * muchos años sin que el almacenamiento se dispare (decisión de Luis, 2026-11-26).
 *
 * - Fotos: lado mayor ≤ 1600 px, JPEG calidad 72, orientación EXIF aplicada y metadatos
 *   (incluida la ubicación del celular) eliminados. Se guarda solo si queda más liviana.
 *   Usa sharp (libvips, Apache-2.0): binarios oficiales para Linux amd64 y arm64, y trabaja
 *   fuera del hilo principal, así que no frena la API.
 * - PDF escaneados o muy pesados: con pdf-lib (MIT) se buscan las imágenes JPEG de cada
 *   página y se vuelven a codificar con sharp a ~150 dpi; el texto y lo demás no se tocan.
 *   Se hace DESPUÉS de leer los montos, con tiempo máximo, y solo si pesa < 70 %.
 *
 * Si algo falla se guarda el original: comprimir nunca debe impedir subir una evidencia.
 * COMPRESS_UPLOADS=false lo desactiva.
 */
import { Logger } from '@nestjs/common';
import { PDFArray, PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import type { Sharp } from 'sharp';

export const PHOTO_MAX_SIDE = 1600;
export const PHOTO_JPEG_QUALITY = 72;
/** No vale la pena re-codificar fotos pequeñas que ya vienen comprimidas (la app lo hace). */
const PHOTO_SKIP_BELOW_BYTES = 350 * 1024;
const PHOTO_TIMEOUT_S = 30;
/** PDF con texto: solo se comprime si pesa más que esto. */
const PDF_TEXT_COMPRESS_ABOVE_BYTES = 5 * 1024 * 1024;
/** PDF escaneado: se intenta achicar sobre este tamaño. */
const PDF_SCAN_COMPRESS_ABOVE_BYTES = 400 * 1024;
/** Lado mayor de una imagen dentro del PDF: ~150 dpi en una hoja A4/carta. */
const PDF_IMAGE_MAX_SIDE = 1750;
const PDF_JPEG_QUALITY = 60;
/** Imágenes más chicas que esto no valen la pena. */
const PDF_IMAGE_MIN_BYTES = 60 * 1024;
const PDF_TIMEOUT_MS = 120_000;

const logger = new Logger('Compress');
const enabled = () => process.env.COMPRESS_UPLOADS !== 'false';

type SharpFn = (input: Buffer, opts?: object) => Sharp;
let sharpLib: SharpFn | null = null;
function sharp(): SharpFn {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  sharpLib ??= require('sharp') as SharpFn;
  return sharpLib;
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

/**
 * Re-codifica una foto. Devuelve null si no conviene (pequeña, formato no soportado como HEIC,
 * o el resultado no es más liviano).
 */
export async function compressPhoto(buf: Buffer, mime: string): Promise<CompressedPhoto | null> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime) || !enabled()) return null;
  try {
    const meta = await sharp()(buf, { failOn: 'none' }).metadata();
    const w = meta.width ?? 0;
    const h = meta.height ?? 0;
    const orientation = meta.orientation ?? 1;
    const big = Math.max(w, h) > PHOTO_MAX_SIDE;
    if (!big && buf.length < PHOTO_SKIP_BELOW_BYTES && orientation === 1) return null;
    const out = await sharp()(buf, { failOn: 'none' })
      .timeout({ seconds: PHOTO_TIMEOUT_S })
      .rotate() // aplica la orientación EXIF; la salida no lleva metadatos (ni ubicación)
      .resize({ width: PHOTO_MAX_SIDE, height: PHOTO_MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }) // PNG con transparencia → fondo blanco
      .jpeg({ quality: PHOTO_JPEG_QUALITY })
      .toBuffer();
    // Con una rotación pendiente se guarda igual (si no, la foto se vería girada sin EXIF).
    if (out.length >= buf.length && orientation === 1) return null;
    return { buffer: out, mime: 'image/jpeg', ext: 'jpg' };
  } catch (e) {
    logger.warn(`No se pudo comprimir la foto (${mime}), se guarda la original: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

const N = (n: string) => PDFName.of(n);

/** Vuelve a codificar las imágenes JPEG del PDF a menor resolución. */
async function shrinkPdfImages(buf: Buffer): Promise<Buffer | null> {
  const doc = await PDFDocument.load(buf, { updateMetadata: false, throwOnInvalidObject: false });
  let changed = 0;
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict;
    if (d.get(N('Subtype')) !== N('Image')) continue;
    const filter = d.get(N('Filter'));
    const isJpeg = filter === N('DCTDecode') || (filter instanceof PDFArray && filter.size() === 1 && filter.get(0) === N('DCTDecode'));
    // Con máscara (transparencia) las dimensiones deben coincidir: se deja como está.
    if (!isJpeg || d.has(N('SMask')) || d.has(N('Mask')) || obj.contents.length < PDF_IMAGE_MIN_BYTES) continue;
    const src = Buffer.from(obj.contents);
    const meta = await sharp()(src, { failOn: 'none' }).metadata();
    if (meta.space === 'cmyk' || !meta.width || !meta.height) continue;
    const gray = meta.channels === 1;
    let img = sharp()(src, { failOn: 'none' })
      .timeout({ seconds: PHOTO_TIMEOUT_S })
      .resize({ width: PDF_IMAGE_MAX_SIDE, height: PDF_IMAGE_MAX_SIDE, fit: 'inside', withoutEnlargement: true });
    if (gray) img = img.toColourspace('b-w');
    const { data, info } = await img.jpeg({ quality: PDF_JPEG_QUALITY }).toBuffer({ resolveWithObject: true });
    if (data.length >= src.length * 0.8) continue;
    d.set(N('Width'), PDFNumber.of(info.width));
    d.set(N('Height'), PDFNumber.of(info.height));
    d.set(N('ColorSpace'), N(gray ? 'DeviceGray' : 'DeviceRGB'));
    d.set(N('BitsPerComponent'), PDFNumber.of(8));
    d.set(N('Filter'), N('DCTDecode'));
    d.delete(N('DecodeParms'));
    d.delete(N('Decode'));
    d.set(N('Length'), PDFNumber.of(data.length));
    doc.context.assign(ref, PDFRawStream.of(d, new Uint8Array(data)));
    changed++;
  }
  if (!changed) return null;
  return Buffer.from(await doc.save({ useObjectStreams: true }));
}

/**
 * Achica un PDF bajando la resolución de sus imágenes. `hasText` = el PDF tiene capa de
 * texto (se leyó algo con pdf.js); en ese caso solo se hace si es muy pesado.
 */
export async function compressPdf(buf: Buffer, hasText: boolean, timeoutMs = PDF_TIMEOUT_MS): Promise<Buffer | null> {
  if (buf.length < (hasText ? PDF_TEXT_COMPRESS_ABOVE_BYTES : PDF_SCAN_COMPRESS_ABOVE_BYTES)) return null;
  if (!enabled()) return null;
  let timer: NodeJS.Timeout | undefined;
  try {
    const out = await Promise.race([
      shrinkPdfImages(buf),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('tiempo agotado')), timeoutMs);
      }),
    ]);
    return out && out.length < buf.length * 0.7 && out.subarray(0, 5).toString() === '%PDF-' ? out : null;
  } catch (e) {
    logger.warn(`No se pudo comprimir el PDF, se guarda el original: ${e instanceof Error ? e.message : e}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
