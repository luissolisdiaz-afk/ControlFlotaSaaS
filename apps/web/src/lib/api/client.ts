/**
 * Contrato del cliente de la API REST (`/api/v1`).
 *
 * La UI depende SOLO de esta interfaz. Hay dos implementaciones intercambiables:
 * - `HttpApiClient` (http-client.ts): habla con la API NestJS del Paso 3.
 * - `MockApiClient` (mock/mock-client.ts): datos demo en el navegador que reproducen el seed
 *   y las reglas de negocio, para desarrollar y demostrar sin backend.
 * Se elige con VITE_DATA_SOURCE (ver lib/api/index.ts).
 *
 * Al lado de cada método se indica el endpoint REST que debe exponer el Paso 3.
 */
import type { PaymentMethod, PendingApprovals } from './types';
import type { AnswerMap } from '@/lib/checklist/types';
import type { ErutOverview, ExpenseApprovePatch, ExpenseDriverAccess, ExpenseFilter, ExpenseInvoice, ExpensePatch, ExpenseSummary, ExpenseUploadInput } from './expense-types';
import type { ChecklistRules } from '@contract/daily-requirement';
import type { ImportRow } from '@contract/operating-dates';
import type { OperatingDatesImportResult, VehicleOperatingDates } from './types';
import type { DocumentRules } from '@documents/prt-rules';
import type { ApproveRenewalInput, CreateRenewalInput, DocumentRenewal, DocumentRenewalDetail, RenewalFilter } from './renewal-types';
import type { ApproveLeaveInput, CreateLeaveInput, LeaveExtraction, LeaveFilter, LeaveRequest } from './leave-types';
import type { CompleteMaintenanceInput, Maintenance, MaintenanceChangeInput, MaintenanceFilter, OpenMaintenanceInput, RegisterMaintenanceInput, VehicleHistory } from './maintenance-types';
import type { ApiKey, ApiKeyInput, CreatedApiKey, ReportingOverview } from './reporting-types';
import type { PaymentsApi } from './payment-types';
import type {
  DriverScoreDetail,
  DriverScoringOverview,
  DriverScoringRules,
  DriverScoringSettings,
  DrivingEvent,
  DrivingEventFilter,
  DrivingEventPatch,
  FineDriverSuggestion,
  FineFilter,
  FineInput,
  FinePatch,
  ScoringPeriodFilter,
  TrafficFine,
} from './scoring-types';
import type { AccountPatch, Branding, SetupInput, SetupStatus, StaffInput, StaffMember, StaffPatch, SupportAgent, TicketDetail, TicketFilter, TicketInput, TicketList, TicketPatch } from './support-types';
import type { BreakdownDimension, KpiAssignmentInput, KpiBreakdown, KpiPeriod, KpiCatalog, KpiDashboardLayout, KpiDefinition, KpiDefinitionInput, KpiHistory, KpiResults, KpiSupervisorDashboard, KpiWidget } from './kpi-types';
import type {
  AlertSeverity,
  AlertStatus,
  AuthSession,
  ChecklistKind,
  ChecklistSubmission,
  ChecklistTemplate,
  CompanyKpis,
  DataExportInfo,
  CookieConsentChoice,
  DistanceUnit,
  EmailCategory,
  EmailPreferences,
  GeoFix,
  GpsAutoLinkResult,
  SmtpInput,
  SmtpSettings,
  WhatsappInput,
  WhatsappSettings,
  GpsDevice,
  GpsRules,
  GpsIntegration,
  GpsTestResult,
  GpsProvider,
  BillingSummary,
  Invoice,
  InvoiceStatus,
  Plan,
  ProFeature,
  LegalAcceptance,
  LegalAcceptanceMethod,
  LegalDocumentRef,
  Locale,
  MaintenanceAlert,
  NotificationSettings,
  Page,
  PlatformMetrics,
  SubadminPermission,
  Substitution,
  SubstitutionKind,
  AuditLogEntry,
  Tenant,
  TenantStatus,
  TenantWithUsage,
  Trip,
  User,
  UserRole,
  UUID,
  Vehicle,
  VehicleAssignment,
  VehicleGroup,
  VehicleGroupKind,
  VehicleGroupList,
  VehicleDocument,
  VehicleStatus,
  VehicleType,
  VolumeUnit,
  WorkerHome,
} from './types';

// --- Payloads ---------------------------------------------------------------------------
export interface LoginInput {
  email: string;
  password: string;
}

