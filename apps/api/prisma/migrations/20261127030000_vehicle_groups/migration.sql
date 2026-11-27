-- Grupos de vehículos (cliente final B2B o zona), número de móvil dentro del grupo,
-- alcance del supervisor por grupo y gasto imputado a un grupo.

-- CreateEnum
CREATE TYPE "vehicle_group_kind" AS ENUM ('CLIENT', 'ZONE', 'OTHER');

-- AlterTable
ALTER TABLE "expense_invoices" ADD COLUMN     "group_id" UUID;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "group_scope" JSONB;

-- AlterTable
ALTER TABLE "vehicles" ADD COLUMN     "group_id" UUID,
ADD COLUMN     "unit_number" INTEGER;

-- CreateTable
CREATE TABLE "vehicle_groups" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "kind" "vehicle_group_kind" NOT NULL DEFAULT 'CLIENT',
    "client_tax_id" VARCHAR(20),
    "notes" TEXT,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vehicle_groups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vehicle_groups_tenant_id_idx" ON "vehicle_groups"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_groups_id_tenant_id_key" ON "vehicle_groups"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "expense_invoices_tenant_id_group_id_issue_date_idx" ON "expense_invoices"("tenant_id", "group_id", "issue_date");

-- CreateIndex
CREATE INDEX "vehicles_group_id_idx" ON "vehicles"("group_id");

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_group_id_tenant_id_fkey" FOREIGN KEY ("group_id", "tenant_id") REFERENCES "vehicle_groups"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_invoices" ADD CONSTRAINT "expense_invoices_group_id_tenant_id_fkey" FOREIGN KEY ("group_id", "tenant_id") REFERENCES "vehicle_groups"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_groups" ADD CONSTRAINT "vehicle_groups_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- -----------------------------------------------------------------------------
-- Invariantes que Prisma no expresa
-- -----------------------------------------------------------------------------
-- Nombre de grupo único por empresa (sin distinguir mayúsculas), solo entre los activos.
CREATE UNIQUE INDEX "vehicle_groups_tenant_name_key" ON "vehicle_groups" ("tenant_id", lower("name")) WHERE "archived_at" IS NULL;
-- "Móvil 7" no se repite dentro del mismo grupo (entre vehículos activos).
CREATE UNIQUE INDEX "vehicles_group_unit_number_key" ON "vehicles" ("tenant_id", "group_id", "unit_number")
  WHERE "group_id" IS NOT NULL AND "unit_number" IS NOT NULL AND "archived_at" IS NULL;
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_unit_number_chk" CHECK ("unit_number" IS NULL OR "unit_number" BETWEEN 1 AND 9999);
ALTER TABLE "users" ADD CONSTRAINT "users_group_scope_chk" CHECK ("group_scope" IS NULL OR jsonb_typeof("group_scope") = 'array');
