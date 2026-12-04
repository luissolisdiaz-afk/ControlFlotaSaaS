import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { homePathFor, useAuth } from '@/auth/auth-context';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Spinner } from '@/components/ui/misc';
import { useErrorMessage } from '@/hooks/use-error-message';
import { AuthCardLayout } from './auth-card-layout';

const TRACCAR_URL = import.meta.env.VITE_TRACCAR_URL || '/';

/** Solo rutas internas de esta web ("/company/maintenance"), nunca otra dirección. */
const safeTarget = (to: string | null) => (to && /^\/(?!\/)[\w\-/]*$/.test(to) ? to : null);

/**
 * Destino del menú "Operación" de Roadsafe GPS (Traccar): entra con la sesión del mapa, sin
 * pedir contraseña, y abre la sección pedida en `?to=`.
 */
export function TraccarSsoPage() {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const { loginWithTraccar } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    loginWithTraccar()
      .then((s) => navigate(safeTarget(params.get('to')) ?? homePathFor(s.user.role, s.platformPermissions), { replace: true }))
      .catch((err) => setError(errorMessage(err)));
  }, [loginWithTraccar, navigate, params, errorMessage]);

  return (
    <AuthCardLayout title={error ? t('sso.failedTitle') : t('sso.title')}>
      {error ? (
        <div className="grid gap-4">
          <Callout tone="danger" role="alert">{error}</Callout>
          <Button asChild size="lg">
            <a href={TRACCAR_URL}>{t('sso.backToMap')}</a>
          </Button>
          <Link to="/login" className="text-sm">{t('sso.toLogin')}</Link>
        </div>
      ) : (
        <div role="status" className="flex items-center gap-3">
          <Spinner />
          <span>{t('sso.working')}</span>
        </div>
      )}
    </AuthCardLayout>
  );
}
