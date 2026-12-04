import { summaryPrefsOf } from '../summaries/summary-rules';
import { effectiveFeatures, featureOverridesOf } from './features';
import type {
  ChecklistSubmission,
  ChecklistTemplate,
  MaintenanceAlert,
  Prisma,
  Tenant,
  Trip,
  User,
  Vehicle,
  VehicleAssignment,
  VehicleDocument,
} from '@prisma/client';
import { checklistRulesOf } from '../checklists/daily-requirement';
import { documentRulesOf } from '../documents/prt-rules';
import { erutEnabledOf } from '../erut/erut-settings';

/**
 * Conversión de filas Prisma a la forma JSON del contrato (apps/web/src/lib/api/types.ts):
 * fechas ISO-8601 UTC, columnas `@db.Date` como `YYYY-MM-DD`, decimales como number.
 * Nunca se exponen hashes, secretos ni columnas internas.
 */
/** Frecuencia, hora y supervisores del resumen por correo (con la migración del antiguo "resumen diario"). */
function summaryNotifications(settings: unknown) {
  const p = summaryPrefsOf(settings);
  return { summaryFrequency: p.frequency, summaryHour: p.hour, summaryToSupervisors: p.toSupervisors };
}

export const DEFAULT_NOTIFICATIONS = {
  criticalEmail: true,
  recipients: [] as string[],
  documentExpiryDays: 30,
  dailyDigest: false,
  /** Resumen por correo (OFF, DAILY, WEEKLY o MONTHLY) a la hora local elegida. */
  summaryFrequency: 'OFF' as 'OFF' | 'DAILY' | 'WEEKLY' | 'MONTHLY',
  summaryHour: 8,
  summaryToSupervisors: false,
  /** WhatsApp (número central "Control Flota") solo para alertas críticas. */
  whatsappCritical: false,
  /** Números destino en formato internacional, p. ej. "+56912345678". */
  whatsappNumbers: [] as string[],
};

/**
 * Reglas de cruce checklist ↔ GPS (0 desactiva cada una):
 * - tripNoMovementMinutes: ruta iniciada y el GPS no detecta movimiento en ese plazo.
 * - movementWithoutTripMinutes: el GPS detecta movimiento y nadie inicia ruta en ese plazo.
 * - gpsSilentMinutes: al iniciar ruta el equipo lleva más de ese tiempo sin reportar.
 * - phoneToVehicleMaxM: distancia máxima entre el teléfono del conductor y el GPS al iniciar.
 * Qué cuenta como "se movió" (basta una condición):
 * - movementDistanceM: se alejó más de esos metros del punto de referencia.
 * - movementOdometerKm: el kilometraje del equipo subió al menos eso.
 * - movementSpeedKph + movementConsecutiveReadings: N lecturas seguidas sobre esa velocidad.
 */
export const DEFAULT_GPS_RULES = {
  tripNoMovementMinutes: 30,
  movementWithoutTripMinutes: 15,
  gpsSilentMinutes: 15,
  phoneToVehicleMaxM: 500,
  movementDistanceM: 300,
  movementOdometerKm: 0.5,
  movementSpeedKph: 10,
  movementConsecutiveReadings: 2,
};
export type GpsRules = typeof DEFAULT_GPS_RULES;

