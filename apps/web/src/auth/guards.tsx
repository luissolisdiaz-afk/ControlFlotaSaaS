import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { Spinner } from '@/components/ui/misc';
import type { UserRole } from '@/lib/api';
import { AcceptTermsPage } from '@/pages/auth/accept-terms-page';
import { homePathFor, useAuth } from './auth-context';

/** Exige sesión y documentos legales vigentes aceptados antes de mostrar la app. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { session, ready } = useAuth();
  const location = useLocation();
  if (!ready) return <Spinner className="m-10" />;
  if (!session) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (session.pendingLegal.length > 0) return <AcceptTermsPage />;
  return <>{children}</>;
}

/** Restringe una ruta a ciertos roles (la API aplica la misma regla con RolesGuard). */
export function RequireRole({ roles, children }: { roles: UserRole[]; children: ReactNode }) {
  const { session } = useAuth();
  if (!session) return null;
  if (!roles.includes(session.user.role)) return <Navigate to={homePathFor(session.user.role)} replace />;
  return <>{children}</>;
}

export function HomeRedirect() {
  const { session } = useAuth();
  return <Navigate to={session ? homePathFor(session.user.role) : '/login'} replace />;
}
