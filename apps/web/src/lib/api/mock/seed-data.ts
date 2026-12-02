/**
 * Datos demo del modo mock. Reproducen apps/api/prisma/seed.ts (mismos IDs, usuarios,
 * vehículos y plantillas) y agregan historial de checklists/rutas de los últimos días para
 * que los dashboards tengan contenido.
 */
import { SEED_IDS } from '@seed/ids';
import cargoTruckJson from '@seed/templates/cargo-truck.json';
import lightVehicleJson from '@seed/templates/light-vehicle.json';
import { templateSchema, iterateQuestions, type AnswerMap, type ChecklistTemplateSchema } from '@/lib/checklist/types';
import { evaluateSubmission } from '@/lib/checklist/rules';
import type {
  ChecklistSubmission,
  ChecklistTemplate,
  CookieConsentChoice,
  GpsDevice,
  GpsIntegration,
  Invoice,
  Plan,
  EmailPreferences,
  LegalAcceptance,
  MaintenanceAlert,
  Tenant,
  Trip,
  User,
  Vehicle,
  VehicleGroup,
  VehicleAssignment,
  AuditLogEntry,
} from '../types';

export const MOCK_PASSWORD = 'Demo1234!';
export const CURRENT_LEGAL_VERSION = 'V1';
/** Términos y Privacidad V1: textos aprobados, con los datos de la empresa. */
export const CURRENT_TERMS_VERSION = 'V1';

export interface MockUser extends User {
  password: string;
}

/** Reemplazo de supervisor guardado (el estado se calcula según la fecha). */
export interface MockSubstitution {
  id: string;
  kind: 'VACATION' | 'MEDICAL_LEAVE';
  tenantId: string;
  absentId: string;
  substituteId: string;
  startsOn: string;
  endsOn: string;
  reason: string | null;
  createdById: string | null;
  createdAt: string;
  cancelledAt: string | null;
  cancelledById: string | null;
}

export interface MockDb {
  version: 10;
  tenants: Tenant[];
  users: MockUser[];
  vehicles: Vehicle[];
  assignments: VehicleAssignment[];
  templates: ChecklistTemplate[];
  submissions: ChecklistSubmission[];
  trips: Trip[];
  alerts: MaintenanceAlert[];
  legalAcceptances: (LegalAcceptance & { userId: string })[];
  emailPreferences: Record<string, EmailPreferences>;
  cookieConsents: CookieConsentChoice[];
  /** Archivos subidos en modo mock (data URLs). */
  files: Record<string, string>;
  plans: Plan[];
  /** Configuración de la plataforma; las claves quedan solo en el mock (la API nunca las devuelve). */
  smtp: (Omit<import('../types').SmtpSettings, 'hasPassword'> & { password: string | null }) | null;
  whatsapp: (Omit<import('../types').WhatsappSettings, 'hasApiKey'> & { apiKey: string | null }) | null;
  invoices: Invoice[];
  gpsIntegrations: (GpsIntegration & { tenantId: string })[];
  /** Equipos que "reporta" cada proveedor, por id de integración. */
  gpsDevices: Record<string, Omit<GpsDevice, 'linkedVehicleId' | 'suggestedVehicleId' | 'suggestionAmbiguous'>[]>;
  substitutions: MockSubstitution[];
  auditLogs: (AuditLogEntry & { tenantId: string })[];
  /** Grupos B2B (cliente final / zona). Opcional: las demos guardadas antes no lo traen. */
  vehicleGroups?: (VehicleGroup & { tenantId: string })[];
  /** Fechas del calendario personalizado y de la planilla por vehículo. Opcional (demos antiguas). */
  operatingDates?: { tenantId: string; vehicleId: string; source: 'CALENDAR' | 'IMPORT'; date: string }[];
}

/** IDs propios de la demo web (no existen en el seed de la API). */
const X = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
export const DEMO_IDS = {
  tenantSur: X(4),
  tenantMinera: X(5),
  subadmin2: X(106),
  subadmin3: X(110),
  worker3: X(107),
  worker4: X(108),
  worker5: X(109),
  sprinter: X(304),
  scania: X(305),
  ranger: X(306),
  hino: X(307),
  h1: X(308),
  gpsTraccar: X(801),
  gpsWialon: X(802),
  gpsPlaspy: X(803),
} as const;

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const dateOnly = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);

const lightSchema: ChecklistTemplateSchema = templateSchema.parse(lightVehicleJson);
const cargoSchema: ChecklistTemplateSchema = templateSchema.parse(cargoTruckJson);

function template(
  id: string,
  tenantId: string | null,
  code: 'LIGHT_VEHICLE' | 'CARGO_TRUCK',
  sourceTemplateId: string | null,
): ChecklistTemplate {
  const light = code === 'LIGHT_VEHICLE';
  return {
    id,
    tenantId,
    code,
    name: light ? 'Vehículo Liviano' : 'Camión de Carga',
    description: light
      ? 'Checklist pre-operacional para autos, camionetas y furgones.'
      : 'Checklist pre-operacional para camiones rígidos y tracto-camiones con remolque.',
    kind: 'PRE_TRIP',
    vehicleTypes: light ? ['LIGHT_VEHICLE', 'PICKUP', 'VAN'] : ['CARGO_TRUCK', 'TRACTOR_TRAILER'],
    status: 'PUBLISHED',
    version: 1,
    schema: light ? lightSchema : cargoSchema,
    sourceTemplateId,
    publishedAt: iso(Date.now() - 30 * DAY),
    updatedAt: iso(Date.now() - 30 * DAY),
  };
}

function baseUser(partial: Partial<MockUser> & Pick<MockUser, 'id' | 'role' | 'email' | 'firstName' | 'lastName'>): MockUser {
  return {
    tenantId: SEED_IDS.tenant,
    phone: null,
    nationalId: null,
    locale: 'es',
    driverLicenseNumber: null,
    driverLicenseClass: null,
    driverLicenseExpiresAt: null,
    isActive: true,
    lastLoginAt: null,
    createdAt: iso(Date.now() - 40 * DAY),
    password: MOCK_PASSWORD,
    permissions: null,
    vehicleScope: null,
    driverScope: null,
    ...partial,
  };
}

function vehicle(partial: Partial<Vehicle> & Pick<Vehicle, 'id' | 'identifier' | 'brand' | 'model' | 'year' | 'type'>): Vehicle {
  return {
    tenantId: SEED_IDS.tenant,
    vin: null,
    status: 'OPERATIONAL',
    color: null,
    currentOdometerKm: 0,
    odometerUpdatedAt: iso(Date.now()),
    fuelCapacityLiters: null,
    externalGpsProvider: null,
    externalGpsId: null,
    lastKnownLatitude: null,
    lastKnownLongitude: null,
    lastKnownAt: null,
    defaultTemplateId: null,
    notes: null,
    archivedAt: null,
    documents: [],
    ...partial,
  };
}

