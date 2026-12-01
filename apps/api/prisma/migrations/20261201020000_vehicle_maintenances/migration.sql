-- Historial de mantenciones por vehículo (2026-12-01): pasadas por taller, adjuntos y
-- modificaciones autorizadas por el gerente con motivo.

-- CreateEnum
CREATE TYPE "maintenance_status" AS ENUM ('IN_WORKSHOP', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "maintenance_kind" AS ENUM ('PREVENTIVE', 'CORRECTIVE', 'OTHER');

-- CreateEnum
CREATE TYPE "maintenance_change_status" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "vehicle_maintenances" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "status" "maintenance_status" NOT NULL DEFAULT 'IN_WORKSHOP',
    "kind" "maintenance_kind" NOT NULL DEFAULT 'PREVENTIVE',
    "reason" VARCHAR(500),
    "description" VARCHAR(4000),
    "workshop" VARCHAR(160),
    "sent_on" DATE NOT NULL,
    "returned_on" DATE,
    "odometer_km" INTEGER,
    "cost" DECIMAL(14,2),
    "currency" CHAR(3) NOT NULL DEFAULT 'CLP',
    "version" INTEGER NOT NULL DEFAULT 1,
    "original" JSONB,
    "created_by_id" UUID,
    "completed_by_id" UUID,
    "completed_at" TIMESTAMPTZ(3),
    "cancelled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vehicle_maintenances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicle_maintenance_files" (
    "maintenance_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "attachment_id" UUID NOT NULL,
    "position" SMALLINT NOT NULL,
    "change_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicle_maintenance_files_pkey" PRIMARY KEY ("maintenance_id","position")
);

-- CreateTable
CREATE TABLE "vehicle_maintenance_changes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "maintenance_id" UUID NOT NULL,
    "status" "maintenance_change_status" NOT NULL DEFAULT 'PENDING',
    "reason" VARCHAR(500) NOT NULL,
    "base_version" INTEGER NOT NULL,
    "previous" JSONB NOT NULL,
    "next" JSONB NOT NULL,
    "add_file_keys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "requested_by_id" UUID,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "review_note" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicle_maintenance_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vehicle_maintenances_tenant_id_vehicle_id_sent_on_idx" ON "vehicle_maintenances"("tenant_id", "vehicle_id", "sent_on");

-- CreateIndex
CREATE INDEX "vehicle_maintenances_tenant_id_status_idx" ON "vehicle_maintenances"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_maintenances_id_tenant_id_key" ON "vehicle_maintenances"("id", "tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_maintenance_files_attachment_id_tenant_id_key" ON "vehicle_maintenance_files"("attachment_id", "tenant_id");

-- CreateIndex
CREATE INDEX "vehicle_maintenance_changes_tenant_id_status_idx" ON "vehicle_maintenance_changes"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "vehicle_maintenance_changes_maintenance_id_created_at_idx" ON "vehicle_maintenance_changes"("maintenance_id", "created_at");

-- AddForeignKey
ALTER TABLE "vehicle_maintenances" ADD CONSTRAINT "vehicle_maintenances_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_maintenances" ADD CONSTRAINT "vehicle_maintenances_vehicle_id_tenant_id_fkey" FOREIGN KEY ("vehicle_id", "tenant_id") REFERENCES "vehicles"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_maintenances" ADD CONSTRAINT "vehicle_maintenances_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_maintenances" ADD CONSTRAINT "vehicle_maintenances_completed_by_id_fkey" FOREIGN KEY ("completed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_maintenance_files" ADD CONSTRAINT "vehicle_maintenance_files_maintenance_id_tenant_id_fkey" FOREIGN KEY ("maintenance_id", "tenant_id") REFERENCES "vehicle_maintenances"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_maintenance_files" ADD CONSTRAINT "vehicle_maintenance_files_attachment_id_tenant_id_fkey" FOREIGN KEY ("attachment_id", "tenant_id") REFERENCES "attachments"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_maintenance_changes" ADD CONSTRAINT "vehicle_maintenance_changes_maintenance_id_tenant_id_fkey" FOREIGN KEY ("maintenance_id", "tenant_id") REFERENCES "vehicle_maintenances"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_maintenance_changes" ADD CONSTRAINT "vehicle_maintenance_changes_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_maintenance_changes" ADD CONSTRAINT "vehicle_maintenance_changes_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Invariantes que Prisma no expresa.
ALTER TABLE "vehicle_maintenances"
  ADD CONSTRAINT "vehicle_maintenances_dates_check" CHECK ("returned_on" IS NULL OR "returned_on" >= "sent_on"),
  ADD CONSTRAINT "vehicle_maintenances_cost_check" CHECK ("cost" IS NULL OR "cost" >= 0),
  ADD CONSTRAINT "vehicle_maintenances_odometer_check" CHECK ("odometer_km" IS NULL OR "odometer_km" >= 0),
  -- Completada = tiene fecha de vuelta, qué se hizo y la versión original guardada.
  ADD CONSTRAINT "vehicle_maintenances_completed_check" CHECK (
    "status" <> 'COMPLETED' OR ("returned_on" IS NOT NULL AND "description" IS NOT NULL AND "completed_at" IS NOT NULL AND "original" IS NOT NULL)
  ),
  ADD CONSTRAINT "vehicle_maintenances_cancel_check" CHECK ("status" <> 'CANCELLED' OR "cancelled_at" IS NOT NULL);

-- Un vehículo tiene a lo más una pasada por taller abierta.
CREATE UNIQUE INDEX "vehicle_maintenances_one_open_idx" ON "vehicle_maintenances"("tenant_id", "vehicle_id") WHERE "status" = 'IN_WORKSHOP';

ALTER TABLE "vehicle_maintenance_changes"
  ADD CONSTRAINT "vehicle_maintenance_changes_reason_check" CHECK (length(btrim("reason")) >= 5),
  ADD CONSTRAINT "vehicle_maintenance_changes_review_check" CHECK ("status" = 'PENDING' OR "reviewed_at" IS NOT NULL);

-- Una sola solicitud pendiente por mantención.
CREATE UNIQUE INDEX "vehicle_maintenance_changes_one_pending_idx" ON "vehicle_maintenance_changes"("maintenance_id") WHERE "status" = 'PENDING';
