-- KPI de supervisores: el gerente define qué medir (métrica, filtros, divisor, período),
-- lo asigna a cada supervisor con su meta y arma su dashboard.

-- CreateEnum
CREATE TYPE "kpi_metric" AS ENUM ('EXPENSE_TOTAL', 'COST_PER_KM', 'KM_DRIVEN', 'TRIPS_COMPLETED', 'CHECKLIST_COMPLIANCE', 'CHECKLIST_FAILURE_RATE', 'ALERTS_CREATED', 'ALERTS_OPEN', 'ALERT_RESOLUTION_HOURS', 'EXPIRED_DOCUMENTS', 'FINES_COUNT', 'FINES_AMOUNT', 'DRIVING_EVENTS');

-- CreateEnum
CREATE TYPE "kpi_direction" AS ENUM ('LOWER_IS_BETTER', 'HIGHER_IS_BETTER');

-- CreateEnum
CREATE TYPE "kpi_period" AS ENUM ('WEEKLY', 'MONTHLY', 'QUARTERLY');

-- CreateEnum
CREATE TYPE "kpi_normalizer" AS ENUM ('NONE', 'PER_VEHICLE', 'PER_DRIVER', 'PER_100_KM');

-- CreateTable
CREATE TABLE "kpi_definitions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "description" VARCHAR(500),
    "metric" "kpi_metric" NOT NULL,
    "filters" JSONB NOT NULL DEFAULT '{}',
    "normalizer" "kpi_normalizer" NOT NULL DEFAULT 'NONE',
    "direction" "kpi_direction" NOT NULL,
    "period" "kpi_period" NOT NULL DEFAULT 'MONTHLY',
    "tolerance_pct" SMALLINT NOT NULL DEFAULT 10,
    "default_target" DECIMAL(14,2),
    "created_by_id" UUID NOT NULL,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "kpi_definitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "kpi_assignments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "definition_id" UUID NOT NULL,
    "supervisor_id" UUID NOT NULL,
    "group_id" UUID,
    "target" DECIMAL(14,2) NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "kpi_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "kpi_dashboards" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "widgets" JSONB,
    "custom_widgets" JSONB,
    "allow_custom" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "kpi_dashboards_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "kpi_definitions_tenant_id_idx" ON "kpi_definitions"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "kpi_definitions_id_tenant_id_key" ON "kpi_definitions"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "kpi_assignments_tenant_id_supervisor_id_idx" ON "kpi_assignments"("tenant_id", "supervisor_id");

-- CreateIndex
CREATE INDEX "kpi_assignments_definition_id_idx" ON "kpi_assignments"("definition_id");

-- CreateIndex
CREATE UNIQUE INDEX "kpi_assignments_id_tenant_id_key" ON "kpi_assignments"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "kpi_dashboards_tenant_id_idx" ON "kpi_dashboards"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "kpi_dashboards_owner_id_tenant_id_key" ON "kpi_dashboards"("owner_id", "tenant_id");

-- AddForeignKey
ALTER TABLE "kpi_definitions" ADD CONSTRAINT "kpi_definitions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kpi_definitions" ADD CONSTRAINT "kpi_definitions_created_by_id_tenant_id_fkey" FOREIGN KEY ("created_by_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kpi_assignments" ADD CONSTRAINT "kpi_assignments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kpi_assignments" ADD CONSTRAINT "kpi_assignments_definition_id_tenant_id_fkey" FOREIGN KEY ("definition_id", "tenant_id") REFERENCES "kpi_definitions"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kpi_assignments" ADD CONSTRAINT "kpi_assignments_supervisor_id_tenant_id_fkey" FOREIGN KEY ("supervisor_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kpi_assignments" ADD CONSTRAINT "kpi_assignments_group_id_tenant_id_fkey" FOREIGN KEY ("group_id", "tenant_id") REFERENCES "vehicle_groups"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kpi_assignments" ADD CONSTRAINT "kpi_assignments_created_by_id_tenant_id_fkey" FOREIGN KEY ("created_by_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kpi_dashboards" ADD CONSTRAINT "kpi_dashboards_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kpi_dashboards" ADD CONSTRAINT "kpi_dashboards_owner_id_tenant_id_fkey" FOREIGN KEY ("owner_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- -----------------------------------------------------------------------------
-- Invariantes que Prisma no expresa
-- -----------------------------------------------------------------------------
-- Nombre de KPI único por empresa (sin distinguir mayúsculas), solo entre los activos.
CREATE UNIQUE INDEX "kpi_definitions_tenant_name_key" ON "kpi_definitions" ("tenant_id", lower("name")) WHERE "archived_at" IS NULL;
-- Un mismo KPI una sola vez por supervisor y grupo (NULL = todo su alcance).
CREATE UNIQUE INDEX "kpi_assignments_unique_key" ON "kpi_assignments" ("definition_id", "supervisor_id", COALESCE("group_id", '00000000-0000-0000-0000-000000000000'::uuid));
ALTER TABLE "kpi_definitions" ADD CONSTRAINT "kpi_definitions_tolerance_chk" CHECK ("tolerance_pct" BETWEEN 0 AND 100);
ALTER TABLE "kpi_definitions" ADD CONSTRAINT "kpi_definitions_filters_chk" CHECK (jsonb_typeof("filters") = 'object');
ALTER TABLE "kpi_dashboards" ADD CONSTRAINT "kpi_dashboards_widgets_chk" CHECK (("widgets" IS NULL OR jsonb_typeof("widgets") = 'array') AND ("custom_widgets" IS NULL OR jsonb_typeof("custom_widgets") = 'array'));
