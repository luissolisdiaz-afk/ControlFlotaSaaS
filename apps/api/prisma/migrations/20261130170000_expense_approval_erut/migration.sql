-- Rendición de gastos (PDF o foto, aprobación por supervisor / Admin) y e-RUT por persona.
-- AlterEnum
ALTER TYPE "expense_extraction_status" ADD VALUE 'MANUAL';

-- AlterEnum
ALTER TYPE "expense_review_status" ADD VALUE 'SUBMITTED';
ALTER TYPE "expense_review_status" ADD VALUE 'REJECTED';

-- AlterTable
ALTER TABLE "expense_invoices" ADD COLUMN     "rejection_reason" VARCHAR(500),
ADD COLUMN     "submitted_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "expenses_enabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "erut_documents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "attachment_id" UUID NOT NULL,
    "uploaded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "erut_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "erut_documents_tenant_id_idx" ON "erut_documents"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "erut_documents_user_id_tenant_id_key" ON "erut_documents"("user_id", "tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "erut_documents_attachment_id_tenant_id_key" ON "erut_documents"("attachment_id", "tenant_id");

-- CreateIndex
CREATE INDEX "expense_invoices_tenant_id_review_status_idx" ON "expense_invoices"("tenant_id", "review_status");

-- AddForeignKey
ALTER TABLE "erut_documents" ADD CONSTRAINT "erut_documents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "erut_documents" ADD CONSTRAINT "erut_documents_user_id_tenant_id_fkey" FOREIGN KEY ("user_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "erut_documents" ADD CONSTRAINT "erut_documents_uploaded_by_id_tenant_id_fkey" FOREIGN KEY ("uploaded_by_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "erut_documents" ADD CONSTRAINT "erut_documents_attachment_id_tenant_id_fkey" FOREIGN KEY ("attachment_id", "tenant_id") REFERENCES "attachments"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Invariantes que Prisma no expresa
-- Borrador y rechazada: datos libres. Enviada: datos completos y que cuadran. Aprobada: además
-- con fecha de revisión. (Los valores nuevos del enum se comparan como texto porque se agregan
-- en esta misma migración.)
ALTER TABLE "expense_invoices" DROP CONSTRAINT "expense_invoices_confirmed_chk";
ALTER TABLE "expense_invoices" ADD CONSTRAINT "expense_invoices_confirmed_chk" CHECK (
  review_status::text IN ('PENDING_REVIEW', 'REJECTED') OR (
    issue_date IS NOT NULL
    AND net_amount IS NOT NULL AND exempt_amount IS NOT NULL AND tax_amount IS NOT NULL
    AND other_taxes_amount IS NOT NULL AND total_amount IS NOT NULL
    AND total_amount = net_amount + exempt_amount + tax_amount + other_taxes_amount
    AND (review_status::text <> 'CONFIRMED' OR reviewed_at IS NOT NULL)
  )
);
-- Una rechazada lleva su motivo.
ALTER TABLE "expense_invoices" ADD CONSTRAINT "expense_invoices_rejection_chk" CHECK (review_status::text <> 'REJECTED' OR rejection_reason IS NOT NULL);
