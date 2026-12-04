import { kv } from '@/lib/storage';
import { ApiError, NetworkError, type ApiClient } from './client';
import type { AuthSession } from './types';

const SESSION_KEY = 'cf_session';
/** Tiempo máximo de una petición normal y de una subida de fotos/PDF (redes móviles lentas). */
const REQUEST_TIMEOUT_MS = 45_000;
const UPLOAD_TIMEOUT_MS = 180_000;

interface StoredTokens {
  accessToken: string;
  refreshToken: string;
}

/**
 * Cliente REST real (API NestJS, Paso 3). JWT Access + Refresh:
 * - El access token viaja en `Authorization: Bearer`.
 * - Ante un 401 se renueva UNA vez con POST /auth/refresh (rotación) y se reintenta; las
 *   peticiones concurrentes esperan a la misma renovación.
 * - Si la renovación falla, se emite `cf:session-expired` y la UI vuelve al login.
 */
export class HttpApiClient implements ApiClient {
  readonly mode = 'http' as const;
  private tokens: StoredTokens | null = null;
  private refreshing: Promise<boolean> | null = null;

  constructor(private readonly baseUrl: string) {}

  // --- Infraestructura -----------------------------------------------------------------
  private async loadTokens(): Promise<StoredTokens | null> {
    if (!this.tokens) this.tokens = await kv.get<StoredTokens>(SESSION_KEY);
    return this.tokens;
  }

  private async saveTokens(tokens: StoredTokens | null): Promise<void> {
    this.tokens = tokens;
    if (tokens) await kv.set(SESSION_KEY, tokens);
    else await kv.remove(SESSION_KEY);
  }

