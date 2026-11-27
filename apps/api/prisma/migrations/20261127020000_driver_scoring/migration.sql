-- Evaluación de conductores (función premium "driver_scoring" del plan): episodios de manejo
-- riesgoso detectados desde el GPS y multas de tránsito. El puntaje se calcula al consultar
-- (src/driver-scoring/scoring.ts); aquí solo se guardan los hechos.

-- CreateEnum
CREATE TYPE "driving_event_type" AS ENUM ('SPEEDING', 'HARSH_BRAKING', 'HARSH_ACCELERATION', 'HARSH_CORNERING');

-- CreateEnum
CREATE TYPE "driving_event_source" AS ENUM ('GPS_SPEED', 'PROVIDER_ALARM');

-- CreateEnum
CREATE TYPE "traffic_fine_severity" AS ENUM ('GRAVISIMA', 'GRAVE', 'MENOS_GRAVE', 'LEVE');

-- CreateEnum
CREATE TYPE "traffic_fine_category" AS ENUM ('SPEEDING', 'RED_LIGHT', 'PHONE', 'SEATBELT', 'ALCOHOL', 'PARKING', 'TOLL', 'DOCUMENTS', 'OTHER');

-- CreateEnum
CREATE TYPE "traffic_fine_status" AS ENUM ('PENDING', 'PAID', 'APPEALED', 'ANNULLED');

-- CreateTable
CREATE TABLE "driving_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "driver_id" UUID,
    "trip_id" UUID,
    "type" "driving_event_type" NOT NULL,
    "source" "driving_event_source" NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3) NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "max_speed_kph" DOUBLE PRECISION,
    "limit_kph" SMALLINT,
    "readings" INTEGER NOT NULL DEFAULT 1,
    "dismissed_at" TIMESTAMPTZ(3),
    "dismissed_by_id" UUID,
    "dismiss_reason" VARCHAR(300),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "driving_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "traffic_fines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "driver_id" UUID,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "category" "traffic_fine_category" NOT NULL,
    "severity" "traffic_fine_severity" NOT NULL,
    "status" "traffic_fine_status" NOT NULL DEFAULT 'PENDING',
    "ticket_number" VARCHAR(60),
    "authority" VARCHAR(120),
    "location" VARCHAR(200),
    "amount" DECIMAL(12,2),
    "currency" CHAR(3) NOT NULL DEFAULT 'CLP',
    "description" VARCHAR(500),
    "driver_auto_assigned" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "traffic_fines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "driving_events_tenant_id_driver_id_started_at_idx" ON "driving_events"("tenant_id", "driver_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "driving_events_tenant_id_started_at_idx" ON "driving_events"("tenant_id", "started_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "driving_events_vehicle_id_type_started_at_key" ON "driving_events"("vehicle_id", "type", "started_at");

-- CreateIndex
CREATE INDEX "traffic_fines_tenant_id_driver_id_occurred_at_idx" ON "traffic_fines"("tenant_id", "driver_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "traffic_fines_tenant_id_occurred_at_idx" ON "traffic_fines"("tenant_id", "occurred_at" DESC);

-- AddForeignKey
ALTER TABLE "driving_events" ADD CONSTRAINT "driving_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driving_events" ADD CONSTRAINT "driving_events_vehicle_id_tenant_id_fkey" FOREIGN KEY ("vehicle_id", "tenant_id") REFERENCES "vehicles"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driving_events" ADD CONSTRAINT "driving_events_driver_id_tenant_id_fkey" FOREIGN KEY ("driver_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driving_events" ADD CONSTRAINT "driving_events_trip_id_tenant_id_fkey" FOREIGN KEY ("trip_id", "tenant_id") REFERENCES "trips"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driving_events" ADD CONSTRAINT "driving_events_dismissed_by_id_fkey" FOREIGN KEY ("dismissed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "traffic_fines" ADD CONSTRAINT "traffic_fines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "traffic_fines" ADD CONSTRAINT "traffic_fines_vehicle_id_tenant_id_fkey" FOREIGN KEY ("vehicle_id", "tenant_id") REFERENCES "vehicles"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "traffic_fines" ADD CONSTRAINT "traffic_fines_driver_id_tenant_id_fkey" FOREIGN KEY ("driver_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "traffic_fines" ADD CONSTRAINT "traffic_fines_created_by_id_tenant_id_fkey" FOREIGN KEY ("created_by_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- Coherencia de los episodios y de las multas.
ALTER TABLE "driving_events" ADD CONSTRAINT "driving_events_time_order" CHECK ("ended_at" >= "started_at");
ALTER TABLE "driving_events" ADD CONSTRAINT "driving_events_readings_positive" CHECK ("readings" >= 1);
ALTER TABLE "driving_events" ADD CONSTRAINT "driving_events_speed_range" CHECK ("max_speed_kph" IS NULL OR ("max_speed_kph" >= 0 AND "max_speed_kph" <= 400));
ALTER TABLE "driving_events" ADD CONSTRAINT "driving_events_dismiss_coherent" CHECK (("dismissed_at" IS NULL) = ("dismiss_reason" IS NULL));
ALTER TABLE "traffic_fines" ADD CONSTRAINT "traffic_fines_amount_non_negative" CHECK ("amount" IS NULL OR "amount" >= 0);

-- El plan Profesional incluye la evaluación de conductores (el Superadmin puede cambiarlo).
UPDATE "plans" SET "features" = array_append("features", 'driver_scoring') WHERE "code" = 'professional' AND NOT ('driver_scoring' = ANY("features"));
