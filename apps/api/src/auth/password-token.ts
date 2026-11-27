import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Token sin estado para invitaciones y recuperación de contraseña:
 * `<userId>.<expUnix>.<firma>` con firma = HMAC-SHA256(secret, "pwd|userId|exp|passwordHash").
 *
 * Al incluir el hash de la contraseña actual en la firma, el token deja de servir en
 * cuanto se usa (la contraseña cambia), sin necesidad de una tabla de tokens.
 */
export function createPasswordToken(userId: string, passwordHash: string, ttlSeconds: number, secret: string, now = Date.now()): string {
  const exp = Math.floor(now / 1000) + ttlSeconds;
  return `${userId}.${exp}.${sign(userId, exp, passwordHash, secret)}`;
}

/** Extrae el userId sin verificar (para buscar el hash vigente antes de verificar). */
export function peekPasswordTokenUser(token: string): string | null {
  const parts = token.split('.');
  return parts.length === 3 && /^[0-9a-f-]{36}$/.test(parts[0]!) ? parts[0]! : null;
}

export function verifyPasswordToken(token: string, passwordHash: string, secret: string, now = Date.now()): boolean {
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [userId, expRaw, signature] = parts as [string, string, string];
  const exp = Number(expRaw);
  if (!Number.isInteger(exp) || exp * 1000 < now) return false;
  const expected = Buffer.from(sign(userId, exp, passwordHash, secret), 'base64url');
  const given = Buffer.from(signature, 'base64url');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function sign(userId: string, exp: number, passwordHash: string, secret: string): string {
  return createHmac('sha256', secret).update(`pwd|${userId}|${exp}|${passwordHash}`).digest('base64url');
}