export interface TenantInput {
  name: string;
  legalName?: string | null;
  taxId?: string | null;
  countryCode: string;
  plan: string;
  maxVehicles: number;
  maxUsers: number;
  defaultLocale: Locale;
  timezone: string;
  distanceUnit: DistanceUnit;
  volumeUnit: VolumeUnit;
  vehicleIdentifierLabel: string;
  /** Datos del primer Admin Empresa (recibe correo de invitación). */
  adminEmail: string;
  adminFirstName: string;
  adminLastName: string;
  /** Código del plan (GET /platform/plans); la tarifa la calcula la API. */
  planCode?: string;
  /** Demo por N días (con las funciones del plan elegido) o plan pagado desde hoy. */
  kind?: 'DEMO' | 'PLAN';
  demoDays?: number;
  adminPhone?: string | null;
  /** Solo el dueño: funciones Pro activas para esta empresa (lo que coincide con el plan no queda como excepción). */
  features?: Partial<Record<ProFeature, boolean>>;
}

/** PATCH /platform/tenants/:id: los mismos campos que al crear (sin el Admin). */
export type TenantPatch = Partial<Omit<TenantInput, 'adminEmail' | 'adminFirstName' | 'adminLastName' | 'adminPhone' | 'planCode'> & { currentPeriodEndsAt: string | null }>;

export type TenantSettingsInput = Partial<
  Pick<
    Tenant,
    'name' | 'legalName' | 'taxId' | 'defaultLocale' | 'timezone' | 'distanceUnit' | 'volumeUnit' | 'vehicleIdentifierLabel'
  >
> & { subadminPermissions?: SubadminPermission[]; notifications?: NotificationSettings; gpsRules?: Partial<GpsRules>; documentRules?: Partial<DocumentRules>; checklistRules?: Partial<ChecklistRules>; erutEnabled?: boolean };

export interface UserInput {
  role: Extract<UserRole, 'SUBADMIN' | 'WORKER'>;
  email: string;
  firstName: string;
  lastName: string;
  phone?: string | null;
  nationalId?: string | null;
  locale: Locale;
  driverLicenseNumber?: string | null;
  driverLicenseClass?: string | null;
  driverLicenseExpiresAt?: string | null;
  /** Solo SUBADMIN. null = permisos por defecto de la empresa. */
  permissions?: SubadminPermission[] | null;
  /** Solo SUBADMIN. null = todos los vehículos (incluidos los futuros). */
  vehicleScope?: UUID[] | null;
  /** Solo SUBADMIN. null = todos los conductores (incluidos los futuros). */
  driverScope?: UUID[] | null;
  /** Solo SUBADMIN. Grupos que maneja (ve todos sus vehículos). null = sin restricción por grupo. */
  groupScope?: UUID[] | null;
}

export interface VehicleGroupInput {
  name: string;
  kind: VehicleGroupKind;
  clientTaxId?: string | null;
  notes?: string | null;
}

export interface SubstitutionInput {
  kind: SubstitutionKind;
  absentId: UUID;
  substituteId: UUID;
  /** YYYY-MM-DD, inclusive, en la zona horaria de la empresa. */
  startsOn: string;
  endsOn: string;
  reason?: string | null;
}

export interface GpsIntegrationInput {
  provider: GpsProvider;
  baseUrl?: string | null;
  username?: string | null;
  /** Token de Wialon, contraseña de Traccar o API key de Plaspy. Solo escritura. */
  secret: string;
}

export interface VehicleInput {
  identifier: string;
  vin?: string | null;
  brand: string;
  model: string;
  year: number;
  type: VehicleType;
  color?: string | null;
  currentOdometerKm: number;
  fuelCapacityLiters?: number | null;
  externalGpsProvider?: string | null;
  externalGpsId?: string | null;
  defaultTemplateId?: UUID | null;
  /** Grupo (solo el Admin lo cambia) y nombre libre del móvil dentro del grupo. */
  groupId?: UUID | null;
  unitLabel?: string | null;
  /** Excepción a la periodicidad de revisión técnica / gases (null = según el tipo de vehículo). */
  inspectionRegime?: Vehicle['inspectionRegime'];
  emissionsRegime?: Vehicle['emissionsRegime'];
  /** Días de operación propios (ISO, 1 = lunes). Vacío = los de la empresa. */
  operatingDays?: number[];
  scheduleMode?: Vehicle['scheduleMode'];
  /** Modo calendario: fechas desde hoy (reemplazan las futuras del calendario). */
  calendarDates?: string[];
  notes?: string | null;
  documents?: Omit<VehicleDocument, 'id' | 'vehicleId'>[];
}

export interface TemplateInput {
  name: string;
  description?: string | null;
  kind: ChecklistKind;
  vehicleTypes: VehicleType[];
  schema: ChecklistTemplate['schema'];
}

export interface DeviceInfo {
  platform: string;
  appVersion: string;
  model?: string;
}

export interface SubmitChecklistInput {
  /** UUID generado en el dispositivo: idempotencia de la sincronización offline. */
  clientSubmissionId: UUID;
  templateId: UUID;
  templateVersion: number;
  vehicleId: UUID;
  kind: ChecklistKind;
  answers: AnswerMap;
  start: GeoFix;
  end: GeoFix;
  capturedOffline: boolean;
  deviceInfo: DeviceInfo;
  /** Solo POST_TRIP: ruta que se cierra con este checklist. */
  tripId?: UUID;
}

