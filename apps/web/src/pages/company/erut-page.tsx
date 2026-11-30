import { IdCard, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth, useSession } from '@/auth/auth-context';
import { openStoredFile } from '@/components/expenses/expense-ui';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/input';
import { PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, ApiError, type ErutFile } from '@/lib/api';
import { formatDate } from '@/lib/format';

const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);

/** Botón que abre el selector de PDF y llama a `onFile`. */
function PdfPicker({ label, onFile, disabled, variant = 'outline' }: { label: string; onFile: (f: File) => void; disabled?: boolean; variant?: 'outline' | 'primary' }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={ref}
        type="file"
        accept="application/pdf,.pdf"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onFile(f);
        }}
      />
      <Button size="sm" variant={variant} disabled={disabled} onClick={() => ref.current?.click()}>
        <Upload aria-hidden="true" />
        {label}
      </Button>
    </>
  );
}

/**
 * e-RUT: el gerente lo habilita; gerente y supervisor suben el suyo; el supervisor carga el de
 * sus conductores (el gerente, el de todos) y el conductor lo muestra desde su app al comprar.
 */
export function ErutPage() {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const { setTenant } = useAuth();
  const toast = useToast();
  const generic = useErrorMessage();
  const role = session.user.role;
  const data = useResource(() => api.getErut(), []);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState<{ userId: string; name: string } | null>(null);

  const errorOf = (e: unknown) => (e instanceof ApiError && i18n.exists(`erut.errors.${e.code}`) ? t(`erut.errors.${e.code}` as 'erut.errors.pdf_required') : generic(e));
  const roleLabel = (r: string) => (r === 'WORKER' ? t('rendicion.roleDriver') : r === 'SUBADMIN' ? t('rendicion.roleSupervisor') : t('rendicion.roleAdmin'));
  const loadedBy = (f: ErutFile) => t('erut.loadedBy', { name: f.uploadedByName, date: formatDate(f.uploadedAt.slice(0, 10), i18n.language) });

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      toast(done);
      await data.reload();
    } catch (e) {
      toast(errorOf(e), 'danger');
    } finally {
      setBusy(false);
    }
  };
  const upload = (file: File, userIds?: string[]) => {
    if (!isPdf(file)) {
      toast(t('erut.onlyPdf'), 'danger');
      return;
    }
    void act(() => api.uploadErut(file, userIds), userIds && userIds.length > 1 ? t('erut.uploadedMany', { count: userIds.length }) : t('erut.uploaded')).then(() => setSelected(new Set()));
  };
  const setEnabled = (enabled: boolean) =>
    act(async () => setTenant(await api.updateTenantSettings({ erutEnabled: enabled })), enabled ? t('erut.enabledToast') : t('erut.disabledToast'));

  const d = data.data;
  if (data.error) return <Callout tone="danger">{errorOf(data.error)}</Callout>;
  if (!d) return <Spinner />;

  if (!d.enabled) {
    return (
      <>
        <PageHeader title={t('erut.title')} subtitle={t('erut.subtitle')} />
        <Callout tone="info" title={role === 'ADMIN' ? undefined : t('erut.disabledOther')}>
          {role === 'ADMIN' ? (
            <span className="flex flex-wrap items-center gap-3">
              {t('erut.disabledAdmin')}
              <Button size="sm" disabled={busy} onClick={() => void setEnabled(true)}>
                {t('erut.enable')}
              </Button>
            </span>
          ) : null}
        </Callout>
      </>
    );
  }

  const people = d.people;
  const missing = people.filter((p) => !p.erut).map((p) => p.userId);

  return (
    <>
      <PageHeader
        title={t('erut.title')}
        subtitle={t('erut.subtitle')}
        actions={
          role === 'ADMIN' ? (
            <Button variant="ghost" disabled={busy} onClick={() => void setEnabled(false)}>
              {t('erut.disable')}
            </Button>
          ) : undefined
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>{t('erut.mine')}</CardTitle>
        </CardHeader>
        <CardBody>
          {d.mine ? (
            <div className="flex flex-wrap items-center gap-3">
              <Button size="lg" onClick={() => void openStoredFile(d.mine!.fileKey)}>
                <IdCard aria-hidden="true" />
                {t('erut.show')}
              </Button>
              <span className="text-sm text-ink-muted">{loadedBy(d.mine)}</span>
              {role !== 'WORKER' ? <PdfPicker label={t('erut.replace')} disabled={busy} onFile={(f) => upload(f)} /> : null}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-sm text-ink-muted">{role === 'WORKER' ? t('erut.noneDriver') : t('erut.none')}</p>
              {role !== 'WORKER' ? <PdfPicker label={t('erut.upload')} variant="primary" disabled={busy} onFile={(f) => upload(f)} /> : null}
            </div>
          )}
        </CardBody>
      </Card>

      {role !== 'WORKER' ? (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>{role === 'ADMIN' ? t('erut.peopleAdmin') : t('erut.peopleSupervisor')}</CardTitle>
          </CardHeader>
          <CardBody>
            {!people.length ? (
              <p className="text-sm text-ink-muted">{t('erut.peopleEmpty')}</p>
            ) : (
              <>
                <div className="mb-4 rounded-lg border border-line p-3">
                  <p className="font-semibold">{t('erut.bulkTitle')}</p>
                  <p className="mb-2 text-sm text-ink-muted">{t('erut.bulkHelp')}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="ghost" disabled={!missing.length} onClick={() => setSelected(new Set(missing))}>
                      {t('erut.bulkSelectMissing')}
                    </Button>
                    <span className="text-sm">{t('erut.bulkSelected', { count: selected.size })}</span>
                    <PdfPicker label={t('erut.bulkUpload')} variant="primary" disabled={busy || !selected.size} onFile={(f) => upload(f, [...selected])} />
                  </div>
                </div>
                <Table label={role === 'ADMIN' ? t('erut.peopleAdmin') : t('erut.peopleSupervisor')}>
                  <thead>
                    <tr>
                      <Th>
                        <span className="sr-only">{t('erut.bulkTitle')}</span>
                      </Th>
                      <Th>{t('erut.person')}</Th>
                      <Th>{t('erut.role')}</Th>
                      <Th>{t('erut.status')}</Th>
                      <Th>
                        <span className="sr-only">{t('expenses.actions')}</span>
                      </Th>
                    </tr>
                  </thead>
                  <tbody>
                    {people.map((p) => (
                      <Tr key={p.userId}>
                        <Td>
                          <Checkbox
                            aria-label={p.name}
                            checked={selected.has(p.userId)}
                            onChange={(e) =>
                              setSelected((s) => {
                                const n = new Set(s);
                                if (e.target.checked) n.add(p.userId);
                                else n.delete(p.userId);
                                return n;
                              })
                            }
                          />
                        </Td>
                        <Td className="font-semibold">{p.name}</Td>
                        <Td>{roleLabel(p.role)}</Td>
                        <Td>
                          {p.erut ? (
                            <button type="button" className="text-left text-sm text-link underline" onClick={() => void openStoredFile(p.erut!.fileKey)}>
                              {t('erut.loaded')}
                              <span className="block text-xs text-ink-muted no-underline">{loadedBy(p.erut)}</span>
                            </button>
                          ) : (
                            <span className="text-sm text-warn">{t('erut.missing')}</span>
                          )}
                        </Td>
                        <Td>
                          <span className="flex justify-end gap-1">
                            <PdfPicker label={p.erut ? t('erut.replace') : t('erut.upload')} disabled={busy} onFile={(f) => upload(f, [p.userId])} />
                            {p.erut ? (
                              <Button size="icon" variant="ghost" aria-label={`${t('erut.remove')}: ${p.name}`} onClick={() => setRemoving({ userId: p.userId, name: p.name })}>
                                <Trash2 aria-hidden="true" />
                              </Button>
                            ) : null}
                          </span>
                        </Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              </>
            )}
          </CardBody>
        </Card>
      ) : null}

      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={t('erut.removeTitle', { name: removing?.name ?? '' })}
        description={t('erut.removeBody')}
        confirmLabel={t('erut.remove')}
        destructive
        busy={busy}
        onConfirm={() => {
          const r = removing;
          setRemoving(null);
          if (r) void act(() => api.deleteErut(r.userId), t('erut.removed'));
        }}
      />
    </>
  );
}
