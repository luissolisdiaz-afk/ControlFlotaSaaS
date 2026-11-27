import localforage from 'localforage';
import { ApiError, NetworkError, type ApiClient, type IncidentInput, type SubmitChecklistInput, type SubmitChecklistResult } from '@/lib/api';
import type { AnswerMap } from '@/lib/checklist/types';

/**
 * Cola de sincronización offline-first (IndexedDB vía localForage).
 *
 * Flujo: el checklist se guarda SIEMPRE primero en el dispositivo (respuestas, GPS cacheado
 * y fotos como Blob con clave `local:<uuid>`). Luego se intenta enviar; si no hay red, queda
 * en la cola y se reintenta al volver la conexión (evento `online`, al abrir la app y cada
 * 60 s). La API es idempotente por `clientSubmissionId` / `clientIncidentId`, así que un
 * reintento tras un corte a mitad de envío no duplica nada.
 */

export type OutboxKind = 'checklist' | 'incident';

export interface OutboxItem {
  id: string;
  kind: OutboxKind;
  payload: SubmitChecklistInput | IncidentInput;
  /** Para mostrar en la UI sin cargar el payload completo. */
  summary: { vehicleIdentifier: string; title: string };
  createdAt: string;
  attempts: number;
  /** Error permanente (validación 4xx): requiere atención, no se reintenta solo. */
  failedCode: string | null;
}

const outbox = localforage.createInstance({ name: 'controlflota', storeName: 'outbox' });
const files = localforage.createInstance({ name: 'controlflota', storeName: 'files' });

const LOCAL_PREFIX = 'local:';
type Listener = (items: OutboxItem[]) => void;
const listeners = new Set<Listener>();

export const isLocalKey = (key: string) => key.startsWith(LOCAL_PREFIX);

/** Guarda un archivo (foto, firma) en el dispositivo y devuelve su clave local. */
export async function saveLocalFile(blob: Blob): Promise<string> {
  const key = `${LOCAL_PREFIX}${crypto.randomUUID()}`;
  await files.setItem(key, blob);
  return key;
}

export async function getLocalFile(key: string): Promise<Blob | null> {
  return files.getItem<Blob>(key);
}

export async function removeLocalFile(key: string): Promise<void> {
  await files.removeItem(key);
}

export async function listOutbox(): Promise<OutboxItem[]> {
  const items: OutboxItem[] = [];
  await outbox.iterate<OutboxItem, void>((value) => {
    items.push(value);
  });
  return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

async function notify() {
  const items = await listOutbox();
  listeners.forEach((l) => l(items));
}

export function subscribeOutbox(listener: Listener): () => void {
  listeners.add(listener);
  void listOutbox().then(listener);
  return () => listeners.delete(listener);
}

export async function enqueue(item: Omit<OutboxItem, 'createdAt' | 'attempts' | 'failedCode'>): Promise<void> {
  await outbox.setItem(item.id, { ...item, createdAt: new Date().toISOString(), attempts: 0, failedCode: null });
  await notify();
}

export async function discard(id: string): Promise<void> {
  const item = await outbox.getItem<OutboxItem>(id);
  if (item) for (const key of localKeysOf(item)) await removeLocalFile(key);
  await outbox.removeItem(id);
  await notify();
}

function localKeysOf(item: OutboxItem): string[] {
  if (item.kind === 'incident') return (item.payload as IncidentInput).photoKeys.filter(isLocalKey);
  const answers = (item.payload as SubmitChecklistInput).answers;
  return Object.values(answers).flatMap((a) => [
    ...(a.photoKeys ?? []).filter(isLocalKey),
    ...(typeof a.value === 'string' && isLocalKey(a.value) ? [a.value] : []),
  ]);
}

/** Sube los archivos locales y devuelve el mapa clave local → clave en S3. */
async function uploadLocalFiles(api: ApiClient, keys: string[], signatureKeys: Set<string>): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (const key of keys) {
    const blob = await getLocalFile(key);
    if (!blob) throw new ApiError('local_file_missing', 400);
    const { key: remote } = await api.uploadFile(blob, signatureKeys.has(key) ? 'SIGNATURE' : 'PHOTO');
    map.set(key, remote);
  }
  return map;
}

function replaceKeys(answers: AnswerMap, map: Map<string, string>): AnswerMap {
  const out: AnswerMap = {};
  for (const [id, a] of Object.entries(answers)) {
    out[id] = {
      ...a,
      ...(a.photoKeys ? { photoKeys: a.photoKeys.map((k) => map.get(k) ?? k) } : {}),
      ...(typeof a.value === 'string' && map.has(a.value) ? { value: map.get(a.value) } : {}),
    };
  }
  return out;
}

async function sendItem(api: ApiClient, item: OutboxItem): Promise<SubmitChecklistResult | null> {
  const keys = localKeysOf(item);
  if (item.kind === 'checklist') {
    const payload = item.payload as SubmitChecklistInput;
    const signatureKeys = new Set(
      Object.values(payload.answers)
        .map((a) => a.value)
        .filter((v): v is string => typeof v === 'string' && isLocalKey(v)),
    );
    const map = await uploadLocalFiles(api, keys, signatureKeys);
    const result = await api.submitChecklist({ ...payload, answers: replaceKeys(payload.answers, map) });
    for (const key of keys) await removeLocalFile(key);
    return result;
  }
  const payload = item.payload as IncidentInput;
  const map = await uploadLocalFiles(api, keys, new Set());
  await api.reportIncident({ ...payload, photoKeys: payload.photoKeys.map((k) => map.get(k) ?? k) });
  for (const key of keys) await removeLocalFile(key);
  return null;
}

/**
 * Guarda y envía. Devuelve el resultado si se sincronizó al momento, o `queued` si quedó
 * en la cola por falta de red. Los errores de validación de la API se propagan.
 */
export async function submitOrQueue(
  api: ApiClient,
  item: Omit<OutboxItem, 'createdAt' | 'attempts' | 'failedCode'>,
): Promise<{ status: 'sent'; result: SubmitChecklistResult | null } | { status: 'queued' }> {
  await enqueue(item);
  try {
    const result = await sendItem(api, { ...item, createdAt: '', attempts: 0, failedCode: null });
    await outbox.removeItem(item.id);
    await notify();
    return { status: 'sent', result };
  } catch (e) {
    if (e instanceof NetworkError) return { status: 'queued' };
    await outbox.removeItem(item.id); // el usuario corrige y reenvía desde el formulario
    await notify();
    throw e;
  }
}

let flushing: Promise<number> | null = null;

/** Envía todo lo pendiente. Devuelve cuántos elementos se sincronizaron. */
export function flushOutbox(api: ApiClient): Promise<number> {
  if (flushing) return flushing;
  flushing = (async () => {
    let sent = 0;
    try {
      for (const item of await listOutbox()) {
        if (item.failedCode) continue;
        try {
          await sendItem(api, item);
          await outbox.removeItem(item.id);
          sent++;
        } catch (e) {
          if (e instanceof NetworkError) break;
          const code = e instanceof ApiError ? e.code : 'unknown';
          const retryable = e instanceof ApiError && (e.status >= 500 || e.status === 401);
          await outbox.setItem(item.id, { ...item, attempts: item.attempts + 1, failedCode: retryable ? null : code });
          if (retryable) break;
        }
      }
    } finally {
      flushing = null;
      await notify();
    }
    return sent;
  })();
  return flushing;
}
