import { describe, expect, it, vi } from 'vitest';

// localForage en memoria (las pruebas corren en Node, sin IndexedDB).
vi.mock('localforage', () => {
  const make = () => {
    const m = new Map<string, unknown>();
    return {
      getItem: async (k: string) => (m.has(k) ? structuredClone(m.get(k)) : null),
      setItem: async (k: string, v: unknown) => void m.set(k, v),
      removeItem: async (k: string) => void m.delete(k),
      iterate: async (fn: (v: unknown) => void) => {
        for (const v of m.values()) fn(v);
      },
    };
  };
  return { default: { createInstance: make } };
});

// Solo las clases de error (el índice de la API carga además el modo demo completo).
vi.mock('@/lib/api', async () => await import('@/lib/api/client'));

const { flushOutbox, saveLocalFile, submitOrQueue, enqueue, listOutbox, removeLocalFile } = await import('./outbox');
const { NetworkError } = await import('@/lib/api');
import type { ApiClient, SubmitChecklistInput } from '@/lib/api';

function fakeApi(opts: { failSubmitOnce?: boolean } = {}) {
  let n = 0;
  let failed = false;
  const uploads: string[] = [];
  const api = {
    uploadFile: vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      const key = `remote/${++n}`;
      uploads.push(key);
      return { key };
    }),
    submitChecklist: vi.fn(async () => {
      if (opts.failSubmitOnce && !failed) {
        failed = true;
        throw new NetworkError();
      }
      return { submission: { status: 'APPROVED' } };
    }),
  };
  return { api: api as unknown as ApiClient, uploads, raw: api };
}

async function item(id: string) {
  const photo = await saveLocalFile(new Blob(['x']));
  const payload = { clientSubmissionId: id, answers: { q1: { value: 'PASS', photoKeys: [photo] } } } as unknown as SubmitChecklistInput;
  return { id, kind: 'checklist' as const, payload, summary: { vehicleIdentifier: 'AB12', title: 'Inicio' }, photo };
}

describe('cola offline', () => {
  it('si la sincronización automática corre a la vez que el envío, se envía una sola vez y sin "Falta una foto"', async () => {
    const { api, raw } = fakeApi();
    const it1 = await item('c1');
    const [outcome] = await Promise.all([submitOrQueue(api, it1), (async () => {
      await new Promise((r) => setTimeout(r, 1));
      return flushOutbox(api);
    })()]);
    expect(outcome.status).toBe('sent');
    expect(raw.uploadFile).toHaveBeenCalledTimes(1);
    expect(raw.submitChecklist).toHaveBeenCalledTimes(1);
    expect(await listOutbox()).toEqual([]);
  });

  it('un reintento usa las fotos ya subidas aunque ya no estén en el dispositivo', async () => {
    const { api, raw } = fakeApi({ failSubmitOnce: true });
    const it2 = await item('c2');
    expect((await submitOrQueue(api, it2)).status).toBe('queued');
    await removeLocalFile(it2.photo); // el navegador la borró
    expect(await flushOutbox(api)).toBe(1);
    expect(raw.uploadFile).toHaveBeenCalledTimes(1);
    const sent = (raw.submitChecklist.mock.calls as unknown as [SubmitChecklistInput][])[1]![0];
    expect(sent.answers.q1!.photoKeys).toEqual(['remote/1']);
  });

  it('volver a encolar el mismo checklist conserva lo ya subido', async () => {
    const it3 = await item('c3');
    await enqueue({ ...it3, uploaded: { [it3.photo]: 'remote/9' } });
    await enqueue(it3);
    const [stored] = (await listOutbox()).filter((i) => i.id === 'c3');
    expect(stored!.uploaded).toEqual({ [it3.photo]: 'remote/9' });
  });
});
