-- Modo de días de operación por vehículo (uno a la vez) y fechas concretas (calendario / planilla).
CREATE TYPE "VehicleScheduleMode" AS ENUM ('COMPANY', 'WEEKLY', 'CALENDAR', 'IMPORT');
CREATE TYPE "OperatingDateSource" AS ENUM ('CALENDAR', 'IMPORT');

ALTER TABLE "vehicles" ADD COLUMN "schedule_mode" "VehicleScheduleMode" NOT NULL DEFAULT 'COMPANY';
-- Los que ya tenían días propios (PR #42) quedan en "días fijos por semana".
UPDATE "vehicles" SET "schedule_mode" = 'WEEKLY' WHERE cardinality("operating_days") > 0;

CREATE TABLE "vehicle_operating_dates" (
    "tenant_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "source" "OperatingDateSource" NOT NULL,
    "date" DATE NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "vehicle_operating_dates_pkey" PRIMARY KEY ("vehicle_id", "source", "date")
);
CREATE INDEX "vehicle_operating_dates_tenant_id_date_idx" ON "vehicle_operating_dates"("tenant_id", "date");
ALTER TABLE "vehicle_operating_dates" ADD CONSTRAINT "vehicle_operating_dates_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "vehicle_operating_dates" ADD CONSTRAINT "vehicle_operating_dates_vehicle_id_tenant_id_fkey" FOREIGN KEY ("vehicle_id", "tenant_id") REFERENCES "vehicles"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;