/** Respuestas "todo cumple" para generar historial. */
function passingAnswers(schema: ChecklistTemplateSchema, odometerKm: number, fuel: number): AnswerMap {
  const answers: AnswerMap = {};
  for (const { question } of iterateQuestions(schema)) {
    switch (question.type) {
      case 'boolean_tri':
        answers[question.id] = { value: 'PASS' };
        break;
      case 'number':
        answers[question.id] = {
          value: question.semantic === 'odometer' ? odometerKm : question.semantic === 'fuel_level' ? fuel : (question.min ?? 0),
        };
        break;
      case 'text':
        answers[question.id] = { value: '' };
        break;
      case 'photo':
        answers[question.id] = { photoKeys: ['demo/photo-placeholder.svg'] };
        break;
      case 'signature':
        answers[question.id] = { value: 'typed:Firma demo' };
        break;
    }
  }
  return answers;
}

// Puntos de partida reales de la zona (Santiago y ruta norte) para el mapa
export const PLACES = [
  { lat: -33.4372, lng: -70.6506, address: 'Av. Libertador Bernardo O’Higgins 1449, Santiago' },
  { lat: -33.3946, lng: -70.7937, address: 'Centro logístico Enea, Pudahuel' },
  { lat: -33.5228, lng: -70.7116, address: 'Camino Lo Espejo 501, Maipú' },
  { lat: -32.8335, lng: -70.5988, address: 'Ruta 57, Los Andes' },
  { lat: -33.4489, lng: -70.6693, address: 'Base Estación Central, Santiago' },
  { lat: -33.6117, lng: -70.5758, address: 'Bodega Puente Alto, Av. Concha y Toro 1820' },
];

