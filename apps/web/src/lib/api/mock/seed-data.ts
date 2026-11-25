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
  EmailPreferences,
  LegalAcceptance,
  MaintenanceAlert,
  Tenant,
  Trip,
  User,
  Vehicle,
  VehicleAssignment,
} from '../types';

export const MOCK_PASSWORD = 'Demo1234!';
export const CURRENT_LEGAL_VERSION = '2026-11-25';

export interface MockUser extends User {
  password: string;
}

export interface MockDb {
  version: 3;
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
}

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
const PLACES = [
  { lat: -33.4372, lng: -70.6506, address: 'Av. Libertador Bernardo O’Higgins 1449, Santiago' },
  { lat: -33.3946, lng: -70.7937, address: 'Centro logístico Enea, Pudahuel' },
  { lat: -33.5228, lng: -70.7116, address: 'Camino Lo Espejo 501, Maipú' },
  { lat: -32.8335, lng: -70.5988, address: 'Ruta 57, Los Andes' },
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
        ],
      },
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
  ];

  const users: MockUser[] = [
    baseUser({ id: SEED_IDS.users.superadmin, tenantId: null, role: 'SUPERADMIN', email: 'superadmin@controlflota.example', firstName: 'Sofía', lastName: 'Plataforma' }),
    baseUser({ id: SEED_IDS.users.admin, role: 'ADMIN', email: 'admin@transportes-andinos.example', firstName: 'Carolina', lastName: 'Muñoz', phone: '+56911112222' }),
    baseUser({ id: SEED_IDS.users.subadmin, role: 'SUBADMIN', email: 'supervisor@transportes-andinos.example', firstName: 'Andrés', lastName: 'Rojas', phone: '+56933334444' }),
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
        { id: D.volvoPermit, vehicleId: V.volvo, type: 'OPERATING_PERMIT', name: null, number: 'MTT-CARGA-4471', issuedAt: dateOnly(-65), expiresAt: dateOnly(300) },
      ],
    }),
  ];

  const A = SEED_IDS.assignments;
  const U = SEED_IDS.users;
  const assignments: VehicleAssignment[] = [
    { id: A.w1Hilux, vehicleId: V.hilux, driverId: U.worker1, shiftLabel: 'Turno día', notes: null, assignedAt: iso(now - 30 * DAY), unassignedAt: null },
    { id: A.w1Navara, vehicleId: V.navara, driverId: U.worker1, shiftLabel: null, notes: null, assignedAt: iso(now - 30 * DAY), unassignedAt: null },
    { id: A.w2Volvo, vehicleId: V.volvo, driverId: U.worker2, shiftLabel: null, notes: null, assignedAt: iso(now - 30 * DAY), unassignedAt: null },
    { id: A.w2Hilux, vehicleId: V.hilux, driverId: U.worker2, shiftLabel: 'Turno noche', notes: null, assignedAt: iso(now - 30 * DAY), unassignedAt: null },
  ];

  // --- Historial: un checklist + ruta completada por día y vehículo (últimos 6 días) ---
  const submissions: ChecklistSubmission[] = [];
  const trips: Trip[] = [];
  let seq = 1;
  const plan = [
    { v: vehicles[0]!, driver: U.worker1, tpl: templates[2]!, kmPerDay: 140 },
    { v: vehicles[1]!, driver: U.worker1, tpl: templates[2]!, kmPerDay: 90 },
    { v: vehicles[2]!, driver: U.worker2, tpl: templates[3]!, kmPerDay: 420 },
  ];
  for (let day = 6; day >= 1; day--) {
    plan.forEach((p, i) => {
      if ((day + i) % 4 === 0) return; // días sin uso
      const start = now - day * DAY - (3 - i) * 3_600_000;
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

  const emailPreferences: Record<string, EmailPreferences> = {};
  for (const u of users) emailPreferences[u.id] = { PRODUCT_UPDATES: true, MARKETING: false, ACTIVITY_DIGEST: true };

  return {
    version: 3,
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
  };
}
