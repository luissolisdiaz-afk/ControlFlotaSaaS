import { Palette } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { api } from '@/lib/api';
import { setBrandName, useBrandName } from '@/lib/branding';

/** Marca blanca: nombre de la plataforma (login, menú y correos). */
export function BrandingCard() {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const current = useBrandName();
  const [name, setName] = useState(current);
  const [busy, setBusy] = useState(false);
  useEffect(() => setName(current), [current]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const saved = await api.saveBranding({ name: name.trim() });
      setBrandName(saved.name);
      toast(t('common.saved'));
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Palette aria-hidden="true" className="size-5" />
          <CardTitle>{t('ops.branding.title')}</CardTitle>
        </div>
        <p className="mt-1 text-sm text-ink-muted">{t('ops.branding.help')}</p>
      </CardHeader>
      <CardBody>
        <form onSubmit={save} className="flex flex-wrap items-end gap-3">
          <Field label={t('ops.branding.name')} className="min-w-64 flex-1">
            {(p) => <Input {...p} required minLength={2} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Button type="submit" disabled={busy || name.trim() === current}>{t('common.save')}</Button>
        </form>
      </CardBody>
    </Card>
  );
}
