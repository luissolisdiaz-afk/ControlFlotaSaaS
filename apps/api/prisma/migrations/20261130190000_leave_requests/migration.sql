-- Vacaciones y licencias médicas de conductores y supervisores (2026-11-30).

-- CreateEnum
CREATE TYPE "leave_kind" AS ENUM ('VACATION', 'MEDICAL_LEAVE');

-- CreateEnum
CREATE TYPE "leave_status" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateTable
CREATE TABLE "leave_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" "leave_kind" NOT NULL,
    "status" "leave_status" NOT NULL DEFAULT 'PENDING',
    "starts_on" DATE NOT NULL,
    "ends_on" DATE NOT NULL,
    "folio" VARCHAR(40),
    "note" VARCHAR(500),
    "attachment_id" UUID,
    "extraction" JSONB,
    "manually_edited" BOOLEAN NOT NULL DEFAULT false,
    "submitted_by_id" UUID,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "review_note" VARCHAR(500),
    "substitution_id" UUID,
    "cancelled_by_id" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "leave_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "leave_requests_attachment_id_key" ON "leave_requests"("attachment_id");

-- CreateIndex
CREATE UNIQUE INDEX "leave_requests_substitution_id_key" ON "leave_requests"("substitution_id");

-- CreateIndex
CREATE INDEX "leave_requests_tenant_id_status_ends_on_idx" ON "leave_requests"("tenant_id", "status", "ends_on");

-- CreateIndex
CREATE INDEX "leave_requests_tenant_id_user_id_starts_on_idx" ON "leave_requests"("tenant_id", "user_id", "starts_on");

-- AddForeignKey
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_user_id_tenant_id_fkey" FOREIGN KEY ("user_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_attachment_id_fkey" FOREIGN KEY ("attachment_id") REFERENCES "attachments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_submitted_by_id_fkey" FOREIGN KEY ("submitted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_substitution_id_fkey" FOREIGN KEY ("substitution_id") REFERENCES "supervisor_substitutions"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Invariantes que Prisma no expresa.
ALTER TABLE "leave_requests"
  ADD CONSTRAINT "leave_requests_dates_check" CHECK ("ends_on" >= "starts_on"),
  -- La licencia médica siempre lleva su respaldo (PDF o foto).
  ADD CONSTRAINT "leave_requests_medical_file_check" CHECK ("kind" <> 'MEDICAL_LEAVE' OR "attachment_id" IS NOT NULL),
  ADD CONSTRAINT "leave_requests_review_check" CHECK ("status" NOT IN ('APPROVED', 'REJECTED') OR "reviewed_at" IS NOT NULL),
  ADD CONSTRAINT "leave_requests_cancel_check" CHECK ("status" <> 'CANCELLED' OR "cancelled_at" IS NOT NULL);
