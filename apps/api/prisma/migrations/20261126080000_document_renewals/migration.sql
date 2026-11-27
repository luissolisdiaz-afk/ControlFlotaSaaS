-- Renovación de documentos del vehículo: el conductor sube el certificado renovado y el
-- supervisor lo aprueba o rechaza. Periodicidad de revisión técnica y de gases por vehículo.

-- CreateEnum
CREATE TYPE "inspection_regime" AS ENUM ('ANNUAL_BY_PLATE', 'SEMIANNUAL', 'EVERY_4_MONTHS', 'NOT_REQUIRED');

-- CreateEnum
CREATE TYPE "document_renewal_status" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- AlterTable
ALTER TABLE "vehicles" ADD COLUMN     "emissions_regime" "inspection_regime",
ADD COLUMN     "inspection_regime" "inspection_regime";

-- CreateTable
CREATE TABLE "vehicle_document_renewals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "type" "vehicle_document_type" NOT NULL,
    "submitted_by_id" UUID NOT NULL,
    "number" VARCHAR(80),
    "issued_at" DATE NOT NULL,
    "expires_at" DATE NOT NULL,
    "suggested_expires_at" DATE,
    "previous_expires_at" DATE,
    "status" "document_renewal_status" NOT NULL DEFAULT 'PENDING',
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "approved_expires_at" DATE,
    "review_note" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vehicle_document_renewals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicle_document_renewal_files" (
    "renewal_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "attachment_id" UUID NOT NULL,
    "position" SMALLINT NOT NULL,

    CONSTRAINT "vehicle_document_renewal_files_pkey" PRIMARY KEY ("renewal_id","position")
);

-- CreateIndex
CREATE INDEX "vehicle_document_renewals_tenant_id_status_created_at_idx" ON "vehicle_document_renewals"("tenant_id", "status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "vehicle_document_renewals_vehicle_id_type_idx" ON "vehicle_document_renewals"("vehicle_id", "type");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_document_renewals_id_tenant_id_key" ON "vehicle_document_renewals"("id", "tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_document_renewal_files_attachment_id_tenant_id_key" ON "vehicle_document_renewal_files"("attachment_id", "tenant_id");

-- AddForeignKey
ALTER TABLE "vehicle_document_renewals" ADD CONSTRAINT "vehicle_document_renewals_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_document_renewals" ADD CONSTRAINT "vehicle_document_renewals_vehicle_id_tenant_id_fkey" FOREIGN KEY ("vehicle_id", "tenant_id") REFERENCES "vehicles"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_document_renewals" ADD CONSTRAINT "vehicle_document_renewals_submitted_by_id_tenant_id_fkey" FOREIGN KEY ("submitted_by_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_document_renewals" ADD CONSTRAINT "vehicle_document_renewals_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_document_renewal_files" ADD CONSTRAINT "vehicle_document_renewal_files_renewal_id_tenant_id_fkey" FOREIGN KEY ("renewal_id", "tenant_id") REFERENCES "vehicle_document_renewals"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_document_renewal_files" ADD CONSTRAINT "vehicle_document_renewal_files_attachment_id_tenant_id_fkey" FOREIGN KEY ("attachment_id", "tenant_id") REFERENCES "attachments"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Coherencia por estado
ALTER TABLE "vehicle_document_renewals"
  ADD CONSTRAINT "vehicle_document_renewals_dates_chk" CHECK ("expires_at" > "issued_at"),
  ADD CONSTRAINT "vehicle_document_renewals_type_chk" CHECK ("type" <> 'OTHER'),
  ADD CONSTRAINT "vehicle_document_renewals_reviewed_chk" CHECK (
    ("status" IN ('PENDING', 'CANCELLED') AND "approved_expires_at" IS NULL)
    OR ("status" = 'APPROVED' AND "reviewed_at" IS NOT NULL AND "approved_expires_at" IS NOT NULL)
    OR ("status" = 'REJECTED' AND "reviewed_at" IS NOT NULL AND "review_note" IS NOT NULL AND length(trim("review_note")) >= 3)
  );
ALTER TABLE "vehicle_document_renewal_files"
  ADD CONSTRAINT "vehicle_document_renewal_files_position_range_chk" CHECK ("position" BETWEEN 0 AND 3);

-- Una sola renovación pendiente por vehículo y tipo de documento
CREATE UNIQUE INDEX "vehicle_document_renewals_one_pending_key"
  ON "vehicle_document_renewals"("tenant_id", "vehicle_id", "type") WHERE "status" = 'PENDING';

-- Nuevo permiso delegable "documents.review": lo reciben los supervisores que ya podían
-- editar vehículos (vehicles.write), tanto en la configuración de la empresa como en los
-- permisos propios de cada supervisor.
UPDATE "tenants"
SET "settings" = jsonb_set("settings", '{subadminPermissions}', ("settings"->'subadminPermissions') || '"documents.review"'::jsonb)
WHERE jsonb_typeof("settings"->'subadminPermissions') = 'array'
  AND "settings"->'subadminPermissions' ? 'vehicles.write'
  AND NOT ("settings"->'subadminPermissions' ? 'documents.review');

UPDATE "users"
SET "permissions" = "permissions" || '"documents.review"'::jsonb
WHERE "role" = 'SUBADMIN'
  AND jsonb_typeof("permissions") = 'array'
  AND "permissions" ? 'vehicles.write'
  AND NOT ("permissions" ? 'documents.review');
