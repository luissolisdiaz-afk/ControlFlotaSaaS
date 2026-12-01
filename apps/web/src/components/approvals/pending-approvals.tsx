import { Bell, CalendarHeart, ChevronRight, FileBadge, Inbox, Wallet, Wrench, type LucideIcon } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useAuth, useSession } from '@/auth/auth-context';
import { api, type ApprovalKind, type PendingApprovals } from '@/lib/api';
import { cn } from '@/lib/utils';

/** Cada cuánto se consulta el conteo mientras la pestaña está visible. */
export const APPROVALS_POLL_MS = 60_000;

/** Dónde se aprueba cada tipo. */
export const APPROVAL_LINKS: Record<ApprovalKind, { to: string; icon: LucideIcon }> = {
  leaves: { to: '/company/leaves', icon: CalendarHeart },
  expenses: { to: '/company/expenses', icon: Wallet },
  renewals: { to: '/company/documents', icon: FileBadge },
  maintenance: { to: '/company/maintenance', icon: Wrench },
};

/** Ancla de la tarjeta "Por aprobar" en el Panel. */
export const APPROVALS_ANCHOR = 'por-aprobar';

/** Páginas donde la persona ya está viendo lo pendiente: al entrar se da por visto lo nuevo. */
const REVIEW_PATHS = ['/company', ...Object.values(APPROVAL_LINKS).map((l) => l.to.split('?')[0]!)];

interface ApprovalsState {
  data: PendingApprovals | null;
  /** Llegó algo después de la primera carga y la persona aún no pasó por el Panel o la lista. */
  hasNew: boolean;
  /** Adónde lleva el aviso: el Panel si lo puede ver; si no, la lista del primer tipo. */
  target: string | null;
  refresh: () => void;
}

const Ctx = createContext<ApprovalsState>({ data: null, hasNew: false, target: null, refresh: () => undefined });

export const usePendingApprovals = () => useContext(Ctx);

/**
 * Consulta GET /approvals/pending al entrar, cada minuto con la pestaña visible, al volver a la
 * pestaña y al cambiar de página (así el conteo baja apenas se aprueba algo). Solo gerente y
 * supervisor; el conductor no la monta.
 */
export function PendingApprovalsProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const { can } = useAuth();
  const { pathname } = useLocation();
  const { t } = useTranslation();
  const role = session.user.role;
  const enabled = (role === 'ADMIN' || role === 'SUBADMIN') && session.tenant?.status !== 'SUSPENDED' && session.tenant?.status !== 'CANCELLED';
  const [data, setData] = useState<PendingApprovals | null>(null);
  const [hasNew, setHasNew] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const last = useRef<number | null>(null);
  const seq = useRef(0);

  const refresh = useCallback(() => {
    if (!enabled) return;
    const mine = ++seq.current;
    api.getPendingApprovals().then(
      (next) => {
        if (mine !== seq.current) return;
        const before = last.current;
        last.current = next.total;
        setData(next);
        if (before !== null && next.total > before) {
          setHasNew(true);
          setAnnouncement(t('approvals.announce', { count: next.total }));
        }
        if (next.total === 0) setHasNew(false);
      },
      // Un fallo de red no debe molestar: se reintenta en la próxima vuelta.
      () => undefined,
    );
  }, [enabled, t]);

  // Al navegar (y al entrar): refrescar; en el Panel o en una lista, lo nuevo queda visto.
  useEffect(() => {
    refresh();
    if (REVIEW_PATHS.includes(pathname)) setHasNew(false);
  }, [pathname, refresh]);

  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, APPROVALS_POLL_MS);
    const onVisible = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, refresh]);

  const canDashboard = role === 'ADMIN' || can('dashboard.view');
  const target = data?.items.length ? (canDashboard ? `/company#${APPROVALS_ANCHOR}` : APPROVAL_LINKS[data.items[0]!.kind].to) : null;
  const value = useMemo(() => ({ data: enabled ? data : null, hasNew: enabled && hasNew, target, refresh }), [enabled, data, hasNew, target, refresh]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {/* Anuncio discreto para lectores de pantalla: solo cuando llega algo nuevo. */}
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
    </Ctx.Provider>
  );
}

/** Insignia junto al nombre en la barra lateral: cuántas solicitudes esperan y si llegó algo nuevo. */
export function ApprovalsBadge({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useTranslation();
  const { data, hasNew, target } = usePendingApprovals();
  if (!data?.total || !target) return null;
  const label = t('approvals.badge', { count: data.total });
  return (
    <Link
      to={target}
      onClick={onNavigate}
      title={label}
      aria-label={hasNew ? `${label} · ${t('approvals.newLabel')}` : label}
      data-testid="approvals-badge"
      className={cn(
        'relative flex size-11 shrink-0 items-center justify-center rounded-md text-on-asphalt no-underline hover:bg-asphalt-3',
        hasNew && 'bg-asphalt-3',
      )}
    >
      <Bell aria-hidden="true" className={cn('size-5', hasNew && 'motion-safe:animate-pulse')} />
      <span
        aria-hidden="true"
        className="absolute right-0.5 top-0.5 flex min-w-5 items-center justify-center rounded-full bg-danger px-1 text-xs font-bold leading-5 text-white ring-2 ring-asphalt-2"
      >
        {data.total > 99 ? '99+' : data.total}
      </span>
    </Link>
  );
}

/** Punto sobre el botón de menú móvil (la barra lateral está oculta en el cajón). */
export function useApprovalsMenuHint(): string | null {
  const { t } = useTranslation();
  const { data } = usePendingApprovals();
  return data?.total ? t('approvals.menuHint') : null;
}

/** Tarjeta "Por aprobar" del Panel: un enlace por tipo con su conteo. No se muestra si no hay nada. */
export function PendingApprovalsCard() {
  const { t } = useTranslation();
  const { data } = usePendingApprovals();
  if (!data?.items.length) return null;
  return (
    <section
      id={APPROVALS_ANCHOR}
      aria-labelledby="approvals-title"
      tabIndex={-1}
      className="mt-4 scroll-mt-24 rounded-lg border-2 border-signal bg-surface px-4 py-3 outline-none"
    >
      <h2 id="approvals-title" className="flex flex-wrap items-center gap-2 font-semibold">
        <Inbox aria-hidden="true" className="size-5" />
        {t('approvals.title')}
        <span className="rounded-full bg-danger px-2 text-sm font-bold text-white">{data.total}</span>
        <span className="text-sm font-normal text-ink-muted">· {t('approvals.hint')}</span>
      </h2>
      <ul className="mt-2 grid gap-2 sm:grid-cols-2">
        {data.items.map(({ kind, count }) => {
          const { to, icon: Icon } = APPROVAL_LINKS[kind];
          return (
            <li key={kind}>
              <Link
                to={to}
                className="flex min-h-11 items-center gap-3 rounded-md border border-line px-3 py-2 font-semibold no-underline hover:bg-sunken"
              >
                <Icon aria-hidden="true" className="size-5 shrink-0" />
                <span className="flex-1">{t(`approvals.kind.${kind}`, { count })}</span>
                <span className="flex items-center text-sm text-ink-muted">
                  {t('approvals.open')}
                  <ChevronRight aria-hidden="true" className="size-4" />
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