export interface SubmitChecklistResult {
  submission: ChecklistSubmission;
  vehicleStatus: VehicleStatus;
  /** Ruta abierta (PRE_TRIP aprobado) o cerrada (POST_TRIP). */
  trip: Trip | null;
  /** Alerta creada si hubo fallas. */
  alert: MaintenanceAlert | null;
}

export interface EndTripInput {
  tripId: UUID;
  odometerKm: number;
  end: GeoFix;
}

export interface IncidentInput {
  clientIncidentId: UUID;
  vehicleId: UUID;
  tripId?: UUID | null;
  title: string;
  description: string;
  severity: AlertSeverity;
  blocksVehicle: boolean;
  photoKeys: string[];
  location: GeoFix | null;
}

export interface AlertUpdateInput {
  status: AlertStatus;
  resolutionNotes?: string;
  /** Al resolver una falla que bloquea, el vehículo vuelve a OPERATIONAL si no quedan otras. */
}

export interface SubmissionFilter {
  vehicleId?: UUID;
  driverId?: UUID;
  mine?: boolean;
  limit?: number;
}

export interface UnsubscribeInfo {
  maskedEmail: string;
  category: EmailCategory | 'ALL';
}

// --- Interfaz ----------------------------------------------------------------------------
/** Incluye el portal de pago y los comprobantes por confirmar (payment-types.ts). */
export interface ApiClient extends PaymentsApi {
  readonly mode: 'mock' | 'http';

  // Auth ------------------------------------------------------------------------------
  /** POST /auth/login */
  login(input: LoginInput): Promise<AuthSession>;
  /** POST /auth/traccar — entra con la sesión de Roadsafe GPS (Traccar) del mismo dominio. */
  loginWithTraccar(): Promise<AuthSession>;
  /** POST /auth/logout (revoca la familia del refresh token) */
  logout(): Promise<void>;
  /** GET /auth/me — restaura la sesión guardada */
  restoreSession(): Promise<AuthSession | null>;

  // Cumplimiento --------------------------------------------------------------------------
  /** GET /legal/documents/current */
  currentLegalDocuments(): Promise<LegalDocumentRef[]>;
  /** POST /legal/acceptances — registra quién aceptó, cuándo, IP y user agent (lo toma el servidor) */
  acceptLegalDocuments(docs: LegalDocumentRef[], method: LegalAcceptanceMethod): Promise<LegalAcceptance[]>;
  /** GET /legal/acceptances/me */
  myLegalAcceptances(): Promise<LegalAcceptance[]>;
  /** POST /cookie-consents (público; sin sesión) */
  recordCookieConsent(choice: CookieConsentChoice): Promise<void>;
  /** GET /me/email-preferences */
  getEmailPreferences(): Promise<EmailPreferences>;
  /** PUT /me/email-preferences */
  updateEmailPreferences(prefs: EmailPreferences): Promise<EmailPreferences>;
  /** GET /email/unsubscribe?token= (público; token HMAC) */
  inspectUnsubscribeToken(token: string): Promise<UnsubscribeInfo>;
  /** POST /email/unsubscribe { token } */
  unsubscribe(token: string): Promise<UnsubscribeInfo>;

  // Superadmin ----------------------------------------------------------------------------
  /** GET /platform/metrics */
  getPlatformMetrics(): Promise<PlatformMetrics>;
  /** GET /platform/tenants */
  listTenants(): Promise<TenantWithUsage[]>;
  /** POST /platform/tenants */
  createTenant(input: TenantInput): Promise<TenantWithUsage>;
  /** PATCH /platform/tenants/:id */
  updateTenant(id: UUID, patch: TenantPatch): Promise<TenantWithUsage>;
  /** GET /platform/tenants/:id/users (soporte) */
  listTenantUsers(tenantId: UUID): Promise<User[]>;
  /** PATCH /platform/tenants/:id/users/:userId — activar/desactivar o corregir el correo */
  updateTenantUser(tenantId: UUID, userId: UUID, patch: { isActive?: boolean; email?: string }): Promise<User>;
  /** POST /platform/tenants/:id/users/:userId/invitation */
  resendTenantInvitation(tenantId: UUID, userId: UUID): Promise<void>;

  // Primera instalación, marca y equipo interno ------------------------------------------
  /** GET /setup/status (público) */
  getSetupStatus(): Promise<SetupStatus>;
  /** POST /setup (público, solo sin administradores): crea al dueño y abre su sesión */
  runSetup(input: SetupInput): Promise<AuthSession>;
  /** PUT /platform/settings/branding */
  saveBranding(input: Branding): Promise<Branding>;
  /** GET /platform/staff */
  listStaff(): Promise<StaffMember[]>;
  /** POST /platform/staff (recibe invitación por correo) */
  createStaff(input: StaffInput): Promise<StaffMember>;
  /** PATCH /platform/staff/:id — privilegios, activar, ascender a administrador */
  updateStaff(id: UUID, patch: StaffPatch): Promise<StaffMember>;
  /** POST /platform/staff/:id/invitation */
  resendStaffInvitation(id: UUID): Promise<void>;

