-- Paso 3: API. Versiones publicadas de plantillas, integraciones GPS, alcance del
-- supervisor y facturación. Las restricciones que Prisma no expresa están al final.

-- CreateEnum
CREATE TYPE "gps_provider" AS ENUM ('TRACCAR', 'WIALON', 'GPSWOX', 'PLASPY', 'GENERIC_WEBHOOK');

-- CreateEnum
CREATE TYPE "gps_integration_status" AS ENUM ('ACTIVE', 'PAUSED', 'ERROR');

-- CreateEnum
CREATE TYPE "invoice_status" AS ENUM ('DRAFT', 'ISSUED', 'PAID', 'VOID');

-- CreateEnum
CREATE TYPE "payment_method" AS ENUM ('BANK_TRANSFER', 'CARD', 'CASH', 'CHECK', 'OTHER');

-- DropIndex
DROP INDEX "vehicles_external_gps_provider_external_gps_id_key";

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "permissions" JSONB,
ADD COLUMN     "vehicle_scope" JSONB;

-- AlterTable
ALTER TABLE "vehicles" ADD COLUMN     "gps_integration_id" UUID;

-- CreateTable
CREATE TABLE "checklist_template_versions" (
    "id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "schema" JSONB NOT NULL,
    "published_by_id" UUID,
    "published_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "checklist_template_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gps_integrations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "provider" "gps_provider" NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "base_url" VARCHAR(300),
    "username" VARCHAR(120),
    "credentials_enc" TEXT,
    "poll_interval_seconds" INTEGER NOT NULL DEFAULT 120,
    "status" "gps_integration_status" NOT NULL DEFAULT 'ACTIVE',
    "last_sync_at" TIMESTAMPTZ(3),
    "last_position_at" TIMESTAMPTZ(3),
    "next_sync_at" TIMESTAMPTZ(3),
    "last_error" VARCHAR(500),
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "gps_integrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plans" (
    "id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "description" TEXT,
    "currency" CHAR(3) NOT NULL DEFAULT 'CLP',
    "monthly_price" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "price_per_vehicle" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "included_vehicles" INTEGER NOT NULL DEFAULT 0,
    "tax_rate" DECIMAL(5,4) NOT NULL DEFAULT 0.19,
    "max_vehicles" INTEGER NOT NULL DEFAULT 10,
    "max_users" INTEGER NOT NULL DEFAULT 20,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "status" "invoice_status" NOT NULL DEFAULT 'DRAFT',
    "currency" CHAR(3) NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "lines" JSONB NOT NULL,
    "subtotal" DECIMAL(14,2) NOT NULL,
    "tax_amount" DECIMAL(14,2) NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,
    "amount_paid" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "issued_at" TIMESTAMPTZ(3),
    "due_at" DATE,
    "paid_at" TIMESTAMPTZ(3),
    "voided_at" TIMESTAMPTZ(3),
    "void_reason" VARCHAR(300),
    "tax_document_number" VARCHAR(40),
    "notes" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "method" "payment_method" NOT NULL,
    "reference" VARCHAR(120),
    "paid_at" TIMESTAMPTZ(3) NOT NULL,
    "notes" TEXT,
    "recorded_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "checklist_template_versions_template_id_version_key" ON "checklist_template_versions"("template_id", "version");

-- CreateIndex
CREATE INDEX "gps_integrations_tenant_id_idx" ON "gps_integrations"("tenant_id");

-- CreateIndex
CREATE INDEX "gps_integrations_status_next_sync_at_idx" ON "gps_integrations"("status", "next_sync_at");

-- CreateIndex
CREATE UNIQUE INDEX "gps_integrations_id_tenant_id_key" ON "gps_integrations"("id", "tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "plans_code_key" ON "plans"("code");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_number_key" ON "invoices"("number");

-- CreateIndex
CREATE INDEX "invoices_tenant_id_period_start_idx" ON "invoices"("tenant_id", "period_start" DESC);

-- CreateIndex
CREATE INDEX "invoices_status_due_at_idx" ON "invoices"("status", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_id_tenant_id_key" ON "invoices"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "payments_invoice_id_idx" ON "payments"("invoice_id");

-- CreateIndex
CREATE INDEX "payments_paid_at_idx" ON "payments"("paid_at" DESC);

-- CreateIndex
CREATE INDEX "vehicles_gps_integration_id_idx" ON "vehicles"("gps_integration_id");

-- CreateIndex
CREATE UNIQUE INDEX "vehicles_tenant_id_external_gps_provider_external_gps_id_key" ON "vehicles"("tenant_id", "external_gps_provider", "external_gps_id");

-- Planes para los códigos que ya usan las empresas existentes (precio 0: lo fija el Superadmin).
INSERT INTO "plans" ("id", "code", "name", "updated_at")
SELECT gen_random_uuid(), t.plan, initcap(t.plan), CURRENT_TIMESTAMP
FROM (SELECT DISTINCT plan FROM "tenants") t
ON CONFLICT ("code") DO NOTHING;

-- AddForeignKey
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_plan_fkey" FOREIGN KEY ("plan") REFERENCES "plans"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_gps_integration_id_tenant_id_fkey" FOREIGN KEY ("gps_integration_id", "tenant_id") REFERENCES "gps_integrations"("id", "tenant_id") ON DELETE SET NULL ("gps_integration_id") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checklist_template_versions" ADD CONSTRAINT "checklist_template_versions_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "checklist_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checklist_template_versions" ADD CONSTRAINT "checklist_template_versions_published_by_id_fkey" FOREIGN KEY ("published_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gps_integrations" ADD CONSTRAINT "gps_integrations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_invoice_id_tenant_id_fkey" FOREIGN KEY ("invoice_id", "tenant_id") REFERENCES "invoices"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- =============================================================================
-- Invariantes (SQL manual)
-- =============================================================================

-- Al borrar una integración GPS solo se desvincula el vehículo (no se pone tenant_id en NULL).
-- (Prisma no sabe expresar SET NULL de una sola columna en una FK compuesta.)

ALTER TABLE "checklist_template_versions" ADD CONSTRAINT "checklist_template_versions_version_chk" CHECK (version >= 1);

-- Respaldo: cada plantilla ya publicada obtiene su versión inmutable.
INSERT INTO "checklist_template_versions" ("id", "template_id", "version", "name", "schema", "published_by_id", "published_at")
SELECT gen_random_uuid(), t.id, t.version, t.name, t.schema, t.created_by_id, COALESCE(t.published_at, t.updated_at)
FROM "checklist_templates" t
WHERE t.status = 'PUBLISHED'
ON CONFLICT ("template_id", "version") DO NOTHING;

ALTER TABLE "gps_integrations" ADD CONSTRAINT "gps_integrations_poll_chk" CHECK (poll_interval_seconds BETWEEN 30 AND 86400);
ALTER TABLE "gps_integrations" ADD CONSTRAINT "gps_integrations_base_url_chk"
  CHECK (base_url IS NULL OR base_url ~ '^https?://');

ALTER TABLE "plans" ADD CONSTRAINT "plans_prices_chk"
  CHECK (monthly_price >= 0 AND price_per_vehicle >= 0 AND included_vehicles >= 0 AND tax_rate BETWEEN 0 AND 1);
ALTER TABLE "plans" ADD CONSTRAINT "plans_limits_chk" CHECK (max_vehicles > 0 AND max_users > 0);
ALTER TABLE "plans" ADD CONSTRAINT "plans_currency_chk" CHECK (currency ~ '^[A-Z]{3}$');

ALTER TABLE "invoices" ADD CONSTRAINT "invoices_amounts_chk"
  CHECK (subtotal >= 0 AND tax_amount >= 0 AND total = subtotal + tax_amount AND amount_paid >= 0 AND amount_paid <= total);
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_period_chk" CHECK (period_start <= period_end);
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_status_chk" CHECK (
  (status <> 'PAID' OR (paid_at IS NOT NULL AND amount_paid = total))
  AND (status <> 'VOID' OR voided_at IS NOT NULL)
  AND (status = 'DRAFT' OR issued_at IS NOT NULL OR status = 'VOID')
);
-- Un período no se factura dos veces a la misma empresa (las anuladas no cuentan).
CREATE UNIQUE INDEX "invoices_tenant_period_key"
  ON "invoices" ("tenant_id", "period_start", "period_end") WHERE status <> 'VOID';

-- Numeración correlativa de facturas (CF-<año>-<secuencia>).
CREATE SEQUENCE "invoice_number_seq" START 1;

ALTER TABLE "payments" ADD CONSTRAINT "payments_amount_chk" CHECK (amount > 0);

-- Alcance del supervisor: arreglos JSON o NULL.
ALTER TABLE "users" ADD CONSTRAINT "users_permissions_chk"
  CHECK (permissions IS NULL OR jsonb_typeof(permissions) = 'array');
ALTER TABLE "users" ADD CONSTRAINT "users_vehicle_scope_chk"
  CHECK (vehicle_scope IS NULL OR jsonb_typeof(vehicle_scope) = 'array');
