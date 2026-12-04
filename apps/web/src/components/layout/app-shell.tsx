import { AlertTriangle, Award, BarChart3, Building2, CalendarClock, CalendarHeart, ClipboardCheck, ClipboardList, CreditCard, FileBadge, FileSearch, Gauge, IdCard, History, LifeBuoy, LogOut, Mail, Map, Menu, Receipt, Satellite, Settings, SlidersHorizontal, Target, Truck, UserCog, Users, Users2, Wallet, Wrench, X, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, NavLink, Outlet, useLocation } from 'react-router';
import { useAuth, useSession } from '@/auth/auth-context';
import { ApprovalsBadge, PendingApprovalsProvider, useApprovalsMenuHint } from '@/components/approvals/pending-approvals';
import { Logo } from '@/components/domain/logo';
import { Button } from '@/components/ui/button';
import { api, hasFeature, type AuthSession, type PlatformPermission, type ProFeature, type SubadminPermission, type UserRole } from '@/lib/api';
import { daysUntil, formatDate, fullName } from '@/lib/format';
import { cn } from '@/lib/utils';
import { LegalFooter } from './footer';
import { SyncStatusBar } from './sync-status';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  roles: UserRole[];
  permission?: SubadminPermission;
  /** Staff de la plataforma: privilegio que necesita para ver el ítem. */
  platform?: PlatformPermission;
  end?: boolean;
  /** Función Pro que la empresa debe tener (plan o activada por el dueño). */
  feature?: ProFeature;
  /** Se muestra solo si se cumple (p. ej. pestaña habilitada por el gerente). */
  when?: (s: AuthSession) => boolean;
}

/** Portal de pago: con la empresa suspendida es lo único que ve su Admin. */
const BILLING_PATH = '/company/billing';
const erutOn = (s: AuthSession) => !!s.tenant?.settings.erutEnabled;

/** Web de Roadsafe GPS (Traccar) cuando Control Flota funciona como sus módulos de empresa. */
const TRACCAR_URL = import.meta.env.VITE_TRACCAR_URL as string | undefined;

