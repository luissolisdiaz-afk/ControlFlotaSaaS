-- CreateEnum
CREATE TYPE "user_role" AS ENUM ('SUPERADMIN', 'ADMIN', 'SUBADMIN', 'WORKER');

-- CreateEnum
CREATE TYPE "tenant_status" AS ENUM ('TRIAL', 'ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "distance_unit" AS ENUM ('KM', 'MI');

-- CreateEnum
CREATE TYPE "volume_unit" AS ENUM ('LITERS', 'GALLONS');

-- CreateEnum
CREATE TYPE "locale" AS ENUM ('es', 'en', 'pt');

-- CreateEnum
CREATE TYPE "vehicle_type" AS ENUM ('LIGHT_VEHICLE', 'PICKUP', 'VAN', 'BUS', 'CARGO_TRUCK', 'TRACTOR_TRAILER', 'HEAVY_MACHINERY', 'MOTORCYCLE', 'OTHER');

-- CreateEnum
CREATE TYPE "vehicle_status" AS ENUM ('OPERATIONAL', 'IN_ROUTE', 'MAINTENANCE_REQUIRED', 'IN_MAINTENANCE', 'OUT_OF_SERVICE');

-- CreateEnum
CREATE TYPE "vehicle_document_type" AS ENUM ('REGISTRATION', 'INSURANCE', 'TECHNICAL_INSPECTION', 'EMISSIONS', 'OPERATING_PERMIT', 'OTHER');

-- CreateEnum
CREATE TYPE "checklist_template_status" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "checklist_kind" AS ENUM ('PRE_TRIP', 'POST_TRIP');

-- CreateEnum
CREATE TYPE "checklist_submission_status" AS ENUM ('APPROVED', 'APPROVED_WITH_OBSERVATIONS', 'REJECTED_CRITICAL');

-- CreateEnum
CREATE TYPE "trip_status" AS ENUM ('IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "alert_source" AS ENUM ('CRITICAL_CHECKLIST_FAILURE', 'CHECKLIST_OBSERVATION', 'ROUTE_INCIDENT', 'DOCUMENT_EXPIRY', 'TELEMETRY', 'MANUAL');

-- CreateEnum
CREATE TYPE "alert_severity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "alert_status" AS ENUM ('OPEN', 'ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "webhook_delivery_status" AS ENUM ('PENDING', 'DELIVERED', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "attachment_kind" AS ENUM ('PHOTO', 'SIGNATURE', 'DOCUMENT');

-- CreateTable
CREATE TABLE "tenants" (
    "id" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "slug" VARCHAR(80) NOT NULL,
    "legal_name" VARCHAR(200),
    "tax_id" VARCHAR(40),
    "country_code" CHAR(2) NOT NULL,
    "status" "tenant_status" NOT NULL DEFAULT 'TRIAL',
    "plan" VARCHAR(40) NOT NULL DEFAULT 'standard',
    "max_vehicles" INTEGER NOT NULL DEFAULT 10,
    "max_users" INTEGER NOT NULL DEFAULT 20,
    "default_locale" "locale" NOT NULL DEFAULT 'es',
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'UTC',
    "distance_unit" "distance_unit" NOT NULL DEFAULT 'KM',
    "volume_unit" "volume_unit" NOT NULL DEFAULT 'LITERS',
    "vehicle_identifier_label" VARCHAR(40) NOT NULL DEFAULT 'Patente',
    "alert_webhook_url" TEXT,
    "alert_webhook_secret" TEXT,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "suspended_at" TIMESTAMPTZ(3),
    "suspended_reason" TEXT,
    "trial_ends_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "role" "user_role" NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "password_hash" TEXT NOT NULL,
    "first_name" VARCHAR(80) NOT NULL,
    "last_name" VARCHAR(80) NOT NULL,
    "phone" VARCHAR(32),
    "national_id" VARCHAR(40),
    "locale" "locale" NOT NULL DEFAULT 'es',
    "driver_license_number" VARCHAR(40),
    "driver_license_class" VARCHAR(20),
    "driver_license_expires_at" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_login_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "family_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "user_agent" VARCHAR(512),
    "ip_address" VARCHAR(45),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "identifier" VARCHAR(32) NOT NULL,
    "vin" VARCHAR(32),
    "brand" VARCHAR(60) NOT NULL,
    "model" VARCHAR(60) NOT NULL,
    "year" INTEGER NOT NULL,
    "type" "vehicle_type" NOT NULL,
    "status" "vehicle_status" NOT NULL DEFAULT 'OPERATIONAL',
    "color" VARCHAR(40),
    "current_odometer_km" INTEGER NOT NULL DEFAULT 0,
    "odometer_updated_at" TIMESTAMPTZ(3),
    "fuel_capacity_liters" DECIMAL(8,2),
    "external_gps_provider" VARCHAR(40),
    "external_gps_id" VARCHAR(80),
    "last_known_latitude" DOUBLE PRECISION,
    "last_known_longitude" DOUBLE PRECISION,
    "last_known_at" TIMESTAMPTZ(3),
    "default_template_id" UUID,
    "notes" TEXT,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vehicles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicle_documents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "type" "vehicle_document_type" NOT NULL,
    "name" VARCHAR(120),
    "number" VARCHAR(80),
    "issued_at" DATE,
    "expires_at" DATE NOT NULL,
    "file_key" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vehicle_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicle_assignments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "driver_id" UUID NOT NULL,
    "assigned_by_id" UUID,
    "shift_label" VARCHAR(60),
    "notes" TEXT,
    "assigned_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "unassigned_at" TIMESTAMPTZ(3),

    CONSTRAINT "vehicle_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checklist_templates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "code" VARCHAR(60) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "description" TEXT,
    "kind" "checklist_kind" NOT NULL DEFAULT 'PRE_TRIP',
    "vehicle_types" "vehicle_type"[],
    "status" "checklist_template_status" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "schema" JSONB NOT NULL,
    "source_template_id" UUID,
    "created_by_id" UUID,
    "published_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "checklist_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checklist_submissions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "template_version" INTEGER NOT NULL,
    "template_snapshot" JSONB NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "driver_id" UUID NOT NULL,
    "kind" "checklist_kind" NOT NULL DEFAULT 'PRE_TRIP',
    "status" "checklist_submission_status" NOT NULL,
    "answers" JSONB NOT NULL,
    "odometer_km" INTEGER,
    "fuel_level_percent" INTEGER,
    "non_compliant_count" INTEGER NOT NULL DEFAULT 0,
    "critical_fail_count" INTEGER NOT NULL DEFAULT 0,
    "signature_key" TEXT,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "start_latitude" DOUBLE PRECISION NOT NULL,
    "start_longitude" DOUBLE PRECISION NOT NULL,
    "start_accuracy_m" DOUBLE PRECISION NOT NULL,
    "start_timezone" VARCHAR(64) NOT NULL,
    "start_address" TEXT,
    "completed_at" TIMESTAMPTZ(3) NOT NULL,
    "end_latitude" DOUBLE PRECISION NOT NULL,
    "end_longitude" DOUBLE PRECISION NOT NULL,
    "end_accuracy_m" DOUBLE PRECISION NOT NULL,
    "end_timezone" VARCHAR(64) NOT NULL,
    "end_address" TEXT,
    "vehicle_gps_latitude" DOUBLE PRECISION,
    "vehicle_gps_longitude" DOUBLE PRECISION,
    "vehicle_gps_recorded_at" TIMESTAMPTZ(3),
    "phone_to_vehicle_distance_m" DOUBLE PRECISION,
    "client_submission_id" UUID NOT NULL,
    "captured_offline" BOOLEAN NOT NULL DEFAULT false,
    "synced_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "device_info" JSONB,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "review_notes" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "checklist_submissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trips" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "driver_id" UUID NOT NULL,
    "pre_trip_submission_id" UUID NOT NULL,
    "post_trip_submission_id" UUID,
    "status" "trip_status" NOT NULL DEFAULT 'IN_PROGRESS',
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "start_latitude" DOUBLE PRECISION NOT NULL,
    "start_longitude" DOUBLE PRECISION NOT NULL,
    "start_address" TEXT,
    "start_odometer_km" INTEGER NOT NULL,
    "ended_at" TIMESTAMPTZ(3),
    "end_latitude" DOUBLE PRECISION,
    "end_longitude" DOUBLE PRECISION,
    "end_address" TEXT,
    "end_odometer_km" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "trips_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "maintenance_alerts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "submission_id" UUID,
    "trip_id" UUID,
    "source" "alert_source" NOT NULL,
    "severity" "alert_severity" NOT NULL,
    "status" "alert_status" NOT NULL DEFAULT 'OPEN',
    "title" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "failed_items" JSONB,
    "blocks_vehicle" BOOLEAN NOT NULL DEFAULT false,
    "dedupe_key" VARCHAR(120),
    "reported_by_id" UUID,
    "assigned_to_id" UUID,
    "acknowledged_by_id" UUID,
    "acknowledged_at" TIMESTAMPTZ(3),
    "resolved_by_id" UUID,
    "resolved_at" TIMESTAMPTZ(3),
    "resolution_notes" TEXT,
    "webhook_status" "webhook_delivery_status" NOT NULL DEFAULT 'PENDING',
    "webhook_attempts" INTEGER NOT NULL DEFAULT 0,
    "webhook_last_attempt_at" TIMESTAMPTZ(3),
    "webhook_last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "maintenance_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attachments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "attachment_kind" NOT NULL,
    "storage_key" TEXT NOT NULL,
    "mime_type" VARCHAR(100) NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" CHAR(64),
    "submission_id" UUID,
    "question_id" VARCHAR(80),
    "alert_id" UUID,
    "uploaded_by_id" UUID,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "captured_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "telemetry_readings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "speed_kph" DOUBLE PRECISION,
    "heading_deg" DOUBLE PRECISION,
    "odometer_km" DOUBLE PRECISION,
    "ignition_on" BOOLEAN,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "raw" JSONB,

    CONSTRAINT "telemetry_readings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenants_slug_key" ON "tenants"("slug");

-- CreateIndex
CREATE INDEX "tenants_status_idx" ON "tenants"("status");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "users_tenant_id_role_idx" ON "users"("tenant_id", "role");

-- CreateIndex
CREATE UNIQUE INDEX "users_id_tenant_id_key" ON "users"("id", "tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_family_id_idx" ON "refresh_tokens"("family_id");

-- CreateIndex
CREATE INDEX "vehicles_tenant_id_status_idx" ON "vehicles"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "vehicles_id_tenant_id_key" ON "vehicles"("id", "tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "vehicles_tenant_id_identifier_key" ON "vehicles"("tenant_id", "identifier");

-- CreateIndex
CREATE UNIQUE INDEX "vehicles_external_gps_provider_external_gps_id_key" ON "vehicles"("external_gps_provider", "external_gps_id");

-- CreateIndex
CREATE INDEX "vehicle_documents_tenant_id_expires_at_idx" ON "vehicle_documents"("tenant_id", "expires_at");

-- CreateIndex
CREATE INDEX "vehicle_documents_vehicle_id_idx" ON "vehicle_documents"("vehicle_id");

-- CreateIndex
CREATE INDEX "vehicle_assignments_tenant_id_driver_id_unassigned_at_idx" ON "vehicle_assignments"("tenant_id", "driver_id", "unassigned_at");

-- CreateIndex
CREATE INDEX "vehicle_assignments_tenant_id_vehicle_id_unassigned_at_idx" ON "vehicle_assignments"("tenant_id", "vehicle_id", "unassigned_at");

-- CreateIndex
CREATE INDEX "checklist_templates_tenant_id_status_idx" ON "checklist_templates"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "checklist_templates_schema_idx" ON "checklist_templates" USING GIN ("schema");

-- CreateIndex
CREATE INDEX "checklist_submissions_tenant_id_completed_at_idx" ON "checklist_submissions"("tenant_id", "completed_at" DESC);

-- CreateIndex
CREATE INDEX "checklist_submissions_tenant_id_status_completed_at_idx" ON "checklist_submissions"("tenant_id", "status", "completed_at" DESC);

-- CreateIndex
CREATE INDEX "checklist_submissions_vehicle_id_completed_at_idx" ON "checklist_submissions"("vehicle_id", "completed_at" DESC);

-- CreateIndex
CREATE INDEX "checklist_submissions_driver_id_completed_at_idx" ON "checklist_submissions"("driver_id", "completed_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "checklist_submissions_id_tenant_id_key" ON "checklist_submissions"("id", "tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "checklist_submissions_tenant_id_client_submission_id_key" ON "checklist_submissions"("tenant_id", "client_submission_id");

-- CreateIndex
CREATE INDEX "trips_tenant_id_started_at_idx" ON "trips"("tenant_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "trips_driver_id_status_idx" ON "trips"("driver_id", "status");

-- CreateIndex
CREATE INDEX "trips_vehicle_id_status_idx" ON "trips"("vehicle_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "trips_id_tenant_id_key" ON "trips"("id", "tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "trips_pre_trip_submission_id_tenant_id_key" ON "trips"("pre_trip_submission_id", "tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "trips_post_trip_submission_id_tenant_id_key" ON "trips"("post_trip_submission_id", "tenant_id");

-- CreateIndex
CREATE INDEX "maintenance_alerts_tenant_id_status_severity_idx" ON "maintenance_alerts"("tenant_id", "status", "severity");

-- CreateIndex
CREATE INDEX "maintenance_alerts_vehicle_id_status_idx" ON "maintenance_alerts"("vehicle_id", "status");

-- CreateIndex
CREATE INDEX "maintenance_alerts_webhook_status_webhook_last_attempt_at_idx" ON "maintenance_alerts"("webhook_status", "webhook_last_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "maintenance_alerts_tenant_id_dedupe_key_key" ON "maintenance_alerts"("tenant_id", "dedupe_key");

-- CreateIndex
CREATE UNIQUE INDEX "attachments_storage_key_key" ON "attachments"("storage_key");

-- CreateIndex
CREATE INDEX "attachments_tenant_id_submission_id_idx" ON "attachments"("tenant_id", "submission_id");

-- CreateIndex
CREATE INDEX "attachments_alert_id_idx" ON "attachments"("alert_id");

-- CreateIndex
CREATE INDEX "telemetry_readings_tenant_id_recorded_at_idx" ON "telemetry_readings"("tenant_id", "recorded_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "telemetry_readings_vehicle_id_recorded_at_key" ON "telemetry_readings"("vehicle_id", "recorded_at");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_default_template_id_fkey" FOREIGN KEY ("default_template_id") REFERENCES "checklist_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_documents" ADD CONSTRAINT "vehicle_documents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_documents" ADD CONSTRAINT "vehicle_documents_vehicle_id_tenant_id_fkey" FOREIGN KEY ("vehicle_id", "tenant_id") REFERENCES "vehicles"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_assignments" ADD CONSTRAINT "vehicle_assignments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_assignments" ADD CONSTRAINT "vehicle_assignments_vehicle_id_tenant_id_fkey" FOREIGN KEY ("vehicle_id", "tenant_id") REFERENCES "vehicles"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_assignments" ADD CONSTRAINT "vehicle_assignments_driver_id_tenant_id_fkey" FOREIGN KEY ("driver_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_assignments" ADD CONSTRAINT "vehicle_assignments_assigned_by_id_fkey" FOREIGN KEY ("assigned_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_source_template_id_fkey" FOREIGN KEY ("source_template_id") REFERENCES "checklist_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checklist_submissions" ADD CONSTRAINT "checklist_submissions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checklist_submissions" ADD CONSTRAINT "checklist_submissions_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "checklist_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checklist_submissions" ADD CONSTRAINT "checklist_submissions_vehicle_id_tenant_id_fkey" FOREIGN KEY ("vehicle_id", "tenant_id") REFERENCES "vehicles"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checklist_submissions" ADD CONSTRAINT "checklist_submissions_driver_id_tenant_id_fkey" FOREIGN KEY ("driver_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checklist_submissions" ADD CONSTRAINT "checklist_submissions_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trips" ADD CONSTRAINT "trips_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trips" ADD CONSTRAINT "trips_vehicle_id_tenant_id_fkey" FOREIGN KEY ("vehicle_id", "tenant_id") REFERENCES "vehicles"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trips" ADD CONSTRAINT "trips_driver_id_tenant_id_fkey" FOREIGN KEY ("driver_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trips" ADD CONSTRAINT "trips_pre_trip_submission_id_tenant_id_fkey" FOREIGN KEY ("pre_trip_submission_id", "tenant_id") REFERENCES "checklist_submissions"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trips" ADD CONSTRAINT "trips_post_trip_submission_id_tenant_id_fkey" FOREIGN KEY ("post_trip_submission_id", "tenant_id") REFERENCES "checklist_submissions"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_alerts" ADD CONSTRAINT "maintenance_alerts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_alerts" ADD CONSTRAINT "maintenance_alerts_vehicle_id_tenant_id_fkey" FOREIGN KEY ("vehicle_id", "tenant_id") REFERENCES "vehicles"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_alerts" ADD CONSTRAINT "maintenance_alerts_submission_id_tenant_id_fkey" FOREIGN KEY ("submission_id", "tenant_id") REFERENCES "checklist_submissions"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_alerts" ADD CONSTRAINT "maintenance_alerts_trip_id_tenant_id_fkey" FOREIGN KEY ("trip_id", "tenant_id") REFERENCES "trips"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_alerts" ADD CONSTRAINT "maintenance_alerts_reported_by_id_fkey" FOREIGN KEY ("reported_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_alerts" ADD CONSTRAINT "maintenance_alerts_assigned_to_id_fkey" FOREIGN KEY ("assigned_to_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_alerts" ADD CONSTRAINT "maintenance_alerts_acknowledged_by_id_fkey" FOREIGN KEY ("acknowledged_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_alerts" ADD CONSTRAINT "maintenance_alerts_resolved_by_id_fkey" FOREIGN KEY ("resolved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_submission_id_tenant_id_fkey" FOREIGN KEY ("submission_id", "tenant_id") REFERENCES "checklist_submissions"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_alert_id_fkey" FOREIGN KEY ("alert_id") REFERENCES "maintenance_alerts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telemetry_readings" ADD CONSTRAINT "telemetry_readings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telemetry_readings" ADD CONSTRAINT "telemetry_readings_vehicle_id_tenant_id_fkey" FOREIGN KEY ("vehicle_id", "tenant_id") REFERENCES "vehicles"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- =============================================================================
-- Invariantes que Prisma no puede expresar en schema.prisma.
-- Mantener sincronizado con los comentarios del esquema.
-- =============================================================================

-- Usuarios: SUPERADMIN nunca pertenece a un tenant; el resto siempre.
ALTER TABLE "users" ADD CONSTRAINT "users_role_tenant_chk"
  CHECK ((role = 'SUPERADMIN' AND tenant_id IS NULL) OR (role <> 'SUPERADMIN' AND tenant_id IS NOT NULL));
-- Email siempre normalizado a minúsculas (login case-insensitive con índice único simple).
ALTER TABLE "users" ADD CONSTRAINT "users_email_lowercase_chk" CHECK (email = lower(email));

-- Tenants
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_limits_chk" CHECK (max_vehicles > 0 AND max_users > 0);
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_country_code_chk" CHECK (country_code ~ '^[A-Z]{2}$');
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_slug_chk" CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$');

-- Vehículos
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_odometer_chk" CHECK (current_odometer_km >= 0);
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_year_chk" CHECK (year BETWEEN 1950 AND 2100);
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_external_gps_pair_chk"
  CHECK ((external_gps_id IS NULL) = (external_gps_provider IS NULL));

-- Documentos
ALTER TABLE "vehicle_documents" ADD CONSTRAINT "vehicle_documents_dates_chk"
  CHECK (issued_at IS NULL OR issued_at <= expires_at);

-- Asignaciones: no duplicar la misma pareja vehículo-conductor vigente.
ALTER TABLE "vehicle_assignments" ADD CONSTRAINT "vehicle_assignments_dates_chk"
  CHECK (unassigned_at IS NULL OR unassigned_at >= assigned_at);
CREATE UNIQUE INDEX "vehicle_assignments_active_pair_key"
  ON "vehicle_assignments" ("vehicle_id", "driver_id") WHERE unassigned_at IS NULL;

-- Plantillas: `code` único entre las globales y único dentro de cada empresa.
CREATE UNIQUE INDEX "checklist_templates_global_code_key"
  ON "checklist_templates" ("code") WHERE tenant_id IS NULL;
CREATE UNIQUE INDEX "checklist_templates_tenant_code_key"
  ON "checklist_templates" ("tenant_id", "code") WHERE tenant_id IS NOT NULL;
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_version_chk" CHECK (version >= 1);
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_published_chk"
  CHECK (status <> 'PUBLISHED' OR published_at IS NOT NULL);

-- Envíos de checklist
ALTER TABLE "checklist_submissions" ADD CONSTRAINT "checklist_submissions_geo_chk" CHECK (
  start_latitude BETWEEN -90 AND 90 AND start_longitude BETWEEN -180 AND 180 AND start_accuracy_m >= 0 AND
  end_latitude   BETWEEN -90 AND 90 AND end_longitude   BETWEEN -180 AND 180 AND end_accuracy_m   >= 0
);
ALTER TABLE "checklist_submissions" ADD CONSTRAINT "checklist_submissions_times_chk" CHECK (completed_at >= started_at);
ALTER TABLE "checklist_submissions" ADD CONSTRAINT "checklist_submissions_values_chk" CHECK (
  (odometer_km IS NULL OR odometer_km >= 0) AND
  (fuel_level_percent IS NULL OR fuel_level_percent BETWEEN 0 AND 100) AND
  non_compliant_count >= 0 AND critical_fail_count >= 0 AND critical_fail_count <= non_compliant_count
);
-- El estado es coherente con los contadores de fallas.
ALTER TABLE "checklist_submissions" ADD CONSTRAINT "checklist_submissions_status_chk" CHECK (
  (status = 'REJECTED_CRITICAL' AND critical_fail_count > 0) OR
  (status = 'APPROVED_WITH_OBSERVATIONS' AND critical_fail_count = 0 AND non_compliant_count > 0) OR
  (status = 'APPROVED' AND non_compliant_count = 0)
);

-- Rutas: solo una ruta en curso por vehículo y por conductor.
CREATE UNIQUE INDEX "trips_one_in_progress_per_vehicle_key"
  ON "trips" ("vehicle_id") WHERE status = 'IN_PROGRESS';
CREATE UNIQUE INDEX "trips_one_in_progress_per_driver_key"
  ON "trips" ("driver_id") WHERE status = 'IN_PROGRESS';
ALTER TABLE "trips" ADD CONSTRAINT "trips_end_chk" CHECK (
  (status = 'IN_PROGRESS' AND ended_at IS NULL) OR
  (status <> 'IN_PROGRESS' AND ended_at IS NOT NULL AND ended_at >= started_at)
);
ALTER TABLE "trips" ADD CONSTRAINT "trips_odometer_chk"
  CHECK (start_odometer_km >= 0 AND (end_odometer_km IS NULL OR end_odometer_km >= start_odometer_km));

-- Alertas
ALTER TABLE "maintenance_alerts" ADD CONSTRAINT "maintenance_alerts_resolved_chk"
  CHECK (status NOT IN ('RESOLVED', 'DISMISSED') OR resolved_at IS NOT NULL);
ALTER TABLE "maintenance_alerts" ADD CONSTRAINT "maintenance_alerts_webhook_attempts_chk" CHECK (webhook_attempts >= 0);
-- Bandeja de alertas abiertas del dashboard (índice parcial, más chico que uno completo).
CREATE INDEX "maintenance_alerts_open_idx"
  ON "maintenance_alerts" ("tenant_id", "severity", "created_at" DESC)
  WHERE status IN ('OPEN', 'ACKNOWLEDGED', 'IN_PROGRESS');

-- Archivos
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_size_chk" CHECK (size_bytes > 0);

-- Telemetría
ALTER TABLE "telemetry_readings" ADD CONSTRAINT "telemetry_readings_geo_chk"
  CHECK (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180);