export function createSeedDb(): MockDb {
  const now = Date.now();
  const tenantId = SEED_IDS.tenant;

  const tenants: Tenant[] = [
    {
      id: tenantId,
      name: 'Transportes Andinos Demo',
      slug: 'transportes-andinos-demo',
      legalName: 'Transportes Andinos Demo SpA',
      taxId: '76.123.456-7',
      countryCode: 'CL',
      status: 'ACTIVE',
      plan: 'professional',
      maxVehicles: 50,
      maxUsers: 100,
      defaultLocale: 'es',
      timezone: 'America/Santiago',
      distanceUnit: 'KM',
      volumeUnit: 'LITERS',
      vehicleIdentifierLabel: 'Patente',
      settings: {
        subadminPermissions: [
          'dashboard.view',
          'trips.view',
          'submissions.view',
          'submissions.review',
          'alerts.manage',
          'maintenance.close',
          'assignments.write',
          'vehicles.write',
          'documents.review',
          'drivers.scoring',
        ],
        notifications: { criticalEmail: true, recipients: ['taller@transportes-andinos.example'], documentExpiryDays: 30, dailyDigest: true },
      },
      monthlyFee: 149,
      currency: 'USD',
      suspendedAt: null,
      suspendedReason: null,
      trialEndsAt: null,
      currentPeriodEndsAt: dateOnly(18) + 'T03:00:00.000Z',
      cancelRequestedAt: null,
      cancelEffectiveAt: null,
      cancellationReason: null,
      cancelledAt: null,
      createdAt: iso(now - 60 * DAY),
    },
    {
      id: '019a0000-0000-7000-8000-000000000002',
      name: 'Logística Pampa Norte',
      slug: 'logistica-pampa-norte',
      legalName: 'Logística Pampa Norte S.A.',
      taxId: '30-71234567-8',
      countryCode: 'AR',
      status: 'TRIAL',
      plan: 'standard',
      maxVehicles: 10,
      maxUsers: 20,
      defaultLocale: 'es',
      timezone: 'America/Argentina/Buenos_Aires',
      distanceUnit: 'KM',
      volumeUnit: 'LITERS',
      vehicleIdentifierLabel: 'Dominio',
      settings: {},
      monthlyFee: 49,
      currency: 'USD',
      suspendedAt: null,
      suspendedReason: null,
      trialEndsAt: iso(now + 9 * DAY),
      currentPeriodEndsAt: null,
      cancelRequestedAt: null,
      cancelEffectiveAt: null,
      cancellationReason: null,
      cancelledAt: null,
      createdAt: iso(now - 5 * DAY),
    },
    {
      id: '019a0000-0000-7000-8000-000000000003',
      name: 'Gulf Coast Haulers',
      slug: 'gulf-coast-haulers',
      legalName: 'Gulf Coast Haulers LLC',
      taxId: '74-1234567',
      countryCode: 'US',
      status: 'SUSPENDED',
      plan: 'standard',
      maxVehicles: 25,
      maxUsers: 40,
      defaultLocale: 'en',
      timezone: 'America/Chicago',
      distanceUnit: 'MI',
      volumeUnit: 'GALLONS',
      vehicleIdentifierLabel: 'License plate',
      settings: {},
      monthlyFee: 169,
      currency: 'USD',
      suspendedAt: iso(now - 3 * DAY),
      suspendedReason: 'Pago pendiente',
      trialEndsAt: null,
      currentPeriodEndsAt: null,
      cancelRequestedAt: null,
      cancelEffectiveAt: null,
      cancellationReason: null,
      cancelledAt: null,
      createdAt: iso(now - 120 * DAY),
    },
    {
      id: DEMO_IDS.tenantSur,
      name: 'Distribuidora Sur Express',
      slug: 'distribuidora-sur-express',
      legalName: 'Distribuidora Sur Express Ltda.',
      taxId: '77.654.321-0',
      countryCode: 'CL',
      status: 'ACTIVE',
      plan: 'professional',
      maxVehicles: 50,
      maxUsers: 100,
      defaultLocale: 'es',
      timezone: 'America/Santiago',
      distanceUnit: 'KM',
      volumeUnit: 'LITERS',
      vehicleIdentifierLabel: 'Patente',
      settings: {},
      monthlyFee: 224,
      currency: 'USD',
      suspendedAt: null,
      suspendedReason: null,
      trialEndsAt: null,
      currentPeriodEndsAt: dateOnly(18) + 'T03:00:00.000Z',
      cancelRequestedAt: null,
      cancelEffectiveAt: null,
      cancellationReason: null,
      cancelledAt: null,
      createdAt: iso(now - 200 * DAY),
    },
    {
      id: DEMO_IDS.tenantMinera,
      name: 'Servicios Mineros Altiplano',
      slug: 'servicios-mineros-altiplano',
      legalName: 'Servicios Mineros Altiplano S.A.C.',
      taxId: '20601234567',
      countryCode: 'PE',
      status: 'ACTIVE',
      plan: 'enterprise',
      maxVehicles: 200,
      maxUsers: 400,
      defaultLocale: 'es',
      timezone: 'America/Lima',
      distanceUnit: 'KM',
      volumeUnit: 'LITERS',
      vehicleIdentifierLabel: 'Placa',
      settings: {},
      monthlyFee: 579,
      currency: 'USD',
      suspendedAt: null,
      suspendedReason: null,
      trialEndsAt: null,
      currentPeriodEndsAt: dateOnly(18) + 'T05:00:00.000Z',
      cancelRequestedAt: null,
      cancelEffectiveAt: null,
      cancellationReason: null,
      cancelledAt: null,
      createdAt: iso(now - 300 * DAY),
    },
  ];

  const users: MockUser[] = [
    baseUser({ id: SEED_IDS.users.superadmin, tenantId: null, role: 'SUPERADMIN', email: 'superadmin@controlflota.example', firstName: 'Sofía', lastName: 'Plataforma' }),
    baseUser({ id: SEED_IDS.users.admin, role: 'ADMIN', email: 'admin@transportes-andinos.example', firstName: 'Carolina', lastName: 'Muñoz', phone: '+56911112222' }),
    // Supervisor de carga: solo ve los camiones y a sus conductores, con los permisos por defecto
    baseUser({
      id: SEED_IDS.users.subadmin,
      role: 'SUBADMIN',
      email: 'supervisor@transportes-andinos.example',
      firstName: 'Andrés',
      lastName: 'Rojas',
      phone: '+56933334444',
      vehicleScope: [SEED_IDS.vehicles.volvo, DEMO_IDS.scania, DEMO_IDS.hino],
      driverScope: [SEED_IDS.users.worker2, DEMO_IDS.worker4, DEMO_IDS.worker5],
    }),
    // Supervisor reemplazante: sin vehículos ni conductores propios; hoy cubre las vacaciones de Andrés
    baseUser({
      id: DEMO_IDS.subadmin3,
      role: 'SUBADMIN',
      email: 'reemplazo@transportes-andinos.example',
      firstName: 'Ignacio',
      lastName: 'Fuentes',
      phone: '+56944445555',
      vehicleScope: [],
      driverScope: [],
      createdAt: iso(Date.now() - 5 * DAY),
    }),
    // Supervisora de turno: ve toda la flota pero con permisos acotados (solo seguimiento)
    baseUser({
      id: DEMO_IDS.subadmin2,
      role: 'SUBADMIN',
      email: 'turno@transportes-andinos.example',
      firstName: 'Valentina',
      lastName: 'Pardo',
      permissions: ['dashboard.view', 'trips.view', 'submissions.view', 'alerts.manage'],
    }),
    baseUser({ id: DEMO_IDS.worker3, role: 'WORKER', email: 'conductor3@transportes-andinos.example', firstName: 'Pedro', lastName: 'Soto', driverLicenseNumber: '13579246', driverLicenseClass: 'A4', driverLicenseExpiresAt: dateOnly(600) }),
    baseUser({ id: DEMO_IDS.worker4, role: 'WORKER', email: 'conductor4@transportes-andinos.example', firstName: 'Camila', lastName: 'Díaz', driverLicenseNumber: '17654321', driverLicenseClass: 'B', driverLicenseExpiresAt: dateOnly(250) }),
    baseUser({ id: DEMO_IDS.worker5, role: 'WORKER', email: 'conductor5@transportes-andinos.example', firstName: 'Luis', lastName: 'Herrera', driverLicenseNumber: '11223344', driverLicenseClass: 'A5', driverLicenseExpiresAt: dateOnly(900) }),
    baseUser({
      id: SEED_IDS.users.worker1,
      role: 'WORKER',
      email: 'conductor1@transportes-andinos.example',
      firstName: 'Juan',
      lastName: 'Pérez',
      phone: '+56955556666',
      nationalId: '12.345.678-5',
      driverLicenseNumber: '12345678',
      driverLicenseClass: 'B',
      driverLicenseExpiresAt: dateOnly(400),
    }),
    baseUser({
      id: SEED_IDS.users.worker2,
      role: 'WORKER',
      email: 'conductor2@transportes-andinos.example',
      firstName: 'Marcela',
      lastName: 'González',
      phone: '+56977778888',
      nationalId: '15.678.901-2',
      driverLicenseNumber: '15678901',
      driverLicenseClass: 'A5',
      driverLicenseExpiresAt: dateOnly(20),
    }),
  ];

  const T = SEED_IDS.templates;
  const templates: ChecklistTemplate[] = [
    template(T.globalLightVehicle, null, 'LIGHT_VEHICLE', null),
    template(T.globalCargoTruck, null, 'CARGO_TRUCK', null),
    template(T.tenantLightVehicle, tenantId, 'LIGHT_VEHICLE', T.globalLightVehicle),
    template(T.tenantCargoTruck, tenantId, 'CARGO_TRUCK', T.globalCargoTruck),
  ];

  const V = SEED_IDS.vehicles;
  const D = SEED_IDS.documents;
  const vehicles: Vehicle[] = [
    vehicle({
      id: V.hilux,
      identifier: 'RKTB-21',
      vin: 'MR0FA3CD5N0012345',
      brand: 'Toyota',
      model: 'Hilux 2.4 4x4',
      year: 2022,
      type: 'PICKUP',
      color: 'Blanco',
      currentOdometerKm: 48_250,
      fuelCapacityLiters: 80,
      defaultTemplateId: T.tenantLightVehicle,
      documents: [
        { id: D.hiluxInsurance, vehicleId: V.hilux, type: 'INSURANCE', name: null, number: 'SOAP-2026-118822', issuedAt: dateOnly(-185), expiresAt: dateOnly(180) },
        { id: D.hiluxInspection, vehicleId: V.hilux, type: 'TECHNICAL_INSPECTION', name: null, number: 'RT-55821', issuedAt: dateOnly(-353), expiresAt: dateOnly(12) },
        // La revisión de gases es un certificado aparte de la revisión técnica.
        { id: D.hiluxEmissions, vehicleId: V.hilux, type: 'EMISSIONS', name: null, number: 'EG-55821', issuedAt: dateOnly(-353), expiresAt: dateOnly(12) },
      ],
    }),
    vehicle({
      id: V.navara,
      identifier: 'SFGH-58',
      vin: '3N6CD33B9PK801234',
      brand: 'Nissan',
      model: 'Navara NP300',
      year: 2023,
      type: 'PICKUP',
      color: 'Gris',
      currentOdometerKm: 21_730,
      fuelCapacityLiters: 80,
      defaultTemplateId: T.tenantLightVehicle,
      documents: [
        { id: D.navaraInsurance, vehicleId: V.navara, type: 'INSURANCE', name: null, number: 'SOAP-2026-118823', issuedAt: dateOnly(-185), expiresAt: dateOnly(180) },
        { id: D.navaraRegistration, vehicleId: V.navara, type: 'REGISTRATION', name: null, number: 'PC-2026-77310', issuedAt: dateOnly(-215), expiresAt: dateOnly(150) },
      ],
    }),
    vehicle({
      id: V.volvo,
      identifier: 'PZLW-90',
      vin: 'YV2RT40A8LB123456',
      brand: 'Volvo',
      model: 'FH 460 6x2',
      year: 2020,
      type: 'CARGO_TRUCK',
      color: 'Rojo',
      currentOdometerKm: 312_480,
      fuelCapacityLiters: 600,
      defaultTemplateId: T.tenantCargoTruck,
      externalGpsProvider: 'traccar',
      externalGpsId: '357073291234567',
      lastKnownLatitude: -33.3951,
      lastKnownLongitude: -70.7942,
      lastKnownAt: iso(now - 20 * 60_000),
      documents: [
        { id: D.volvoInsurance, vehicleId: V.volvo, type: 'INSURANCE', name: null, number: 'SOAP-2026-118824', issuedAt: dateOnly(-185), expiresAt: dateOnly(180) },
        { id: D.volvoInspection, vehicleId: V.volvo, type: 'TECHNICAL_INSPECTION', name: null, number: 'RT-90412', issuedAt: dateOnly(-290), expiresAt: dateOnly(75) },
        { id: D.volvoEmissions, vehicleId: V.volvo, type: 'EMISSIONS', name: null, number: 'EG-90412', issuedAt: dateOnly(-290), expiresAt: dateOnly(75) },
        { id: D.volvoPermit, vehicleId: V.volvo, type: 'OPERATING_PERMIT', name: null, number: 'MTT-CARGA-4471', issuedAt: dateOnly(-65), expiresAt: dateOnly(300) },
      ],
    }),
    vehicle({
      id: DEMO_IDS.sprinter,
      identifier: 'JKLP-34',
      brand: 'Mercedes-Benz',
      model: 'Sprinter 516 CDI',
      year: 2021,
      type: 'VAN',
      color: 'Blanco',
      currentOdometerKm: 96_420,
      fuelCapacityLiters: 93,
      defaultTemplateId: T.tenantLightVehicle,
      externalGpsProvider: 'wialon',
      externalGpsId: '28473911',
      lastKnownLatitude: -33.4489,
      lastKnownLongitude: -70.6693,
      lastKnownAt: iso(now - 4 * 60_000),
      documents: [
        { id: X(410), vehicleId: DEMO_IDS.sprinter, type: 'INSURANCE', name: null, number: 'SOAP-2026-120011', issuedAt: dateOnly(-100), expiresAt: dateOnly(265) },
        { id: X(417), vehicleId: DEMO_IDS.sprinter, type: 'TECHNICAL_INSPECTION', name: null, number: 'RT-40188', issuedAt: dateOnly(-356), expiresAt: dateOnly(9) },
        { id: X(418), vehicleId: DEMO_IDS.sprinter, type: 'EMISSIONS', name: null, number: 'EG-40188', issuedAt: dateOnly(-176), expiresAt: dateOnly(9) },
      ],
    }),
    vehicle({
      id: DEMO_IDS.scania,
      identifier: 'HTRS-77',
      brand: 'Scania',
      model: 'R450 6x4',
      year: 2019,
      type: 'TRACTOR_TRAILER',
      color: 'Azul',
      currentOdometerKm: 541_300,
      fuelCapacityLiters: 700,
      defaultTemplateId: T.tenantCargoTruck,
      externalGpsProvider: 'plaspy',
      externalGpsId: 'PLY-55120',
      lastKnownLatitude: -33.6117,
      lastKnownLongitude: -70.5758,
      lastKnownAt: iso(now - 26 * 60 * 60_000),
      documents: [
        { id: X(411), vehicleId: DEMO_IDS.scania, type: 'TECHNICAL_INSPECTION', name: null, number: 'RT-77120', issuedAt: dateOnly(-174), expiresAt: dateOnly(8) },
        { id: X(419), vehicleId: DEMO_IDS.scania, type: 'EMISSIONS', name: null, number: 'EG-77120', issuedAt: dateOnly(-174), expiresAt: dateOnly(8) },
        { id: X(412), vehicleId: DEMO_IDS.scania, type: 'OPERATING_PERMIT', name: null, number: 'MTT-CARGA-5590', issuedAt: dateOnly(-340), expiresAt: dateOnly(25) },
      ],
    }),
    vehicle({
      id: DEMO_IDS.ranger,
      identifier: 'BBXK-12',
      brand: 'Ford',
      model: 'Ranger XLT',
      year: 2024,
      type: 'PICKUP',
      color: 'Negro',
      currentOdometerKm: 8_940,
      fuelCapacityLiters: 80,
      defaultTemplateId: T.tenantLightVehicle,
      documents: [
        { id: X(413), vehicleId: DEMO_IDS.ranger, type: 'INSURANCE', name: null, number: 'SOAP-2026-121870', issuedAt: dateOnly(-30), expiresAt: dateOnly(335) },
      ],
    }),
    vehicle({
      id: DEMO_IDS.hino,
      identifier: 'LMNP-45',
      brand: 'Hino',
      model: '300 Dutro 816',
      year: 2022,
      type: 'CARGO_TRUCK',
      color: 'Blanco',
      currentOdometerKm: 74_110,
      fuelCapacityLiters: 100,
      defaultTemplateId: T.tenantCargoTruck,
      externalGpsProvider: 'traccar',
      externalGpsId: '357073291299881',
      lastKnownLatitude: -33.5228,
      lastKnownLongitude: -70.7116,
      lastKnownAt: iso(now - 9 * 60 * 60_000),
      documents: [
        { id: X(414), vehicleId: DEMO_IDS.hino, type: 'TECHNICAL_INSPECTION', name: null, number: 'RT-61002', issuedAt: dateOnly(-120), expiresAt: dateOnly(245) },
      ],
    }),
    vehicle({
      id: DEMO_IDS.h1,
      identifier: 'CRDV-09',
      brand: 'Hyundai',
      model: 'H-1 Van',
      year: 2018,
      type: 'VAN',
      color: 'Plata',
      status: 'IN_MAINTENANCE',
      currentOdometerKm: 188_560,
      fuelCapacityLiters: 75,
      defaultTemplateId: T.tenantLightVehicle,
      notes: 'En taller por cambio de embrague (ingreso hace 2 días).',
      documents: [
        { id: X(415), vehicleId: DEMO_IDS.h1, type: 'INSURANCE', name: null, number: 'SOAP-2026-119004', issuedAt: dateOnly(-300), expiresAt: dateOnly(65) },
      ],
    }),
  ];

  // Grupos B2B de la demo: clientes finales a los que la flota presta servicio, con móviles numerados.
  const vehicleGroups: (VehicleGroup & { tenantId: string })[] = [
    { id: SEED_IDS.groups.pedrito, tenantId, name: 'Verduras Pedrito', kind: 'CLIENT', clientTaxId: '76123456-0', notes: 'Reparto de verduras en Santiago', archivedAt: null, createdAt: iso(now - 200 * DAY) },
    { id: SEED_IDS.groups.minera, tenantId, name: 'Minera Los Andes', kind: 'CLIENT', clientTaxId: null, notes: null, archivedAt: null, createdAt: iso(now - 200 * DAY) },
  ];
  // El nombre de cada móvil lo pone el cliente, como quiera.
  const groupOf: Record<string, [string, string]> = {
    [V.hilux]: [SEED_IDS.groups.pedrito, 'Camión 1'],
    [DEMO_IDS.sprinter]: [SEED_IDS.groups.pedrito, 'Camión 2'],
    [DEMO_IDS.h1]: [SEED_IDS.groups.pedrito, 'Camión 3'],
    [V.volvo]: [SEED_IDS.groups.minera, 'Móvil Norte 1'],
    [DEMO_IDS.scania]: [SEED_IDS.groups.minera, 'Móvil Norte 2'],
    [DEMO_IDS.hino]: [SEED_IDS.groups.minera, 'Móvil Norte 3'],
  };
  for (const v of vehicles) [v.groupId, v.unitLabel] = groupOf[v.id] ?? [null, null];

  const A = SEED_IDS.assignments;
  const U = SEED_IDS.users;
  const assignments: VehicleAssignment[] = [
    { id: A.w1Hilux, vehicleId: V.hilux, driverId: U.worker1, shiftLabel: 'Turno día', notes: null, assignedAt: iso(now - 30 * DAY), unassignedAt: null },
    { id: A.w1Navara, vehicleId: V.navara, driverId: U.worker1, shiftLabel: null, notes: null, assignedAt: iso(now - 30 * DAY), unassignedAt: null },
    { id: A.w2Volvo, vehicleId: V.volvo, driverId: U.worker2, shiftLabel: null, notes: null, assignedAt: iso(now - 30 * DAY), unassignedAt: null },
    { id: A.w2Hilux, vehicleId: V.hilux, driverId: U.worker2, shiftLabel: 'Turno noche', notes: null, assignedAt: iso(now - 30 * DAY), unassignedAt: null },
    { id: X(510), vehicleId: DEMO_IDS.sprinter, driverId: DEMO_IDS.worker3, shiftLabel: 'Reparto AM', notes: null, assignedAt: iso(now - 25 * DAY), unassignedAt: null },
    { id: X(511), vehicleId: DEMO_IDS.scania, driverId: DEMO_IDS.worker5, shiftLabel: null, notes: null, assignedAt: iso(now - 25 * DAY), unassignedAt: null },
    { id: X(512), vehicleId: DEMO_IDS.ranger, driverId: DEMO_IDS.worker4, shiftLabel: 'Turno día', notes: null, assignedAt: iso(now - 10 * DAY), unassignedAt: null },
    { id: X(513), vehicleId: DEMO_IDS.hino, driverId: DEMO_IDS.worker4, shiftLabel: 'Turno noche', notes: null, assignedAt: iso(now - 25 * DAY), unassignedAt: null },
  ];

  // --- Historial: un checklist + ruta completada por día y vehículo (últimos 6 días) ---
  const submissions: ChecklistSubmission[] = [];
  const trips: Trip[] = [];
  let seq = 1;
  const plan = [
    { v: vehicles[0]!, driver: U.worker1, tpl: templates[2]!, kmPerDay: 140 },
    { v: vehicles[1]!, driver: U.worker1, tpl: templates[2]!, kmPerDay: 90 },
    { v: vehicles[2]!, driver: U.worker2, tpl: templates[3]!, kmPerDay: 420 },
    { v: vehicles[3]!, driver: DEMO_IDS.worker3, tpl: templates[2]!, kmPerDay: 180 },
    { v: vehicles[4]!, driver: DEMO_IDS.worker5, tpl: templates[3]!, kmPerDay: 510 },
    { v: vehicles[5]!, driver: DEMO_IDS.worker4, tpl: templates[2]!, kmPerDay: 60 },
    { v: vehicles[6]!, driver: DEMO_IDS.worker4, tpl: templates[3]!, kmPerDay: 210 },
  ];
  for (let day = 6; day >= 1; day--) {
    plan.forEach((p, i) => {
      if ((day + i) % 4 === 0) return; // días sin uso
      const start = now - day * DAY - (7 - i) * 3_600_000;
      const place = PLACES[(day + i) % PLACES.length]!;
      const odo = p.v.currentOdometerKm - day * p.kmPerDay;
      const answers = passingAnswers(p.tpl.schema, odo, 70 + ((day * 7) % 25));
      const evaluation = evaluateSubmission(p.tpl.schema, answers);
      const id = `019a0000-0000-7000-8000-${String(900000000000 + seq++).slice(-12)}`;
      const fix = { latitude: place.lat, longitude: place.lng, accuracyM: 8, timezone: 'America/Santiago', address: place.address };
      submissions.push({
        id,
        templateId: p.tpl.id,
        templateVersion: p.tpl.version,
        templateName: p.tpl.name,
        vehicleId: p.v.id,
        driverId: p.driver,
        kind: 'PRE_TRIP',
        status: evaluation.status,
        answers,
        odometerKm: evaluation.odometerKm,
        fuelLevelPercent: evaluation.fuelLevelPercent,
        nonCompliantCount: 0,
        criticalFailCount: 0,
        start: { ...fix, timestampUtc: iso(start) },
        end: { ...fix, timestampUtc: iso(start + 9 * 60_000) },
        phoneToVehicleDistanceM: p.v.externalGpsId ? 14 : null,
        clientSubmissionId: id,
        capturedOffline: day === 3 && i === 2,
        syncedAt: iso(start + 10 * 60_000),
        reviewedById: null,
        reviewedAt: null,
      });
      trips.push({
        id: id.replace('-8000-', '-9000-'),
        vehicleId: p.v.id,
        driverId: p.driver,
        preTripSubmissionId: id,
        postTripSubmissionId: null,
        status: 'COMPLETED',
        startedAt: iso(start + 9 * 60_000),
        startLatitude: place.lat,
        startLongitude: place.lng,
        startAddress: place.address,
        startOdometerKm: odo,
        endedAt: iso(start + 8 * 3_600_000),
        endOdometerKm: odo + p.kmPerDay,
      });
    });
  }

  // --- Hoy: el Volvo ya inició ruta con una observación no crítica ---
  const todayStart = now - 2 * 3_600_000;
  const volvoAnswers = passingAnswers(templates[3]!.schema, vehicles[2]!.currentOdometerKm, 88);
  const firstNonCritical = [...iterateQuestions(templates[3]!.schema)].find(
    ({ question }) => question.type === 'boolean_tri' && !question.isCritical,
  );
  if (firstNonCritical) {
    volvoAnswers[firstNonCritical.question.id] = {
      value: 'FAIL',
      comment: 'Desgaste visible, programar revisión en taller esta semana.',
      photoKeys: ['demo/photo-placeholder.svg'],
    };
  }
  const volvoEval = evaluateSubmission(templates[3]!.schema, volvoAnswers);
  const todaySubId = '019a0000-0000-7000-8000-000000000950';
  const place = PLACES[1]!;
  const todayFix = { latitude: place.lat, longitude: place.lng, accuracyM: 6, timezone: 'America/Santiago', address: place.address };
  submissions.push({
    id: todaySubId,
    templateId: templates[3]!.id,
    templateVersion: 1,
    templateName: templates[3]!.name,
    vehicleId: V.volvo,
    driverId: U.worker2,
    kind: 'PRE_TRIP',
    status: volvoEval.status,
    answers: volvoAnswers,
    odometerKm: volvoEval.odometerKm,
    fuelLevelPercent: volvoEval.fuelLevelPercent,
    nonCompliantCount: volvoEval.nonCompliantCount,
    criticalFailCount: volvoEval.criticalFailCount,
    start: { ...todayFix, timestampUtc: iso(todayStart) },
    end: { ...todayFix, timestampUtc: iso(todayStart + 11 * 60_000) },
    phoneToVehicleDistanceM: 11,
    clientSubmissionId: todaySubId,
    capturedOffline: false,
    syncedAt: iso(todayStart + 11 * 60_000),
    reviewedById: null,
    reviewedAt: null,
  });
  trips.push({
    id: '019a0000-0000-7000-9000-000000000950',
    vehicleId: V.volvo,
    driverId: U.worker2,
    preTripSubmissionId: todaySubId,
    postTripSubmissionId: null,
    status: 'IN_PROGRESS',
    startedAt: iso(todayStart + 11 * 60_000),
    startLatitude: place.lat,
    startLongitude: place.lng,
    startAddress: place.address,
    startOdometerKm: vehicles[2]!.currentOdometerKm,
    endedAt: null,
    endOdometerKm: null,
  });
  vehicles[2]!.status = 'IN_ROUTE';

  // --- Hoy (resto de la flota demo) ---
  const todayExtra = (
    v: Vehicle,
    driverId: string,
    tpl: ChecklistTemplate,
    answers: AnswerMap,
    minutesAgo: number,
    pl: (typeof PLACES)[number],
    n: number,
  ) => {
    const ev = evaluateSubmission(tpl.schema, answers);
    const id = X(n);
    const at = now - minutesAgo * 60_000;
    const fx = { latitude: pl.lat, longitude: pl.lng, accuracyM: 7, timezone: 'America/Santiago', address: pl.address };
    submissions.push({
      id,
      templateId: tpl.id,
      templateVersion: tpl.version,
      templateName: tpl.name,
      vehicleId: v.id,
      driverId,
      kind: 'PRE_TRIP',
      status: ev.status,
      answers,
      odometerKm: ev.odometerKm,
      fuelLevelPercent: ev.fuelLevelPercent,
      nonCompliantCount: ev.nonCompliantCount,
      criticalFailCount: ev.criticalFailCount,
      start: { ...fx, timestampUtc: iso(at) },
      end: { ...fx, timestampUtc: iso(at + 8 * 60_000) },
      phoneToVehicleDistanceM: v.externalGpsId ? 9 : null,
      clientSubmissionId: id,
      capturedOffline: false,
      syncedAt: iso(at + 8 * 60_000),
      reviewedById: null,
      reviewedAt: null,
    });
    return { id, ev, at, pl };
  };
  const sprinter = vehicles[3]!;
  const sp = todayExtra(sprinter, DEMO_IDS.worker3, templates[2]!, passingAnswers(templates[2]!.schema, sprinter.currentOdometerKm, 76), 95, PLACES[4]!, 951);
  trips.push({
    id: X(9951),
    vehicleId: sprinter.id,
    driverId: DEMO_IDS.worker3,
    preTripSubmissionId: sp.id,
    postTripSubmissionId: null,
    status: 'IN_PROGRESS',
    startedAt: iso(sp.at + 8 * 60_000),
    startLatitude: sp.pl.lat,
    startLongitude: sp.pl.lng,
    startAddress: sp.pl.address,
    startOdometerKm: sprinter.currentOdometerKm,
    endedAt: null,
    endOdometerKm: null,
  });
  sprinter.status = 'IN_ROUTE';

  // Scania: falla crítica en frenos esta mañana → bloqueado, no inició ruta
  const scania = vehicles[4]!;
  const scaniaAnswers = passingAnswers(templates[3]!.schema, scania.currentOdometerKm, 64);
  const firstCritical = [...iterateQuestions(templates[3]!.schema)].find(({ question }) => question.type === 'boolean_tri' && question.isCritical);
  if (firstCritical) {
    scaniaAnswers[firstCritical.question.id] = {
      value: 'FAIL',
      comment: 'Fuga de aire en el circuito de frenos del remolque, el compresor no mantiene presión.',
      photoKeys: ['demo/photo-placeholder.svg'],
    };
  }
  const sc = todayExtra(scania, DEMO_IDS.worker5, templates[3]!, scaniaAnswers, 150, PLACES[5]!, 952);
  scania.status = 'MAINTENANCE_REQUIRED';

  const alerts: MaintenanceAlert[] = [
    {
      id: '019a0000-0000-7000-8000-000000000960',
      vehicleId: V.volvo,
      submissionId: todaySubId,
      tripId: null,
      source: 'CHECKLIST_OBSERVATION',
      severity: 'MEDIUM',
      status: 'OPEN',
      title: 'Observación en checklist pre-operacional',
      description: 'Desgaste visible, programar revisión en taller esta semana.',
      failedItems: firstNonCritical
        ? [{ questionId: firstNonCritical.question.id, label: firstNonCritical.question.label.es ?? firstNonCritical.question.id }]
        : null,
      blocksVehicle: false,
      reportedById: U.worker2,
      acknowledgedAt: null,
      resolvedAt: null,
      resolutionNotes: null,
      createdAt: iso(todayStart + 11 * 60_000),
    },
    {
      id: '019a0000-0000-7000-8000-000000000961',
      vehicleId: V.hilux,
      submissionId: null,
      tripId: null,
      source: 'DOCUMENT_EXPIRY',
      severity: 'HIGH',
      status: 'OPEN',
      title: 'Revisión técnica vence en 12 días',
      description: 'RT-55821',
      failedItems: null,
      blocksVehicle: false,
      reportedById: null,
      acknowledgedAt: null,
      resolvedAt: null,
      resolutionNotes: null,
      createdAt: iso(now - DAY),
    },
  ];

  alerts.unshift({
    id: X(962),
    vehicleId: DEMO_IDS.scania,
    submissionId: sc.id,
    tripId: null,
    source: 'CRITICAL_CHECKLIST_FAILURE',
    severity: 'CRITICAL',
    status: 'OPEN',
    title: 'Falla crítica en checklist de HTRS-77',
    description: 'Vehículo bloqueado hasta que el taller cierre la alerta.',
    failedItems: firstCritical
      ? [{ questionId: firstCritical.question.id, label: firstCritical.question.label.es ?? firstCritical.question.id, comment: 'Fuga de aire en el circuito de frenos del remolque.' }]
      : null,
    blocksVehicle: true,
    reportedById: DEMO_IDS.worker5,
    acknowledgedAt: null,
    resolvedAt: null,
    resolutionNotes: null,
    createdAt: iso(sc.at + 8 * 60_000),
  });

  // Alertas de telemetría (las genera la API a partir de las reglas GPS de la empresa)
  const telemetry = (n: number, vehicleId: string, severity: MaintenanceAlert['severity'], title: string, description: string, minutesAgo: number): MaintenanceAlert => ({
    id: X(n), vehicleId, submissionId: null, tripId: null, source: 'TELEMETRY', severity, status: 'OPEN', title, description,
    failedItems: null, blocksVehicle: false, reportedById: null, acknowledgedAt: null, resolvedAt: null, resolutionNotes: null, createdAt: iso(now - minutesAgo * 60_000),
  });
  alerts.push(
    telemetry(963, DEMO_IDS.sprinter, 'HIGH', 'Ruta iniciada sin movimiento', 'JKLP-34 inició la ruta hace más de 30 minutos y el GPS no registra movimiento.', 12),
    telemetry(964, DEMO_IDS.hino, 'MEDIUM', 'GPS sin señal', 'El equipo Traccar de LMNP-45 no reporta posición hace 9 horas.', 40),
  );

  // --- Integraciones GPS de la empresa demo ---
  const gpsIntegrations: MockDb['gpsIntegrations'] = [
    { id: DEMO_IDS.gpsTraccar, tenantId, provider: 'TRACCAR', status: 'CONNECTED', baseUrl: 'https://gps.transportes-andinos.example', username: 'api@transportes-andinos.example', hasSecret: true, lastSyncAt: iso(now - 2 * 60_000), lastError: null, deviceCount: 3, webhookUrl: `https://api.controlflota.app/api/v1/webhooks/gps/${DEMO_IDS.gpsTraccar}/9f3c2a7d41e84b0c8a55d1e6b2f07c93`, createdAt: iso(now - 50 * DAY) },
    { id: DEMO_IDS.gpsWialon, tenantId, provider: 'WIALON', status: 'CONNECTED', baseUrl: 'https://hst-api.wialon.com', username: null, hasSecret: true, lastSyncAt: iso(now - 4 * 60_000), lastError: null, deviceCount: 4, webhookUrl: null, createdAt: iso(now - 20 * DAY) },
    { id: DEMO_IDS.gpsPlaspy, tenantId, provider: 'PLASPY', status: 'ERROR', baseUrl: null, username: null, hasSecret: true, lastSyncAt: iso(now - 26 * 60 * 60_000), lastError: 'API key rechazada por Plaspy (401). Genera una nueva en tu cuenta Plaspy y vuelve a conectarla.', deviceCount: 1, webhookUrl: null, createdAt: iso(now - 90 * DAY) },
  ];
  const gpsDevices: MockDb['gpsDevices'] = {
    [DEMO_IDS.gpsTraccar]: [
      { externalId: '357073291234567', name: 'Volvo FH PZLW-90', lastPositionAt: iso(now - 2 * 60_000), latitude: -33.3951, longitude: -70.7942 },
      { externalId: '357073291299881', name: 'Hino LMNP-45', lastPositionAt: iso(now - 9 * 60 * 60_000), latitude: -33.5228, longitude: -70.7116 },
      { externalId: '357073291277004', name: 'Unidad 0473 bodega', lastPositionAt: iso(now - 3 * DAY), latitude: -33.45, longitude: -70.66 },
    ],
    [DEMO_IDS.gpsWialon]: [
      { externalId: '28473911', name: 'SPRINTER-JKLP34', lastPositionAt: iso(now - 4 * 60_000), latitude: -33.4489, longitude: -70.6693 },
      { externalId: '28473955', name: 'RANGER-BBXK12', lastPositionAt: iso(now - 15 * 60_000), latitude: -33.4372, longitude: -70.6506 },
      // Nombres sin patente: la empresa elige a mano a qué vehículo corresponden
      { externalId: '28474102', name: 'Camioneta Juan (turno día)', lastPositionAt: iso(now - 6 * 60_000), latitude: -33.4569, longitude: -70.6483 },
      { externalId: '28474388', name: 'Furgón reparto 2', lastPositionAt: iso(now - 2 * DAY), latitude: -33.5012, longitude: -70.7561 },
    ],
    [DEMO_IDS.gpsPlaspy]: [{ externalId: 'PLY-55120', name: 'Scania R450', lastPositionAt: iso(now - 26 * 60 * 60_000), latitude: -33.6117, longitude: -70.5758 }],
  };

  // --- Planes y facturación de la plataforma ---
  const plans: Plan[] = [
    { id: X(701), code: 'standard', name: 'Plan Básico', currency: 'USD', monthlyPrice: 49, pricePerVehicle: 6, includedVehicles: 5, taxRate: 0.19, maxVehicles: 25, maxUsers: 40, features: [], isActive: true },
    { id: X(702), code: 'professional', name: 'Plan Pro', currency: 'USD', monthlyPrice: 149, pricePerVehicle: 5, includedVehicles: 20, taxRate: 0.19, maxVehicles: 100, maxUsers: 200, features: ['expenses', 'gps', 'driver_scoring', 'powerbi'], isActive: true },
    { id: X(703), code: 'enterprise', name: 'Enterprise', currency: 'USD', monthlyPrice: 499, pricePerVehicle: 4, includedVehicles: 100, taxRate: 0.19, maxVehicles: 500, maxUsers: 1000, features: ['expenses', 'gps', 'driver_scoring', 'powerbi'], isActive: true },
  ];
  const invoices: Invoice[] = [];
  let invSeq = 1;
  const monthKey = (offset: number) => {
    const d = new Date(now);
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + offset);
    return d.toISOString().slice(0, 7);
  };
  const billed = tenants.filter((t) => t.status !== 'TRIAL');
  for (let m = -5; m <= 0; m++) {
    const period = monthKey(m);
    for (const t of billed) {
      if (Date.parse(t.createdAt) > Date.parse(`${period}-28`)) continue;
      const subtotal = t.monthlyFee;
      const taxAmount = Math.round(subtotal * 0.19 * 100) / 100;
      const total = subtotal + taxAmount;
      const issued = Date.parse(`${period}-01T12:00:00Z`);
      const due = issued + 30 * DAY;
      // Gulf Coast no paga desde hace 2 meses (por eso está suspendida). Del mes actual,
      // la mitad de las empresas ya pagó y el resto aún está dentro del plazo de 30 días.
      const unpaid = (t.status === 'SUSPENDED' && m >= -1) || (m === 0 && billed.indexOf(t) % 2 === 0);
      const overdue = unpaid && due < now;
      invoices.push({
        id: X(1000 + invSeq),
        tenantId: t.id,
        tenantName: t.name,
        number: `CF-${period.replace('-', '')}-${String(invSeq++).padStart(4, '0')}`,
        status: 'ISSUED',
        overdue,
        period,
        periodStart: `${period}-01T00:00:00.000Z`,
        periodEnd: iso(Date.parse(`${monthKey(m + 1)}-01T00:00:00Z`) - 1),
        currency: t.currency,
        lines: [{ description: `Plan ${t.plan}`, quantity: 1, unitPrice: subtotal, amount: subtotal }],
        subtotal,
        taxAmount,
        total,
        amount: total,
        amountPaid: unpaid ? 0 : total,
        balance: unpaid ? total : 0,
        issuedAt: iso(issued),
        dueAt: iso(due),
        paidAt: unpaid ? null : iso(Math.min(now, issued + (3 + (invSeq % 9)) * DAY)),
      });
      if (!unpaid) invoices[invoices.length - 1]!.status = 'PAID';
    }
  }

  const emailPreferences: Record<string, EmailPreferences> = {};
  for (const u of users) emailPreferences[u.id] = { PRODUCT_UPDATES: true, MARKETING: false, ACTIVITY_DIGEST: true };

  // --- Modo vacaciones: Ignacio reemplaza hoy a Andrés; Valentina lo cubrió el mes pasado ---
  const substitutions: MockSubstitution[] = [
    {
      id: X(901), kind: 'VACATION', tenantId: SEED_IDS.tenant, absentId: SEED_IDS.users.subadmin, substituteId: DEMO_IDS.subadmin3,
      startsOn: dateOnly(-2), endsOn: dateOnly(12), reason: 'Vacaciones de verano',
      createdById: SEED_IDS.users.admin, createdAt: iso(now - 4 * DAY), cancelledAt: null, cancelledById: null,
    },
    {
      id: X(902), kind: 'MEDICAL_LEAVE', tenantId: SEED_IDS.tenant, absentId: SEED_IDS.users.subadmin, substituteId: DEMO_IDS.subadmin2,
      startsOn: dateOnly(-40), endsOn: dateOnly(-33), reason: null,
      createdById: SEED_IDS.users.admin, createdAt: iso(now - 41 * DAY), cancelledAt: null, cancelledById: null,
    },
  ];
  const auditLogs: MockDb['auditLogs'] = [
    {
      id: X(951), tenantId: SEED_IDS.tenant, action: 'substitution.created', entityType: 'substitution', entityId: X(901),
      data: { kind: 'VACATION', absentName: 'Andrés Rojas', substituteName: 'Ignacio Fuentes', startsOn: dateOnly(-2), endsOn: dateOnly(12), reason: 'Vacaciones de verano' },
      actorId: SEED_IDS.users.admin, actorName: 'Carolina Muñoz', createdAt: iso(now - 4 * DAY),
    },
    {
      id: X(952), tenantId: SEED_IDS.tenant, action: 'user.created', entityType: 'user', entityId: DEMO_IDS.subadmin3,
      data: { name: 'Ignacio Fuentes', role: 'SUBADMIN' },
      actorId: SEED_IDS.users.admin, actorName: 'Carolina Muñoz', createdAt: iso(now - 5 * DAY),
    },
    {
      id: X(953), tenantId: SEED_IDS.tenant, action: 'substitution.created', entityType: 'substitution', entityId: X(902),
      data: { kind: 'MEDICAL_LEAVE', absentName: 'Andrés Rojas', substituteName: 'Valentina Pardo', startsOn: dateOnly(-40), endsOn: dateOnly(-33), reason: null },
      actorId: SEED_IDS.users.admin, actorName: 'Carolina Muñoz', createdAt: iso(now - 41 * DAY),
    },
  ];

  return {
    version: 10,
    tenants,
    users,
    vehicles,
    assignments,
    templates,
    submissions,
    trips,
    alerts,
    legalAcceptances: [],
    emailPreferences,
    cookieConsents: [],
    files: {},
    plans,
    smtp: { enabled: true, host: 'smtp.controlflota.example', port: 587, security: 'STARTTLS', username: 'notificaciones@controlflota.example', password: 'demo-secret', fromEmail: 'notificaciones@controlflota.example', fromName: 'Control Flota', replyTo: 'soporte@controlflota.example' },
    whatsapp: null,
    invoices,
    gpsIntegrations,
    gpsDevices,
    substitutions,
    auditLogs,
    vehicleGroups,
  };
}
