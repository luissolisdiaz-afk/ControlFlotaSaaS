/**
 * IDs fijos de los datos demo. Permiten que el seed sea idempotente (upsert por id) y
 * que los tests / colecciones de Postman del Paso 3 referencien entidades conocidas.
 * Formato UUID v7 válido (versión 7, variante RFC 4122).
 */
export const SEED_IDS = {
  tenant: '019a0000-0000-7000-8000-000000000001',
  users: {
    superadmin: '019a0000-0000-7000-8000-000000000101',
    admin: '019a0000-0000-7000-8000-000000000102',
    subadmin: '019a0000-0000-7000-8000-000000000103',
    worker1: '019a0000-0000-7000-8000-000000000104',
    worker2: '019a0000-0000-7000-8000-000000000105',
  },
  templates: {
    globalLightVehicle: '019a0000-0000-7000-8000-000000000201',
    globalCargoTruck: '019a0000-0000-7000-8000-000000000202',
    tenantLightVehicle: '019a0000-0000-7000-8000-000000000211',
    tenantCargoTruck: '019a0000-0000-7000-8000-000000000212',
  },
  vehicles: {
    hilux: '019a0000-0000-7000-8000-000000000301',
    navara: '019a0000-0000-7000-8000-000000000302',
    volvo: '019a0000-0000-7000-8000-000000000303',
  },
  documents: {
    hiluxInsurance: '019a0000-0000-7000-8000-000000000401',
    hiluxInspection: '019a0000-0000-7000-8000-000000000402',
    navaraInsurance: '019a0000-0000-7000-8000-000000000403',
    navaraRegistration: '019a0000-0000-7000-8000-000000000404',
    volvoInsurance: '019a0000-0000-7000-8000-000000000405',
    volvoInspection: '019a0000-0000-7000-8000-000000000406',
    volvoPermit: '019a0000-0000-7000-8000-000000000407',
  },
  legal: {
    terms: '019a0000-0000-7000-8000-000000000601',
    privacy: '019a0000-0000-7000-8000-000000000602',
    cookies: '019a0000-0000-7000-8000-000000000603',
  },
  assignments: {
    w1Hilux: '019a0000-0000-7000-8000-000000000501',
    w1Navara: '019a0000-0000-7000-8000-000000000502',
    w2Volvo: '019a0000-0000-7000-8000-000000000503',
    w2Hilux: '019a0000-0000-7000-8000-000000000504',
  },
} as const;
