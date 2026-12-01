import { FileSpreadsheet, History, Layers, MapPin, Pencil, Plus, Satellite, Trash2 } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useAuth, useSession } from '@/auth/auth-context';
import { Plate } from '@/components/domain/plate';
import { VehicleStatusBadge } from '@/components/domain/status';
import { OperatingDaysField, scheduleOf, type ScheduleValue } from '@/components/domain/operating-days-field';
import { OperatingDatesImportDialog } from '@/components/domain/operating-dates-import-dialog';
import { VehicleGroupsDialog } from '@/components/domain/vehicle-groups-dialog';
import { useMaintenanceActions } from '@/components/maintenance/use-maintenance-actions';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select, Textarea } from '@/components/ui/input';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import {
  api,
  GPS_PROVIDERS,
  type GpsProvider,
  VEHICLE_DOCUMENT_TYPES,
  VEHICLE_STATUSES,
  VEHICLE_TYPES,
  type Vehicle,
  type VehicleDocumentType,
  type VehicleInput,
  type VehicleStatus,
  type VehicleType,
  INSPECTION_REGIMES,
  type InspectionRegime,
} from '@/lib/api';
import { documentRulesOf, regimeFor } from '@documents/prt-rules';
import { daysUntil, DEFAULT_REGIONAL, formatDate, formatDistance, formatRelative, kmToUnit, litersToUnit, unitToKm, unitToLiters } from '@/lib/format';

interface DocDraft {
  type: VehicleDocumentType;
  number: string;
  expiresAt: string;
  /** Se conserva al editar (lo fija la renovación aprobada). */
  issuedAt?: string | null;
}
interface VehicleForm {
  identifier: string;
  brand: string;
  model: string;
  year: string;
  type: VehicleType;
  color: string;
  vin: string;
  odometer: string;
  fuelCapacity: string;
  externalGpsProvider: string;
  externalGpsId: string;
  defaultTemplateId: string;
  /** Grupo B2B ('' = sin grupo) y nombre libre del móvil dentro del grupo. */
  groupId: string;
  unitLabel: string;
  /** '' = según el tipo de vehículo (configuración de la empresa) */
  inspectionRegime: InspectionRegime | '';
  emissionsRegime: InspectionRegime | '';
  /** Días de operación: un solo modo (empresa, semanal, calendario o planilla). */
  schedule: ScheduleValue;
  notes: string;
  documents: DocDraft[];
}

