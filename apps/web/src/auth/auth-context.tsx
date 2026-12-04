import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, type AuthSession, type LegalAcceptanceMethod, type PlatformPermission, type SubadminPermission, type Tenant } from '@/lib/api';
import i18n from '@/i18n';

interface AuthState {
  session: AuthSession | null;
  ready: boolean;
  login: (email: string, password: string) => Promise<AuthSession>;
  /** Entra con la sesión de Roadsafe GPS (Traccar). */
  loginWithTraccar: () => Promise<AuthSession>;
  logout: () => Promise<void>;
  acceptPendingLegal: (method: LegalAcceptanceMethod) => Promise<void>;
  setTenant: (tenant: Tenant) => void;
  /** Reemplaza la sesión (primera instalación, cambios en la propia cuenta). */
  setSession: (session: AuthSession | null) => void;
  /** Privilegios de plataforma: el dueño todos; el staff los que le otorgaron. */
  canPlatform: (permission: PlatformPermission) => boolean;
  /** Permisos efectivos: el ADMIN tiene todos; el SUBADMIN los configurados por la empresa. */
  can: (permission: SubadminPermission) => boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .restoreSession()
      .then((s) => alive && setSession(s))
      .catch(() => alive && setSession(null))
      .finally(() => alive && setReady(true));
    const onExpired = () => setSession(null);
    window.addEventListener('cf:session-expired', onExpired);
    return () => {
      alive = false;
      window.removeEventListener('cf:session-expired', onExpired);
    };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const s = await api.login({ email, password });
    // Si el usuario no eligió idioma en este dispositivo, usar el de su perfil
    if (!localStorage.getItem('cf_locale')) await i18n.changeLanguage(s.user.locale);
    setSession(s);
    return s;
  }, []);

  const loginWithTraccar = useCallback(async () => {
    const s = await api.loginWithTraccar();
    if (!localStorage.getItem('cf_locale')) await i18n.changeLanguage(s.user.locale);
    setSession(s);
    return s;
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setSession(null);
    }
  }, []);

  const acceptPendingLegal = useCallback(
    async (method: LegalAcceptanceMethod) => {
      if (!session) return;
      await api.acceptLegalDocuments(session.pendingLegal, method);
      setSession({ ...session, pendingLegal: [] });
    },
    [session],
  );

  const setTenant = useCallback((tenant: Tenant) => setSession((s) => (s ? { ...s, tenant } : s)), []);

  const can = useCallback(
    (permission: SubadminPermission) => {
      if (!session) return false;
      if (session.user.role === 'ADMIN') return true;
      if (session.user.role === 'SUBADMIN') {
        // Efectivos según la API (incluye lo heredado en modo vacaciones).
        const effective = session.access?.permissions ?? session.user.permissions ?? session.tenant?.settings.subadminPermissions ?? [];
        return effective.includes(permission);
      }
      return false;
    },
    [session],
  );

  const canPlatform = useCallback((permission: PlatformPermission) => Boolean(session?.platformPermissions?.includes(permission)), [session]);

  const value = useMemo(
    () => ({ session, ready, login, loginWithTraccar, logout, acceptPendingLegal, setTenant, setSession, can, canPlatform }),
    [session, ready, login, loginWithTraccar, logout, acceptPendingLegal, setTenant, can, canPlatform],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth fuera de AuthProvider');
  return ctx;
}

/** Sesión garantizada (usar solo dentro de rutas protegidas). */
export function useSession(): AuthSession {
  const { session } = useAuth();
  if (!session) throw new Error('Sin sesión');
  return session;
}

export const homePathFor = (role: AuthSession['user']['role'], platformPermissions: readonly PlatformPermission[] = []) =>
  role === 'SUPERADMIN'
    ? '/platform'
    : role === 'STAFF'
      ? platformPermissions.includes('tenants.view')
        ? '/platform'
        : '/support'
      : role === 'WORKER'
        ? '/driver'
        : '/company';