  // Soporte ----------------------------------------------------------------------------------
  /** GET /support/tickets */
  listTickets(filter?: TicketFilter): Promise<TicketList>;
  /** GET /support/tickets/:id */
  getTicket(id: UUID): Promise<TicketDetail>;
  /** POST /support/tickets */
  createTicket(input: TicketInput): Promise<TicketDetail>;
  /** POST /support/tickets/:id/messages */
  replyTicket(id: UUID, body: string, internal?: boolean): Promise<TicketDetail>;
  /** PATCH /support/tickets/:id */
  updateTicket(id: UUID, patch: TicketPatch): Promise<TicketDetail>;
  /** GET /support/agents (solo soporte) */
  listSupportAgents(): Promise<SupportAgent[]>;

  // Mi cuenta ---------------------------------------------------------------------------------
  /** PATCH /auth/me */
  updateAccount(patch: AccountPatch): Promise<AuthSession>;
  /** POST /auth/password/change */
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
  /** POST /auth/password/forgot (responde igual exista o no el correo) */
  requestPasswordReset(email: string): Promise<void>;
  /** POST /auth/password/reset — invitación o recuperación */
  resetPassword(token: string, password: string): Promise<void>;
  /** GET /platform/plans */
  listPlans(): Promise<Plan[]>;
  /** GET /platform/settings/smtp (null si nunca se configuró) */
  getSmtpSettings(): Promise<SmtpSettings | null>;
  /** PUT /platform/settings/smtp */
  saveSmtpSettings(input: SmtpInput): Promise<SmtpSettings>;
  /** POST /platform/settings/smtp/test: 502 smtp_error, 409 smtp_not_configured */
  testSmtp(to: string): Promise<{ ok: true }>;
  /** GET /platform/settings/whatsapp (null si nunca se configuró) */
  getWhatsappSettings(): Promise<WhatsappSettings | null>;
  /** PUT /platform/settings/whatsapp */
  saveWhatsappSettings(input: WhatsappInput): Promise<WhatsappSettings>;
  /** POST /platform/settings/whatsapp/test: con `to` envía un mensaje de prueba */
  testWhatsapp(to?: string): Promise<{ ok: boolean; state: string }>;
  /** GET /platform/billing/summary */
  getBillingSummary(): Promise<BillingSummary>;
  /** GET /platform/invoices?status=&overdue=&tenantId=&limit=&offset= */
  listInvoices(filter?: { status?: InvoiceStatus[]; overdue?: boolean; tenantId?: UUID; limit?: number; offset?: number }): Promise<Page<Invoice>>;
  /** POST /platform/invoices/:id/mark-paid — paga el saldo restante. */
  markInvoicePaid(id: UUID, input?: { method?: PaymentMethod; reference?: string }): Promise<Invoice>;
  /** POST /platform/tenants/:id/status */
  setTenantStatus(id: UUID, status: Extract<TenantStatus, 'ACTIVE' | 'SUSPENDED'>, reason?: string): Promise<TenantWithUsage>;

  // Empresa ---------------------------------------------------------------------------------
  /** GET /tenant */
  getTenant(): Promise<Tenant>;
  /** PATCH /tenant (solo ADMIN) */
  updateTenantSettings(input: TenantSettingsInput): Promise<Tenant>;
  /** POST /tenant/subscription/cancel (solo ADMIN): efectiva al final del período pagado */
  cancelSubscription(reason?: string): Promise<Tenant>;
  /** POST /tenant/subscription/resume (deshace la cancelación antes de que sea efectiva) */
  resumeSubscription(): Promise<Tenant>;
  getDataExport(): Promise<DataExportInfo>;

  /** GET /users */
  listUsers(): Promise<User[]>;
  /** POST /users (solo ADMIN) */
  createUser(input: UserInput): Promise<User>;
  /** PATCH /users/:id */
  updateUser(id: UUID, patch: Partial<UserInput> & { isActive?: boolean }): Promise<User>;

  /** GET /substitutions (solo ADMIN): modo vacaciones */
  listSubstitutions(): Promise<Substitution[]>;
  /** POST /substitutions (solo ADMIN) */
  createSubstitution(input: SubstitutionInput): Promise<Substitution>;
  /** POST /substitutions/:id/cancel (solo ADMIN): cancela uno programado o termina antes uno en curso */
  cancelSubstitution(id: UUID): Promise<Substitution>;
  /** PATCH /substitutions/:id (solo ADMIN): mueve la fecha de término (prórroga o regreso antes) */
  updateSubstitution(id: UUID, input: { endsOn: string }): Promise<Substitution>;
  /** GET /audit-logs (solo ADMIN) */
  listAuditLogs(filter?: { entityType?: string; entityId?: UUID; limit?: number }): Promise<AuditLogEntry[]>;