export function gpsRulesOf(settings: unknown): GpsRules {
  const s = (settings ?? {}) as { gpsRules?: Partial<GpsRules> };
  return { ...DEFAULT_GPS_RULES, ...(s.gpsRules ?? {}) };
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

export interface TenantBilling {
  /** Cargo mensual sin IVA según el plan y los vehículos activos. */
  monthlyFee: number;
  currency: string;
}

/** `planFeatures`: funciones del plan, para calcular las funciones Pro efectivas de la empresa. */
export function serializeTenant(t: Tenant, billing?: TenantBilling, planFeatures?: readonly string[]) {
  const settings = (t.settings ?? {}) as { subadminPermissions?: string[]; notifications?: unknown };
  return {
    id: t.id,
    name: t.name,
    slug: t.slug,
    legalName: t.legalName,
    taxId: t.taxId,
    countryCode: t.countryCode,
    status: t.status,
    plan: t.plan,
    maxVehicles: t.maxVehicles,
    maxUsers: t.maxUsers,
    defaultLocale: t.defaultLocale,
    timezone: t.timezone,
    distanceUnit: t.distanceUnit,
    volumeUnit: t.volumeUnit,
    vehicleIdentifierLabel: t.vehicleIdentifierLabel,
    settings: { subadminPermissions: settings.subadminPermissions ?? [], notifications: { ...DEFAULT_NOTIFICATIONS, ...((settings.notifications as object) ?? {}), ...summaryNotifications(t.settings) }, gpsRules: gpsRulesOf(t.settings), documentRules: documentRulesOf(t.settings), checklistRules: checklistRulesOf(t.settings), erutEnabled: erutEnabledOf(t.settings) },
    monthlyFee: billing?.monthlyFee ?? null,
    currency: billing?.currency ?? null,
    alertWebhookUrl: t.alertWebhookUrl, // el secreto HMAC nunca se devuelve
    suspendedAt: iso(t.suspendedAt),
    suspendedReason: t.suspendedReason,
    trialEndsAt: iso(t.trialEndsAt),
    /** Funciones Pro efectivas (plan + excepciones del dueño). */
    features: planFeatures ? effectiveFeatures(planFeatures, t.featureOverrides) : [],
    /** Excepciones del dueño respecto del plan. */
    featureOverrides: featureOverridesOf(t.featureOverrides),
    currentPeriodEndsAt: iso(t.currentPeriodEndsAt),
    cancelRequestedAt: iso(t.cancelRequestedAt),
    cancelEffectiveAt: iso(t.cancelEffectiveAt),
    cancellationReason: t.cancellationReason,
    cancelledAt: iso(t.cancelledAt),
    // Retención: fecha en que se borrará la información (solo empresas canceladas o suspendidas).
    dataPurgeAt: iso(t.dataPurgeAt),
    dataPurgedAt: iso(t.dataPurgedAt),
    createdAt: t.createdAt.toISOString(),
  };
}

export function serializeUser(u: User) {
  return {
    id: u.id,
    tenantId: u.tenantId,
    role: u.role,
    email: u.email,
    firstName: u.firstName,
    lastName: u.lastName,
    phone: u.phone,
    nationalId: u.nationalId,
    locale: u.locale,
    driverLicenseNumber: u.driverLicenseNumber,
    driverLicenseClass: u.driverLicenseClass,
    driverLicenseExpiresAt: day(u.driverLicenseExpiresAt),
    permissions: (u.permissions as string[] | null) ?? null,
    vehicleScope: (u.vehicleScope as string[] | null) ?? null,
    driverScope: (u.driverScope as string[] | null) ?? null,
    groupScope: (u.groupScope as string[] | null) ?? null,
    /** Solo conductor: su supervisor lo habilitó para rendir gastos. */
    expensesEnabled: u.expensesEnabled,
    /** Entra con su cuenta de Roadsafe GPS (Traccar): la web muestra "Volver al mapa". */
    traccarLinked: u.traccarUserId != null,
    isActive: u.isActive,
    lastLoginAt: iso(u.lastLoginAt),
    createdAt: u.createdAt.toISOString(),
  };
}

export function serializeDocument(d: VehicleDocument) {
  return {
    id: d.id,
    vehicleId: d.vehicleId,
    type: d.type,
    name: d.name,
    number: d.number,
    issuedAt: day(d.issuedAt),
    expiresAt: day(d.expiresAt)!,
    /** Certificado (renovación aprobada): se ve con GET /uploads/:key/url. */
    fileKey: d.fileKey,
  };
}

export function serializeVehicle(v: Vehicle & { documents?: VehicleDocument[] }) {
  return {
    id: v.id,
    tenantId: v.tenantId,
    identifier: v.identifier,
    vin: v.vin,
    brand: v.brand,
    model: v.model,
    year: v.year,
    type: v.type,
    status: v.status,
    color: v.color,
    currentOdometerKm: v.currentOdometerKm,
    odometerUpdatedAt: iso(v.odometerUpdatedAt),
    fuelCapacityLiters: v.fuelCapacityLiters === null ? null : Number(v.fuelCapacityLiters),
    externalGpsProvider: v.externalGpsProvider,
    externalGpsId: v.externalGpsId,
    lastKnownLatitude: v.lastKnownLatitude,
    lastKnownLongitude: v.lastKnownLongitude,
    lastKnownAt: iso(v.lastKnownAt),
    defaultTemplateId: v.defaultTemplateId,
    groupId: v.groupId,
    unitLabel: v.unitLabel,
    inspectionRegime: v.inspectionRegime,
    emissionsRegime: v.emissionsRegime,
    operatingDays: v.operatingDays,
    scheduleMode: v.scheduleMode,
    notes: v.notes,
    archivedAt: iso(v.archivedAt),
    documents: (v.documents ?? []).map(serializeDocument),
  };
}

export function serializeAssignment(a: VehicleAssignment) {
  return {
    id: a.id,
    vehicleId: a.vehicleId,
    driverId: a.driverId,
    shiftLabel: a.shiftLabel,
    notes: a.notes,
    assignedAt: a.assignedAt.toISOString(),
    unassignedAt: iso(a.unassignedAt),
  };
}

export function serializeTemplate(t: ChecklistTemplate) {
  return {
    id: t.id,
    tenantId: t.tenantId,
    code: t.code,
    name: t.name,
    description: t.description,
    kind: t.kind,
    vehicleTypes: t.vehicleTypes,
    status: t.status,
    version: t.version,
    schema: t.schema,
    sourceTemplateId: t.sourceTemplateId,
    publishedAt: iso(t.publishedAt),
    updatedAt: t.updatedAt.toISOString(),
  };
}

export function serializeSubmission(s: ChecklistSubmission) {
  const snapshot = s.templateSnapshot as { name?: string } | null;
  return {
    id: s.id,
    templateId: s.templateId,
    templateVersion: s.templateVersion,
    templateName: snapshot?.name ?? '',
    vehicleId: s.vehicleId,
    driverId: s.driverId,
    kind: s.kind,
    status: s.status,
    answers: s.answers,
    odometerKm: s.odometerKm,
    fuelLevelPercent: s.fuelLevelPercent,
    nonCompliantCount: s.nonCompliantCount,
    criticalFailCount: s.criticalFailCount,
    signatureKey: s.signatureKey,
    start: {
      latitude: s.startLatitude,
      longitude: s.startLongitude,
      accuracyM: s.startAccuracyM,
      timestampUtc: s.startedAt.toISOString(),
      timezone: s.startTimezone,
      address: s.startAddress,
    },
    end: {
      latitude: s.endLatitude,
      longitude: s.endLongitude,
      accuracyM: s.endAccuracyM,
      timestampUtc: s.completedAt.toISOString(),
      timezone: s.endTimezone,
      address: s.endAddress,
    },
    vehicleGps:
      s.vehicleGpsLatitude !== null && s.vehicleGpsLongitude !== null
        ? { latitude: s.vehicleGpsLatitude, longitude: s.vehicleGpsLongitude, recordedAt: iso(s.vehicleGpsRecordedAt) }
        : null,
    phoneToVehicleDistanceM: s.phoneToVehicleDistanceM,
    clientSubmissionId: s.clientSubmissionId,
    capturedOffline: s.capturedOffline,
    syncedAt: s.syncedAt.toISOString(),
    reviewedById: s.reviewedById,
    reviewedAt: iso(s.reviewedAt),
    reviewNotes: s.reviewNotes,
  };
}

export function serializeTrip(t: Trip) {
  return {
    id: t.id,
    vehicleId: t.vehicleId,
    driverId: t.driverId,
    preTripSubmissionId: t.preTripSubmissionId,
    postTripSubmissionId: t.postTripSubmissionId,
    status: t.status,
    startedAt: t.startedAt.toISOString(),
    startLatitude: t.startLatitude,
    startLongitude: t.startLongitude,
    startAddress: t.startAddress,
    startOdometerKm: t.startOdometerKm,
    endedAt: iso(t.endedAt),
    endLatitude: t.endLatitude,
    endLongitude: t.endLongitude,
    endAddress: t.endAddress,
    endOdometerKm: t.endOdometerKm,
  };
}

export function serializeAlert(a: MaintenanceAlert) {
  return {
    id: a.id,
    vehicleId: a.vehicleId,
    submissionId: a.submissionId,
    tripId: a.tripId,
    source: a.source,
    severity: a.severity,
    status: a.status,
    title: a.title,
    description: a.description,
    failedItems: a.failedItems as Prisma.JsonArray | null,
    blocksVehicle: a.blocksVehicle,
    reportedById: a.reportedById,
    assignedToId: a.assignedToId,
    acknowledgedAt: iso(a.acknowledgedAt),
    resolvedAt: iso(a.resolvedAt),
    resolutionNotes: a.resolutionNotes,
    createdAt: a.createdAt.toISOString(),
  };
}
