import { daysBetween, documentRulesOf, documentState, type DocumentRules } from '@documents/prt-rules';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { ApiError, type RenewalStatus, type Tenant } from '@/lib/api';
import { useErrorMessage } from '@/hooks/use-error-message';

/** Hoy (YYYY-MM-DD) en la zona horaria de la empresa. */
export function todayIn(timeZone: string | undefined): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone ?? 'America/Santiago' }).format(new Date());
}

/** Reglas, días de aviso y "hoy" de la empresa de la sesión. */
export function useDocumentContext(): { rules: DocumentRules; warnDays: number; today: string; tenant: Tenant | null } {
  const session = useSession();
  const tenant = session.tenant ?? null;
  return {
    rules: documentRulesOf(tenant?.settings),
    warnDays: tenant?.settings?.notifications?.documentExpiryDays ?? 30,
    today: todayIn(tenant?.timezone),
    tenant,
  };
}

export function ExpiryBadge({ expiresAt, today, warnDays }: { expiresAt: string; today: string; warnDays: number }) {
  const { t } = useTranslation();
  const state = documentState(expiresAt, today, warnDays);
  const days = daysBetween(today, expiresAt);
  const tone: BadgeTone = state === 'EXPIRED' ? 'danger' : state === 'EXPIRING' ? 'warn' : 'ok';
  const label = state === 'EXPIRED' ? t('documents.state.expired', { count: -days }) : state === 'EXPIRING' ? t('documents.state.expiring', { count: days }) : t('documents.state.valid');
  return <Badge tone={tone}>{label}</Badge>;
}

const STATUS_TONE: Record<RenewalStatus, BadgeTone> = { PENDING: 'info', APPROVED: 'ok', REJECTED: 'danger', CANCELLED: 'neutral' };

export function RenewalStatusBadge({ status }: { status: RenewalStatus }) {
  const { t } = useTranslation();
  return <Badge tone={STATUS_TONE[status]}>{t(`documents.status.${status}`)}</Badge>;
}

/** Mensaje de error con los textos propios de documentos (`documents.errors.*`) cuando existen. */
export function useDocumentError() {
  const { t, i18n } = useTranslation();
  const generic = useErrorMessage();
  return (e: unknown) => {
    if (e instanceof ApiError && i18n.exists(`documents.errors.${e.code}`)) return t(`documents.errors.${e.code}` as 'documents.errors.renewal_window_closed');
    return generic(e);
  };
}

export const MONTHS_ES_INDEX = (n: number, locale: string) => new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, n - 1, 15)));
