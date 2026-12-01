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
  /** Grupos B2B: clientes finales de la flota demo. */
  groups: {
    pedrito: '019a0000-0000-7000-8000-000000001201',
    minera: '019a0000-0000-7000-8000-000000001202',
  },
  documents: {
    hiluxInsurance: '019a0000-0000-7000-8000-000000000401',
    hiluxInspection: '019a0000-0000-7000-8000-000000000402',
    navaraInsurance: '019a0000-0000-7000-8000-000000000403',
    navaraRegistration: '019a0000-0000-7000-8000-000000000404',
    volvoInsurance: '019a0000-0000-7000-8000-000000000405',
    volvoInspection: '019a0000-0000-7000-8000-000000000406',
    volvoPermit: '019a0000-0000-7000-8000-000000000407',
    hiluxEmissions: '019a0000-0000-7000-8000-000000000408',
    volvoEmissions: '019a0000-0000-7000-8000-000000000409',
  },
  legal: {
    terms: '019a0000-0000-7000-8000-000000000601',
    /** Términos 2026-11-27: conservación de 6 meses al cancelar o suspender (sección 8). */
    termsV2: '019a0000-0000-7000-8000-000000000604',
    privacy: '019a0000-0000-7000-8000-000000000602',
    /** Privacidad 2026-11-27: conservación de 6 meses, igual que los Términos. */
    privacyV2: '019a0000-0000-7000-8000-000000000605',
    cookies: '019a0000-0000-7000-8000-000000000603',
    /** V1: textos aprobados por el abogado, con los datos de la empresa y solo ley chilena. */
    termsV1: '019a0000-0000-7000-8000-000000000606',
    privacyV1: '019a0000-0000-7000-8000-000000000607',
    cookiesV1: '019a0000-0000-7000-8000-000000000608',
  },
  plans: {
    standard: '019a0000-0000-7000-8000-000000000701',
    professional: '019a0000-0000-7000-8000-000000000702',
  },
  invoices: {
    paid: '019a0000-0000-7000-8000-000000000801',
    open: '019a0000-0000-7000-8000-000000000802',
  },
  assignments: {
    w1Hilux: '019a0000-0000-7000-8000-000000000501',
    w1Navara: '019a0000-0000-7000-8000-000000000502',
    w2Volvo: '019a0000-0000-7000-8000-000000000503',
    w2Hilux: '019a0000-0000-7000-8000-000000000504',
  },
} as const;
