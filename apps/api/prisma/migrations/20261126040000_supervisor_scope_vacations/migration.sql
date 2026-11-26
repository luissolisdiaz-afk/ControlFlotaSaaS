-- Alcance del supervisor por conductores, modo vacaciones / licencia médica (reemplazos temporales)
-- y registro de auditoría de la configuración de la empresa.

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "driver_scope" JSONB;

-- CreateEnum
CREATE TYPE "substitution_kind" AS ENUM ('VACATION', 'MEDICAL_LEAVE');

-- CreateTable
CREATE TABLE "supervisor_substitutions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "substitution_kind" NOT NULL DEFAULT 'VACATION',
    "absent_id" UUID NOT NULL,
    "substitute_id" UUID NOT NULL,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE NOT NULL,
    "reason" VARCHAR(200),
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancelled_by_id" UUID,

    CONSTRAINT "supervisor_substitutions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "actor_id" UUID,
    "action" VARCHAR(60) NOT NULL,
    "entity_type" VARCHAR(40) NOT NULL,
    "entity_id" UUID,
    "data" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "supervisor_substitutions_tenant_id_substitute_id_ends_on_idx" ON "supervisor_substitutions"("tenant_id", "substitute_id", "ends_on");

-- CreateIndex
CREATE INDEX "supervisor_substitutions_tenant_id_absent_id_ends_on_idx" ON "supervisor_substitutions"("tenant_id", "absent_id", "ends_on");

-- CreateIndex
CREATE INDEX "audit_logs_tenant_id_created_at_idx" ON "audit_logs"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_tenant_id_entity_type_entity_id_idx" ON "audit_logs"("tenant_id", "entity_type", "entity_id");

-- AddForeignKey
ALTER TABLE "supervisor_substitutions" ADD CONSTRAINT "supervisor_substitutions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supervisor_substitutions" ADD CONSTRAINT "supervisor_substitutions_absent_id_tenant_id_fkey" FOREIGN KEY ("absent_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supervisor_substitutions" ADD CONSTRAINT "supervisor_substitutions_substitute_id_tenant_id_fkey" FOREIGN KEY ("substitute_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supervisor_substitutions" ADD CONSTRAINT "supervisor_substitutions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supervisor_substitutions" ADD CONSTRAINT "supervisor_substitutions_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- -----------------------------------------------------------------------------
-- Invariantes que Prisma no expresa
-- -----------------------------------------------------------------------------
ALTER TABLE "users" ADD CONSTRAINT "users_driver_scope_chk"
  CHECK (driver_scope IS NULL OR jsonb_typeof(driver_scope) = 'array');

ALTER TABLE "supervisor_substitutions" ADD CONSTRAINT "supervisor_substitutions_dates_chk"
  CHECK (ends_on >= starts_on AND ends_on - starts_on <= 366);
ALTER TABLE "supervisor_substitutions" ADD CONSTRAINT "supervisor_substitutions_distinct_chk"
  CHECK (absent_id <> substitute_id);
ALTER TABLE "supervisor_substitutions" ADD CONSTRAINT "supervisor_substitutions_cancel_chk"
  CHECK (cancelled_by_id IS NULL OR cancelled_at IS NOT NULL);

ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_data_chk" CHECK (jsonb_typeof(data) = 'object');
