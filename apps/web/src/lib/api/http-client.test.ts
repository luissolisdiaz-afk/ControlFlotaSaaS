import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/storage', () => ({
  kv: { get: vi.fn(async () => null), set: vi.fn(async () => undefined), remove: vi.fn(async () => undefined) },
}));

const { HttpApiClient } = await import('./http-client');
const { NetworkError, ApiError } = await import('./client');

afterEach(() => vi.unstubAllGlobals());

// En la Pi, con la API colgada, el checklist quedaba en "Enviando…" para siempre y un 502
// se mostraba como error en vez de dejarlo en la bandeja para reenviarlo.
describe('cliente HTTP ante un servidor que no responde', () => {
  it('toda petición lleva tiempo máximo (AbortSignal)', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ url: 'x' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await new HttpApiClient('/api/v1').fileUrl('k');
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([502, 503, 504])('un %i del proxy cuenta como sin conexión (se reintenta)', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Bad Gateway', { status })));
    await expect(new HttpApiClient('/api/v1').fileUrl('k')).rejects.toBeInstanceOf(NetworkError);
  });

  it('si la petición se corta por tiempo, es NetworkError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('timeout', 'TimeoutError'); }));
    await expect(new HttpApiClient('/api/v1').fileUrl('k')).rejects.toBeInstanceOf(NetworkError);
  });

  it('los errores de la API siguen siendo ApiError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 'not_found' }), { status: 404 })));
    await expect(new HttpApiClient('/api/v1').fileUrl('k')).rejects.toBeInstanceOf(ApiError);
  });
});
