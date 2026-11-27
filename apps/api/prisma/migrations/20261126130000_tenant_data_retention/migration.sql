-- Retención de datos por empresa: fecha de borrado tras dejar de pagar (6 meses),
-- exportación descargable y marca de borrado realizado.

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "data_export" JSONB,
ADD COLUMN     "data_purge_at" TIMESTAMPTZ(3),
ADD COLUMN     "data_purged_at" TIMESTAMPTZ(3);

-- CreateIndex
CREATE INDEX "tenants_data_purge_at_idx" ON "tenants"("data_purge_at");

-- Una empresa activa no tiene fecha de borrado.
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_data_purge_chk" CHECK (data_purge_at IS NULL OR status IN ('CANCELLED', 'SUSPENDED'));