  /** GET /vehicles */
  listVehicles(): Promise<Vehicle[]>;
  /** POST /vehicles */
  createVehicle(input: VehicleInput): Promise<Vehicle>;
  /** PATCH /vehicles/:id */
  updateVehicle(id: UUID, patch: Partial<VehicleInput> & { status?: VehicleStatus }): Promise<Vehicle>;
  /** DELETE /vehicles/:id (baja lógica: archived_at) */
  archiveVehicle(id: UUID): Promise<void>;
  /** GET /vehicles/:id/operating-dates — fechas del calendario personalizado y de la planilla */
  getVehicleOperatingDates(id: UUID): Promise<VehicleOperatingDates>;
  /** POST /vehicles/operating-dates/import — planilla fecha + patente (dryRun = vista previa) */
  importOperatingDates(input: { rows: ImportRow[]; dryRun: boolean; replace?: boolean; date1904?: boolean }): Promise<OperatingDatesImportResult>;
  /** GET /vehicle-groups — grupos (los del alcance, si es supervisor) con su cantidad de vehículos */
  listVehicleGroups(): Promise<VehicleGroupList>;
  /** POST /vehicle-groups (solo ADMIN) */
  createVehicleGroup(input: VehicleGroupInput): Promise<VehicleGroup>;
  /** PATCH /vehicle-groups/:id (solo ADMIN) */
  updateVehicleGroup(id: UUID, patch: Partial<VehicleGroupInput>): Promise<VehicleGroup>;
  /** DELETE /vehicle-groups/:id (solo ADMIN): los vehículos quedan sin grupo */
  archiveVehicleGroup(id: UUID): Promise<void>;
  /** POST /vehicle-groups/:id/vehicles { vehicleIds } (solo ADMIN): los agrega; el nombre del móvil lo pone el cliente */
  addVehiclesToGroup(id: UUID, vehicleIds: UUID[]): Promise<VehicleGroupList>;
  /** PUT /vehicles/:id/gps-link — null desvincula. */
  linkVehicleGps(vehicleId: UUID, link: { integrationId: UUID; externalId: string } | null): Promise<Vehicle>;

  // Integraciones GPS (solo ADMIN)
  /** GET /integrations/gps */
  listGpsIntegrations(): Promise<GpsIntegration[]>;
  /** POST /integrations/gps — la API valida las credenciales contra el proveedor antes de guardar. */
  connectGpsIntegration(input: GpsIntegrationInput): Promise<GpsIntegration>;
  /** POST /integrations/gps/:id/test */
  testGpsIntegration(id: UUID): Promise<GpsTestResult>;
  /** DELETE /integrations/gps/:id */
  disconnectGpsIntegration(id: UUID): Promise<void>;
  /** GET /integrations/gps/:id/devices */
  listGpsDevices(id: UUID): Promise<GpsDevice[]>;
  /** POST /integrations/gps/:id/auto-link: vincula cada equipo con la patente que aparece en su nombre */
  autoLinkGps(id: UUID): Promise<GpsAutoLinkResult>;
  /** GET /checklist-submissions/:id/photos.zip: fotos y firma de un checklist (404 no_attachments si no hay) */
  downloadSubmissionPhotos(id: UUID): Promise<Blob>;

  /** GET /assignments?active=true */
  listAssignments(): Promise<VehicleAssignment[]>;
  /** POST /assignments */
  assignVehicle(input: { vehicleId: UUID; driverId: UUID; shiftLabel?: string | null }): Promise<VehicleAssignment>;
  /** DELETE /assignments/:id (marca unassigned_at) */
  unassignVehicle(id: UUID): Promise<void>;

  /** GET /checklist-templates?scope=global|tenant */
  listTemplates(scope: 'global' | 'tenant'): Promise<ChecklistTemplate[]>;
  /** GET /checklist-templates/:id */
  getTemplate(id: UUID): Promise<ChecklistTemplate>;
  /** POST /checklist-templates (global si lo llama el SUPERADMIN) */
  createTemplate(input: TemplateInput): Promise<ChecklistTemplate>;
  /** PATCH /checklist-templates/:id (vuelve a DRAFT) */
  updateTemplate(id: UUID, input: TemplateInput): Promise<ChecklistTemplate>;
  /** POST /checklist-templates/:id/clone */
  cloneTemplate(id: UUID): Promise<ChecklistTemplate>;
  /** POST /checklist-templates/:id/publish (incrementa la versión) */
  publishTemplate(id: UUID): Promise<ChecklistTemplate>;
  /** POST /checklist-templates/:id/archive */
  archiveTemplate(id: UUID): Promise<ChecklistTemplate>;