export function FleetPage() {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const { can } = useAuth();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const regional = session.tenant ?? DEFAULT_REGIONAL;
  const distUnit = t(`units.${regional.distanceUnit}`);
  const volUnit = t(`units.${regional.volumeUnit}`);
  const idLabel = session.tenant?.vehicleIdentifierLabel ?? 'ID';
  const canWrite = can('vehicles.write');
  const isAdmin = session.user.role === 'ADMIN';

  const vehicles = useResource(() => api.listVehicles(), []);
  const templates = useResource(() => api.listTemplates('tenant'), []);
  const [filter, setFilter] = useState<VehicleStatus | ''>('');
  // Pasadas por taller abiertas: "Habilitar" registra la vuelta (qué se le hizo).
  const openVisits = useResource(() => api.listMaintenances({ status: 'IN_WORKSHOP' }), []);
  const workshop = useMaintenanceActions(() => {
    void vehicles.reload();
    void openVisits.reload();
  });
  const groups = useResource(() => api.listVehicleGroups(), []);
  const [groupFilter, setGroupFilter] = useState<string>('');
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  // Vuelve a leer las fechas del móvil abierto tras una carga por planilla.
  const [scheduleKey, setScheduleKey] = useState(0);
  const groupName = (id: string | null | undefined) => groups.data?.groups.find((g) => g.id === id)?.name ?? null;
  const [editing, setEditing] = useState<Vehicle | 'new' | null>(null);
  const [form, setForm] = useState<VehicleForm | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<Vehicle | null>(null);
  // Solo el Admin gestiona integraciones; el supervisor ve la lista fija de proveedores
  const gps = useResource(() => (isAdmin ? api.listGpsIntegrations() : Promise.resolve([])), [isAdmin]);
  const gpsIntegration = gps.data?.find((g) => g.provider.toLowerCase() === form?.externalGpsProvider);
  const gpsDevices = useResource(() => (gpsIntegration ? api.listGpsDevices(gpsIntegration.id) : Promise.resolve([])), [gpsIntegration?.id]);
  const providerName = (p: string) => (GPS_PROVIDERS.includes(p.toUpperCase() as GpsProvider) ? t(`integrations.provider.${p.toUpperCase() as GpsProvider}.name`) : p);

  const visible = useMemo(
    () =>
      (vehicles.data ?? [])
        .filter((v) => (!filter || v.status === filter) && (!groupFilter || (v.groupId ?? 'none') === groupFilter))
        // Dentro de un grupo, en orden de móvil.
        .sort((a, b) => (groupFilter && groupFilter !== 'none' ? (a.unitLabel ?? '\uffff').localeCompare(b.unitLabel ?? '\uffff', undefined, { numeric: true }) : 0) || a.identifier.localeCompare(b.identifier)),
    [vehicles.data, filter, groupFilter],
  );

  const open = (v: Vehicle | 'new') => {
    setFormError(null);
    setEditing(v);
    setForm(
      v === 'new'
        ? { identifier: '', brand: '', model: '', year: String(new Date().getFullYear()), type: 'PICKUP', color: '', vin: '', odometer: '0', fuelCapacity: '', externalGpsProvider: '', externalGpsId: '', defaultTemplateId: '', groupId: groupFilter && groupFilter !== 'none' ? groupFilter : '', unitLabel: '', inspectionRegime: '', emissionsRegime: '', schedule: scheduleOf(null), notes: '', documents: [] }
        : {
            identifier: v.identifier,
            brand: v.brand,
            model: v.model,
            year: String(v.year),
            type: v.type,
            color: v.color ?? '',
            vin: v.vin ?? '',
            odometer: String(Math.round(kmToUnit(v.currentOdometerKm, regional.distanceUnit))),
            fuelCapacity: v.fuelCapacityLiters ? String(Math.round(litersToUnit(v.fuelCapacityLiters, regional.volumeUnit))) : '',
            externalGpsProvider: v.externalGpsProvider ?? '',
            externalGpsId: v.externalGpsId ?? '',
            defaultTemplateId: v.defaultTemplateId ?? '',
            groupId: v.groupId ?? '',
            unitLabel: v.unitLabel ?? '',
            inspectionRegime: v.inspectionRegime ?? '',
            emissionsRegime: v.emissionsRegime ?? '',
            schedule: scheduleOf(v),
            notes: v.notes ?? '',
            documents: v.documents.map((d) => ({ type: d.type, number: d.number ?? '', expiresAt: d.expiresAt.slice(0, 10), issuedAt: d.issuedAt })),
          },
    );
  };

  const set = <K extends keyof VehicleForm>(key: K, value: VehicleForm[K]) => setForm((f) => (f ? { ...f, [key]: value } : f));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!form || !editing) return;
    setBusy(true);
    setFormError(null);
    const input: VehicleInput = {
      identifier: form.identifier,
      brand: form.brand.trim(),
      model: form.model.trim(),
      year: Number(form.year),
      type: form.type,
      color: form.color.trim() || null,
      vin: form.vin.trim() || null,
      currentOdometerKm: Math.round(unitToKm(Number(form.odometer || 0), regional.distanceUnit)),
      fuelCapacityLiters: form.fuelCapacity ? Number(unitToLiters(Number(form.fuelCapacity), regional.volumeUnit).toFixed(2)) : null,
      externalGpsProvider: form.externalGpsProvider.trim() || null,
      externalGpsId: form.externalGpsId.trim() || null,
      defaultTemplateId: form.defaultTemplateId || null,
      // El grupo solo lo cambia el Admin (la API rechaza el cambio de un supervisor).
      ...(isAdmin ? { groupId: form.groupId || null } : {}),
      unitLabel: form.groupId ? form.unitLabel.trim() || null : null,
      inspectionRegime: form.inspectionRegime || null,
      emissionsRegime: form.emissionsRegime || null,
      scheduleMode: form.schedule.mode,
      operatingDays: form.schedule.mode === 'WEEKLY' ? form.schedule.days : undefined,
      // El calendario se envía solo si se abrió en este formulario (si no, se conserva el guardado).
      ...(form.schedule.mode === 'CALENDAR' && form.schedule.calendar ? { calendarDates: form.schedule.calendar } : {}),
      notes: form.notes.trim() || null,
      documents: form.documents.filter((d) => d.expiresAt).map((d) => ({ type: d.type, name: null, number: d.number || null, issuedAt: d.issuedAt ?? null, expiresAt: d.expiresAt })),
    };
    try {
      if (editing === 'new') await api.createVehicle(input);
      else await api.updateVehicle(editing.id, input);
      toast(t('common.saved'));
      setEditing(null);
      void vehicles.reload();
      void groups.reload();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const setStatus = async (v: Vehicle, status: VehicleStatus) => {
    try {
      await api.updateVehicle(v.id, { status });
      toast(t('common.saved'));
      void vehicles.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    }
  };

  const archive = async () => {
    if (!archiveTarget) return;
    try {
      await api.archiveVehicle(archiveTarget.id);
      toast(t('common.saved'));
      setArchiveTarget(null);
      void vehicles.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    }
  };

  return (
    <>
      <PageHeader
        title={t('fleet.title')}
        subtitle={t('fleet.subtitle')}
        actions={
          // Dar de alta vehículos es exclusivo del Admin de la empresa.
          isAdmin || canWrite ? (
            <div className="flex flex-wrap gap-2">
              {canWrite ? (
                <Button variant="outline" onClick={() => setImportOpen(true)}>
                  <FileSpreadsheet aria-hidden="true" />
                  {t('fleet.importDays.open')}
                </Button>
              ) : null}
              {isAdmin ? (
              <>
              <Button variant="outline" onClick={() => setGroupsOpen(true)}>
                <Layers aria-hidden="true" />
                {t('groups.manage')}
              </Button>
              <Button onClick={() => open('new')}>
                <Plus aria-hidden="true" />
                {t('fleet.newVehicle')}
              </Button>
              </>
              ) : null}
            </div>
          ) : null
        }
      />
      <div className="mb-4 flex flex-wrap gap-4">
        {groups.data?.groups.length ? (
          <div className="w-full max-w-xs">
            <Field label={t('groups.group')}>
              {(p) => (
                <Select {...p} value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)}>
                  <option value="">{t('groups.allGroups')}</option>
                  {groups.data!.groups.map((g) => (
                    <option key={g.id} value={g.id}>{g.name} ({g.vehicleCount ?? 0})</option>
                  ))}
                  <option value="none">{t('groups.noGroup')}</option>
                </Select>
              )}
            </Field>
          </div>
        ) : null}
        <div className="w-full max-w-xs">
        <Field label={t('fleet.filter')}>
          {(p) => (
            <Select {...p} value={filter} onChange={(e) => setFilter(e.target.value as VehicleStatus | '')}>
              <option value="">{t('common.all')}</option>
              {VEHICLE_STATUSES.map((s) => (
                <option key={s} value={s}>{t(`enums.vehicleStatus.${s}`)}</option>
              ))}
            </Select>
          )}
        </Field>
        </div>
      </div>
      {vehicles.loading && !vehicles.data ? <Spinner /> : null}
      {vehicles.data?.length === 0 ? <EmptyState>{t('fleet.empty')}</EmptyState> : null}
      {visible.length ? (
        <Table label={t('fleet.title')} className="rounded-lg border border-line bg-surface">
          <thead>
            <tr>
              <Th>{idLabel}</Th>
              <Th>{t('fleet.brand')} / {t('fleet.model')}</Th>
              <Th>{t('fleet.type')}</Th>
              <Th>{t('common.status')}</Th>
              <Th>{t('company.odometer')}</Th>
              <Th>{t('fleet.documents')}</Th>
              <Th>{t('common.actions')}</Th>
            </tr>
          </thead>
          <tbody>
            {visible.map((v) => (
              <Tr key={v.id}>
                <Td>
                  <Plate>{v.identifier}</Plate>
                  {v.groupId ? (
                    <span className="mt-1 block text-xs font-semibold">
                      {groupName(v.groupId)}
                      {v.unitLabel ? ` · ${v.unitLabel}` : ''}
                    </span>
                  ) : null}
                  {v.externalGpsId ? (
                    <span className="mt-1 flex items-center gap-1 text-xs text-ink-muted">
                      <Satellite aria-hidden="true" className="size-3.5" />
                      {providerName(v.externalGpsProvider ?? '')} · {v.externalGpsId}
                    </span>
                  ) : null}
                  {v.lastKnownAt ? (
                    <span className="mt-0.5 flex items-center gap-1 text-xs text-ink-muted">
                      <MapPin aria-hidden="true" className="size-3.5" />
                      {t('fleet.lastGps', { time: formatRelative(v.lastKnownAt, i18n.language) })}
                    </span>
                  ) : null}
                </Td>
                <Td>
                  <span className="font-semibold">{v.brand} {v.model}</span>
                  <span className="block text-xs text-ink-muted">{v.year}{v.color ? ` · ${v.color}` : ''}</span>
                </Td>
                <Td>{t(`enums.vehicleType.${v.type}`)}</Td>
                <Td><VehicleStatusBadge status={v.status} /></Td>
                <Td className="whitespace-nowrap tabular">{formatDistance(v.currentOdometerKm, regional, i18n.language)}</Td>
                <Td>
                  <ul className="text-xs">
                    {v.documents.map((d) => {
                      const days = daysUntil(d.expiresAt);
                      return (
                        <li key={d.id} className={days <= 30 ? 'font-semibold text-warn' : undefined}>
                          {t(`enums.docType.${d.type}`)}: {formatDate(d.expiresAt, i18n.language)}
                          {days <= 30 ? ` (${days < 0 ? t('company.expired') : t('company.expiresIn', { days: t('common.days', { count: days }) })})` : ''}
                        </li>
                      );
                    })}
                  </ul>
                </Td>
                <Td>
                  <div className="flex items-center gap-1.5 whitespace-nowrap">
                    {canWrite ? (
                      <Button size="sm" variant="outline" onClick={() => open(v)} aria-label={`${t('common.edit')} ${v.identifier}`}>
                        <Pencil aria-hidden="true" />
                        {t('common.edit')}
                      </Button>
                    ) : null}
                    {canWrite && (v.status === 'OPERATIONAL' || v.status === 'MAINTENANCE_REQUIRED') ? (
                      <Button size="sm" variant="ghost" onClick={() => workshop.sendToWorkshop(v)}>{t('fleet.markWorkshop')}</Button>
                    ) : null}
                    {canWrite && (v.status === 'IN_MAINTENANCE' || v.status === 'OUT_OF_SERVICE') ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          const visit = openVisits.data?.find((m) => m.vehicleId === v.id);
                          if (visit) workshop.completeVisit(visit, v);
                          else void setStatus(v, 'OPERATIONAL');
                        }}
                      >
                        {t('fleet.markOperational')}
                      </Button>
                    ) : null}
                    <Button size="sm" variant="ghost" asChild>
                      <Link to={`/company/fleet/${v.id}/history`} aria-label={t('maintenance.historyOf', { vehicle: v.identifier })}>
                        <History aria-hidden="true" />
                        {t('maintenance.history')}
                      </Link>
                    </Button>
                    {isAdmin ? (
                      <Button size="sm" variant="ghost" className="text-danger" onClick={() => setArchiveTarget(v)} aria-label={`${t('fleet.archive')} ${v.identifier}`}>
                        <Trash2 aria-hidden="true" />
                      </Button>
                    ) : null}
                  </div>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : null}

      <Dialog
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing === 'new' ? t('fleet.newVehicle') : t('fleet.editVehicle')}
        size="xl"
        footer={
          <>
            <Button variant="outline" onClick={() => setEditing(null)}>{t('common.cancel')}</Button>
            <Button type="submit" form="vehicle-form" disabled={busy}>{busy ? t('common.saving') : t('common.save')}</Button>
          </>
        }
      >
        {form ? (
          <form id="vehicle-form" onSubmit={save} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {formError ? <Callout tone="danger" role="alert" className="sm:col-span-2 lg:col-span-3">{formError}</Callout> : null}
            <Field label={idLabel} required>
              {(p) => <Input {...p} required maxLength={32} spellCheck={false} className="font-mono uppercase" value={form.identifier} onChange={(e) => set('identifier', e.target.value)} />}
            </Field>
            <Field label={t('fleet.brand')} required>
              {(p) => <Input {...p} required value={form.brand} onChange={(e) => set('brand', e.target.value)} />}
            </Field>
            <Field label={t('fleet.model')} required>
              {(p) => <Input {...p} required value={form.model} onChange={(e) => set('model', e.target.value)} />}
            </Field>
            <Field label={t('fleet.year')} required>
              {(p) => <Input {...p} type="number" min={1950} max={new Date().getFullYear() + 1} required value={form.year} onChange={(e) => set('year', e.target.value)} />}
            </Field>
            <Field label={t('fleet.type')}>
              {(p) => (
                <Select {...p} value={form.type} onChange={(e) => set('type', e.target.value as VehicleType)}>
                  {VEHICLE_TYPES.map((vt) => (
                    <option key={vt} value={vt}>{t(`enums.vehicleType.${vt}`)}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('fleet.color')}>
              {(p) => <Input {...p} value={form.color} onChange={(e) => set('color', e.target.value)} />}
            </Field>
            <Field label={t('fleet.vin')}>
              {(p) => <Input {...p} spellCheck={false} className="font-mono uppercase" value={form.vin} onChange={(e) => set('vin', e.target.value)} />}
            </Field>
            <Field label={t('fleet.odometer', { unit: distUnit })} required>
              {(p) => <Input {...p} type="number" min={0} inputMode="numeric" required value={form.odometer} onChange={(e) => set('odometer', e.target.value)} />}
            </Field>
            <Field label={t('fleet.fuelCapacity', { unit: volUnit })}>
              {(p) => <Input {...p} type="number" min={0} inputMode="decimal" value={form.fuelCapacity} onChange={(e) => set('fuelCapacity', e.target.value)} />}
            </Field>
            <Field label={t('groups.group')} hint={isAdmin ? undefined : t('groups.groupOnlyAdmin')}>
              {(p) => (
                <Select {...p} value={form.groupId} disabled={!isAdmin} onChange={(e) => set('groupId', e.target.value)}>
                  <option value="">{t('groups.noGroup')}</option>
                  {groups.data?.groups.map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('groups.unit')} hint={t('groups.unitHint')}>
              {(p) => <Input {...p} maxLength={40} disabled={!form.groupId} placeholder={t('groups.unitPlaceholder')} value={form.unitLabel} onChange={(e) => set('unitLabel', e.target.value)} />}
            </Field>
            <Field label={t('fleet.template')}>
              {(p) => (
                <Select {...p} value={form.defaultTemplateId} onChange={(e) => set('defaultTemplateId', e.target.value)}>
                  <option value="">{t('fleet.noTemplate')}</option>
                  {templates.data?.filter((tp) => tp.status === 'PUBLISHED').map((tp) => (
                    <option key={tp.id} value={tp.id}>{tp.name} (v{tp.version})</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('fleet.gpsProvider')} hint={isAdmin && !gps.data?.length ? t('integrations.fleetConnectFirst') : t('fleet.gpsProviderHelp')}>
              {(p) => (
                <Select {...p} value={form.externalGpsProvider} onChange={(e) => set('externalGpsProvider', e.target.value)}>
                  <option value="">{t('integrations.fleetNoGps')}</option>
                  {(isAdmin ? (gps.data ?? []).filter((g) => g.status !== 'DISCONNECTED').map((g) => g.provider) : GPS_PROVIDERS.filter((x) => x !== 'GPSWOX')).map((pr) => (
                    <option key={pr} value={pr.toLowerCase()}>{t(`integrations.provider.${pr}.name`)}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('fleet.gpsId')} hint={gpsDevices.data?.length ? t('integrations.fleetPickId') : t('fleet.gpsIdHelp')}>
              {(p) => (
                <>
                  <Input {...p} className="font-mono" list="gps-device-ids" disabled={!form.externalGpsProvider} value={form.externalGpsId} onChange={(e) => set('externalGpsId', e.target.value)} />
                  <datalist id="gps-device-ids">
                    {gpsDevices.data?.map((d) => (
                      <option key={d.externalId} value={d.externalId}>{d.name}</option>
                    ))}
                  </datalist>
                </>
              )}
            </Field>
            <Field label={t('fleet.notes')} className="sm:col-span-2 lg:col-span-3">
              {(p) => <Textarea {...p} rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} />}
            </Field>

            <Field label={t('documents.regime.technicalLabel')} hint={t('documents.regime.vehicleHint', { regime: t(`documents.regime.${regimeFor({ identifier: form.identifier, type: form.type, inspectionRegime: null, emissionsRegime: null }, 'TECHNICAL_INSPECTION', documentRulesOf(session.tenant?.settings))}`) })}>
              {(p) => (
                <Select {...p} value={form.inspectionRegime} onChange={(e) => set('inspectionRegime', e.target.value as InspectionRegime | '')}>
                  <option value="">{t('documents.regime.byType')}</option>
                  {INSPECTION_REGIMES.map((r) => (
                    <option key={r} value={r}>{t(`documents.regime.${r}`)}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('documents.regime.emissionsLabel')} hint={t('documents.regime.vehicleHint', { regime: t(`documents.regime.${regimeFor({ identifier: form.identifier, type: form.type, inspectionRegime: form.inspectionRegime || null, emissionsRegime: null }, 'EMISSIONS', documentRulesOf(session.tenant?.settings))}`) })}>
              {(p) => (
                <Select {...p} value={form.emissionsRegime} onChange={(e) => set('emissionsRegime', e.target.value as InspectionRegime | '')}>
                  <option value="">{t('documents.regime.byTypeEmissions')}</option>
                  {INSPECTION_REGIMES.map((r) => (
                    <option key={r} value={r}>{t(`documents.regime.${r}`)}</option>
                  ))}
                </Select>
              )}
            </Field>

            <OperatingDaysField
              key={scheduleKey}
              vehicleId={editing && editing !== 'new' ? editing.id : null}
              value={form.schedule}
              onChange={(v) => set('schedule', v)}
              onOpenImport={editing && editing !== 'new' ? () => setImportOpen(true) : undefined}
            />

            <fieldset className="sm:col-span-2 lg:col-span-3">
              <legend className="font-display text-lg font-semibold uppercase tracking-wider">{t('fleet.documents')}</legend>
              <ul className="mt-2 flex flex-col gap-3">
                {form.documents.map((d, i) => (
                  <li key={i} className="grid items-end gap-3 rounded-md border border-line p-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
                    <Field label={t('fleet.documentType')}>
                      {(p) => (
                        <Select {...p} value={d.type} onChange={(e) => set('documents', form.documents.map((x, j) => (j === i ? { ...x, type: e.target.value as VehicleDocumentType } : x)))}>
                          {VEHICLE_DOCUMENT_TYPES.map((dt) => (
                            <option key={dt} value={dt}>{t(`enums.docType.${dt}`)}</option>
                          ))}
                        </Select>
                      )}
                    </Field>
                    <Field label={t('fleet.documentNumber')}>
                      {(p) => <Input {...p} value={d.number} onChange={(e) => set('documents', form.documents.map((x, j) => (j === i ? { ...x, number: e.target.value } : x)))} />}
                    </Field>
                    <Field label={t('fleet.expiresAt')} required>
                      {(p) => <Input {...p} type="date" required value={d.expiresAt} onChange={(e) => set('documents', form.documents.map((x, j) => (j === i ? { ...x, expiresAt: e.target.value } : x)))} />}
                    </Field>
                    <Button variant="ghost" size="icon" className="text-danger" aria-label={t('fleet.removeDocument', { n: i + 1 })} onClick={() => set('documents', form.documents.filter((_, j) => j !== i))}>
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ul>
              <Button variant="outline" size="sm" className="mt-3" onClick={() => set('documents', [...form.documents, { type: 'INSURANCE', number: '', expiresAt: '' }])}>
                <Plus aria-hidden="true" />
                {t('fleet.addDocument')}
              </Button>
            </fieldset>
          </form>
        ) : null}
      </Dialog>

      {isAdmin ? (
        <VehicleGroupsDialog
          open={groupsOpen}
          onOpenChange={setGroupsOpen}
          groups={groups.data ?? null}
          vehicles={vehicles.data ?? []}
          onChanged={() => {
            void groups.reload();
            void vehicles.reload();
          }}
        />
      ) : null}

      {canWrite ? (
        <OperatingDatesImportDialog
          open={importOpen}
          onOpenChange={setImportOpen}
          vehicles={vehicles.data ?? []}
          onDone={(r) => {
            void vehicles.reload();
            // Si el formulario del móvil está abierto y venía en la planilla, refleja el nuevo modo.
            if (editing && editing !== 'new' && r.vehicles.some((v) => v.vehicleId === editing.id)) {
              setForm((f) => (f ? { ...f, schedule: { ...f.schedule, mode: 'IMPORT' } } : f));
              setScheduleKey((k) => k + 1);
            }
          }}
        />
      ) : null}

      {workshop.dialogs}

      <ConfirmDialog
        open={archiveTarget !== null}
        onOpenChange={(o) => !o && setArchiveTarget(null)}
        title={t('fleet.archiveTitle', { identifier: archiveTarget?.identifier ?? '' })}
        description={t('fleet.archiveBody')}
        confirmLabel={t('fleet.archive')}
        destructive
        onConfirm={() => void archive()}
      />
    </>
  );
}
