import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Token del enlace "Darme de baja" de los correos no transaccionales.
 *
 * Formato: `v1.<userId>.<category>.<firma>` con firma = HMAC-SHA256(secret, "v1.<userId>.<category>")
 * en base64url. No caduca (la baja debe funcionar siempre), no exige sesión y no
 * revela el correo del destinatario. Ver docs/compliance/cancelacion-y-baja-de-correos.md.
 */
export const EMAIL_CATEGORIES = ['PRODUCT_UPDATES', 'MARKETING', 'ACTIVITY_DIGEST'] as const;
export type EmailCategoryValue = (typeof EMAIL_CATEGORIES)[number];

const VERSION = 'v1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function sign(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

function assertSecret(secret: string): void {
  if (secret.length < 32) throw new Error('UNSUBSCRIBE_TOKEN_SECRET debe tener al menos 32 caracteres');
}

export function createUnsubscribeToken(userId: string, category: EmailCategoryValue, secret: string): string {
  assertSecret(secret);
  if (!UUID_RE.test(userId)) throw new Error('userId debe ser un UUID en minúsculas');
  const payload = `${VERSION}.${userId}.${category}`;
  return `${payload}.${sign(payload, secret)}`;
}

/**
 * Verifica el token contra el secreto actual y los anteriores (para rotar el secreto
 * sin romper enlaces ya enviados). Devuelve null si el token no es válido.
 */
export function verifyUnsubscribeToken(
  token: string,
  secrets: readonly string[],
): { userId: string; category: EmailCategoryValue } | null {
  if (typeof token !== 'string' || token.length > 200) return null;
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [version, userId, category, signature] = parts;
  if (version !== VERSION || !UUID_RE.test(userId)) return null;
  if (!(EMAIL_CATEGORIES as readonly string[]).includes(category)) return null;

  const payload = `${version}.${userId}.${category}`;
  const given = Buffer.from(signature, 'base64url');
  for (const secret of secrets) {
    assertSecret(secret);
    const expected = Buffer.from(sign(payload, secret), 'base64url');
    if (given.length === expected.length && timingSafeEqual(given, expected)) {
      return { userId, category: category as EmailCategoryValue };
    }
  }
  return null;
}
