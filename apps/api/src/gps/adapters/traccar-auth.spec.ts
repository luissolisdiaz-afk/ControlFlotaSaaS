import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { describeFetchError, GpsProviderError, httpJson } from './types';

const fetchFailed = (code: string, message = code) => Object.assign(new TypeError('fetch failed'), { cause: { code, message } });

test('describeFetchError dice la causa real en vez de "revisa las credenciales"', () => {
  const url = 'https://gps.ejemplo.cl/api/devices';
  assert.match(describeFetchError(fetchFailed('ENOTFOUND'), url), /DNS/);
  assert.match(describeFetchError(fetchFailed('ECONNREFUSED'), url), /rechazó la conexión/);
  assert.match(describeFetchError(fetchFailed('CERT_HAS_EXPIRED'), url), /certificado/);
  assert.match(describeFetchError(fetchFailed('', 'unexpected redirect'), url), /redirige/);
  assert.match(describeFetchError(Object.assign(new Error('x'), { name: 'TimeoutError' }), url), /no respondió a tiempo/);
});

test('httpJson distingue credenciales (401) de URL equivocada (404)', async () => {
  const server = createServer((req, res) => {
    res.statusCode = req.url === '/api/devices' ? 401 : 404;
    res.end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await assert.rejects(httpJson(`${base}/api/devices`), (e: GpsProviderError) => e.kind === 'auth' && /rechazados/.test(e.message));
    await assert.rejects(httpJson(`${base}/otra`), (e: GpsProviderError) => e.kind === 'protocol' && /404/.test(e.message));
  } finally {
    await new Promise((r) => server.close(r));
  }
  // Mismo puerto ya cerrado: error de red con causa, nunca "credenciales".
  await assert.rejects(httpJson(`${base}/api/devices`), (e: GpsProviderError) => e.kind === 'network' && e.message.includes(base.slice(7)));
});

test('Traccar con token: usa Bearer y, si no lo aceptan, abre sesión con ?token=', async () => {
  const { TraccarAdapter } = await import('./traccar');
  for (const bearerOk of [true, false]) {
    const seen: string[] = [];
    const server = createServer((req, res) => {
      seen.push(`${req.method} ${req.url} ${req.headers.authorization ?? ''} ${req.headers.cookie ?? ''}`.trim());
      const authed = (bearerOk && req.headers.authorization === 'Bearer tok') || req.headers.cookie === 'JSESSIONID=abc';
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/session?token=tok') {
        res.setHeader('Set-Cookie', 'JSESSIONID=abc; Path=/; HttpOnly');
        return res.end('{"id":1}');
      }
      if (!authed) {
        res.statusCode = 401;
        return res.end('{}');
      }
      if (req.url === '/api/session') return res.end('{"id":1}');
      if (req.url === '/api/devices') return res.end('[{"id":7,"name":"Camión 1","uniqueId":"IMEI1"}]');
      if (req.url === '/api/positions') return res.end('[]');
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const devices = await new TraccarAdapter().listDevices({ baseUrl: base, username: null, secret: 'tok' });
      assert.deepEqual(devices.map((d) => d.externalId), ['IMEI1']);
      if (!bearerOk) assert.ok(seen.some((s) => s.startsWith('GET /api/session?token=tok')));
    } finally {
      await new Promise((r) => server.close(r));
    }
  }
});
