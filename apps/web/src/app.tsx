import { lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router';
import { AuthProvider } from '@/auth/auth-context';
import { HomeRedirect, RequireAuth, RequireRole } from '@/auth/guards';
import { ConsentProvider } from '@/components/consent/consent-context';
import { CookieBanner, CookiePreferencesDialog } from '@/components/consent/cookie-banner';
import { AppShell } from '@/components/layout/app-shell';
import { Spinner } from '@/components/ui/misc';
import { ToastProvider } from '@/components/ui/toast';
import { LoginPage } from '@/pages/auth/login-page';
import { NotFoundPage } from '@/pages/not-found-page';
import type { PlatformPermission, UserRole } from '@/lib/api';

// División de código por área: el conductor no descarga el código del Superadmin y viceversa.
const named = <T extends Record<string, unknown>, K extends keyof T>(loader: () => Promise<T>, key: K) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  lazy(async () => ({ default: (await loader())[key] as React.ComponentType<any> }));

const PlatformDashboardPage = named(() => import('@/pages/platform/platform-dashboard-page'), 'PlatformDashboardPage');
const TenantsPage = named(() => import('@/pages/platform/tenants-page'), 'TenantsPage');
const BillingPage = named(() => import('@/pages/platform/billing-page'), 'BillingPage');
const PlatformSettingsPage = named(() => import('@/pages/platform/platform-settings-page'), 'PlatformSettingsPage');
const TemplatesPage = lazy(async () => ({ default: (await import('@/pages/company/templates-page')).TemplatesPage }));
const TemplateBuilderPage = lazy(async () => ({ default: (await import('@/pages/company/template-builder-page')).TemplateBuilderPage }));
const CompanyDashboardPage = named(() => import('@/pages/company/company-dashboard-page'), 'CompanyDashboardPage');
const AlertsPage = named(() => import('@/pages/company/alerts-page'), 'AlertsPage');
const FleetPage = named(() => import('@/pages/company/fleet-page'), 'FleetPage');
const VehicleHistoryPage = named(() => import('@/pages/company/vehicle-history-page'), 'VehicleHistoryPage');
const MaintenancePage = named(() => import('@/pages/company/maintenance-page'), 'MaintenancePage');
const AssignmentsPage = named(() => import('@/pages/company/assignments-page'), 'AssignmentsPage');
const UsersPage = named(() => import('@/pages/company/users-page'), 'UsersPage');
const AuditPage = named(() => import('@/pages/company/audit-page'), 'AuditPage');
const VacationsPage = named(() => import('@/pages/company/vacations-page'), 'VacationsPage');
const SettingsPage = named(() => import('@/pages/company/settings-page'), 'SettingsPage');
const ExpensesPage = named(() => import('@/pages/company/expenses-page'), 'ExpensesPage');
const DriverScoringPage = named(() => import('@/pages/company/driver-scoring-page'), 'DriverScoringPage');
const ReportingPage = named(() => import('@/pages/company/reporting-page'), 'ReportingPage');
const KpisPage = named(() => import('@/pages/company/kpis-page'), 'KpisPage');
const DocumentsPage = named(() => import('@/pages/company/documents-page'), 'DocumentsPage');
const PaymentsPage = named(() => import('@/pages/company/payments-page'), 'PaymentsPage');
const LeavesPage = named(() => import('@/pages/company/leaves-page'), 'LeavesPage');
const DriverLeavesPage = named(() => import('@/pages/driver/driver-leaves-page'), 'DriverLeavesPage');
const IntegrationsPage = named(() => import('@/pages/company/integrations-page'), 'IntegrationsPage');
const DriverHomePage = named(() => import('@/pages/driver/driver-home-page'), 'DriverHomePage');
const ErutPage = named(() => import('@/pages/company/erut-page'), 'ErutPage');
const DriverExpensesPage = named(() => import('@/pages/driver/driver-expenses-page'), 'DriverExpensesPage');
const DriverHistoryPage = named(() => import('@/pages/driver/driver-history-page'), 'DriverHistoryPage');
const ChecklistRunPage = named(() => import('@/pages/driver/checklist-run-page'), 'ChecklistRunPage');
const StaffPage = named(() => import('@/pages/platform/staff-page'), 'StaffPage');
const SupportPage = named(() => import('@/pages/support/support-page'), 'SupportPage');
const TicketPage = named(() => import('@/pages/support/ticket-page'), 'TicketPage');
const TraccarSsoPage = named(() => import('@/pages/auth/traccar-sso-page'), 'TraccarSsoPage');
const SetupPage = named(() => import('@/pages/auth/setup-page'), 'SetupPage');
const ResetPasswordPage = named(() => import('@/pages/auth/reset-password-page'), 'ResetPasswordPage');
const PreferencesPage = named(() => import('@/pages/account/preferences-page'), 'PreferencesPage');
const LegalPage = named(() => import('@/pages/legal/legal-page'), 'LegalPage');
const LicensesPage = named(() => import('@/pages/legal/licenses-page'), 'LicensesPage');
const UnsubscribePage = named(() => import('@/pages/public/unsubscribe-page'), 'UnsubscribePage');

const company = ['ADMIN', 'SUBADMIN'] as const;
const SUPPORT_ROLES: UserRole[] = ['SUPERADMIN', 'STAFF', 'ADMIN', 'SUBADMIN'];
const guard = (roles: readonly ('SUPERADMIN' | 'ADMIN' | 'SUBADMIN' | 'WORKER')[], el: ReactNode, platform?: PlatformPermission) => (
  <RequireRole roles={[...roles]} platform={platform}>
    {el}
  </RequireRole>
);

export function App() {
  return (
    // Con VITE_BASE_PATH (p. ej. /operacion/ detrás de Roadsafe GPS) las rutas cuelgan de ahí.
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/+$/, '')}>
      <ToastProvider>
        <ConsentProvider>
          <AuthProvider>
            <Suspense fallback={<Spinner className="m-10" />}>
              <Routes>
                <Route path="/login" element={<LoginPage />} />
                <Route path="/unsubscribe" element={<UnsubscribePage />} />
                <Route path="/setup" element={<SetupPage />} />
                <Route path="/sso" element={<TraccarSsoPage />} />
                <Route path="/reset-password" element={<ResetPasswordPage />} />
                <Route path="/legal/licencias" element={<LicensesPage />} />
                <Route path="/legal/:doc" element={<LegalPage />} />
                <Route path="/legal/:doc/:version" element={<LegalPage />} />
                <Route
                  path="/driver/checklist/:vehicleId"
                  element={<RequireAuth>{guard(['WORKER'], <ChecklistRunPage />)}</RequireAuth>}
                />
                <Route
                  element={
                    <RequireAuth>
                      <AppShell />
                    </RequireAuth>
                  }
                >
                  <Route index element={<HomeRedirect />} />
                  <Route path="/platform" element={guard(['SUPERADMIN'], <PlatformDashboardPage />, 'tenants.view')} />
                  <Route path="/platform/tenants" element={guard(['SUPERADMIN'], <TenantsPage />, 'tenants.view')} />
                  <Route path="/platform/billing" element={guard(['SUPERADMIN'], <BillingPage />, 'billing.view')} />
                  <Route path="/platform/team" element={guard(['SUPERADMIN'], <StaffPage />)} />
                  {/* Soporte por tickets: gerente, supervisores y la plataforma (los conductores no). */}
                  <Route path="/support" element={<RequireRole roles={SUPPORT_ROLES}><SupportPage /></RequireRole>} />
                  <Route path="/support/:id" element={<RequireRole roles={SUPPORT_ROLES}><TicketPage /></RequireRole>} />
                  <Route path="/platform/settings" element={guard(['SUPERADMIN'], <PlatformSettingsPage />)} />
                  <Route path="/platform/templates" element={guard(['SUPERADMIN'], <TemplatesPage scope="global" />)} />
                  <Route path="/platform/templates/:id" element={guard(['SUPERADMIN'], <TemplateBuilderPage scope="global" />)} />
                  <Route path="/company" element={guard(company, <CompanyDashboardPage />)} />
                  <Route path="/company/alerts" element={guard(company, <AlertsPage />)} />
                  <Route path="/company/fleet" element={guard(company, <FleetPage />)} />
                  <Route path="/company/fleet/:id/history" element={guard(company, <VehicleHistoryPage />)} />
                  <Route path="/company/maintenance" element={guard(company, <MaintenancePage />)} />
                  <Route path="/company/assignments" element={guard(company, <AssignmentsPage />)} />
                  <Route path="/company/users" element={guard(company, <UsersPage />)} />
                  <Route path="/company/templates" element={guard(company, <TemplatesPage scope="tenant" />)} />
                  <Route path="/company/templates/:id" element={guard(company, <TemplateBuilderPage scope="tenant" />)} />
                  <Route path="/company/audit" element={guard(company, <AuditPage />)} />
                  <Route path="/company/documents" element={guard(company, <DocumentsPage />)} />
                  <Route path="/company/expenses" element={guard(company, <ExpensesPage />)} />
                  <Route path="/company/driver-scoring" element={guard(company, <DriverScoringPage />)} />
                  <Route path="/company/kpis" element={guard(company, <KpisPage />)} />
                  <Route path="/company/leaves" element={guard(company, <LeavesPage />)} />
                  <Route path="/company/power-bi" element={guard(['SUBADMIN'], <ReportingPage />)} />
                  <Route path="/company/vacations" element={guard(['ADMIN'], <VacationsPage />)} />
                  <Route path="/company/integrations" element={guard(['ADMIN'], <IntegrationsPage />)} />
                  <Route path="/company/settings" element={guard(['ADMIN'], <SettingsPage />)} />
                  <Route path="/company/billing" element={guard(['ADMIN'], <PaymentsPage />)} />
                  <Route path="/driver" element={guard(['WORKER'], <DriverHomePage />)} />
                  <Route path="/driver/history" element={guard(['WORKER'], <DriverHistoryPage />)} />
                  <Route path="/driver/leaves" element={guard(['WORKER'], <DriverLeavesPage />)} />
                  <Route path="/driver/expenses" element={guard(['WORKER'], <DriverExpensesPage />)} />
                  <Route path="/driver/erut" element={guard(['WORKER'], <ErutPage />)} />
                  <Route path="/company/erut" element={guard(company, <ErutPage />)} />
                  <Route path="/preferences" element={<PreferencesPage />} />
                  <Route path="*" element={<NotFoundPage />} />
                </Route>
              </Routes>
            </Suspense>
            <CookieBanner />
            <CookiePreferencesDialog />
          </AuthProvider>
        </ConsentProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