  private async refresh(): Promise<boolean> {
    if (!this.refreshing) {
      this.refreshing = (async () => {
        const current = await this.loadTokens();
        if (!current) return false;
        try {
          const res = await fetch(`${this.baseUrl}/auth/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refreshToken: current.refreshToken }),
          });
          if (!res.ok) {
            await this.saveTokens(null);
            window.dispatchEvent(new Event('cf:session-expired'));
            return false;
          }
          const data = (await res.json()) as StoredTokens;
          await this.saveTokens({ accessToken: data.accessToken, refreshToken: data.refreshToken });
          return true;
        } catch {
          return false;
        } finally {
          this.refreshing = null;
        }
      })();
    }
    return this.refreshing;
  }

  private async request<T>(method: string, path: string, body?: unknown, opts: { auth?: boolean; retry?: boolean; blob?: boolean } = {}): Promise<T> {
    const { auth = true, retry = true, blob = false } = opts;
    const headers: Record<string, string> = { Accept: blob ? '*/*' : 'application/json' };
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    if (auth) {
      const tokens = await this.loadTokens();
      if (tokens) headers.Authorization = `Bearer ${tokens.accessToken}`;
    }

    let res: Response;
    try {
      // Sin tiempo máximo, un servidor que no responde dejaba la pantalla en "Enviando…" para
      // siempre. Al vencer cuenta como sin conexión: el checklist queda en la bandeja y se
      // reenvía solo (el servidor ignora duplicados por clientSubmissionId).
      const timeoutMs = payload instanceof FormData ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
      res = await fetch(`${this.baseUrl}${path}`, { method, headers, body: payload, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new NetworkError();
    }
    // Proxy sin API detrás (reiniciando o caída): igual que sin conexión, se reintenta después.
    if (res.status === 502 || res.status === 503 || res.status === 504) throw new NetworkError(`http_${res.status}`);

    if (res.status === 401 && auth && retry && (await this.refresh())) {
      return this.request<T>(method, path, body, { auth, retry: false, blob });
    }
    if (!res.ok) {
      let code = `http_${res.status}`;
      let message: string | undefined;
      let details: unknown;
      try {
        const err = (await res.json()) as { code?: string; message?: string; details?: unknown };
        code = err.code ?? code;
        message = err.message;
        details = err.details;
      } catch {
        /* cuerpo no JSON */
      }
      throw new ApiError(code, res.status, message, details);
    }
    if (res.status === 204) return undefined as T;
    if (blob) return (await res.blob()) as T;
    return (await res.json()) as T;
  }

  private get = <T>(path: string) => this.request<T>('GET', path);
  private post = <T>(path: string, body?: unknown) => this.request<T>('POST', path, body ?? {});
  private patch = <T>(path: string, body: unknown) => this.request<T>('PATCH', path, body);
  private put = <T>(path: string, body: unknown) => this.request<T>('PUT', path, body);
  private del = <T>(path: string) => this.request<T>('DELETE', path);

  // --- Auth -------------------------------------------------------------------------------
  login: ApiClient['login'] = async (input) => {
    const session = await this.request<AuthSession>('POST', '/auth/login', input, { auth: false });
    await this.saveTokens({ accessToken: session.accessToken, refreshToken: session.refreshToken });
    return session;
  };

  /** La cookie de sesión de Traccar viaja sola (mismo dominio); la API la valida con Traccar. */
  loginWithTraccar: ApiClient['loginWithTraccar'] = async () => {
    const session = await this.request<AuthSession>('POST', '/auth/traccar', undefined, { auth: false });
    await this.saveTokens({ accessToken: session.accessToken, refreshToken: session.refreshToken });
    return session;
  };
  logout: ApiClient['logout'] = async () => {
    const tokens = await this.loadTokens();
    try {
      if (tokens) await this.post('/auth/logout', { refreshToken: tokens.refreshToken });
    } finally {
      await this.saveTokens(null);
    }
  };
  restoreSession: ApiClient['restoreSession'] = async () => {
    const tokens = await this.loadTokens();
    if (!tokens) return null;
    try {
      const me = await this.get<Omit<AuthSession, 'accessToken' | 'refreshToken'>>('/auth/me');
      const current = (await this.loadTokens()) ?? tokens;
      return { ...me, ...current };
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        await this.saveTokens(null);
        return null;
      }
      throw e;
    }
  };

  // --- Primera instalación, cuenta y soporte ---------------------------------------------
  getSetupStatus: ApiClient['getSetupStatus'] = () => this.request('GET', '/setup/status', undefined, { auth: false });
  runSetup: ApiClient['runSetup'] = async (input) => {
    const session = await this.request<AuthSession>('POST', '/setup', input, { auth: false });
    await this.saveTokens({ accessToken: session.accessToken, refreshToken: session.refreshToken });
    return session;
  };
  saveBranding: ApiClient['saveBranding'] = (input) => this.put('/platform/settings/branding', input);
  listStaff: ApiClient['listStaff'] = () => this.get('/platform/staff');
  createStaff: ApiClient['createStaff'] = (input) => this.post('/platform/staff', input);
  updateStaff: ApiClient['updateStaff'] = (id, patch) => this.patch(`/platform/staff/${id}`, patch);
  resendStaffInvitation: ApiClient['resendStaffInvitation'] = (id) => this.post(`/platform/staff/${id}/invitation`);
  listTenantUsers: ApiClient['listTenantUsers'] = (tenantId) => this.get(`/platform/tenants/${tenantId}/users`);
  updateTenantUser: ApiClient['updateTenantUser'] = (tenantId, userId, patch) => this.patch(`/platform/tenants/${tenantId}/users/${userId}`, patch);
  resendTenantInvitation: ApiClient['resendTenantInvitation'] = (tenantId, userId) => this.post(`/platform/tenants/${tenantId}/users/${userId}/invitation`);
  listTickets: ApiClient['listTickets'] = (filter = {}) => {
    const q = new URLSearchParams();
    if (filter.status?.length) q.set('status', filter.status.join(','));
    if (filter.mine) q.set('mine', 'true');
    if (filter.q) q.set('q', filter.q);
    if (filter.limit) q.set('limit', String(filter.limit));
    if (filter.offset) q.set('offset', String(filter.offset));
    return this.get(`/support/tickets${q.size ? `?${q}` : ''}`);
  };
  getTicket: ApiClient['getTicket'] = (id) => this.get(`/support/tickets/${id}`);
  createTicket: ApiClient['createTicket'] = (input) => this.post('/support/tickets', input);
  replyTicket: ApiClient['replyTicket'] = (id, body, internal = false) => this.post(`/support/tickets/${id}/messages`, { body, internal });
  updateTicket: ApiClient['updateTicket'] = (id, patch) => this.patch(`/support/tickets/${id}`, patch);
  listSupportAgents: ApiClient['listSupportAgents'] = () => this.get('/support/agents');
  updateAccount: ApiClient['updateAccount'] = async (patch) => {
    const me = await this.patch<Omit<AuthSession, 'accessToken' | 'refreshToken'>>('/auth/me', patch);
    return { ...me, ...((await this.loadTokens()) as StoredTokens) };
  };
  changePassword: ApiClient['changePassword'] = async (currentPassword, newPassword) => {
    await this.post('/auth/password/change', { currentPassword, newPassword });
    // Cambiar la contraseña cierra las demás sesiones (también la renovación de esta): se vuelve a entrar.
  };
  requestPasswordReset: ApiClient['requestPasswordReset'] = (email) => this.request('POST', '/auth/password/forgot', { email }, { auth: false });
  resetPassword: ApiClient['resetPassword'] = (token, password) => this.request('POST', '/auth/password/reset', { token, password }, { auth: false });

  // --- Cumplimiento ----------------------------------------------------------------------------
  currentLegalDocuments: ApiClient['currentLegalDocuments'] = () => this.request('GET', '/legal/documents/current', undefined, { auth: false });
  acceptLegalDocuments: ApiClient['acceptLegalDocuments'] = (documents, method) => this.post('/legal/acceptances', { documents, method });
  myLegalAcceptances: ApiClient['myLegalAcceptances'] = () => this.get('/legal/acceptances/me');
  recordCookieConsent: ApiClient['recordCookieConsent'] = (choice) => this.request('POST', '/cookie-consents', choice, { auth: false });
  getEmailPreferences: ApiClient['getEmailPreferences'] = () => this.get('/me/email-preferences');
  updateEmailPreferences: ApiClient['updateEmailPreferences'] = (prefs) => this.put('/me/email-preferences', prefs);
  inspectUnsubscribeToken: ApiClient['inspectUnsubscribeToken'] = (token) =>
    this.request('GET', `/email/unsubscribe?token=${encodeURIComponent(token)}`, undefined, { auth: false });
  unsubscribe: ApiClient['unsubscribe'] = (token) => this.request('POST', '/email/unsubscribe', { token }, { auth: false });

  // --- Superadmin ----------------------------------------------------------------------------
  getPlatformMetrics: ApiClient['getPlatformMetrics'] = () => this.get('/platform/metrics');
  listTenants: ApiClient['listTenants'] = () => this.get('/platform/tenants');
  listPlans: ApiClient['listPlans'] = () => this.get('/platform/plans');
  getSmtpSettings: ApiClient['getSmtpSettings'] = () => this.get('/platform/settings/smtp');
  saveSmtpSettings: ApiClient['saveSmtpSettings'] = (input) => this.put('/platform/settings/smtp', input);
  testSmtp: ApiClient['testSmtp'] = (to) => this.post('/platform/settings/smtp/test', { to });
  getWhatsappSettings: ApiClient['getWhatsappSettings'] = () => this.get('/platform/settings/whatsapp');
  saveWhatsappSettings: ApiClient['saveWhatsappSettings'] = (input) => this.put('/platform/settings/whatsapp', input);
  testWhatsapp: ApiClient['testWhatsapp'] = (to) => this.post('/platform/settings/whatsapp/test', to ? { to } : {});
  getBillingSummary: ApiClient['getBillingSummary'] = () => this.get('/platform/billing/summary');
  listInvoices: ApiClient['listInvoices'] = (filter = {}) => {
    const q = new URLSearchParams();
    if (filter.status?.length) q.set('status', filter.status.join(','));
    if (filter.overdue !== undefined) q.set('overdue', String(filter.overdue));
    if (filter.tenantId) q.set('tenantId', filter.tenantId);
    if (filter.limit) q.set('limit', String(filter.limit));
    if (filter.offset) q.set('offset', String(filter.offset));
    return this.get(`/platform/invoices${q.size ? `?${q}` : ''}`);
  };
  markInvoicePaid: ApiClient['markInvoicePaid'] = (id, input) => this.post(`/platform/invoices/${id}/mark-paid`, input ?? {});

  // --- Portal de pago y comprobantes por confirmar ----------------------------------------
  getPaymentPortal: ApiClient['getPaymentPortal'] = () => this.get('/billing');
  submitPaymentProof: ApiClient['submitPaymentProof'] = (invoiceId, file, input) => {
    const form = new FormData();
    form.append('amount', String(input.amount));
    form.append('paidOn', input.paidOn);
    if (input.reference) form.append('reference', input.reference);
    if (input.notes) form.append('notes', input.notes);
    form.append('file', file, file.name || 'comprobante');
    return this.request('POST', `/billing/invoices/${invoiceId}/proofs`, form);
  };
  cancelPaymentProof: ApiClient['cancelPaymentProof'] = (id) => this.post(`/billing/proofs/${id}/cancel`);
  paymentProofFileUrl: ApiClient['paymentProofFileUrl'] = async (id, scope = 'tenant') => {
    const { url } = await this.get<{ url: string }>(scope === 'platform' ? `/platform/payment-proofs/${id}/file` : `/billing/proofs/${id}/file`);
    return url;
  };
  listPaymentProofs: ApiClient['listPaymentProofs'] = (filter = {}) => {
    const q = new URLSearchParams();
    if (filter.status) q.set('status', filter.status);
    if (filter.tenantId) q.set('tenantId', filter.tenantId);
    if (filter.limit) q.set('limit', String(filter.limit));
    if (filter.offset) q.set('offset', String(filter.offset));
    return this.get(`/platform/payment-proofs?${q}`);
  };
  confirmPaymentProof: ApiClient['confirmPaymentProof'] = (id, input) => this.post(`/platform/payment-proofs/${id}/confirm`, input ?? {});
  rejectPaymentProof: ApiClient['rejectPaymentProof'] = (id, reason) => this.post(`/platform/payment-proofs/${id}/reject`, { reason });
  getBankTransferSettings: ApiClient['getBankTransferSettings'] = () => this.get('/platform/settings/bank-transfer');
  saveBankTransferSettings: ApiClient['saveBankTransferSettings'] = (input) => this.put('/platform/settings/bank-transfer', input);
  linkVehicleGps: ApiClient['linkVehicleGps'] = (vehicleId, link) => this.put(`/vehicles/${vehicleId}/gps-link`, link);
  listGpsIntegrations: ApiClient['listGpsIntegrations'] = () => this.get('/integrations/gps');
  connectGpsIntegration: ApiClient['connectGpsIntegration'] = (input) => this.post('/integrations/gps', input);
  testGpsIntegration: ApiClient['testGpsIntegration'] = (id) => this.post(`/integrations/gps/${id}/test`);
  disconnectGpsIntegration: ApiClient['disconnectGpsIntegration'] = (id) => this.del(`/integrations/gps/${id}`);
  listGpsDevices: ApiClient['listGpsDevices'] = (id) => this.get(`/integrations/gps/${id}/devices`);
  autoLinkGps: ApiClient['autoLinkGps'] = (id) => this.post(`/integrations/gps/${id}/auto-link`);
  downloadSubmissionPhotos: ApiClient['downloadSubmissionPhotos'] = (id) =>
    this.request<Blob>('GET', `/checklist-submissions/${id}/photos.zip`, undefined, { blob: true });
  createTenant: ApiClient['createTenant'] = (input) => this.post('/platform/tenants', input);
  updateTenant: ApiClient['updateTenant'] = (id, patch) => this.patch(`/platform/tenants/${id}`, patch);
  setTenantStatus: ApiClient['setTenantStatus'] = (id, status, reason) => this.post(`/platform/tenants/${id}/status`, { status, reason });

  // --- Empresa --------------------------------------------------------------------------------
  getTenant: ApiClient['getTenant'] = () => this.get('/tenant');
  updateTenantSettings: ApiClient['updateTenantSettings'] = (input) => this.patch('/tenant', input);
  cancelSubscription: ApiClient['cancelSubscription'] = (reason) => this.post('/tenant/subscription/cancel', { reason });
  resumeSubscription: ApiClient['resumeSubscription'] = () => this.post('/tenant/subscription/resume');
  getDataExport: ApiClient['getDataExport'] = () => this.get('/tenant/data-export');
  listUsers: ApiClient['listUsers'] = () => this.get('/users');
  createUser: ApiClient['createUser'] = (input) => this.post('/users', input);
  updateUser: ApiClient['updateUser'] = (id, patch) => this.patch(`/users/${id}`, patch);
  listSubstitutions: ApiClient['listSubstitutions'] = () => this.get('/substitutions');
  createSubstitution: ApiClient['createSubstitution'] = (input) => this.post('/substitutions', input);
  cancelSubstitution: ApiClient['cancelSubstitution'] = (id) => this.post(`/substitutions/${id}/cancel`);
  updateSubstitution: ApiClient['updateSubstitution'] = (id, input) => this.patch(`/substitutions/${id}`, input);
  listAuditLogs: ApiClient['listAuditLogs'] = (filter = {}) => {
    const q = new URLSearchParams();
    if (filter.entityType) q.set('entityType', filter.entityType);
    if (filter.entityId) q.set('entityId', filter.entityId);
    if (filter.limit) q.set('limit', String(filter.limit));
    return this.get(`/audit-logs${q.size ? `?${q}` : ''}`);
  };
  listVehicles: ApiClient['listVehicles'] = () => this.get('/vehicles');
  createVehicle: ApiClient['createVehicle'] = (input) => this.post('/vehicles', input);
  updateVehicle: ApiClient['updateVehicle'] = (id, patch) => this.patch(`/vehicles/${id}`, patch);
  archiveVehicle: ApiClient['archiveVehicle'] = (id) => this.del(`/vehicles/${id}`);
  getVehicleOperatingDates: ApiClient['getVehicleOperatingDates'] = (id) => this.get(`/vehicles/${id}/operating-dates`);
  importOperatingDates: ApiClient['importOperatingDates'] = (input) => this.post('/vehicles/operating-dates/import', input);
  listVehicleGroups: ApiClient['listVehicleGroups'] = () => this.get('/vehicle-groups');
  createVehicleGroup: ApiClient['createVehicleGroup'] = (input) => this.post('/vehicle-groups', input);
  updateVehicleGroup: ApiClient['updateVehicleGroup'] = (id, patch) => this.patch(`/vehicle-groups/${id}`, patch);
  archiveVehicleGroup: ApiClient['archiveVehicleGroup'] = (id) => this.del(`/vehicle-groups/${id}`);
  addVehiclesToGroup: ApiClient['addVehiclesToGroup'] = (id, vehicleIds) => this.post(`/vehicle-groups/${id}/vehicles`, { vehicleIds });
  listAssignments: ApiClient['listAssignments'] = () => this.get('/assignments?active=true');
  assignVehicle: ApiClient['assignVehicle'] = (input) => this.post('/assignments', input);
  unassignVehicle: ApiClient['unassignVehicle'] = (id) => this.del(`/assignments/${id}`);
  listTemplates: ApiClient['listTemplates'] = (scope) => this.get(`/checklist-templates?scope=${scope}`);
  getTemplate: ApiClient['getTemplate'] = (id) => this.get(`/checklist-templates/${id}`);
  createTemplate: ApiClient['createTemplate'] = (input) => this.post('/checklist-templates', input);
  updateTemplate: ApiClient['updateTemplate'] = (id, input) => this.patch(`/checklist-templates/${id}`, input);
  cloneTemplate: ApiClient['cloneTemplate'] = (id) => this.post(`/checklist-templates/${id}/clone`);
  publishTemplate: ApiClient['publishTemplate'] = (id) => this.post(`/checklist-templates/${id}/publish`);
  archiveTemplate: ApiClient['archiveTemplate'] = (id) => this.post(`/checklist-templates/${id}/archive`);
  getPendingApprovals: ApiClient['getPendingApprovals'] = () => this.get('/approvals/pending');
  getCompanyKpis: ApiClient['getCompanyKpis'] = () => this.get('/dashboard/company');
  listAlerts: ApiClient['listAlerts'] = (filter) => {
    const qs = filter?.status?.length ? `?status=${filter.status.join(',')}` : '';
    return this.get(`/alerts${qs}`);
  };
  updateAlert: ApiClient['updateAlert'] = (id, input) => this.patch(`/alerts/${id}`, input);
  listSubmissions: ApiClient['listSubmissions'] = (filter = {}) => {
    const qs = new URLSearchParams();
    if (filter.vehicleId) qs.set('vehicleId', filter.vehicleId);
    if (filter.driverId) qs.set('driverId', filter.driverId);
    if (filter.mine) qs.set('mine', 'true');
    if (filter.limit) qs.set('limit', String(filter.limit));
    const q = qs.toString();
    return this.get(`/checklist-submissions${q ? `?${q}` : ''}`);
  };

  // --- Facturas de gastos -------------------------------------------------------------------------
  uploadExpense: ApiClient['uploadExpense'] = (file, input) => {
    const form = new FormData();
    form.append('category', input.category);
    if (input.category === 'OTHER' && input.categoryDetail) form.append('categoryDetail', input.categoryDetail);
    if (input.vehicleId) form.append('vehicleId', input.vehicleId);
    else if (input.groupId) form.append('groupId', input.groupId);
    if (input.notes) form.append('notes', input.notes);
    form.append('file', file, file.name || 'factura.pdf');
    return this.request('POST', '/expenses', form);
  };
  listExpenses: ApiClient['listExpenses'] = (filter = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filter)) if (v) q.set(k, String(v));
    return this.get(`/expenses${q.size ? `?${q}` : ''}`);
  };
  getExpenseSummary: ApiClient['getExpenseSummary'] = (opts = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(opts)) if (v) q.set(k, String(v));
    return this.get(`/expenses/summary${q.size ? `?${q}` : ''}`);
  };
  updateExpense: ApiClient['updateExpense'] = (id, patch) => this.patch(`/expenses/${id}`, patch);
  approveExpense: ApiClient['approveExpense'] = (id, patch = {}) => this.request('POST', `/expenses/${id}/approve`, patch);
  rejectExpense: ApiClient['rejectExpense'] = (id, reason) => this.request('POST', `/expenses/${id}/reject`, { reason });
  listExpenseDrivers: ApiClient['listExpenseDrivers'] = () => this.get('/expenses/drivers');
  setExpenseDriverAccess: ApiClient['setExpenseDriverAccess'] = (id, enabled) => this.request('PUT', `/expenses/drivers/${id}`, { enabled });
  getErut: ApiClient['getErut'] = () => this.get('/erut');
  uploadErut: ApiClient['uploadErut'] = (file, userId) => {
    const form = new FormData();
    if (userId) form.append('userId', userId);
    form.append('file', file);
    return this.request('POST', '/erut', form);
  };
  deleteErut: ApiClient['deleteErut'] = (userId) => this.del(`/erut/${userId}`);
  deleteExpense: ApiClient['deleteExpense'] = (id) => this.del(`/expenses/${id}`);
  downloadExpensesZip: ApiClient['downloadExpensesZip'] = (month, uploadedById, groupId) =>
    this.request<Blob>('GET', `/expenses/export.zip?month=${month}${uploadedById ? `&uploadedById=${uploadedById}` : ''}${groupId ? `&groupId=${groupId}` : ''}`, undefined, { blob: true });

  // --- Renovación de documentos ---------------------------------------------------------------
  listRenewals: ApiClient['listRenewals'] = (filter = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filter)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
    return this.get(`/document-renewals${q.size ? `?${q}` : ''}`);
  };
  getRenewal: ApiClient['getRenewal'] = (id) => this.get(`/document-renewals/${id}`);
  createRenewal: ApiClient['createRenewal'] = (input) => this.post('/document-renewals', input);
  approveRenewal: ApiClient['approveRenewal'] = (id, input = {}) => this.post(`/document-renewals/${id}/approve`, input);
  rejectRenewal: ApiClient['rejectRenewal'] = (id, reason) => this.post(`/document-renewals/${id}/reject`, { reason });
  cancelRenewal: ApiClient['cancelRenewal'] = (id) => this.post(`/document-renewals/${id}/cancel`);

  // --- Vacaciones y licencias médicas ---------------------------------------------------------
  listLeaves: ApiClient['listLeaves'] = (filter = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filter)) if (v !== undefined && v !== null && v !== '' && v !== false) q.set(k, String(v));
    return this.get(`/leave-requests${q.size ? `?${q}` : ''}`);
  };
  getLeave: ApiClient['getLeave'] = (id) => this.get(`/leave-requests/${id}`);
  extractLeave: ApiClient['extractLeave'] = (fileKey) => this.post('/leave-requests/extract', { fileKey });
  createLeave: ApiClient['createLeave'] = (input) => this.post('/leave-requests', input);
  approveLeave: ApiClient['approveLeave'] = (id, input = {}) => this.post(`/leave-requests/${id}/approve`, input);
  rejectLeave: ApiClient['rejectLeave'] = (id, reason) => this.post(`/leave-requests/${id}/reject`, { reason });
  cancelLeave: ApiClient['cancelLeave'] = (id) => this.post(`/leave-requests/${id}/cancel`);

  // --- Historial de mantenciones --------------------------------------------------------------
  listMaintenances: ApiClient['listMaintenances'] = (filter = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filter)) if (v !== undefined && v !== null && v !== '' && v !== false) q.set(k, String(v));
    return this.get(`/maintenances${q.size ? `?${q}` : ''}`);
  };
  getMaintenance: ApiClient['getMaintenance'] = (id) => this.get(`/maintenances/${id}`);
  openMaintenance: ApiClient['openMaintenance'] = (input) => this.post('/maintenances', input);
  registerMaintenance: ApiClient['registerMaintenance'] = (input) => this.post('/maintenances', input);
  completeMaintenance: ApiClient['completeMaintenance'] = (id, input) => this.post(`/maintenances/${id}/complete`, input);
  cancelMaintenance: ApiClient['cancelMaintenance'] = (id) => this.post(`/maintenances/${id}/cancel`);
  requestMaintenanceChange: ApiClient['requestMaintenanceChange'] = (id, input) => this.post(`/maintenances/${id}/changes`, input);
  approveMaintenanceChange: ApiClient['approveMaintenanceChange'] = (id, changeId, note) => this.post(`/maintenances/${id}/changes/${changeId}/approve`, { note: note ?? null });
  rejectMaintenanceChange: ApiClient['rejectMaintenanceChange'] = (id, changeId, note) => this.post(`/maintenances/${id}/changes/${changeId}/reject`, { note });
  getVehicleHistory: ApiClient['getVehicleHistory'] = (vehicleId, range = {}) => {
    const q = new URLSearchParams();
    if (range.from) q.set('from', range.from);
    if (range.to) q.set('to', range.to);
    return this.get(`/vehicles/${vehicleId}/history${q.size ? `?${q}` : ''}`);
  };
  getReporting: ApiClient['getReporting'] = () => this.get('/tenant/reporting');
  createApiKey: ApiClient['createApiKey'] = (input) => this.post('/tenant/reporting/keys', input);
  revokeApiKey: ApiClient['revokeApiKey'] = (id) => this.del(`/tenant/reporting/keys/${id}`);

  // --- Evaluación de conductores --------------------------------------------------------------
  private query(filter: object = {}) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filter)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
    return q.size ? `?${q}` : '';
  }
  getDriverScoring: ApiClient['getDriverScoring'] = (filter) => this.get(`/driver-scoring${this.query(filter)}`);
  getDriverScoringSettings: ApiClient['getDriverScoringSettings'] = () => this.get('/driver-scoring/settings');
  updateDriverScoringSettings: ApiClient['updateDriverScoringSettings'] = (rules) => this.put('/driver-scoring/settings', rules);
  getDriverScore: ApiClient['getDriverScore'] = (id, filter) => this.get(`/driver-scoring/drivers/${id}${this.query(filter)}`);
  listDrivingEvents: ApiClient['listDrivingEvents'] = (filter) => this.get(`/driver-scoring/events${this.query(filter)}`);
  updateDrivingEvent: ApiClient['updateDrivingEvent'] = (id, patch) => this.patch(`/driver-scoring/events/${id}`, patch);
  listFines: ApiClient['listFines'] = (filter) => this.get(`/driver-scoring/fines${this.query(filter)}`);
  suggestFineDriver: ApiClient['suggestFineDriver'] = (vehicleId, at) => this.get(`/driver-scoring/fines/suggest-driver${this.query({ vehicleId, at })}`);
  createFine: ApiClient['createFine'] = (input) => this.post('/driver-scoring/fines', input);
  updateFine: ApiClient['updateFine'] = (id, patch) => this.patch(`/driver-scoring/fines/${id}`, patch);

  getKpiCatalog: ApiClient['getKpiCatalog'] = () => this.get('/kpis/catalog');
  listKpiDefinitions: ApiClient['listKpiDefinitions'] = () => this.get('/kpis/definitions');
  createKpiDefinition: ApiClient['createKpiDefinition'] = (input) => this.post('/kpis/definitions', input);
  updateKpiDefinition: ApiClient['updateKpiDefinition'] = (id, patch) => this.patch(`/kpis/definitions/${id}`, patch);
  archiveKpiDefinition: ApiClient['archiveKpiDefinition'] = (id) => this.del(`/kpis/definitions/${id}`);
  assignKpi: ApiClient['assignKpi'] = (id, input) => this.post(`/kpis/definitions/${id}/assignments`, input);
  updateKpiAssignment: ApiClient['updateKpiAssignment'] = (id, patch) => this.patch(`/kpis/assignments/${id}`, patch);
  unassignKpi: ApiClient['unassignKpi'] = (id) => this.del(`/kpis/assignments/${id}`);
  getKpiResults: ApiClient['getKpiResults'] = (filter) => this.get(`/kpis/results${this.query(filter)}`);
  getKpiBreakdown: ApiClient['getKpiBreakdown'] = (filter) => this.get(`/kpis/breakdown${this.query(filter)}`);
  sendSummaryTest: ApiClient['sendSummaryTest'] = (frequency) => this.post('/tenant/summary/test', { frequency });
  getKpiHistory: ApiClient['getKpiHistory'] = (id, filter) => this.get(`/kpis/assignments/${id}/history${this.query(filter)}`);
  getKpiDashboard: ApiClient['getKpiDashboard'] = () => this.get('/kpis/dashboard');
  saveKpiDashboard: ApiClient['saveKpiDashboard'] = (widgets) => this.put('/kpis/dashboard', { widgets });
  resetKpiDashboard: ApiClient['resetKpiDashboard'] = () => this.del('/kpis/dashboard');
  getSupervisorKpiDashboard: ApiClient['getSupervisorKpiDashboard'] = (id) => this.get(`/kpis/dashboards/${id}`);
  saveSupervisorKpiDashboard: ApiClient['saveSupervisorKpiDashboard'] = (id, input) => this.put(`/kpis/dashboards/${id}`, input);

  // --- Trabajador -------------------------------------------------------------------------------
  getWorkerHome: ApiClient['getWorkerHome'] = () => this.get('/dashboard/worker');
  submitChecklist: ApiClient['submitChecklist'] = (input) => this.post('/checklist-submissions', input);
  endTrip: ApiClient['endTrip'] = ({ tripId, ...body }) => this.post(`/trips/${tripId}/end`, body);
  reportIncident: ApiClient['reportIncident'] = (input) => this.post('/alerts/incidents', input);

  // --- Archivos y geo ------------------------------------------------------------------------------
  uploadFile: ApiClient['uploadFile'] = (file, kind) => {
    const form = new FormData();
    form.append('kind', kind);
    form.append('file', file, kind === 'SIGNATURE' ? 'signature.png' : kind === 'DOCUMENT' ? (file.type === 'application/pdf' ? 'document.pdf' : 'document.jpg') : 'photo.jpg');
    return this.request('POST', '/uploads', form);
  };
  fileUrl: ApiClient['fileUrl'] = async (key) => {
    const { url } = await this.get<{ url: string }>(`/uploads/${encodeURIComponent(key)}/url`);
    return url;
  };
  reverseGeocode: ApiClient['reverseGeocode'] = async (latitude, longitude) => {
    try {
      const { address } = await this.get<{ address: string | null }>(`/geo/reverse?lat=${latitude}&lng=${longitude}`);
      return address;
    } catch {
      return null;
    }
  };
}