  /** GET /approvals/pending: lo que espera la decisión de esta persona (gerente o supervisor). */
  getPendingApprovals(): Promise<PendingApprovals>;
  /** GET /dashboard/company */
  getCompanyKpis(): Promise<CompanyKpis>;
  /** GET /alerts */
  listAlerts(filter?: { status?: AlertStatus[] }): Promise<MaintenanceAlert[]>;
  /** PATCH /alerts/:id */
  updateAlert(id: UUID, input: AlertUpdateInput): Promise<MaintenanceAlert>;
  /** GET /checklist-submissions */
  listSubmissions(filter?: SubmissionFilter): Promise<Page<ChecklistSubmission>>;

  // Facturas de gastos (Admin y Supervisor; el supervisor solo ve las suyas) -------------------
  /** POST /expenses (multipart: file PDF o foto + category + vehicleId?) → borrador (del PDF se leen los montos) */
  uploadExpense(file: File, input: ExpenseUploadInput): Promise<ExpenseInvoice>;
  /** GET /expenses?month=&vehicleId=&uploadedById=&status= */
  listExpenses(filter?: ExpenseFilter): Promise<ExpenseInvoice[]>;
  /** GET /expenses/summary?month=&months=&uploadedById=&groupId=&supervisorId=&vehicleId= */
  getExpenseSummary(opts?: { month?: string; months?: number; uploadedById?: string; groupId?: string; supervisorId?: string; vehicleId?: string }): Promise<ExpenseSummary>;
  /** PATCH /expenses/:id — corrige y/o envía a aprobación (`confirm: true`) */
  updateExpense(id: UUID, patch: ExpensePatch): Promise<ExpenseInvoice>;
  /** POST /expenses/:id/approve — aprueba (con correcciones opcionales) */
  approveExpense(id: UUID, patch?: ExpenseApprovePatch): Promise<ExpenseInvoice>;
  /** POST /expenses/:id/reject — rechaza con motivo */
  rejectExpense(id: UUID, reason: string): Promise<ExpenseInvoice>;
  /** GET /expenses/drivers — conductores del alcance y si pueden rendir gastos */
  listExpenseDrivers(): Promise<ExpenseDriverAccess[]>;
  /** PUT /expenses/drivers/:id — habilita o quita la rendición a un conductor */
  setExpenseDriverAccess(driverId: UUID, enabled: boolean): Promise<ExpenseDriverAccess>;
  /** GET /erut — el propio e-RUT y el de las personas que maneja */
  getErut(): Promise<ErutOverview>;
  /** POST /erut (multipart: file PDF + userId?) — vacío = el propio. Un e-RUT por persona. */
  uploadErut(file: File, userId?: UUID): Promise<ErutOverview>;
  /** DELETE /erut/:userId */
  deleteErut(userId: UUID): Promise<void>;
  /** DELETE /expenses/:id */
  deleteExpense(id: UUID): Promise<void>;
  /** GET /expenses/export.zip?month= — PDFs del mes + resumen.csv */
  downloadExpensesZip(month: string, uploadedById?: string, groupId?: string): Promise<Blob>;

  // Renovación de documentos ----------------------------------------------------------------
  /** GET /document-renewals?status=&vehicleId= (conductor: las suyas; supervisor: su alcance) */
  listRenewals(filter?: RenewalFilter): Promise<DocumentRenewal[]>;
  /** GET /document-renewals/:id — incluye el documento vigente del vehículo */
  getRenewal(id: UUID): Promise<DocumentRenewalDetail>;
  /** POST /document-renewals (conductor asignado; archivos subidos antes con kind DOCUMENT) */
  createRenewal(input: CreateRenewalInput): Promise<DocumentRenewal>;
  /** POST /document-renewals/:id/approve — recién aquí cambia el vencimiento del vehículo */
  approveRenewal(id: UUID, input?: ApproveRenewalInput): Promise<DocumentRenewalDetail>;
  /** POST /document-renewals/:id/reject — el motivo es obligatorio y lo ve el conductor */
  rejectRenewal(id: UUID, reason: string): Promise<DocumentRenewalDetail>;
  /** POST /document-renewals/:id/cancel (conductor, solo pendientes propias) */
  cancelRenewal(id: UUID): Promise<DocumentRenewalDetail>;

  // Vacaciones y licencias médicas ------------------------------------------------------------
  /** GET /leave-requests?status=&userId=&mine=&toReview=&from=&to= (conductor: las suyas; supervisor: las suyas y las de sus conductores) */
  listLeaves(filter?: LeaveFilter): Promise<LeaveRequest[]>;
  /** GET /leave-requests/:id */
  getLeave(id: UUID): Promise<LeaveRequest>;
  /** POST /leave-requests/extract — lee la licencia en PDF para autorrellenar (foto = MANUAL) */
  extractLeave(fileKey: string): Promise<LeaveExtraction>;
  /** POST /leave-requests — solicitar (propia) o registrar en nombre de otro (queda aprobada) */
  createLeave(input: CreateLeaveInput): Promise<LeaveRequest>;
  /** POST /leave-requests/:id/approve (supervisor: sus conductores; gerente: todos) */
  approveLeave(id: UUID, input?: ApproveLeaveInput): Promise<LeaveRequest>;
  /** POST /leave-requests/:id/reject — el motivo es obligatorio y lo ve quien la pidió */
  rejectLeave(id: UUID, reason: string): Promise<LeaveRequest>;
  /** POST /leave-requests/:id/cancel — retirar, anular o terminar hoy (vuelve antes) */
  cancelLeave(id: UUID): Promise<LeaveRequest>;

