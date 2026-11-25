import { Capacitor } from '@capacitor/core';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';

const MAX_SIDE = 1600;
const JPEG_QUALITY = 0.8;

/** Reduce la foto antes de guardarla: menos espacio offline y subidas más rápidas en ruta. */
export async function compressImage(blob: Blob): Promise<Blob> {
  if (!blob.type.startsWith('image/') || typeof createImageBitmap === 'undefined') return blob;
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b ?? blob), 'image/jpeg', JPEG_QUALITY));
}

export const hasNativeCamera = () => Capacitor.isNativePlatform();

/** En Android/iOS abre la cámara nativa. En la web se usa <input type="file" capture>. */
export async function takeNativePhoto(): Promise<Blob | null> {
  try {
    const photo = await Camera.getPhoto({
      source: CameraSource.Camera,
      resultType: CameraResultType.Uri,
      quality: 80,
      width: MAX_SIDE,
      correctOrientation: true,
      saveToGallery: false,
    });
    if (!photo.webPath) return null;
    const res = await fetch(photo.webPath);
    return await res.blob();
  } catch {
    return null; // el usuario canceló
  }
}
