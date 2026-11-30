import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/input';
import { Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useResource } from '@/hooks/use-resource';
import { api } from '@/lib/api';
import { useExpenseError } from './expense-ui';

/** El supervisor (o el gerente) habilita a cada conductor para rendir gastos desde su app. */
export function DriversAccessCard({ className }: { className?: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorOf = useExpenseError();
  const drivers = useResource(() => api.listExpenseDrivers(), []);
  const [busy, setBusy] = useState<string | null>(null);

  const toggle = async (id: string, enabled: boolean) => {
    setBusy(id);
    try {
      const d = await api.setExpenseDriverAccess(id, enabled);
      toast(enabled ? t('rendicion.enabledToast', { name: d.name }) : t('rendicion.disabledToast', { name: d.name }));
      await drivers.reload();
    } catch (e) {
      toast(errorOf(e), 'danger');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>{t('rendicion.driversTitle')}</CardTitle>
      </CardHeader>
      <CardBody>
        <p className="mb-3 text-sm text-ink-muted">{t('rendicion.driversHelp')}</p>
        {!drivers.data ? (
          <Spinner />
        ) : !drivers.data.length ? (
          <p className="text-sm text-ink-muted">{t('rendicion.driversEmpty')}</p>
        ) : (
          <ul className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
            {drivers.data.map((d) => (
              <li key={d.id}>
                <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded px-2 hover:bg-sunken">
                  <Checkbox checked={d.expensesEnabled} disabled={busy === d.id} onChange={(e) => void toggle(d.id, e.target.checked)} />
                  <span className="font-semibold">{d.name}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
