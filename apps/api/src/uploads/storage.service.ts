import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable } from '@nestjs/common';
import { env } from '../config/env';

const URL_TTL_SECONDS = 300;
const SAFE_KEY = /^tenants\/[0-9a-f-]{36}\/[a-z]+\/\d{4}-\d{2}\/[0-9a-f-]{36}\.[a-z0-9]{2,5}$/;

/**
 * Almacenamiento de evidencias (fotos, firmas, documentos).
 * - `s3`: cualquier S3 compatible (Contabo Object Storage, Cloudflare R2, MinIO en desarrollo).
 * - `local`: disco del servidor; solo para desarrollo y pruebas.
 * En ambos casos los archivos se leen con URLs temporales (5 min), nunca públicas.
 */
@Injectable()
export class StorageService {
  private s3: S3Client | null = null;

  private client(): S3Client {
    const e = env();
    this.s3 ??= new S3Client({
      region: e.S3_REGION,
      endpoint: e.S3_ENDPOINT,
      forcePathStyle: e.S3_FORCE_PATH_STYLE,
      credentials: { accessKeyId: e.S3_ACCESS_KEY_ID!, secretAccessKey: e.S3_SECRET_ACCESS_KEY! },
    });
    return this.s3;
  }

  static isSafeKey(key: string): boolean {
    return SAFE_KEY.test(key);
  }

  private localPath(key: string): string {
    if (!StorageService.isSafeKey(key)) throw new Error('Clave de archivo inválida');
    return join(resolve(env().STORAGE_LOCAL_DIR), key);
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    if (env().STORAGE_DRIVER === 's3') {
      await this.client().send(new PutObjectCommand({ Bucket: env().S3_BUCKET, Key: key, Body: body, ContentType: contentType }));
      return;
    }
    const path = this.localPath(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body, { flag: 'wx' });
  }

  /** Borra un archivo (p. ej. el PDF de una factura de gasto eliminada). No falla si no existe. */
  async remove(key: string): Promise<void> {
    if (env().STORAGE_DRIVER === 's3') {
      await this.client().send(new DeleteObjectCommand({ Bucket: env().S3_BUCKET, Key: key }));
      return;
    }
    await rm(this.localPath(key), { force: true });
  }

  async signedUrl(key: string): Promise<string> {
    if (env().STORAGE_DRIVER === 's3') {
      return getSignedUrl(this.client(), new GetObjectCommand({ Bucket: env().S3_BUCKET, Key: key }), { expiresIn: URL_TTL_SECONDS });
    }
    const exp = Math.floor(Date.now() / 1000) + URL_TTL_SECONDS;
    const token = `${Buffer.from(key).toString('base64url')}.${exp}.${this.sign(key, exp)}`;
    return `${env().API_PUBLIC_URL}/api/v1/files/${token}`;
  }

  /** Lee un archivo completo (para empaquetar evidencias en un ZIP). */
  async read(key: string): Promise<Buffer> {
    if (env().STORAGE_DRIVER === 's3') {
      const res = await this.client().send(new GetObjectCommand({ Bucket: env().S3_BUCKET, Key: key }));
      if (!res.Body) throw new Error(`Archivo vacío: ${key}`);
      return Buffer.from(await res.Body.transformToByteArray());
    }
    return readFile(this.localPath(key));
  }

  /** Verifica un token de URL local y devuelve el archivo (o null si caducó / es inválido). */
  async readSigned(token: string): Promise<{ key: string; body: Buffer } | null> {
    const [k, expRaw, sig] = token.split('.');
    if (!k || !expRaw || !sig) return null;
    const key = Buffer.from(k, 'base64url').toString();
    const exp = Number(expRaw);
    if (!Number.isInteger(exp) || exp * 1000 < Date.now() || !StorageService.isSafeKey(key)) return null;
    const expected = Buffer.from(this.sign(key, exp), 'base64url');
    const given = Buffer.from(sig, 'base64url');
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    try {
      return { key, body: await readFile(this.localPath(key)) };
    } catch {
      return null;
    }
  }

  private sign(key: string, exp: number): string {
    return createHmac('sha256', env().FILE_URL_SECRET).update(`file|${key}|${exp}`).digest('base64url');
  }
}
