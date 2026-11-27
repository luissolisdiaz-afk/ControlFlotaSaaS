import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Plate } from '@/components/domain/plate';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { api, type Vehicle, type VehicleGroup, type VehicleGroupInput, type VehicleGroupKind, type VehicleGroupList } from '@/lib/api';

const KINDS: VehicleGroupKind[] = ['CLIENT', 'ZONE', 'OTHER'];
const EMPTY: VehicleGroupInput = { name: '', kind: 'CLIENT', clientTaxId: '', notes: '' };

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: VehicleGroupList | null;
  vehicles: Vehicle[];
  /** Recarga grupos y vehículos después de un cambio. */
  onChanged: () => void;
}

/**
 * Gestión de grupos B2B (solo Admin): cliente final o zona, con sus vehículos numerados
 * como "móvil 1, 2, 3…". El gasto por cliente y el alcance del supervisor salen de aquí.
 */
export function VehicleGroupsDialog({ open, onOpenChange, groups, vehicles, onChanged }: Props) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [editing, setEditing] = useState<VehicleGroup | 'new' | null>(null);
  const [form, setForm] = useState<VehicleGroupInput>(EMPTY);
  const [adding, setAdding] = useState<VehicleGroup | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [archiveTarget, setArchiveTarget] = useState<VehicleGroup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const groupName = (id: string | null | undefined) => groups?.groups.find((g) => g.id === id)?.name ?? null;

  const openForm = (g: VehicleGroup | 'new') => {
    setError(null);
    setAdding(null);
    setEditing(g);
    setForm(g === 'new' ? EMPTY : { name: g.name, kind: g.kind, clientTaxId: g.clientTaxId ?? '', notes: g.notes ?? '' });
  };

  const run = async (fn: () => Promise<unknown>, after: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      toast(t('common.saved'));
      after();
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const input = { ...form, name: form.name.trim(), clientTaxId: form.clientTaxId?.trim() || null, notes: form.notes?.trim() || null };
    void run(() => (editing === 'new' ? api.createVehicleGroup(input) : api.updateVehicleGroup(editing.id, input)), () => setEditing(null));
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        title={t('groups.title')}
        description={t('groups.help')}
        size="xl"
        footer={<Button variant="outline" onClick={() => onOpenChange(false)}>{t('common.close')}</Button>}
      >
        <div className="grid gap-4">
          {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
          {groups && !groups.groups.length ? <EmptyState>{t('groups.empty')}</EmptyState> : null}
          <ul className="grid gap-3">
            {groups?.groups.map((g) => {
              const members = vehicles.filter((v) => v.groupId === g.id).sort((a, b) => (a.unitLabel ?? '\uffff').localeCompare(b.unitLabel ?? '\uffff', undefined, { numeric: true }) || a.identifier.localeCompare(b.identifier));
              return (
                <li key={g.id} className="rounded-md border border-line p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{g.name}</span>
                    <span className="text-xs text-ink-muted">
                      {t(`groups.kindLabel.${g.kind}`)} · {t('groups.vehicles', { count: g.vehicleCount ?? members.length })}
                      {g.clientTaxId ? ` · ${g.clientTaxId}` : ''}
                    </span>
                    <span className="ml-auto flex gap-1">
                      <Button size="sm" variant="outline" onClick={() => { setEditing(null); setPicked([]); setAdding(g); }}>
                        <Plus aria-hidden="true" />
                        {t('groups.addVehicles')}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => openForm(g)} aria-label={`${t('groups.edit')} ${g.name}`}>
                        <Pencil aria-hidden="true" />
                      </Button>
                      <Button size="sm" variant="ghost" className="text-danger" onClick={() => setArchiveTarget(g)} aria-label={`${t('groups.archive')} ${g.name}`}>
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </span>
                  </div>
                  {members.length ? (
                    <ul className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
                      {members.map((v) => (
                        <li key={v.id} className="flex items-center gap-2 rounded border border-line px-2 py-1">
                          <Plate size="sm">{v.identifier}</Plate>
                          {/* El nombre del móvil lo decide el cliente; se guarda al salir del campo. */}
                          <Input
                            key={`${v.id}-${v.unitLabel ?? ''}`}
                            aria-label={`${t('groups.unit')} ${v.identifier}`}
                            className="h-9 min-w-0 flex-1"
                            maxLength={40}
                            placeholder={t('groups.unitPlaceholder')}
                            defaultValue={v.unitLabel ?? ''}
                            onBlur={(e) => {
                              const next = e.target.value.trim() || null;
                              if (next !== (v.unitLabel ?? null)) void run(() => api.updateVehicle(v.id, { unitLabel: next }), () => undefined);
                            }}
                          />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {adding?.id === g.id ? (
                    <div className="mt-3 grid gap-2 border-t border-line pt-3">
                      <p className="text-sm text-ink-muted">{t('groups.addVehiclesHelp')}</p>
                      <ul className="grid gap-1 sm:grid-cols-2">
                        {vehicles.filter((v) => v.groupId !== g.id).map((v) => {
                          const checked = picked.includes(v.id);
                          return (
                            <li key={v.id}>
                              <label className="flex min-h-11 items-center gap-3 text-sm">
                                <Checkbox checked={checked} onChange={() => setPicked(checked ? picked.filter((x) => x !== v.id) : [...picked, v.id])} />
                                <Plate size="sm">{v.identifier}</Plate>
                                <span className="text-ink-muted">{groupName(v.groupId) ?? t('groups.noGroup')}</span>
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                      <div className="flex gap-2">
                        <Button size="sm" disabled={busy || !picked.length} onClick={() => void run(() => api.addVehiclesToGroup(g.id, picked), () => setAdding(null))}>
                          {t('groups.addSelected')}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setAdding(null)}>{t('common.cancel')}</Button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {groups?.ungroupedVehicleCount ? <p className="text-sm text-ink-muted">{t('groups.ungrouped', { count: groups.ungroupedVehicleCount })}</p> : null}

          {editing ? (
            <form onSubmit={save} className="grid gap-3 rounded-md border border-line p-3 sm:grid-cols-2">
              <p className="font-semibold sm:col-span-2">{editing === 'new' ? t('groups.new') : t('groups.edit')}</p>
              <Field label={t('groups.name')} required>
                {(p) => <Input {...p} required maxLength={80} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
              </Field>
              <Field label={t('groups.kind')}>
                {(p) => (
                  <Select {...p} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as VehicleGroupKind })}>
                    {KINDS.map((k) => <option key={k} value={k}>{t(`groups.kindLabel.${k}`)}</option>)}
                  </Select>
                )}
              </Field>
              <Field label={t('groups.clientTaxId')}>
                {(p) => <Input {...p} maxLength={20} value={form.clientTaxId ?? ''} onChange={(e) => setForm({ ...form, clientTaxId: e.target.value })} />}
              </Field>
              <Field label={t('groups.notes')}>
                {(p) => <Input {...p} maxLength={1000} value={form.notes ?? ''} onChange={(e) => setForm({ ...form, notes: e.target.value })} />}
              </Field>
              <div className="flex gap-2 sm:col-span-2">
                <Button type="submit" disabled={busy}>{editing === 'new' ? t('groups.create') : t('common.save')}</Button>
                <Button type="button" variant="ghost" onClick={() => setEditing(null)}>{t('common.cancel')}</Button>
              </div>
            </form>
          ) : (
            <div>
              <Button variant="outline" onClick={() => openForm('new')}>
                <Plus aria-hidden="true" />
                {t('groups.new')}
              </Button>
            </div>
          )}
        </div>
      </Dialog>

      <ConfirmDialog
        open={archiveTarget !== null}
        onOpenChange={(o) => !o && setArchiveTarget(null)}
        title={t('groups.archiveTitle', { name: archiveTarget?.name ?? '' })}
        description={t('groups.archiveBody')}
        confirmLabel={t('groups.archive')}
        destructive
        busy={busy}
        onConfirm={() => archiveTarget && void run(() => api.archiveVehicleGroup(archiveTarget.id), () => setArchiveTarget(null))}
      />
    </>
  );
}