  // Historial de mantenciones del vehículo -----------------------------------------------------
  /** GET /maintenances?vehicleId=&status=&pendingChanges= (supervisor: los vehículos de su alcance) */
  listMaintenances(filter?: MaintenanceFilter): Promise<Maintenance[]>;
  /** GET /maintenances/:id — con la versión original y todos los cambios */
  getMaintenance(id: UUID): Promise<Maintenance>;
  /** POST /maintenances — "Enviar a taller": abre la pasada y deja el vehículo en taller */
  openMaintenance(input: OpenMaintenanceInput): Promise<Maintenance>;
  /** POST /maintenances (con returnedOn) — registra una mantención ya hecha */
  registerMaintenance(input: RegisterMaintenanceInput): Promise<Maintenance>;
  /** POST /maintenances/:id/complete — volvió del taller: qué se le hizo; el vehículo vuelve a operar */
  completeMaintenance(id: UUID, input: CompleteMaintenanceInput): Promise<Maintenance>;
  /** POST /maintenances/:id/cancel — se envió por error */
  cancelMaintenance(id: UUID): Promise<Maintenance>;
  /** POST /maintenances/:id/changes — motivo obligatorio; el gerente lo aplica, el supervisor lo pide */
  requestMaintenanceChange(id: UUID, input: MaintenanceChangeInput): Promise<Maintenance>;
  /** POST /maintenances/:id/changes/:changeId/approve (solo gerente) */
  approveMaintenanceChange(id: UUID, changeId: UUID, note?: string | null): Promise<Maintenance>;
  /** POST /maintenances/:id/changes/:changeId/reject (solo gerente, nota obligatoria) */
  rejectMaintenanceChange(id: UUID, changeId: UUID, note: string): Promise<Maintenance>;
  /** GET /vehicles/:id/history — todo lo que le ha pasado al vehículo */
  getVehicleHistory(vehicleId: UUID, range?: { from?: string; to?: string }): Promise<VehicleHistory>;
  // --- Power BI / API de reportes (solo ADMIN) --------------------------------------------
  /** GET /tenant/reporting — función en el plan, URL OData, catálogo de tablas y claves */
  getReporting(): Promise<ReportingOverview>;
  /** POST /tenant/reporting/keys — la contraseña se devuelve una sola vez */
  createApiKey(input: ApiKeyInput): Promise<CreatedApiKey>;
  /** DELETE /tenant/reporting/keys/:id */
  revokeApiKey(id: UUID): Promise<ApiKey>;

  // --- Evaluación de conductores (función premium del plan) --------------------------------
  /** GET /driver-scoring?from=&to=&includeInactive= — ranking (enabled=false si el plan no la incluye) */
  getDriverScoring(filter?: ScoringPeriodFilter & { includeInactive?: boolean }): Promise<DriverScoringOverview>;
  /** GET /driver-scoring/settings */
  getDriverScoringSettings(): Promise<DriverScoringSettings>;
  /** PUT /driver-scoring/settings (solo ADMIN) */
  updateDriverScoringSettings(rules: DriverScoringRules): Promise<DriverScoringSettings>;
  /** GET /driver-scoring/drivers/:id?from=&to= — puntaje, tendencia mensual, eventos y multas */
  getDriverScore(driverId: UUID, filter?: ScoringPeriodFilter): Promise<DriverScoreDetail>;
  /** GET /driver-scoring/events */
  listDrivingEvents(filter?: DrivingEventFilter): Promise<DrivingEvent[]>;
  /** PATCH /driver-scoring/events/:id — descartar (con motivo), restaurar o atribuir conductor */
  updateDrivingEvent(id: UUID, patch: DrivingEventPatch): Promise<DrivingEvent>;
  /** GET /driver-scoring/fines */
  listFines(filter?: FineFilter): Promise<TrafficFine[]>;
  /** GET /driver-scoring/fines/suggest-driver?vehicleId=&at= */
  suggestFineDriver(vehicleId: UUID, at: string): Promise<FineDriverSuggestion>;
  /** POST /driver-scoring/fines */
  createFine(input: FineInput): Promise<TrafficFine>;
  /** PATCH /driver-scoring/fines/:id */
  updateFine(id: UUID, patch: FinePatch): Promise<TrafficFine>;

