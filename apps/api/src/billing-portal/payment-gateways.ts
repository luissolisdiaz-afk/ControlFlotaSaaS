import type { PaymentProvider } from '@prisma/client';

/**
 * Pasarelas de pago para el cobro automático (suscripción). AÚN NO HAY NINGUNA INTEGRADA:
 * este archivo fija el contrato para que agregar Flow, Mercado Pago o Webpay Oneclick sea
 * escribir un adaptador y registrarlo en `GATEWAYS`, sin tocar facturas ni el portal.
 *
 * Flujo previsto:
 * 1. Pago único de una factura: el portal llama `createCheckout` y redirige a `redirectUrl`.
 *    La pasarela avisa por webhook (`POST /billing/webhooks/<provider>`, por crear) y el
 *    adaptador traduce el aviso con `parseWebhook`. El pago se registra con
 *    `BillingService.recordGatewayPayment`, idempotente por (provider, providerPaymentId).
 * 2. Suscripción: `enroll` inscribe la tarjeta en la pasarela (Oneclick / suscripción de Flow /
 *    preapproval de Mercado Pago) y se guarda en `billing_subscriptions` solo el id del cliente
 *    y una etiqueta tipo "Visa •••• 4242" (nunca datos de tarjeta). Un proceso diario cobra con
 *    `charge` las facturas emitidas de las empresas con suscripción ACTIVE.
 *
 * Credenciales de cada pasarela: irán cifradas en platform_settings (como SMTP / WhatsApp),
 * configuradas por el dueño en su panel.
 */
export type GatewayProvider = Exclude<PaymentProvider, 'MANUAL'>;

export interface CheckoutRequest {
  invoiceId: string;
  invoiceNumber: string;
  amount: number;
  currency: string;
  /** Correo del Admin que paga (la pasarela envía su propio comprobante). */
  payerEmail: string;
  /** Adónde vuelve la persona después de pagar (portal de pago). */
  returnUrl: string;
}

export interface GatewayPaymentEvent {
  providerPaymentId: string;
  invoiceId: string;
  amount: number;
  status: 'APPROVED' | 'REJECTED' | 'PENDING';
  paidAt: Date;
}

export interface PaymentGateway {
  readonly provider: GatewayProvider;
  /** Nombre que ve la empresa en el portal ("Webpay", "Flow"…). */
  readonly label: string;
  createCheckout(req: CheckoutRequest): Promise<{ redirectUrl: string; providerPaymentId: string }>;
  /** Valida la firma del aviso y lo traduce; null si no corresponde a un pago. */
  parseWebhook(headers: Record<string, string | string[] | undefined>, rawBody: Buffer): Promise<GatewayPaymentEvent | null>;
  enroll?(input: { tenantId: string; payerEmail: string; returnUrl: string }): Promise<{ redirectUrl: string }>;
  charge?(input: { providerCustomerId: string; invoiceId: string; amount: number; currency: string }): Promise<GatewayPaymentEvent>;
}

/** Pasarelas activas. Vacío hasta integrar la primera (el portal muestra "Pago en línea: pronto"). */
export const GATEWAYS: readonly PaymentGateway[] = [];

/** Lo que el portal muestra del pago en línea. */
export function onlinePaymentInfo() {
  return {
    available: GATEWAYS.length > 0,
    providers: GATEWAYS.map((g) => ({ provider: g.provider, label: g.label, subscriptions: typeof g.enroll === 'function' })),
  };
}
