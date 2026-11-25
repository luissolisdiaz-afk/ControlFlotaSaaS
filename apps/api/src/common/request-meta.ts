import type { Request } from 'express';

/** IP del cliente (respeta TRUST_PROXY vía `req.ip`) y user agent recortado. */
export function requestMeta(req: Request): { ip: string | null; userAgent: string | null } {
  const ua = req.headers['user-agent'];
  return {
    ip: req.ip ? req.ip.replace(/^::ffff:/, '').slice(0, 45) : null,
    userAgent: typeof ua === 'string' ? ua.slice(0, 512) : null,
  };
}

/** IP truncada (último octeto IPv4 / últimos 80 bits IPv6 en cero) para visitantes anónimos. */
export function truncateIp(ip: string | null): string | null {
  if (!ip) return null;
  if (ip.includes('.') && !ip.includes(':')) {
    const parts = ip.split('.');
    if (parts.length !== 4) return null;
    parts[3] = '0';
    return parts.join('.');
  }
  if (ip.includes(':')) {
    // Conserva los primeros 48 bits (3 grupos) del prefijo.
    const [head] = ip.split('::');
    const groups = (head ?? '').split(':').filter(Boolean).slice(0, 3);
    while (groups.length < 3) groups.push('0');
    return `${groups.join(':')}::`;
  }
  return null;
}
