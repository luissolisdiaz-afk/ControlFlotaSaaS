/**
 * Tipos de dominio que la web intercambia con la API REST.
 *
 * Reflejan apps/api/prisma/schema.prisma (Pasos 1-2) en la forma JSON que devolverá la API
 * (fechas como string ISO-8601 UTC, decimales como number). Los campos de cumplimiento
 * (aceptaciones legales, consentimiento de cookies, cancelación y preferencias de correo)
 * siguen el contrato acordado con la migración `legal_compliance`.
 */
import type { ChecklistDay, ChecklistRules, PendingChecklist } from '@contract/daily-requirement';
import type { DocumentRules, InspectionRegime } from '@documents/prt-rules';
import type { DocumentRenewal } from './renewal-types';
import type { LeaveRequest } from './leave-types';
import type { ChecklistTemplateSchema, AnswerMap } from '@/lib/checklist/types';

export type ISODate = string;
export type UUID = string;

// --- Enums (idénticos a Prisma) ---------------------------------------------------------
export const USER_ROLES = ['SUPERADMIN', 'STAFF', 'ADMIN', 'SUBADMIN', 'WORKER'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const TENANT_STATUSES = ['TRIAL', 'ACTIVE', 'SUSPENDED', 'CANCELLED'] as const;
export type TenantStatus = (typeof TENANT_STATUSES)[number];

export type DistanceUnit = 'KM' | 'MI';
export type VolumeUnit = 'LITERS' | 'GALLONS';
export const LOCALES = ['es', 'en', 'pt'] as const;
export type Locale = (typeof LOCALES)[number];

export const VEHICLE_TYPES = [
  'LIGHT_VEHICLE',
  'PICKUP',
  'VAN',
  'BUS',
  'CARGO_TRUCK',
  'TRACTOR_TRAILER',
  'HEAVY_MACHINERY',
  'MOTORCYCLE',
  'OTHER',
] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const VEHICLE_STATUSES = ['OPERATIONAL', 'IN_ROUTE', 'MAINTENANCE_REQUIRED', 'IN_MAINTENANCE', 'OUT_OF_SERVICE'] as const;
export type VehicleStatus = (typeof VEHICLE_STATUSES)[number];

export const VEHICLE_DOCUMENT_TYPES = [
  'REGISTRATION',
  'INSURANCE',
  'TECHNICAL_INSPECTION',
  'EMISSIONS',
  'OPERATING_PERMIT',
  'OTHER',
] as const;
export type VehicleDocumentType = (typeof VEHICLE_DOCUMENT_TYPES)[number];

export type ChecklistTemplateStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
export type ChecklistKind = 'PRE_TRIP' | 'POST_TRIP';
export type ChecklistSubmissionStatus = 'APPROVED' | 'APPROVED_WITH_OBSERVATIONS' | 'REJECTED_CRITICAL';
export type TripStatus = 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
export type AlertSource =
  | 'CRITICAL_CHECKLIST_FAILURE'
  | 'CHECKLIST_OBSERVATION'
  | 'ROUTE_INCIDENT'
  | 'DOCUMENT_EXPIRY'
  | 'TELEMETRY'
  | 'MANUAL';
export type AlertSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type AlertStatus = 'OPEN' | 'ACKNOWLEDGED' | 'IN_PROGRESS' | 'RESOLVED' | 'DISMISSED';

export const SUBADMIN_PERMISSIONS = [
  'dashboard.view',
  'trips.view',
  'submissions.view',
  'submissions.review',
  'alerts.manage',
  'maintenance.close',
  'assignments.write',
  'vehicles.write',
  'users.write',
  'templates.write',
  /** Revisar y aprobar las renovaciones de documentos que suben los conductores. */
  'documents.review',
  /** Ver la evaluación de conductores de su alcance, registrar multas y descartar eventos. */
  'drivers.scoring',
  /** Conectar Power BI o Excel con los datos de su alcance (plan con Power BI). */
  'reporting.connect',
] as const;
export type SubadminPermission = (typeof SUBADMIN_PERMISSIONS)[number];

export interface NotificationSettings {
  /** Enviar correo inmediato ante una falla crítica. */
  criticalEmail: boolean;
  /** Destinatarios adicionales de alertas (además de Admin y supervisores con alcance). */
  recipients: string[];
  /** Avisar con esta anticipación los vencimientos de documentos y licencias. */
  documentExpiryDays: number;
  /** Obsoleto: lo reemplaza summaryFrequency (se mantiene por compatibilidad). */
  dailyDigest: boolean;
  /** Resumen por correo: nunca, diario (de ayer), semanal (lunes) o mensual (día 1). */
  summaryFrequency?: 'OFF' | 'DAILY' | 'WEEKLY' | 'MONTHLY';
  /** Hora local (0-23) desde la que se envía el resumen. */
  summaryHour?: number;
  /** Cada supervisor recibe además el resumen de su propio alcance. */
  summaryToSupervisors?: boolean;
  /** Enviar por WhatsApp las alertas críticas (CRITICAL o que bloquean el vehículo). */
  whatsappCritical?: boolean;
  /** Números que reciben esas alertas, formato +56912345678 (máximo 10). */
  whatsappNumbers?: string[];
}

// --- Configuración de la plataforma (solo SUPERADMIN) ----------------------------------
export type SmtpSecurity = 'TLS' | 'STARTTLS' | 'NONE';
export interface SmtpSettings {
  enabled: boolean;
  host: string;
  port: number;
  security: SmtpSecurity;
  username: string | null;
  fromEmail: string;
  fromName: string;
  replyTo: string | null;
  /** La clave nunca vuelve: solo se indica si existe. */
  hasPassword: boolean;
}
export interface SmtpInput extends Omit<SmtpSettings, 'hasPassword' | 'username' | 'replyTo'> {
  username?: string | null;
  /** Omitida conserva la actual; null la borra. */
  password?: string | null;
  replyTo?: string | null;
}
/** WhatsApp central "Control Flota" mediante Evolution API. */
export interface WhatsappSettings {
  enabled: boolean;
  baseUrl: string;
  instance: string;
  hasApiKey: boolean;
}
export interface WhatsappInput {
  enabled: boolean;
  baseUrl: string;
  instance: string;
  apiKey?: string;
}

export interface TenantSettings {
  /** Permisos por defecto de los supervisores (cada supervisor puede tener los suyos). */
  subadminPermissions?: SubadminPermission[];
  notifications?: NotificationSettings;
  gpsRules?: GpsRules;
  /** Revisión técnica y de gases: ventana de renovación y periodicidad por tipo de vehículo. */
  documentRules?: DocumentRules;
  /** Cuándo se pide el checklist diario (días de operación, feriados, solo con actividad). */
  checklistRules?: ChecklistRules;
  /** Pestaña e-RUT habilitada por el Admin. */
  erutEnabled?: boolean;
}

/** Umbrales de las alertas de telemetría. 0 desactiva cada alerta. */
export interface GpsRules {
  /** Ruta iniciada sin movimiento durante N minutos */
  tripNoMovementMinutes: number;
  /** Vehículo en movimiento sin ruta iniciada durante N minutos */
  movementWithoutTripMinutes: number;
  /** GPS sin reportar hace más de N minutos al iniciar la ruta */
  gpsSilentMinutes: number;
  /** Distancia máxima entre el teléfono del conductor y el vehículo */
  phoneToVehicleMaxM: number;
  /** Se considera movimiento si se desplaza más de N metros… */
  movementDistanceM: number;
  /** …o el odómetro avanza más de N km… */
  movementOdometerKm: number;
  /** …o supera N km/h… */
  movementSpeedKph: number;
  /** …en N lecturas seguidas */
  movementConsecutiveReadings: number;
}

export const DEFAULT_GPS_RULES: GpsRules = {
  tripNoMovementMinutes: 30,
  movementWithoutTripMinutes: 15,
  gpsSilentMinutes: 15,
  phoneToVehicleMaxM: 500,
  movementDistanceM: 300,
  movementOdometerKm: 0.5,
  movementSpeedKph: 10,
  movementConsecutiveReadings: 2,
};

// --- Entidades -------------------------------------------------------------------------
export interface Tenant {
  id: UUID;
  name: string;
  slug: string;
  legalName: string | null;
  taxId: string | null;
  countryCode: string;
  status: TenantStatus;
  plan: string;
  maxVehicles: number;
  maxUsers: number;
  defaultLocale: Locale;
  timezone: string;
  distanceUnit: DistanceUnit;
  volumeUnit: VolumeUnit;
  vehicleIdentifierLabel: string;
  settings: TenantSettings;
  /** Tarifa mensual acordada con el cliente (facturación del Superadmin). */
  monthlyFee: number;
  currency: string;
  suspendedAt: ISODate | null;
  suspendedReason: string | null;
  trialEndsAt: ISODate | null;
  /** Funciones Pro efectivas: las del plan más/menos las que el dueño activó o desactivó. */
  features?: ProFeature[];
  /** Excepciones del dueño respecto del plan. */
  featureOverrides?: Partial<Record<ProFeature, boolean>>;
  // Cancelación (migración legal_compliance)
  currentPeriodEndsAt: ISODate | null;
  cancelRequestedAt: ISODate | null;
  cancelEffectiveAt: ISODate | null;
  cancellationReason: string | null;
  cancelledAt: ISODate | null;
  /** Retención: día en que se borrará la información (empresa cancelada o suspendida). */
  dataPurgeAt?: ISODate | null;
  dataPurgedAt?: ISODate | null;
  createdAt: ISODate;
}

/** Exportación completa que se ofrece al dejar de pagar (vence el día del borrado). */
export interface DataExportInfo {
  purgeAt: ISODate | null;
  status: 'NONE' | 'BUILDING' | 'READY';
  parts: { sizeBytes: number; url: string }[];
}

export interface TenantWithUsage extends Tenant {
  vehicleCount: number;
  userCount: number;
  submissionsLast30d: number;
  /** Demo: días que le quedan (null si no es demo). */
  demoDaysLeft?: number | null;
  /** Primer Admin (gerente) de la empresa. */
  admin?: { id: UUID; email: string; firstName: string; lastName: string; phone: string | null; isActive: boolean; lastLoginAt: ISODate | null } | null;
}

export interface User {
  id: UUID;
  tenantId: UUID | null;
  role: UserRole;
  email: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  nationalId: string | null;
  locale: Locale;
  driverLicenseNumber: string | null;
  driverLicenseClass: string | null;
  driverLicenseExpiresAt: ISODate | null;
  isActive: boolean;
  lastLoginAt: ISODate | null;
  createdAt: ISODate;
  /** Solo SUBADMIN: permisos propios; null = usa los permisos por defecto de la empresa. */
  permissions: SubadminPermission[] | null;
  /** Solo SUBADMIN: vehículos que supervisa; null = todos (incluidos los futuros). */
  vehicleScope: UUID[] | null;
  /** Solo SUBADMIN: conductores que maneja; null = todos (incluidos los futuros). */
  driverScope: UUID[] | null;
  /** Solo SUBADMIN: grupos (cliente final / zona) que maneja; ve todos sus vehículos. null = sin restricción por grupo. */
  groupScope?: UUID[] | null;
  /** Solo conductor: su supervisor lo habilitó para rendir gastos. */
  expensesEnabled?: boolean;
  /** Entra con su cuenta de Roadsafe GPS (Traccar). */
  traccarLinked?: boolean;
}

/** Titular al que el supervisor reemplaza hoy (modo vacaciones). */
export interface CoveringFor {
  substitutionId: UUID;
  kind?: SubstitutionKind;
  userId: UUID;
  name: string;
  endsOn: ISODate;
}

/** Permisos y alcance efectivos del usuario (incluye lo heredado en modo vacaciones). */
export interface EffectiveAccess {
  permissions: SubadminPermission[];
  vehicleScope: UUID[] | null;
  driverScope: UUID[] | null;
  /** Grupos que maneja (sus vehículos ya vienen sumados en vehicleScope). null = todos. */
  groupScope?: UUID[] | null;
  coveringFor: CoveringFor[];
}

export type SubstitutionStatus = 'SCHEDULED' | 'ACTIVE' | 'FINISHED' | 'CANCELLED';
/** Motivo de la ausencia del titular. La licencia médica nunca guarda diagnóstico. */
export type SubstitutionKind = 'VACATION' | 'MEDICAL_LEAVE';

/** Modo vacaciones: un supervisor reemplaza a otro entre dos fechas (inclusive). */
export interface Substitution {
  id: UUID;
  kind: SubstitutionKind;
  absentId: UUID;
  absentName: string;
  substituteId: UUID;
  substituteName: string;
  startsOn: ISODate;
  endsOn: ISODate;
  reason: string | null;
  status: SubstitutionStatus;
  createdByName: string | null;
  createdAt: ISODate;
  cancelledAt: ISODate | null;
  cancelledByName: string | null;
}

export interface AuditLogEntry {
  id: UUID;
  action: string;
  entityType: string;
  entityId: UUID | null;
  data: Record<string, unknown>;
  actorId: UUID | null;
  actorName: string | null;
  createdAt: ISODate;
}

export interface VehicleDocument {
  id: UUID;
  vehicleId: UUID;
  type: VehicleDocumentType;
  name: string | null;
  number: string | null;
  issuedAt: ISODate | null;
  expiresAt: ISODate;
  /** Certificado subido en la última renovación aprobada. */
  fileKey?: string | null;
}

export interface Vehicle {
  id: UUID;
  tenantId: UUID;
  identifier: string;
  vin: string | null;
  brand: string;
  model: string;
  year: number;
  type: VehicleType;
  status: VehicleStatus;
  color: string | null;
  currentOdometerKm: number;
  odometerUpdatedAt: ISODate | null;
  fuelCapacityLiters: number | null;
  externalGpsProvider: string | null;
  externalGpsId: string | null;
  lastKnownLatitude: number | null;
  lastKnownLongitude: number | null;
  lastKnownAt: ISODate | null;
  defaultTemplateId: UUID | null;
  /** Grupo B2B (cliente final / zona) y nombre del móvil dentro del grupo (lo pone el cliente). */
  groupId?: UUID | null;
  unitLabel?: string | null;
  /** Excepción a la periodicidad de la empresa (null = según el tipo de vehículo). */
  inspectionRegime?: InspectionRegime | null;
  /** null = según el tipo / igual que la revisión técnica. */
  emissionsRegime?: InspectionRegime | null;
  /** Días de operación propios (ISO, 1 = lunes). Vacío = los de la empresa. */
  operatingDays?: number[];
  /** Un solo modo activo: empresa, días fijos por semana, calendario personalizado o planilla. */
  scheduleMode?: VehicleScheduleMode;
  notes: string | null;
  archivedAt: ISODate | null;
  documents: VehicleDocument[];
}

export type VehicleScheduleMode = 'COMPANY' | 'WEEKLY' | 'CALENDAR' | 'IMPORT';

/** GET /vehicles/:id/operating-dates — fechas del calendario y de la planilla (cada modo las suyas). */
export interface VehicleOperatingDates {
  vehicleId: UUID;
  scheduleMode: VehicleScheduleMode;
  today: string;
  calendar: string[];
  import: string[];
}

export type OperatingDatesImportStatus = 'OK' | 'DUPLICATE' | 'INVALID_DATE' | 'MISSING_PLATE' | 'UNKNOWN_PLATE' | 'PAST_DATE' | 'TOO_FAR';

/** POST /vehicles/operating-dates/import — vista previa (dryRun) o resultado. */
export interface OperatingDatesImportResult {
  dryRun: boolean;
  applied: boolean;
  today: string;
  from: string | null;
  to: string | null;
  counts: Record<OperatingDatesImportStatus, number>;
  vehicles: { vehicleId: UUID; identifier: string; dates: string[]; previousMode: VehicleScheduleMode }[];
  problems: { row: number; date: string | null; rawDate: string | null; plate: string | null; status: OperatingDatesImportStatus; vehicleId: UUID | null; identifier: string | null }[];
}

export type VehicleGroupKind = 'CLIENT' | 'ZONE' | 'OTHER';

/** Grupo de vehículos: cliente final al que la flota presta servicio (B2B) o una zona. */
export interface VehicleGroup {
  id: UUID;
  name: string;
  kind: VehicleGroupKind;
  /** RUT del cliente final (opcional). */
  clientTaxId: string | null;
  notes: string | null;
  archivedAt: ISODate | null;
  createdAt: ISODate;
  /** Vehículos activos del grupo que la persona puede ver. */
  vehicleCount?: number;
}

export interface VehicleGroupList {
  groups: VehicleGroup[];
  ungroupedVehicleCount: number;
}

export interface VehicleAssignment {
  id: UUID;
  vehicleId: UUID;
  driverId: UUID;
  shiftLabel: string | null;
  notes: string | null;
  assignedAt: ISODate;
  unassignedAt: ISODate | null;
}

export interface ChecklistTemplate {
  id: UUID;
  tenantId: UUID | null;
  code: string;
  name: string;
  description: string | null;
  kind: ChecklistKind;
  vehicleTypes: VehicleType[];
  status: ChecklistTemplateStatus;
  version: number;
  schema: ChecklistTemplateSchema;
  sourceTemplateId: UUID | null;
  publishedAt: ISODate | null;
  updatedAt: ISODate;
}

export interface GeoFix {
  latitude: number;
  longitude: number;
  accuracyM: number;
  timestampUtc: ISODate;
  timezone: string;
  address: string | null;
}

export interface ChecklistSubmission {
  id: UUID;
  templateId: UUID;
  templateVersion: number;
  templateName: string;
  vehicleId: UUID;
  driverId: UUID;
  kind: ChecklistKind;
  status: ChecklistSubmissionStatus;
  answers: AnswerMap;
  odometerKm: number | null;
  fuelLevelPercent: number | null;
  nonCompliantCount: number;
  criticalFailCount: number;
  start: GeoFix;
  end: GeoFix;
  phoneToVehicleDistanceM: number | null;
  clientSubmissionId: UUID;
  capturedOffline: boolean;
  syncedAt: ISODate;
  reviewedById: UUID | null;
  reviewedAt: ISODate | null;
}

export interface Trip {
  id: UUID;
  vehicleId: UUID;
  driverId: UUID;
  preTripSubmissionId: UUID;
  postTripSubmissionId: UUID | null;
  status: TripStatus;
  startedAt: ISODate;
  startLatitude: number;
  startLongitude: number;
  startAddress: string | null;
  startOdometerKm: number;
  endedAt: ISODate | null;
  endOdometerKm: number | null;
}

export interface MaintenanceAlert {
  id: UUID;
  vehicleId: UUID;
  submissionId: UUID | null;
  tripId: UUID | null;
  source: AlertSource;
  severity: AlertSeverity;
  status: AlertStatus;
  title: string;
  description: string | null;
  failedItems: { questionId: string; label: string; comment?: string }[] | null;
  blocksVehicle: boolean;
  reportedById: UUID | null;
  acknowledgedAt: ISODate | null;
  resolvedAt: ISODate | null;
  resolutionNotes: string | null;
  createdAt: ISODate;
}

// --- Cumplimiento ------------------------------------------------------------------------
export type LegalDocumentType = 'TERMS_OF_SERVICE' | 'PRIVACY_POLICY' | 'DATA_PROCESSING_AGREEMENT' | 'COOKIE_POLICY';
export type LegalAcceptanceMethod = 'SIGNUP_CHECKBOX' | 'RE_ACCEPT_PROMPT' | 'ADMIN_ON_BEHALF_OF_TENANT';

export interface LegalDocumentRef {
  type: LegalDocumentType;
  version: string;
}

export interface LegalAcceptance {
  documentType: LegalDocumentType;
  version: string;
  method: LegalAcceptanceMethod;
  acceptedAt: ISODate;
}

export type EmailCategory = 'PRODUCT_UPDATES' | 'MARKETING' | 'ACTIVITY_DIGEST';
export const EMAIL_CATEGORIES: EmailCategory[] = ['PRODUCT_UPDATES', 'MARKETING', 'ACTIVITY_DIGEST'];
export type EmailPreferences = Record<EmailCategory, boolean>;

export interface CookieConsentChoice {
  visitorId: UUID;
  policyVersion: string;
  analytics: boolean;
  marketing: boolean;
  decidedAt: ISODate;
}

// --- Sesión y vistas agregadas --------------------------------------------------------------
export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  user: User;
  tenant: Tenant | null;
  /** Documentos legales vigentes que el usuario aún no aceptó (vacío = al día). */
  pendingLegal: LegalDocumentRef[];
  /** Permisos y alcance efectivos (con modo vacaciones). Opcional por compatibilidad. */
  access?: EffectiveAccess;
  /** Privilegios de plataforma: el dueño todos; el staff los otorgados; vacío en empresas. */
  platformPermissions?: import('./support-types').PlatformPermission[];
}

