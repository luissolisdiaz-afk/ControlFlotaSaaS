import type { Prisma, VehicleStatus } from '@prisma/client';

/**
 * Estado derivado del vehículo (misma regla que el mock de la web):
 * 1. Alguna alerta abierta con `blocks_vehicle` → MAINTENANCE_REQUIRED (no puede iniciar ruta).
 * 2. Si no, una ruta IN_PROGRESS → IN_ROUTE.
 * 3. Si no, vuelve a OPERATIONAL desde MAINTENANCE_REQUIRED / IN_ROUTE; los estados manuales
 *    (IN_MAINTENANCE, OUT_OF_SERVICE) se respetan.
 * Se llama dentro de la misma transacción que cambió alertas o rutas.
 */
export async function recomputeVehicleStatus(tx: Prisma.TransactionClient, tenantId: string, vehicleId: string): Promise<VehicleStatus> {
  const [vehicle, blocking, inRoute] = await Promise.all([
    tx.vehicle.findFirstOrThrow({ where: { id: vehicleId, tenantId }, select: { status: true } }),
    tx.maintenanceAlert.count({ where: { tenantId, vehicleId, blocksVehicle: true, status: { notIn: ['RESOLVED', 'DISMISSED'] } } }),
    tx.trip.count({ where: { tenantId, vehicleId, status: 'IN_PROGRESS' } }),
  ]);
  let next: VehicleStatus = vehicle.status;
  if (blocking > 0) next = 'MAINTENANCE_REQUIRED';
  else if (inRoute > 0) next = 'IN_ROUTE';
  else if (vehicle.status === 'MAINTENANCE_REQUIRED' || vehicle.status === 'IN_ROUTE') next = 'OPERATIONAL';
  if (next !== vehicle.status) await tx.vehicle.update({ where: { id: vehicleId }, data: { status: next } });
  return next;
}

export const BLOCKED_STATUSES: VehicleStatus[] = ['MAINTENANCE_REQUIRED', 'IN_MAINTENANCE', 'OUT_OF_SERVICE'];
