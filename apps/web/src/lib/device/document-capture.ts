import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import { MIN_DOCUMENT_IMAGE } from '@documents/prt-rules';
import { hasNativeCamera } from './camera';

/**
 * Fotos de certificados (revisión técnica, gases, SOAP…). A diferencia de las fotos del
 * checklist (1600 px, calidad 80 %), aquí se privilegia que el supervisor pueda LEER el
 * documento: se conserva hasta 3200 px por lado con calidad 92 % y se mide la nitidez para
 * pedir otra foto si salió movida.
 */
const MAX_SIDE = 3200;
const JPEG_QUALITY = 0.92;
/** Bajo este valor (varianza del laplaciano a 1000 px) la foto suele verse movida o desenfocada. */
export const BLUR_THRESHOLD = 60;

export interface PreparedDocument {
  file: Blob;
  kind: 'pdf' | 'image';
  width: number | null;
  height: number | null;
  /** Nitidez estimada (más es mejor); null para PDF. */
  sharpness: number | null;
  /** Problemas que impiden o desaconsejan enviarla. */
  issues: ('too_small' | 'blurry')[];
}

/** Nitidez: varianza del laplaciano sobre la imagen en grises reducida a ~1000 px. */
function sharpnessOf(bitmap: ImageBitmap): number {
  const scale = Math.min(1, 1000 / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(3, Math.round(bitmap.width * scale));
  const h = Math.max(3, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return Number.POSITIVE_INFINITY;
  ctx.drawImage(bitmap, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = gray[i - w] + gray[i + w] + gray[i - 1] + gray[i + 1] - 4 * gray[i];
      sum += lap;
      sumSq += lap * lap;
      n++;
    }
  }
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

export async function prepareDocument(input: Blob): Promise<PreparedDocument> {
  if (input.type === 'application/pdf') return { file: input, kind: 'pdf', width: null, height: null, sharpness: null, issues: [] };
  if (typeof createImageBitmap === 'undefined') return { file: input, kind: 'image', width: null, height: null, sharpness: null, issues: [] };
  const bitmap = await createImageBitmap(input, { imageOrientation: 'from-image' });
  try {
    const sharpness = sharpnessOf(bitmap);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.round(bitmap.width * scale);
    const height = Math.round(bitmap.height * scale);
    let file: Blob = input;
    // Se recodifica (JPEG 92 %) solo si hace falta achicarla o no es JPEG/PNG: así no se pierde calidad.
    if (scale < 1 || !['image/jpeg', 'image/png'].includes(input.type)) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0, width, height);
      file = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b ?? input), 'image/jpeg', JPEG_QUALITY));
    }
    const issues: PreparedDocument['issues'] = [];
    if (Math.max(width, height) < MIN_DOCUMENT_IMAGE.longSide || Math.min(width, height) < MIN_DOCUMENT_IMAGE.shortSide) issues.push('too_small');
    if (sharpness < BLUR_THRESHOLD) issues.push('blurry');
    return { file, kind: 'image', width, height, sharpness, issues };
  } finally {
    bitmap.close();
  }
}

/** Cámara nativa a máxima resolución (sin el recorte a 1600 px de las fotos del checklist). */
export async function takeDocumentPhoto(): Promise<Blob | null> {
  if (!hasNativeCamera()) return null;
  try {
    const photo = await Camera.getPhoto({ source: CameraSource.Camera, resultType: CameraResultType.Uri, quality: 95, correctOrientation: true, saveToGallery: false });
    if (!photo.webPath) return null;
    return await (await fetch(photo.webPath)).blob();
  } catch {
    return null;
  }
}