const NAV: NavItem[] = [
  { to: '/platform', label: 'nav.dashboard', icon: Gauge, roles: ['SUPERADMIN', 'STAFF'], platform: 'tenants.view', end: true },
  { to: '/platform/tenants', label: 'nav.tenants', icon: Building2, roles: ['SUPERADMIN', 'STAFF'], platform: 'tenants.view' },
  { to: '/platform/billing', label: 'nav.billing', icon: Receipt, roles: ['SUPERADMIN', 'STAFF'], platform: 'billing.view' },
  { to: '/support', label: 'ops.nav.tickets', icon: LifeBuoy, roles: ['SUPERADMIN', 'STAFF'] },
  { to: '/platform/team', label: 'ops.nav.team', icon: Users2, roles: ['SUPERADMIN'] },
  { to: '/platform/templates', label: 'nav.globalTemplates', icon: ClipboardList, roles: ['SUPERADMIN'] },
  { to: '/platform/settings', label: 'nav.messaging', icon: Mail, roles: ['SUPERADMIN'] },
  { to: '/company', label: 'nav.dashboard', icon: Gauge, roles: ['ADMIN', 'SUBADMIN'], end: true, permission: 'dashboard.view' },
  { to: '/company/kpis', label: 'kpis.nav', icon: Target, roles: ['ADMIN'] },
  { to: '/company/kpis', label: 'kpis.navOwn', icon: Target, roles: ['SUBADMIN'] },
  { to: '/company/alerts', label: 'nav.alerts', icon: AlertTriangle, roles: ['ADMIN', 'SUBADMIN'], permission: 'alerts.manage' },
  { to: '/company/fleet', label: 'nav.fleet', icon: Truck, roles: ['ADMIN', 'SUBADMIN'] },
  { to: '/company/maintenance', label: 'maintenance.nav', icon: Wrench, roles: ['ADMIN', 'SUBADMIN'], feature: 'maintenance' },
  { to: '/company/assignments', label: 'nav.assignments', icon: UserCog, roles: ['ADMIN', 'SUBADMIN'] },
  { to: '/company/users', label: 'nav.users', icon: Users, roles: ['ADMIN', 'SUBADMIN'], permission: 'users.write' },
  { to: '/company/leaves', label: 'leaves.nav', icon: CalendarHeart, roles: ['ADMIN', 'SUBADMIN'] },
  { to: '/company/vacations', label: 'nav.vacations', icon: CalendarClock, roles: ['ADMIN'] },
  { to: '/company/templates', label: 'nav.templates', icon: ClipboardList, roles: ['ADMIN', 'SUBADMIN'], permission: 'templates.write', feature: 'checklists' },
  { to: '/company/documents', label: 'documents.nav', icon: FileBadge, roles: ['ADMIN', 'SUBADMIN'], feature: 'documents' },
  { to: '/company/expenses', label: 'expenses.nav', icon: Wallet, roles: ['ADMIN', 'SUBADMIN'], feature: 'expenses' },
  { to: '/company/erut', label: 'erut.nav', icon: IdCard, roles: ['ADMIN'], feature: 'expenses' },
  { to: '/company/erut', label: 'erut.nav', icon: IdCard, roles: ['SUBADMIN'], when: erutOn, feature: 'expenses' },
  { to: '/company/driver-scoring', label: 'scoring.nav', icon: Award, roles: ['ADMIN', 'SUBADMIN'], permission: 'drivers.scoring', feature: 'driver_scoring' },
  { to: '/company/power-bi', label: 'reporting.nav', icon: BarChart3, roles: ['SUBADMIN'], permission: 'reporting.connect', feature: 'powerbi' },
  { to: '/company/audit', label: 'nav.audit', icon: FileSearch, roles: ['ADMIN', 'SUBADMIN'], permission: 'submissions.view' },
  { to: '/company/integrations', label: 'nav.integrations', icon: Satellite, roles: ['ADMIN'], feature: 'gps' },
  { to: '/company/settings', label: 'nav.settings', icon: Settings, roles: ['ADMIN'] },
  { to: BILLING_PATH, label: 'payments.nav', icon: CreditCard, roles: ['ADMIN'] },
  { to: '/driver', label: 'nav.home', icon: ClipboardCheck, roles: ['WORKER'], end: true },
  { to: '/driver/history', label: 'nav.history', icon: History, roles: ['WORKER'] },
  { to: '/driver/leaves', label: 'leaves.nav', icon: CalendarHeart, roles: ['WORKER'] },
  { to: '/driver/expenses', label: 'rendicion.driverNav', icon: Wallet, roles: ['WORKER'], when: (s) => !!s.user.expensesEnabled, feature: 'expenses' },
  { to: '/driver/erut', label: 'erut.nav', icon: IdCard, roles: ['WORKER'], when: erutOn, feature: 'expenses' },
  { to: '/support', label: 'ops.nav.support', icon: LifeBuoy, roles: ['ADMIN', 'SUBADMIN'] },
  { to: '/preferences', label: 'nav.preferences', icon: SlidersHorizontal, roles: ['SUPERADMIN', 'STAFF', 'ADMIN', 'SUBADMIN', 'WORKER'] },
];

/**
 * Estructura de la app autenticada: enlace "saltar al contenido", navegación lateral (cajón
 * en móvil, con Escape para cerrar y foco gestionado), franja de sincronización y pie legal.
 */
export function AppShell() {
  return (
    <PendingApprovalsProvider>
      <Shell />
    </PendingApprovalsProvider>
  );
}

