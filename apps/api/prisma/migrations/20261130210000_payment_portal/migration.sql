-- Portal de pago de la empresa cliente: comprobantes de transferencia "por confirmar" y
-- base para la suscripción con cobro automático (Flow / Mercado Pago / Webpay).

-- CreateEnum
CREATE TYPE "payment_provider" AS ENUM ('MANUAL', 'FLOW', 'MERCADO_PAGO', 'WEBPAY');

-- CreateEnum
CREATE TYPE "payment_proof_status" AS ENUM ('PENDING', 'CONFIRMED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "subscription_status" AS ENUM ('PENDING', 'ACTIVE', 'PAST_DUE', 'CANCELLED');

-- AlterEnum
ALTER TYPE "attachment_kind" ADD VALUE 'RECEIPT';

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "provider" "payment_provider" NOT NULL DEFAULT 'MANUAL',
ADD COLUMN     "provider_payment_id" VARCHAR(120);

-- CreateTable
CREATE TABLE "payment_proofs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "status" "payment_proof_status" NOT NULL DEFAULT 'PENDING',
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "method" "payment_method" NOT NULL DEFAULT 'BANK_TRANSFER',
    "reference" VARCHAR(120),
    "paid_on" DATE NOT NULL,
    "notes" VARCHAR(500),
    "attachment_id" UUID NOT NULL,
    "submitted_by_id" UUID,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "review_note" VARCHAR(500),
    "payment_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_proofs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_subscriptions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "provider" "payment_provider" NOT NULL,
    "status" "subscription_status" NOT NULL DEFAULT 'PENDING',
    "provider_customer_id" VARCHAR(120),
    "provider_subscription_id" VARCHAR(120),
    "payment_method_label" VARCHAR(60),
    "next_charge_at" DATE,
    "last_charge_at" TIMESTAMPTZ(3),
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "cancelled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "billing_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_proofs_payment_id_key" ON "payment_proofs"("payment_id");

-- CreateIndex
CREATE INDEX "payment_proofs_status_created_at_idx" ON "payment_proofs"("status", "created_at");

-- CreateIndex
CREATE INDEX "payment_proofs_tenant_id_created_at_idx" ON "payment_proofs"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "payment_proofs_invoice_id_idx" ON "payment_proofs"("invoice_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_proofs_attachment_id_tenant_id_key" ON "payment_proofs"("attachment_id", "tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "billing_subscriptions_tenant_id_key" ON "billing_subscriptions"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "billing_subscriptions_provider_provider_subscription_id_key" ON "billing_subscriptions"("provider", "provider_subscription_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_provider_provider_payment_id_key" ON "payments"("provider", "provider_payment_id");

-- AddForeignKey
ALTER TABLE "payment_proofs" ADD CONSTRAINT "payment_proofs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_proofs" ADD CONSTRAINT "payment_proofs_invoice_id_tenant_id_fkey" FOREIGN KEY ("invoice_id", "tenant_id") REFERENCES "invoices"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_proofs" ADD CONSTRAINT "payment_proofs_attachment_id_tenant_id_fkey" FOREIGN KEY ("attachment_id", "tenant_id") REFERENCES "attachments"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_proofs" ADD CONSTRAINT "payment_proofs_submitted_by_id_fkey" FOREIGN KEY ("submitted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_proofs" ADD CONSTRAINT "payment_proofs_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_proofs" ADD CONSTRAINT "payment_proofs_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_subscriptions" ADD CONSTRAINT "billing_subscriptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Invariantes que Prisma no expresa ---------------------------------------------------------

-- Un comprobante declara un monto positivo; al revisarlo queda registrado quién y cuándo;
-- confirmado <=> tiene el pago que generó.
ALTER TABLE "payment_proofs" ADD CONSTRAINT "payment_proofs_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "payment_proofs" ADD CONSTRAINT "payment_proofs_reviewed" CHECK (
  ("status" IN ('PENDING', 'CANCELLED')) OR ("reviewed_at" IS NOT NULL)
);
ALTER TABLE "payment_proofs" ADD CONSTRAINT "payment_proofs_confirmed_has_payment" CHECK (
  ("status" = 'CONFIRMED') = ("payment_id" IS NOT NULL)
);
ALTER TABLE "payment_proofs" ADD CONSTRAINT "payment_proofs_rejected_has_reason" CHECK (
  "status" <> 'REJECTED' OR "review_note" IS NOT NULL
);

-- A lo sumo un comprobante por confirmar por factura (la empresa retira el anterior para subir otro).
CREATE UNIQUE INDEX "payment_proofs_one_pending_per_invoice" ON "payment_proofs"("invoice_id") WHERE "status" = 'PENDING';

-- El id de la pasarela va siempre junto a una pasarela real.
ALTER TABLE "payments" ADD CONSTRAINT "payments_provider_id_consistent" CHECK (
  ("provider" = 'MANUAL') = ("provider_payment_id" IS NULL)
);
ALTER TABLE "billing_subscriptions" ADD CONSTRAINT "billing_subscriptions_provider_not_manual" CHECK ("provider" <> 'MANUAL');
ALTER TABLE "billing_subscriptions" ADD CONSTRAINT "billing_subscriptions_failed_attempts" CHECK ("failed_attempts" >= 0);

-- Datos bancarios para transferencias (los configura el dueño; se muestran en el portal de pago).
ALTER TABLE "platform_settings" DROP CONSTRAINT "platform_settings_key_chk";
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_key_chk" CHECK ("key" IN ('smtp', 'whatsapp', 'bank_transfer', 'branding'));
