import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, type CookieConsentChoice } from '@/lib/api';
import { applyConsent, gpcEnabled, needsReloadAfter, readConsent, writeConsent } from '@/lib/consent/consent';

interface ConsentState {
  choice: CookieConsentChoice | null;
  gpc: boolean;
  /** true mientras no exista una elección válida (y no haya GPC). */
  needsDecision: boolean;
  prefsOpen: boolean;
  openPreferences: () => void;
  closePreferences: () => void;
  decide: (choice: { analytics: boolean; marketing: boolean }) => void;
}

const ConsentContext = createContext<ConsentState | null>(null);

export function ConsentProvider({ children }: { children: ReactNode }) {
  const gpc = gpcEnabled();
  const [choice, setChoice] = useState<CookieConsentChoice | null>(() => readConsent());
  const [prefsOpen, setPrefsOpen] = useState(false);

  const decide = useCallback((next: { analytics: boolean; marketing: boolean }) => {
    const effective = gpc ? { analytics: false, marketing: false } : next;
    const reload = needsReloadAfter(effective);
    const saved = writeConsent(effective);
    setChoice(saved);
    setPrefsOpen(false);
    // Registro auditable de la elección (tabla CookieConsent). Si falla, la cookie manda.
    void api.recordCookieConsent(saved).catch(() => undefined);
    if (reload) window.location.reload();
    else applyConsent();
  }, [gpc]);

  // Con GPC no se pregunta: se registra un rechazo automático una sola vez.
  useEffect(() => {
    if (gpc && !choice) decide({ analytics: false, marketing: false });
  }, [gpc, choice, decide]);

  useEffect(() => {
    applyConsent();
  }, []);

  const value = useMemo<ConsentState>(
    () => ({
      choice,
      gpc,
      needsDecision: !choice && !gpc,
      prefsOpen,
      openPreferences: () => setPrefsOpen(true),
      closePreferences: () => setPrefsOpen(false),
      decide,
    }),
    [choice, gpc, prefsOpen, decide],
  );
  return <ConsentContext.Provider value={value}>{children}</ConsentContext.Provider>;
}

export function useConsent(): ConsentState {
  const ctx = useContext(ConsentContext);
  if (!ctx) throw new Error('useConsent fuera de ConsentProvider');
  return ctx;
}
