import { CloudOff, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { flushOutbox, subscribeOutbox, type OutboxItem } from '@/lib/offline/outbox';
import { useOnline } from '@/lib/offline/use-online';

/** Hook global: mantiene la cola offline sincronizada (al reconectar, al abrir y cada 60 s). */
export function useOutboxSync() {
  const online = useOnline();
  const toast = useToast();
  const { t } = useTranslation();
  const [items, setItems] = useState<OutboxItem[]>([]);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => subscribeOutbox(setItems), []);

  const sync = useCallback(async () => {
    if (!navigator.onLine) return;
    setSyncing(true);
    try {
      const sent = await flushOutbox(api);
      if (sent > 0) toast(t('layout.synced', { count: sent }));
    } finally {
      setSyncing(false);
    }
  }, [toast, t]);

  useEffect(() => {
    if (online) void sync();
  }, [online, sync]);

  useEffect(() => {
    const id = setInterval(() => void sync(), 60_000);
    return () => clearInterval(id);
  }, [sync]);

  return { online, items, syncing, sync };
}

/** Franja de estado: sin conexión y/o envíos pendientes. Se anuncia con role="status". */
export function SyncStatusBar() {
  const { t } = useTranslation();
  const { online, items, syncing, sync } = useOutboxSync();
  const pending = items.filter((i) => !i.failedCode).length;
  if (online && pending === 0) return <div role="status" className="sr-only" />;
  return (
    <div role="status" className="border-b-2 border-warn bg-warn-soft">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 text-sm sm:px-6">
        {!online ? (
          <p className="flex items-center gap-2 font-semibold text-warn">
            <CloudOff aria-hidden="true" className="size-4" />
            {t('layout.offline')}
          </p>
        ) : null}
        {pending > 0 ? (
          <p className="flex items-center gap-2 text-ink">
            {t('layout.pendingSync', { count: pending })}
            {online ? (
              <Button size="sm" variant="outline" onClick={() => void sync()} disabled={syncing}>
                <RefreshCw aria-hidden="true" className={syncing ? 'animate-spin' : undefined} />
                {syncing ? t('layout.syncing') : t('layout.syncNow')}
              </Button>
            ) : null}
          </p>
        ) : null}
      </div>
    </div>
  );
}
