import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ApiError } from './api-error';

/**
 * Protección SSRF para URLs que configura un cliente (servidor GPS, webhook de alertas):
 * la API no debe poder usarse para llegar a servicios internos (BD, metadatos del VPS…).
 * Exige http(s), y que el host resuelva solo a IPs públicas. `ALLOW_PRIVATE_URLS=true`
 * lo relaja en desarrollo (Traccar local).
 */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ApiError('invalid_url', 422);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new ApiError('invalid_url', 422);
  if (url.username || url.password) throw new ApiError('invalid_url', 422, 'No incluyas credenciales en la URL');
  if (process.env.ALLOW_PRIVATE_URLS === 'true') return url;
  if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') throw new ApiError('https_required', 422);

  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (addresses.length === 0) throw new ApiError('unresolvable_host', 422);
  if (addresses.some(isPrivateIp)) throw new ApiError('private_address_not_allowed', 422);
  return url;
}

export function isPrivateIp(ip: string): boolean {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (isIP(v4) === 4) {
    const [a, b] = v4.split('.').map(Number) as [number, number];
    return (
      a === 10 || a === 127 || a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      a >= 224
    );
  }
  const l = ip.toLowerCase();
  return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80');
}
