import { CloudOff, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { PageHeader } from '@/components/ui/misc';
import { useErrorMessage } from '@/hooks/use-error-message';
import { ApiError } from '@/lib/api';
import { discard, subscribeOutbox, type OutboxItem } from '@/lib/offline/outbox';
import { formatDateTime } from '@/lib/format';
import { SubmissionsTable } from '@/pages/company/audit-page';

export function DriverHistoryPage() {
  const { t, i18n } = useTranslation();
  const errorMessage = useErrorMessage();
  const [pending, setPending] = useState<OutboxItem[]>([]);
  const [discarding, setDiscarding] = useState<OutboxItem | null>(null);
  useEffect(() => subscribeOutbox(setPending), []);
  return (
    <>
      <PageHeader title={t('history.title')} subtitle={t('history.subtitle')} />
      {pending.length ? (
        <section aria-labelledby="pending-title" className="mb-8 rounded-lg border-2 border-warn bg-warn-soft p-4">
          <h2 id="pending-title" className="flex items-center gap-2 font-display text-xl font-semibold uppercase">
            <CloudOff aria-hidden="true" className="size-5" />
            {t('history.pendingTitle')}
          </h2>
          <ul className="mt-2 flex flex-col gap-2">
            {pending.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-surface px-3 py-2">
                <span>
                  <span translate="no" className="font-mono font-semibold">{item.summary.vehicleIdentifier}</span> · {item.summary.title} · {formatDateTime(item.createdAt, i18n.language)}
                  {item.failedCode ? (
                    <span className="block text-sm font-semibold text-danger">{t('layout.syncFailed', { error: errorMessage(new ApiError(item.failedCode, 400)) })}</span>
                  ) : null}
                </span>
                {item.failedCode ? (
                  <Button size="sm" variant="ghost" className="text-danger" onClick={() => setDiscarding(item)}>
                    <Trash2 aria-hidden="true" />
                    {t('layout.discard')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <ConfirmDialog
        open={!!discarding}
        onOpenChange={(o) => !o && setDiscarding(null)}
        title={t('layout.discardTitle')}
        description={t('layout.discardBody', { vehicle: discarding?.summary.vehicleIdentifier ?? '' })}
        confirmLabel={t('layout.discard')}
        destructive
        onConfirm={() => {
          if (discarding) void discard(discarding.id);
          setDiscarding(null);
        }}
      />
      <SubmissionsTable mine />
    </>
  );
}