  // --- KPI de supervisores -------------------------------------------------------------------
  /** GET /kpis/catalog — métricas que se pueden medir, filtros, divisores y ejemplos */
  getKpiCatalog(): Promise<KpiCatalog>;
  /** GET /kpis/definitions — Admin: todos; supervisor: los suyos */
  listKpiDefinitions(): Promise<KpiDefinition[]>;
  /** POST /kpis/definitions (solo ADMIN) */
  createKpiDefinition(input: KpiDefinitionInput): Promise<KpiDefinition>;
  /** PATCH /kpis/definitions/:id (solo ADMIN) */
  updateKpiDefinition(id: UUID, patch: Partial<KpiDefinitionInput>): Promise<KpiDefinition>;
  /** DELETE /kpis/definitions/:id — archiva el KPI y borra sus metas (solo ADMIN) */
  archiveKpiDefinition(id: UUID): Promise<void>;
  /** POST /kpis/definitions/:id/assignments — asigna o cambia la meta de un supervisor (solo ADMIN) */
  assignKpi(definitionId: UUID, input: KpiAssignmentInput): Promise<KpiDefinition>;
  /** PATCH /kpis/assignments/:id (solo ADMIN) */
  updateKpiAssignment(id: UUID, patch: { target?: number; groupId?: UUID | null }): Promise<KpiDefinition>;
  /** DELETE /kpis/assignments/:id (solo ADMIN) */
  unassignKpi(id: UUID): Promise<void>;
  /** GET /kpis/results?date=&supervisorId= — cumplimiento del período que contiene la fecha */
  getKpiResults(filter?: { date?: string; supervisorId?: UUID }): Promise<KpiResults>;
  /** GET /kpis/breakdown?dimension=&period=&date=&supervisorId= — reparto para tortas (supervisor: su alcance) */
  getKpiBreakdown(filter: { dimension: BreakdownDimension; period?: KpiPeriod; date?: string; supervisorId?: UUID }): Promise<KpiBreakdown>;
  /** POST /tenant/summary/test — el Admin se envía un resumen de prueba */
  sendSummaryTest(frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY'): Promise<{ sentTo: string; subject: string; text: string }>;
  /** GET /kpis/assignments/:id/history?periods=&date= */
  getKpiHistory(assignmentId: UUID, filter?: { periods?: number; date?: string }): Promise<KpiHistory>;
  /** GET /kpis/dashboard — el dashboard que armó la persona (o el inicial) */
  getKpiDashboard(): Promise<KpiDashboardLayout>;
  /** PUT /kpis/dashboard */
  saveKpiDashboard(widgets: KpiWidget[]): Promise<KpiDashboardLayout>;
  /** DELETE /kpis/dashboard — vuelve al dashboard inicial (el supervisor, solo su sub-dashboard) */
  resetKpiDashboard(): Promise<KpiDashboardLayout>;
  /** GET /kpis/dashboards/:supervisorId — el dashboard que el gerente le entrega (solo ADMIN) */
  getSupervisorKpiDashboard(supervisorId: UUID): Promise<KpiSupervisorDashboard>;
  /** PUT /kpis/dashboards/:supervisorId — widgets (null = inicial) y si puede armar el suyo (solo ADMIN) */
  saveSupervisorKpiDashboard(supervisorId: UUID, input: { widgets?: KpiWidget[] | null; allowCustom?: boolean }): Promise<KpiSupervisorDashboard>;

  // Trabajador ------------------------------------------------------------------------------
  /** GET /dashboard/worker */
  getWorkerHome(): Promise<WorkerHome>;
  /** POST /checklist-submissions (idempotente por clientSubmissionId) */
  submitChecklist(input: SubmitChecklistInput): Promise<SubmitChecklistResult>;
  /** POST /trips/:id/end — cierra la ruta con odómetro y ubicación final */
  endTrip(input: EndTripInput): Promise<Trip>;
  /** POST /alerts/incidents (idempotente por clientIncidentId) */
  reportIncident(input: IncidentInput): Promise<MaintenanceAlert>;

  // Archivos y geo -----------------------------------------------------------------------------
  /** POST /uploads (multipart) → clave del objeto en S3 */
  uploadFile(file: Blob, kind: 'PHOTO' | 'SIGNATURE' | 'DOCUMENT'): Promise<{ key: string }>;
  /** URL temporal para ver un archivo subido (GET /uploads/:key/url) */
  fileUrl(key: string): Promise<string | null>;
  /**
   * GET /geo/reverse?lat=&lng= — la geocodificación inversa la hace el servidor, así el
   * dispositivo no envía la ubicación del conductor directamente a terceros.
   */
  reverseGeocode(latitude: number, longitude: number): Promise<string | null>;
}

/** Error de la API con código estable para traducirlo en la UI (`errors.<code>`). */
export class ApiError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message?: string,
    public readonly details?: unknown,
  ) {
    super(message ?? code);
    this.name = 'ApiError';
  }
}

/** Errores de red (sin conexión): el llamador puede encolar la operación para más tarde. */
export class NetworkError extends Error {
  constructor(message = 'network') {
    super(message);
    this.name = 'NetworkError';
  }
}
