import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { buildImagePdf } from '../expenses/simple-pdf';
import { compressPdf, compressPhoto, jpegOrientation, PHOTO_MAX_SIDE, resetCompressorForTests } from './compress';

/** Imagen con ruido (no se comprime bien, como una foto real). */
function noisyCanvas(w: number, h: number) {
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = (Math.sin(i / 97) * 60 + 128 + (i * 7919) % 40) | 0;
    img.data[i] = v;
    img.data[i + 1] = (v * 3) % 255;
    img.data[i + 2] = 255 - v;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Inserta un segmento APP1/EXIF mínimo con la orientación dada tras el SOI. */
function withOrientation(jpeg: Buffer, orientation: number): Buffer {
  const tiff = Buffer.alloc(26);
  tiff.write('MM', 0, 'ascii');
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(1, 8); // 1 entrada
  tiff.writeUInt16BE(0x0112, 10);
  tiff.writeUInt16BE(3, 12); // SHORT
  tiff.writeUInt32BE(1, 14);
  tiff.writeUInt16BE(orientation, 18);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiff]);
  const seg = Buffer.alloc(4);
  seg.writeUInt16BE(0xffe1, 0);
  seg.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), seg, body, jpeg.subarray(2)]);
}

describe('compresión de fotos', () => {
  it('achica una foto grande a 1600 px y JPEG', async () => {
    const src = noisyCanvas(4000, 3000).toBuffer('image/jpeg', 95);
    const out = await compressPhoto(src, 'image/jpeg');
    assert.ok(out, 'debió comprimir');
    assert.ok(out.buffer.length < src.length / 3, `${src.length} → ${out.buffer.length}`);
    const img = await loadImage(out.buffer);
    assert.equal(Math.max(img.width, img.height), PHOTO_MAX_SIDE);
  });

  it('aplica la orientación EXIF (foto vertical tomada de lado)', async () => {
    const src = withOrientation(noisyCanvas(2000, 1000).toBuffer('image/jpeg', 90), 6);
    assert.equal(jpegOrientation(src), 6);
    const out = await compressPhoto(src, 'image/jpeg');
    assert.ok(out);
    const img = await loadImage(out.buffer);
    assert.ok(img.height > img.width, `${img.width}x${img.height}`);
    assert.equal(jpegOrientation(out.buffer), 1);
  });

  it('no toca fotos pequeñas ni HEIC', async () => {
    const small = noisyCanvas(300, 200).toBuffer('image/jpeg', 70);
    assert.equal(await compressPhoto(small, 'image/jpeg'), null);
    assert.equal(await compressPhoto(Buffer.from('x'), 'image/heic'), null);
  });
});

describe('compresión de PDF escaneados', () => {
  it('vuelve a dibujar un escaneo pesado a menor resolución', async () => {
    // "Escaneo" A4 a 300 dpi con JPEG de alta calidad.
    const page = noisyCanvas(2480, 3508);
    const jpeg = page.toBuffer('image/jpeg', 95);
    const src = Buffer.from(buildImagePdf([{ jpeg, widthPx: 2480, heightPx: 3508, widthPt: 595, heightPt: 842 }]));
    const out = await compressPdf(src, false);
    assert.ok(out, 'debió comprimir');
    assert.ok(out.length < src.length * 0.7, `${src.length} → ${out.length}`);
    assert.equal(out.subarray(0, 5).toString(), '%PDF-');
  });

  it('comprime en un hilo aparte: la API sigue respondiendo mientras tanto', async () => {
    const page = noisyCanvas(2480, 3508);
    const src = Buffer.from(buildImagePdf([{ jpeg: page.toBuffer('image/jpeg', 95), widthPx: 2480, heightPx: 3508, widthPt: 595, heightPt: 842 }]));
    let ticks = 0;
    const iv = setInterval(() => ticks++, 10);
    const started = Date.now();
    const out = await compressPdf(src, false);
    clearInterval(iv);
    const ms = Date.now() - started;
    assert.ok(out);
    // Con el hilo principal libre, el temporizador corre casi todas las veces que debía.
    assert.ok(ticks >= Math.floor(ms / 10) * 0.5, `${ticks} ticks en ${ms} ms`);
  });

  it('si se pasa del tiempo, corta el hilo y guarda el original (null)', async () => {
    const page = noisyCanvas(2480, 3508);
    const src = Buffer.from(buildImagePdf([{ jpeg: page.toBuffer('image/jpeg', 95), widthPx: 2480, heightPx: 3508, widthPt: 595, heightPt: 842 }]));
    assert.equal(await compressPdf(src, false, 5), null);
    // El compresor queda desactivado: las siguientes subidas no esperan y guardan el original.
    const t0 = Date.now();
    assert.equal(await compressPdf(src, false), null);
    assert.ok(Date.now() - t0 < 50);
    // Al reiniciar la API (aquí: reset) vuelve a funcionar.
    resetCompressorForTests();
    assert.ok(await compressPdf(src, false));
  });

  it('un PDF dañado no rompe nada', async () => {
    const junk = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(600_000, 0x41)]);
    assert.equal(await compressPdf(junk, false), null);
  });

  it('no toca un PDF con texto de tamaño normal', async () => {
    assert.equal(await compressPdf(Buffer.alloc(200_000), true), null);
  });
});
