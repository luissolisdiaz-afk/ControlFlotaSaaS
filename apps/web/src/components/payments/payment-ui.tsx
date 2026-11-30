import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { useErrorMessage } from '@/hooks/use-error-message';
import { ApiError, api, type PaymentProofStatus } from '@/lib/api';

/** Mensaje de error del portal de pago: primero los textos propios (payments.errors.*). */
export function usePaymentError() {
  const { t, i18n } = useTranslation();
  const fallback = useErrorMessage();
  return (err: unknown) => {
    if (err instanceof ApiError && i18n.exists(`payments.errors.${err.code}`)) return t(`payments.errors.${err.code}` as 'payments.errors.invalid_amount');
    return fallback(err);
  };
}

export function ProofBadge({ status }: { status: PaymentProofStatus }) {
  const { t } = useTranslation();
  const tone = status === 'CONFIRMED' ? 'ok' : status === 'PENDING' ? 'warn' : status === 'REJECTED' ? 'danger' : 'neutral';
  return <Badge tone={tone}>{t(`payments.proofStatus.${status}`)}</Badge>;
}

/** Abre el comprobante en otra pestaña (URL temporal de 5 minutos). */
export async function openProofFile(id: string, scope: 'tenant' | 'platform') {
  // Se abre la pestaña antes del await para que el navegador no la bloquee como popup.
  const tab = window.open('', '_blank');
  try {
    let url = await api.paymentProofFileUrl(id, scope);
    // Modo demo: los navegadores no abren data: en una pestaña; se pasa a blob:.
    if (url.startsWith('data:')) url = URL.createObjectURL(await (await fetch(url)).blob());
    if (tab) {
      tab.opener = null;
      tab.location.href = url;
    } else window.location.assign(url);
  } catch (e) {
    tab?.close();
    throw e;
  }
}

export const ACCEPTED_RECEIPTS = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

/** Fecha local de hoy (YYYY-MM-DD). */
export const todayLocal = () => new Intl.DateTimeFormat('en-CA').format(new Date());
