import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env';

/** Cifrado AES-256-GCM de las credenciales de la plataforma GPS: `iv.tag.ciphertext` en base64url. */
export function encryptSecret(plain: string): string {
  const key = Buffer.from(env().GPS_CREDENTIALS_KEY, 'base64');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.');
}

export function decryptSecret(blob: string): string {
  const [iv, tag, enc] = blob.split('.').map((p) => Buffer.from(p, 'base64url')) as [Buffer, Buffer, Buffer];
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(env().GPS_CREDENTIALS_KEY, 'base64'), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

/** Token del webhook de una integración: derivado del id, así se puede mostrar siempre sin guardarlo. */
export function webhookToken(integrationId: string): string {
  return createHmac('sha256', env().GPS_WEBHOOK_SECRET).update(`gps-webhook|${integrationId}`).digest('base64url');
}

export function verifyWebhookToken(integrationId: string, token: string): boolean {
  const expected = Buffer.from(webhookToken(integrationId));
  const given = Buffer.from(token);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
