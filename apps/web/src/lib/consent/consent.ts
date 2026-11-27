import type { CookieConsentChoice } from '@/lib/api/types';

/**
 * Gestión de consentimiento de cookies y rastreadores (RGPD/ePrivacy, LGPD, CCPA/CPRA).
 *
 * - Cookie estrictamente necesaria `cf_consent` con la elección: { visitorId, policyVersion,
 *   analytics, marketing, decidedAt }. Dura 12 meses; luego se vuelve a preguntar.
 * - Analítica y marketing están en false por defecto. Cerrar el banner = rechazar.
 * - Global Privacy Control: si el navegador envía GPC, analítica y marketing quedan en false
 *   sin mostrar el banner.
 * - NINGÚN script de terceros se carga directamente: se registra con `loadWhenAllowed()` y
 *   solo se inyecta cuando su categoría está consentida. Hoy no hay ninguno (ver
 *   docs/compliance/auditoria-sdks.md).
 */

export const COOKIE_POLICY_VERSION = '2026-11-25';
export const CONSENT_COOKIE = 'cf_consent';
const MAX_AGE_S = 365 * 24 * 3600;

export type ConsentCategory = 'analytics' | 'marketing';

export function readConsent(): CookieConsentChoice | null {
  const raw = document.cookie
    .split('; ')
    .find((c) => c.startsWith(`${CONSENT_COOKIE}=`))
    ?.slice(CONSENT_COOKIE.length + 1);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(raw)) as CookieConsentChoice;
    if (parsed.policyVersion !== COOKIE_POLICY_VERSION) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeConsent(choice: Pick<CookieConsentChoice, 'analytics' | 'marketing'>): CookieConsentChoice {
  const value: CookieConsentChoice = {
    visitorId: readConsentRaw()?.visitorId ?? crypto.randomUUID(),
    policyVersion: COOKIE_POLICY_VERSION,
    analytics: choice.analytics,
    marketing: choice.marketing,
    decidedAt: new Date().toISOString(),
  };
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${CONSENT_COOKIE}=${encodeURIComponent(JSON.stringify(value))}; Max-Age=${MAX_AGE_S}; Path=/; SameSite=Lax${secure}`;
  return value;
}

/** Lee la cookie aunque sea de una versión anterior (para conservar el visitorId). */
function readConsentRaw(): CookieConsentChoice | null {
  const raw = document.cookie.split('; ').find((c) => c.startsWith(`${CONSENT_COOKIE}=`));
  if (!raw) return null;
  try {
    return JSON.parse(decodeURIComponent(raw.slice(CONSENT_COOKIE.length + 1))) as CookieConsentChoice;
  } catch {
    return null;
  }
}

export const gpcEnabled = () => typeof navigator !== 'undefined' && navigator.globalPrivacyControl === true;

export function isAllowed(category: ConsentCategory): boolean {
  if (gpcEnabled()) return false;
  return readConsent()?.[category] === true;
}

// --- Bloqueo de rastreadores --------------------------------------------------------------
interface Tracker {
  id: string;
  category: ConsentCategory;
  load: () => void;
  loaded: boolean;
}
const trackers = new Map<string, Tracker>();

/**
 * Registra un SDK de analítica/marketing. Se carga solo si (y cuando) el usuario lo acepta.
 * Ejemplo: loadWhenAllowed('plausible', 'analytics', () => injectScript('https://…'))
 */
export function loadWhenAllowed(id: string, category: ConsentCategory, load: () => void): void {
  const tracker: Tracker = { id, category, load, loaded: false };
  trackers.set(id, tracker);
  applyConsent();
}

export function registeredTrackers(): { id: string; category: ConsentCategory; loaded: boolean }[] {
  return [...trackers.values()].map(({ id, category, loaded }) => ({ id, category, loaded }));
}

/** Carga los rastreadores recién permitidos. Revocar exige recargar (se hace en la UI). */
export function applyConsent(): void {
  for (const t of trackers.values()) {
    if (!t.loaded && isAllowed(t.category)) {
      t.loaded = true;
      t.load();
    }
  }
}

/** True si revocar el permiso exige recargar la página para descargar scripts ya cargados. */
export function needsReloadAfter(choice: Pick<CookieConsentChoice, 'analytics' | 'marketing'>): boolean {
  return [...trackers.values()].some((t) => t.loaded && !choice[t.category]);
}
