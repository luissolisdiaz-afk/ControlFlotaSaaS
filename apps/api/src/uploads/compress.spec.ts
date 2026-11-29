import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import { buildImagePdf } from '../expenses/simple-pdf';
import { compressPdf, compressPhoto, jpegOrientation, PHOTO_MAX_SIDE, resetCompressorForTests } from './compress';

/** JPEG con ruido (no se comprime bien, como una foto real). */
function noisyJpeg(w: number, h: number, quality: number): Promise<Buffer> {
  const raw = Buffer.alloc(w * h * 3);
  for (let i = 0; i < raw.length; i += 3) {
    const v = (Math.sin(i / 97) * 60 + 128 + ((i * 7919) % 40)) | 0;
    raw[i] = v;
    raw[i + 1] = (v * 3) % 255;
    raw[i + 2] = 255 - v;
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality }).toBuffer();
}
const size = async (buf: Buffer) => {
  const m = await sharp(buf).metadata();
  return { width: m.width ?? 0, height: m.height ?? 0 };
};

/** "Escaneo" A4 a 300 dpi con JPEG de alta calidad. */
async function heavyScanPdf(): Promise<Buffer> {
  const jpeg = await noisyJpeg(2480, 3508, 95);
  return Buffer.from(buildImagePdf([{ jpeg, widthPx: 2480, heightPx: 3508, widthPt: 595, heightPt: 842 }]));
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
    const src = await noisyJpeg(4000, 3000, 95);
    const out = await compressPhoto(src, 'image/jpeg');
    assert.ok(out, 'debió comprimir');
    assert.ok(out.buffer.length < src.length / 3, `${src.length} → ${out.buffer.length}`);
    const img = await size(out.buffer);
    assert.equal(Math.max(img.width, img.height), PHOTO_MAX_SIDE);
  });

  it('aplica la orientación EXIF (foto vertical tomada de lado)', async () => {
    const src = withOrientation(await noisyJpeg(2000, 1000, 90), 6);
    assert.equal(jpegOrientation(src), 6);
    const out = await compressPhoto(src, 'image/jpeg');
    assert.ok(out);
    const img = await size(out.buffer);
    assert.ok(img.height > img.width, `${img.width}x${img.height}`);
    assert.equal(jpegOrientation(out.buffer), 1);
  });

  it('no toca fotos pequeñas ni HEIC', async () => {
    const small = await noisyJpeg(300, 200, 70);
    assert.equal(await compressPhoto(small, 'image/jpeg'), null);
    assert.equal(await compressPhoto(Buffer.from('x'), 'image/heic'), null);
  });
});

describe('compresión de PDF escaneados', () => {
  it('baja la resolución de un escaneo pesado', async () => {
    const src = await heavyScanPdf();
    const out = await compressPdf(src, false);
    assert.ok(out, 'debió comprimir');
    assert.ok(out.length < src.length * 0.7, `${src.length} → ${out.length}`);
    assert.equal(out.subarray(0, 5).toString(), '%PDF-');
  });

  it('corre aparte: la API sigue respondiendo mientras tanto', async () => {
    const src = await heavyScanPdf();
    let ticks = 0;
    const iv = setInterval(() => ticks++, 10);
    const started = Date.now();
    await compressPdf(src, false);
    clearInterval(iv);
    const ms = Date.now() - started;
    assert.ok(ticks >= Math.floor(ms / 10) * 0.5, `${ticks} ticks en ${ms} ms`);
  });

  it('si se pasa del tiempo, guarda el original (null)', async () => {
    assert.equal(await compressPdf(await heavyScanPdf(), false, 5), null);
  });

  it('un PDF dañado no rompe nada', async () => {
    const junk = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(600_000, 0x41)]);
    assert.equal(await compressPdf(junk, false), null);
  });

  it('no toca un PDF con texto de tamaño normal', async () => {
    assert.equal(await compressPdf(Buffer.alloc(200_000), true), null);
  });
});
