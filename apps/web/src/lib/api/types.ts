/**
 * Tipos de dominio que la web intercambia con la API REST.
 *
 * Reflejan apps/api/prisma/schema.prisma (Pasos 1-2) en la forma JSON que devolverá la API
 * (fechas como string ISO-8601 UTC, decimales como number). Los campos de cumplimiento
 * (aceptaciones legales, consentimiento de cookies, cancelación y preferencias de correo)
 * siguen el contrato acordado con la migración `legal_compliance`.
 */
import type { ChecklistTemplateSchema, AnswerMap } from '@/lib/checklist/types';

export type ISODate = string;
export type UUID = string;

// --- Enums (idénticos a Prisma) ---------------------------------------------------------
export const USER_ROLES = ['SUPERADMIN', 'ADMIN', 'SUBADMIN', 'WORKER'] as const;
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
] as const;
export type SubadminPermission = (typeof SUBADMIN_PERMISSIONS)[number];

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
  settings: { subadminPermissions?: SubadminPermission[] };
  suspendedAt: ISODate | null;
  suspendedReason: string | null;
  trialEndsAt: ISODate | null;
  // Cancelación (migración legal_compliance)
  currentPeriodEndsAt: ISODate | null;
  cancelRequestedAt: ISODate | null;
  cancelEffectiveAt: ISODate | null;
  cancellationReason: string | null;
  cancelledAt: ISODate | null;
  createdAt: ISODate;
}

export interface TenantWithUsage extends Tenant {
  vehicleCount: number;
  userCount: number;
  submissionsLast30d: number;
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
}

export interface VehicleDocument {
  id: UUID;
  vehicleId: UUID;
  type: VehicleDocumentType;
  name: string | null;
  number: string | null;
  issuedAt: ISODate | null;
  expiresAt: ISODate;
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
  notes: string | null;
  archivedAt: ISODate | null;
  documents: VehicleDocument[];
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
}

export interface PlatformMetrics {
  activeTenants: number;
  trialTenants: number;
  suspendedTenants: number;
  totalVehicles: number;
  totalUsers: number;
  submissionsLast30d: number;
  submissionsByDay: { date: string; count: number }[];
}

export interface CompanyKpis {
  fleetTotal: number;
  fleetOperational: number;
  fleetInRoute: number;
  fleetBlocked: number;
  checklistsToday: number;
  pendingChecklistsToday: number;
  criticalAlertsOpen: number;
  expiringDocuments: { vehicleId: UUID; identifier: string; type: VehicleDocumentType; expiresAt: ISODate }[];
  expiringLicenses: { driverId: UUID; name: string; expiresAt: ISODate }[];
  tripStartsToday: (Trip & { vehicleIdentifier: string; driverName: string })[];
}

export interface WorkerHome {
  vehicles: (Vehicle & { shiftLabel: string | null; template: ChecklistTemplate | null; lastOdometerKm: number })[];
  activeTrip: (Trip & { vehicleIdentifier: string }) | null;
}

export interface Page<T> {
  items: T[];
  total: number;
}