// --- Facturación (Superadmin) ------------------------------------------------------------
export type InvoiceStatus = 'DRAFT' | 'ISSUED' | 'PAID' | 'VOID';
/** Medios de pago: deben coincidir con el enum PaymentMethod de la API (schema.prisma). */
export const PAYMENT_METHODS = ['BANK_TRANSFER', 'CARD', 'CASH', 'CHECK', 'OTHER'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export interface InvoiceLine {
  description: string;
  quantity: number;
  unitPrice: number;
  amount: number;
}
export interface Invoice {
  id: UUID;
  tenantId: UUID;
  tenantName: string;
  number: string;
  status: InvoiceStatus;
  /** ISSUED con dueAt vencido. */
  overdue: boolean;
  /** Mes facturado, YYYY-MM. */
  period: string;
  periodStart: ISODate;
  periodEnd: ISODate;
  currency: string;
  lines: InvoiceLine[];
  subtotal: number;
  taxAmount: number;
  total: number;
  /** = total */
  amount: number;
  amountPaid: number;
  balance: number;
  issuedAt: ISODate | null;
  dueAt: ISODate | null;
  paidAt: ISODate | null;
}
export interface Plan {
  id: UUID;
  code: string;
  name: string;
  currency: string;
  monthlyPrice: number;
  pricePerVehicle: number;
  includedVehicles: number;
  taxRate: number;
  maxVehicles: number;
  maxUsers: number;
  /** Funciones Pro que trae el plan (ver PRO_FEATURES). */
  features?: string[];
  isActive: boolean;
}
export interface BillingSummary {
  byCurrency: {
    currency: string;
    /** Ingresos recurrentes mensuales de las empresas activas. */
    mrr: number;
    revenueThisMonth: number;
    revenueByMonth: { month: string; amount: number; pending: number }[];
    /** Saldo de facturas emitidas sin pagar. */
    receivable: number;
    overdue: number;
    overdueInvoices: number;
    overdueTenants: number;
  }[];
  topDebtors: { tenantId: UUID; tenantName: string; currency: string; balance: number; oldestDueAt: ISODate }[];
  invoicesByStatus: Record<InvoiceStatus, number>;
  /** Comprobantes de transferencia que esperan confirmación del dueño. */
  pendingPaymentProofs?: number;
}

// --- Integraciones GPS -------------------------------------------------------------------
export const GPS_PROVIDERS = ['WIALON', 'TRACCAR', 'PLASPY', 'GPSWOX'] as const;
export type GpsProvider = (typeof GPS_PROVIDERS)[number];
export type GpsIntegrationStatus = 'CONNECTED' | 'ERROR' | 'DISCONNECTED';
/** Resultado de "Probar" una integración GPS (POST /integrations/gps/:id/test). */
export interface GpsTestResult {
  ok: boolean;
  deviceCount: number;
  /** Causa real si falla (DNS, TLS, credenciales, HTTP…). */
  message: string;
}

export interface GpsIntegration {
  id: UUID;
  provider: GpsProvider;
  status: GpsIntegrationStatus;
  baseUrl: string | null;
  username: string | null;
  /** El secreto (token / API key / contraseña) nunca se devuelve. */
  hasSecret: boolean;
  lastSyncAt: ISODate | null;
  lastError: string | null;
  deviceCount: number;
  /** Solo TRACCAR: URL donde Traccar debe reenviar eventos y posiciones. */
  webhookUrl: string | null;
  createdAt: ISODate;
}
export interface GpsDevice {
  externalId: string;
  name: string;
  lastPositionAt: ISODate | null;
  latitude: number | null;
  longitude: number | null;
  linkedVehicleId: UUID | null;
  /** Vehículo cuya patente aparece en el nombre de la unidad */
  suggestedVehicleId: UUID | null;
  /** El nombre coincide con más de una patente */
  suggestionAmbiguous: boolean;
}

export interface GpsAutoLinkResult {
  linked: { vehicleId: UUID; externalId: string; name: string }[];
  ambiguous: { externalId: string; name: string }[];
  unmatched: number;
}

export interface PlatformMetrics {
  activeTenants: number;
  trialTenants: number;
  suspendedTenants: number;
  totalVehicles: number;
  totalUsers: number;
  submissionsLast30d: number;
  submissionsByDay: { date: string; count: number }[];
  /** Demos en curso, la más próxima a vencer primero. */
  demos?: { id: UUID; name: string; trialEndsAt: ISODate | null; daysLeft: number | null }[];
  /** Tickets abiertos o en curso. */
  openTickets?: number;
}

export interface CompanyKpis {
  fleetTotal: number;
  fleetOperational: number;
  fleetInRoute: number;
  fleetBlocked: number;
  checklistsToday: number;
  pendingChecklistsToday: number;
  criticalAlertsOpen: number;
  /** Renovaciones de documentos que subieron los conductores y esperan revisión. */
  pendingRenewals?: number;
  /** Vacaciones y licencias que el usuario puede aprobar */
  pendingLeaves?: number;
  /** Conductores ausentes hoy (no se les pide checklist) */
  driversOnLeave?: { driverId: UUID; name: string; kind: 'VACATION' | 'MEDICAL_LEAVE'; endsOn: ISODate }[];
  expiringDocuments: { vehicleId: UUID; identifier: string; type: VehicleDocumentType; expiresAt: ISODate }[];
  expiringLicenses: { driverId: UUID; name: string; expiresAt: ISODate }[];
  tripStartsToday: (Trip & { vehicleIdentifier: string; driverName: string })[];
  /** Un elemento por vehículo que debe hacer hoy el checklist de salida y no lo ha hecho. */
  pendingToday: PendingChecklist[];
  /** Si hoy es día de operación según el calendario de la empresa. */
  checklistDay?: ChecklistDay;
}

export interface WorkerHome {
  vehicles: (Vehicle & { shiftLabel: string | null; template: ChecklistTemplate | null; lastOdometerKm: number; renewals?: DocumentRenewal[] })[];
  activeTrip: (Trip & { vehicleIdentifier: string }) | null;
  /** Vacaciones o licencia aprobadas en curso o próximas */
  currentLeave?: LeaveRequest | null;
}

export interface Page<T> {
  items: T[];
  total: number;
}

/**
 * Funciones Pro. El plan define cuáles trae; el dueño puede activar o desactivar cada una por
 * empresa. expenses = rendición de gastos y e-RUT; gps = integración GPS; driver_scoring =
 * evaluación de conductores; powerbi = conexión con Power BI / Excel.
 */
export const PRO_FEATURES = ['expenses', 'gps', 'driver_scoring', 'powerbi', 'checklists', 'maintenance', 'documents'] as const;
export type ProFeature = (typeof PRO_FEATURES)[number];
/** Módulos base: activos aunque el plan no los nombre; el dueño puede apagarlos por empresa (igual que la API). */
export const DEFAULT_ON_FEATURES: readonly ProFeature[] = ['checklists', 'maintenance', 'documents'];
export const planIncludes = (planFeatures: readonly string[] | undefined, f: ProFeature) => DEFAULT_ON_FEATURES.includes(f) || (planFeatures ?? []).includes(f);

/** ¿La empresa tiene la función Pro? */
/** Tipos de aprobación que esperan al gerente o al supervisor (GET /approvals/pending). */
export type ApprovalKind = 'leaves' | 'expenses' | 'renewals' | 'maintenance';
export interface PendingApprovals {
  total: number;
  /** Solo los tipos con algo pendiente que esta persona puede aprobar. */
  items: { kind: ApprovalKind; count: number }[];
}

export function hasFeature(tenant: Pick<Tenant, 'features'> | null | undefined, feature: ProFeature): boolean {
  return !!tenant?.features?.includes(feature);
}

/** Funciones efectivas a partir del plan y las excepciones (igual que la API). */
export function effectiveFeatures(planFeatures: readonly string[] | undefined, overrides: Partial<Record<ProFeature, boolean>> | undefined): ProFeature[] {
  return PRO_FEATURES.filter((f) => overrides?.[f] ?? planIncludes(planFeatures, f));
}