function Shell() {
  const { t, i18n } = useTranslation();
  const { logout, can, canPlatform } = useAuth();
  const session = useSession();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const approvalsHint = useApprovalsMenuHint();

  const suspended = session.tenant?.status === 'SUSPENDED';
  const items = NAV.filter(
    (i) => (suspended ? i.to === BILLING_PATH : true),
  ).filter(
    (i) =>
      i.roles.includes(session.user.role) &&
      (!i.permission || session.user.role !== 'SUBADMIN' || can(i.permission)) &&
      (!i.platform || session.user.role !== 'STAFF' || canPlatform(i.platform)) &&
      (!i.when || i.when(session)) &&
      (!i.feature || hasFeature(session.tenant, i.feature)),
  );
  // Demo: días que quedan (aviso permanente para la empresa cliente).
  const demoEnds = session.tenant?.status === 'TRIAL' ? session.tenant.trialEndsAt : null;
  const demoLeft = demoEnds ? Math.max(0, daysUntil(demoEnds)) : null;

  // Al navegar: cerrar el cajón y mover el foco al contenido (anuncia la nueva página)
  const firstRender = useRef(true);
  useEffect(() => {
    setMenuOpen(false);
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    mainRef.current?.focus();
  }, [location.pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const desktop = window.matchMedia('(min-width: 64rem)');
    const onResize = () => desktop.matches && setMenuOpen(false);
    desktop.addEventListener('change', onResize);
    return () => desktop.removeEventListener('change', onResize);
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        menuButton.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  const nav = (
    <nav aria-label={t('nav.main')} className="flex-1 overflow-y-auto overscroll-contain px-3 py-4">
      <ul className="flex flex-col gap-1">
        {TRACCAR_URL && session.user.traccarLinked ? (
          <li>
            <a
              href={TRACCAR_URL}
              className="flex min-h-11 items-center gap-3 rounded-md px-3 font-semibold no-underline text-on-asphalt-muted hover:bg-asphalt-3 hover:text-on-asphalt"
            >
              <Map aria-hidden="true" className="size-5" />
              {t('nav.backToMap')}
            </a>
          </li>
        ) : null}
        {items.map(({ to, label, icon: Icon, end }) => (
          <li key={`${to}-${label}`}>
            <NavLink
              to={to}
              end={end}
              className={({ isActive }) =>
                cn(
                  'flex min-h-11 items-center gap-3 rounded-md px-3 font-semibold no-underline text-on-asphalt-muted hover:bg-asphalt-3 hover:text-on-asphalt',
                  isActive && 'bg-asphalt-3 text-on-asphalt shadow-[inset_4px_0_0_var(--color-signal)]',
                )
              }
            >
              <Icon aria-hidden="true" className="size-5" />
              {t(label as 'nav.dashboard')}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );

  // Pie compacto: una sola fila con la persona (enlace a Preferencias, donde se cambia el
  // idioma) y Cerrar sesión como botón de ícono. Así la navegación conserva el alto.
  const userName = fullName(session.user);
  const roleLine = [t(`enums.role.${session.user.role}`), session.tenant?.name].filter(Boolean).join(' · ');
  const initials = userName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
  const sidebarBottom = (
    <div className="flex items-center gap-2 border-t border-asphalt-3 bg-asphalt-2 px-3 py-2">
      <Link
        to="/preferences"
        title={`${userName} · ${roleLine}`}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-1 no-underline text-on-asphalt hover:bg-asphalt-3"
      >
        <span
          aria-hidden="true"
          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-signal text-sm font-bold text-on-signal"
        >
          {initials}
        </span>
        <span className="min-w-0 leading-tight">
          <span className="sr-only">{t('common.signedInAs', { name: '' })}</span>
          <span className="block truncate text-sm font-semibold">{userName}</span>
          <span className="block truncate text-xs text-on-asphalt-muted">{roleLine}</span>
        </span>
      </Link>
      <ApprovalsBadge onNavigate={() => setMenuOpen(false)} />
      <Button
        variant="nav"
        size="icon"
        className="shrink-0"
        aria-label={t('common.logout')}
        title={t('common.logout')}
        onClick={() => void logout()}
      >
        <LogOut aria-hidden="true" />
      </Button>
    </div>
  );

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[17rem_1fr]">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-md focus:bg-signal focus:px-4 focus:py-3 focus:font-bold focus:text-on-signal"
      >
        {t('common.skipToContent')}
      </a>

      {/* Barra superior móvil */}
      <header className="sticky top-0 z-30 flex items-center justify-between bg-asphalt px-4 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))] on-dark lg:hidden">
        <Logo onDark />
        <Button
          ref={menuButton}
          variant="nav"
          size="icon"
          aria-expanded={menuOpen}
          aria-controls="app-sidebar"
          aria-label={menuOpen ? t('common.closeMenu') : (approvalsHint ?? t('common.openMenu'))}
          onClick={() => setMenuOpen((o) => !o)}
          className="relative"
        >
          {menuOpen ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
          {!menuOpen && approvalsHint ? (
            <span aria-hidden="true" data-testid="approvals-menu-dot" className="absolute right-1.5 top-1.5 size-2.5 rounded-full bg-danger ring-2 ring-asphalt" />
          ) : null}
        </Button>
      </header>

      {/* Lateral (fijo en escritorio, cajón en móvil) */}
      <aside
        id="app-sidebar"
        className={cn(
          'on-dark fixed inset-y-0 left-0 z-40 flex w-72 flex-col bg-asphalt pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-on-asphalt transition-transform lg:sticky lg:top-0 lg:h-dvh lg:w-auto lg:translate-x-0',
          menuOpen ? 'translate-x-0' : '-translate-x-full invisible lg:visible',
        )}
      >
        <div className="hidden px-5 py-5 lg:block">
          <Logo onDark />
        </div>
        <div className="hazard-stripes h-1.5" aria-hidden="true" />
        {nav}
        {sidebarBottom}
      </aside>
      {menuOpen ? <div className="fixed inset-0 z-30 bg-asphalt/60 lg:hidden" aria-hidden="true" onClick={() => setMenuOpen(false)} /> : null}

      {/* Con el cajón móvil abierto, el resto queda inerte: Tab no se escapa detrás del menú */}
      <div className="flex min-w-0 flex-col" inert={menuOpen || undefined}>
        <SyncStatusBar />
        <main id="main" ref={mainRef} tabIndex={-1} className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 outline-none sm:px-6 lg:py-10">
          {api.mode === 'mock' ? (
            <p className="-mt-2 mb-4 rounded-md bg-sunken px-3 py-1 text-center text-xs text-ink-muted lg:-mt-6">{t('common.demoMode')}</p>
          ) : null}
          {demoEnds && demoLeft !== null ? (
            <div role="status" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border-2 border-info bg-info-soft px-4 py-3 text-sm">
              <p className="font-semibold">
                {demoLeft === 0 ? t('ops.demoBannerZero') : t('ops.demoBanner', { count: demoLeft, date: formatDate(demoEnds, i18n.language) })}
              </p>
              {session.user.role !== 'WORKER' ? <Link to="/support" className="font-semibold">{t('ops.demoBannerCta')}</Link> : null}
            </div>
          ) : null}
          {session.access?.coveringFor.length ? (
            <div role="status" className="mb-5 flex items-start gap-3 rounded-lg border-2 border-signal bg-signal/15 px-4 py-3 text-sm">
              <CalendarClock aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
              <p>
                {session.access.coveringFor.map((c) => (
                  <span key={c.substitutionId} className="block">
                    {t(c.kind === 'MEDICAL_LEAVE' ? 'vacations.coveringBannerMedical' : 'vacations.coveringBanner', { name: c.name, date: formatDate(c.endsOn, i18n.language) })}
                  </span>
                ))}
              </p>
            </div>
          ) : null}
          {suspended && location.pathname !== BILLING_PATH ? <Navigate to={BILLING_PATH} replace /> : <Outlet />}
        </main>
        <div className="mx-auto w-full max-w-6xl border-t border-line px-4 py-5 pb-28 sm:px-6 lg:pb-6">
          <LegalFooter />
        </div>
      </div>
    </div>
  );
}
