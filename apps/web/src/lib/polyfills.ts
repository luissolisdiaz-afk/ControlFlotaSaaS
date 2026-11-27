/**
 * `crypto.randomUUID` solo existe en contextos seguros (HTTPS o localhost). Si alguien abre
 * la app por http en la red local (p. ej. la demo en una Raspberry Pi sin certificado), la
 * app se caería al primer uso. `crypto.getRandomValues` sí está disponible siempre.
 * La ubicación GPS y la cámara siguen necesitando HTTPS: ver docs/instalacion/ubuntu-server.md.
 */
if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID !== 'function') {
  const c = globalThis.crypto;
  Object.defineProperty(c, 'randomUUID', {
    configurable: true,
    value: (): `${string}-${string}-${string}-${string}-${string}` => {
      const b = c.getRandomValues(new Uint8Array(16));
      b[6] = (b[6]! & 0x0f) | 0x40; // versión 4
      b[8] = (b[8]! & 0x3f) | 0x80; // variante RFC 4122
      const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    },
  });
}

export {};
