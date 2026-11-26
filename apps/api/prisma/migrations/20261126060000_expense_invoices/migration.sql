-- Facturas de gastos (mantención, reparaciones…) que suben el supervisor o el admin, con
-- los montos leídos del PDF. Las restricciones que Prisma no expresa están al final.

-- CreateEnum
CREATE TYPE "expense_category" AS ENUM ('MAINTENANCE', 'REPAIR', 'TIRES', 'PARTS', 'FUEL', 'WASHING', 'TOLLS', 'OTHER');

-- CreateEnum
CREATE TYPE "expense_document_type" AS ENUM ('FACTURA', 'FACTURA_EXENTA', 'BOLETA', 'NOTA_CREDITO', 'OTHER');

-- CreateEnum
CREATE TYPE "expense_extraction_status" AS ENUM ('EXTRACTED', 'PARTIAL', 'FAILED');

-- CreateEnum
CREATE TYPE "expense_review_status" AS ENUM ('PENDING_REVIEW', 'CONFIRMED');

-- CreateTable
CREATE TABLE "expense_invoices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vehicle_id" UUID,
    "uploaded_by_id" UUID NOT NULL,
    "attachment_id" UUID NOT NULL,
    "category" "expense_category" NOT NULL,
    "document_type" "expense_document_type" NOT NULL DEFAULT 'FACTURA',
    "document_number" VARCHAR(20),
    "supplier_name" VARCHAR(200),
    "supplier_tax_id" VARCHAR(20),
    "issue_date" DATE,
    "currency" CHAR(3) NOT NULL DEFAULT 'CLP',
    "tax_rate" DECIMAL(5,4) NOT NULL DEFAULT 0.19,
    "net_amount" DECIMAL(14,2),
    "exempt_amount" DECIMAL(14,2),
    "tax_amount" DECIMAL(14,2),
    "other_taxes_amount" DECIMAL(14,2),
    "total_amount" DECIMAL(14,2),
    "extraction_status" "expense_extraction_status" NOT NULL,
    "extraction" JSONB NOT NULL,
    "manually_edited" BOOLEAN NOT NULL DEFAULT false,
    "review_status" "expense_review_status" NOT NULL DEFAULT 'PENDING_REVIEW',
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "file_sha256" CHAR(64) NOT NULL,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "expense_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "expense_invoices_tenant_id_issue_date_idx" ON "expense_invoices"("tenant_id", "issue_date");

-- CreateIndex
CREATE INDEX "expense_invoices_tenant_id_uploaded_by_id_issue_date_idx" ON "expense_invoices"("tenant_id", "uploaded_by_id", "issue_date");

-- CreateIndex
CREATE INDEX "expense_invoices_vehicle_id_idx" ON "expense_invoices"("vehicle_id");

-- CreateIndex
CREATE UNIQUE INDEX "expense_invoices_id_tenant_id_key" ON "expense_invoices"("id", "tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "expense_invoices_attachment_id_tenant_id_key" ON "expense_invoices"("attachment_id", "tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "expense_invoices_tenant_id_file_sha256_key" ON "expense_invoices"("tenant_id", "file_sha256");

-- CreateIndex
CREATE UNIQUE INDEX "attachments_id_tenant_id_key" ON "attachments"("id", "tenant_id");

-- AddForeignKey
ALTER TABLE "expense_invoices" ADD CONSTRAINT "expense_invoices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_invoices" ADD CONSTRAINT "expense_invoices_vehicle_id_tenant_id_fkey" FOREIGN KEY ("vehicle_id", "tenant_id") REFERENCES "vehicles"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_invoices" ADD CONSTRAINT "expense_invoices_uploaded_by_id_tenant_id_fkey" FOREIGN KEY ("uploaded_by_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_invoices" ADD CONSTRAINT "expense_invoices_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_invoices" ADD CONSTRAINT "expense_invoices_attachment_id_tenant_id_fkey" FOREIGN KEY ("attachment_id", "tenant_id") REFERENCES "attachments"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Restricciones adicionales
-- ---------------------------------------------------------------------------

ALTER TABLE "expense_invoices" ADD CONSTRAINT "expense_invoices_currency_chk" CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE "expense_invoices" ADD CONSTRAINT "expense_invoices_tax_rate_chk" CHECK (tax_rate BETWEEN 0 AND 1);
ALTER TABLE "expense_invoices" ADD CONSTRAINT "expense_invoices_sha_chk" CHECK (file_sha256 ~ '^[0-9a-f]{64}$');
ALTER TABLE "expense_invoices" ADD CONSTRAINT "expense_invoices_amounts_chk" CHECK (
  COALESCE(net_amount, 0) >= 0 AND COALESCE(exempt_amount, 0) >= 0 AND COALESCE(tax_amount, 0) >= 0
  AND COALESCE(other_taxes_amount, 0) >= 0 AND COALESCE(total_amount, 0) >= 0
);
-- Confirmada = lista para sumar al gasto del mes: fecha, todos los montos y total que cuadra.
ALTER TABLE "expense_invoices" ADD CONSTRAINT "expense_invoices_confirmed_chk" CHECK (
  review_status = 'PENDING_REVIEW' OR (
    issue_date IS NOT NULL
    AND net_amount IS NOT NULL AND exempt_amount IS NOT NULL AND tax_amount IS NOT NULL
    AND other_taxes_amount IS NOT NULL AND total_amount IS NOT NULL
    AND total_amount = net_amount + exempt_amount + tax_amount + other_taxes_amount
    AND reviewed_at IS NOT NULL
  )
);
-- La misma factura (RUT + tipo + folio) no se registra dos veces aunque sea otro archivo.
CREATE UNIQUE INDEX "expense_invoices_document_key" ON "expense_invoices" ("tenant_id", "supplier_tax_id", "document_type", "document_number")
  WHERE supplier_tax_id IS NOT NULL AND document_number IS NOT NULL;
