import { Eye, EyeOff, Loader2, LogIn } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { homePathFor, useAuth } from '@/auth/auth-context';
import { LanguageSelect } from '@/components/domain/language-select';
import { Logo } from '@/components/domain/logo';
import { LegalFooter } from '@/components/layout/footer';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useErrorMessage } from '@/hooks/use-error-message';
import { api, type UserRole } from '@/lib/api';
import { MOCK_PASSWORD } from '@/lib/api/mock/seed-data';
import { SkipLink } from '@/components/layout/skip-link';
import { useSetupStatus } from '@/lib/branding';
import { ForgotPasswordDialog } from './forgot-password-dialog';

const DEMO_ACCOUNTS: { role: UserRole; email: string }[] = [
  { role: 'SUPERADMIN', email: 'superadmin@controlflota.example' },
  { role: 'ADMIN', email: 'admin@transportes-andinos.example' },
  { role: 'SUBADMIN', email: 'supervisor@transportes-andinos.example' },
  { role: 'WORKER', email: 'conductor1@transportes-andinos.example' },
];

export function LoginPage() {
  const { t } = useTranslation();
  const { session, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const errorMessage = useErrorMessage();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState<{ email?: boolean; password?: boolean }>({});

  const setup = useSetupStatus();
  const [forgotOpen, setForgotOpen] = useState(false);
  // Instalación nueva sin administrador: el asistente reemplaza al login.
  if (setup?.needsSetup) return <Navigate to="/setup" replace />;
  if (session) return <Navigate to={homePathFor(session.user.role, session.platformPermissions)} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const gaps = { email: !email.trim(), password: !password };
    if (gaps.email || gaps.password) {
      setMissing(gaps);
      document.getElementById(gaps.email ? 'login-email' : 'login-password')?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const s = await login(email, password);
      const from = (location.state as { from?: string } | null)?.from;
      navigate(from && from !== '/login' ? from : homePathFor(s.user.role, s.platformPermissions), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.1fr_1fr]">
      <SkipLink />
      {/* Panel de marca */}
      <section className="on-dark relative flex flex-col justify-between overflow-hidden bg-asphalt px-6 py-8 text-on-asphalt sm:px-10 lg:py-12" aria-labelledby="brand-tagline">
        <div className="flex items-center justify-between gap-4">
          <Logo onDark />
          <LanguageSelect onDark />
        </div>
        <div className="relative z-10 my-10 max-w-xl">
          <p id="brand-tagline" className="font-display text-5xl font-bold uppercase leading-[0.95] tracking-wide text-on-asphalt sm:text-6xl lg:text-7xl animate-rise">
            {t('auth.tagline')}
          </p>
        </div>
        {/* Línea de carretera decorativa */}
        <div aria-hidden="true" className="pointer-events-none absolute -right-24 bottom-24 h-40 w-[140%] -rotate-6 bg-asphalt-2">
          <div className="absolute inset-x-0 top-1/2 h-2 -translate-y-1/2 bg-[repeating-linear-gradient(90deg,var(--color-signal)_0_60px,transparent_60px_110px)]" />
        </div>
        <div className="relative z-10">
          <LegalFooter onDark />
        </div>
      </section>

      {/* Formulario */}
      <main id="main" tabIndex={-1} className="flex items-center justify-center px-6 py-10 outline-none sm:px-10">
        <div className="w-full max-w-md">
          <h1 className="font-display text-4xl font-bold uppercase tracking-wide">{t('auth.title')}</h1>
          <form onSubmit={submit} className="mt-6 flex flex-col gap-5" noValidate>
            {error ? (
              <Callout tone="danger" role="alert">
                {error}
              </Callout>
            ) : null}
            <Field id="login-email" label={t('auth.email')} required error={missing.email ? t('auth.emailMissing') : null}>
              {(p) => <Input {...p} name="email" type="email" required autoComplete="username" inputMode="email" value={email} onChange={(e) => { setEmail(e.target.value); setMissing((m) => ({ ...m, email: false })); }} />}
            </Field>
            <Field id="login-password" label={t('auth.password')} required error={missing.password ? t('auth.passwordMissing') : null}>
              {(p) => (
                <div className="relative">
                  <Input
                    {...p}
                    name="password"
                    required
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    spellCheck={false}
                    value={password}
                    onChange={(e) => { setPassword(e.target.value); setMissing((m) => ({ ...m, password: false })); }}
                    className="pr-12"
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    className="absolute right-0 top-0"
                    aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                    aria-pressed={showPassword}
                    onClick={() => setShowPassword((s) => !s)}
                  >
                    {showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                  </Button>
                </div>
              )}
            </Field>
            <Button type="submit" size="lg" disabled={busy} aria-busy={busy || undefined}>
              {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <LogIn aria-hidden="true" />}
              {busy ? t('auth.submitting') : t('auth.submit')}
            </Button>
            <Button variant="link" className="self-start px-0" onClick={() => setForgotOpen(true)}>
              {t('ops.forgot.link')}
            </Button>
          </form>
          <ForgotPasswordDialog open={forgotOpen} onOpenChange={setForgotOpen} initialEmail={email} />

          {api.mode === 'mock' ? (
            <section aria-labelledby="demo-title" className="mt-10 rounded-lg border border-line bg-surface p-4">
              <h2 id="demo-title" className="font-display text-lg font-semibold uppercase tracking-wider">
                {t('auth.demoAccounts')}
              </h2>
              <p className="text-sm text-ink-muted">{t('auth.demoHint', { password: MOCK_PASSWORD })}</p>
              <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                {DEMO_ACCOUNTS.map((a) => (
                  <li key={a.email}>
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full justify-start"
                      onClick={() => {
                        setEmail(a.email);
                        setPassword(MOCK_PASSWORD);
                      }}
                    >
                      {t('auth.useAccount', { role: t(`enums.role.${a.role}`) })}
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </main>
    </div>
  );
}
