import { useState } from 'react';
import type { Maintenance, Vehicle } from '@/lib/api';
import type { MaintenanceActions } from './maintenance-card';
import { CancelWorkshopDialog, ChangeMaintenanceDialog, CompleteMaintenanceDialog, MaintenanceDetailDialog, SendToWorkshopDialog } from './maintenance-dialogs';

type VehicleRef = Pick<Vehicle, 'id' | 'identifier' | 'currentOdometerKm'>;

/**
 * Estado de los diálogos de mantención (enviar a taller, vuelta, anular, modificar, detalle)
 * compartido por la flota, el historial del vehículo y la página de mantenciones.
 */
export function useMaintenanceActions(onChanged: () => void) {
  const [sendFor, setSendFor] = useState<VehicleRef | null>(null);
  const [completing, setCompleting] = useState<{ vehicle: VehicleRef | null; maintenance: Maintenance | null } | null>(null);
  const [cancelling, setCancelling] = useState<Maintenance | null>(null);
  const [editing, setEditing] = useState<Maintenance | null>(null);
  const [detail, setDetail] = useState<Maintenance | null>(null);

  const done = (m?: Maintenance) => {
    setSendFor(null);
    setCompleting(null);
    setCancelling(null);
    setEditing(null);
    // El detalle abierto muestra la versión nueva.
    setDetail((d) => (d && m && d.id === m.id ? m : d));
    onChanged();
  };

  const actions: MaintenanceActions = {
    onOpen: setDetail,
    onComplete: (m) => setCompleting({ vehicle: null, maintenance: m }),
    onCancel: setCancelling,
    onEdit: (m) => {
      setDetail(null);
      setEditing(m);
    },
  };

  const dialogs = (
    <>
      <SendToWorkshopDialog vehicle={sendFor} onClose={() => setSendFor(null)} onDone={done} />
      <CompleteMaintenanceDialog open={completing !== null} vehicle={completing?.vehicle ?? null} maintenance={completing?.maintenance ?? null} onClose={() => setCompleting(null)} onDone={done} />
      <CancelWorkshopDialog maintenance={cancelling} onClose={() => setCancelling(null)} onDone={done} />
      <ChangeMaintenanceDialog maintenance={editing} onClose={() => setEditing(null)} onDone={done} />
      <MaintenanceDetailDialog maintenance={detail} onClose={() => setDetail(null)} onChanged={done} onEdit={actions.onEdit!} />
    </>
  );

  return {
    actions,
    dialogs,
    sendToWorkshop: (v: VehicleRef) => setSendFor(v),
    completeVisit: (m: Maintenance, v?: VehicleRef) => setCompleting({ vehicle: v ?? null, maintenance: m }),
    registerPast: (v: VehicleRef) => setCompleting({ vehicle: v, maintenance: null }),
  };
}
