-- Panel del dueño: trabajadores internos (STAFF), tickets de soporte y avisos de demo.
-- CreateEnum
CREATE TYPE "ticket_status" AS ENUM ('OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER', 'RESOLVED', 'CLOSED');

-- CreateEnum
CREATE TYPE "ticket_category" AS ENUM ('QUESTION', 'PROBLEM', 'BILLING', 'ACCOUNT', 'SUGGESTION');

-- CreateEnum
CREATE TYPE "ticket_priority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');

-- AlterEnum
ALTER TYPE "user_role" ADD VALUE 'STAFF';

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "trial_notice_days" INTEGER;

-- CreateTable
CREATE TABLE "support_tickets" (
    "id" UUID NOT NULL,
    "number" SERIAL NOT NULL,
    "tenant_id" UUID,
    "created_by_id" UUID NOT NULL,
    "assigned_to_id" UUID,
    "subject" VARCHAR(160) NOT NULL,
    "category" "ticket_category" NOT NULL DEFAULT 'QUESTION',
    "priority" "ticket_priority" NOT NULL DEFAULT 'NORMAL',
    "status" "ticket_status" NOT NULL DEFAULT 'OPEN',
    "last_message_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_ticket_messages" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "author_id" UUID,
    "body" TEXT NOT NULL,
    "internal" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_ticket_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "support_tickets_number_key" ON "support_tickets"("number");

-- CreateIndex
CREATE INDEX "support_tickets_status_last_message_at_idx" ON "support_tickets"("status", "last_message_at");

-- CreateIndex
CREATE INDEX "support_tickets_tenant_id_last_message_at_idx" ON "support_tickets"("tenant_id", "last_message_at");

-- CreateIndex
CREATE INDEX "support_tickets_created_by_id_idx" ON "support_tickets"("created_by_id");

-- CreateIndex
CREATE INDEX "support_ticket_messages_ticket_id_created_at_idx" ON "support_ticket_messages"("ticket_id", "created_at");

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_assigned_to_id_fkey" FOREIGN KEY ("assigned_to_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_ticket_messages" ADD CONSTRAINT "support_ticket_messages_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_ticket_messages" ADD CONSTRAINT "support_ticket_messages_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Usuarios de plataforma (SUPERADMIN y STAFF) nunca pertenecen a un tenant; el resto siempre.
-- Se compara como texto porque el valor STAFF recién agregado no puede usarse en la misma transacción.
ALTER TABLE "users" DROP CONSTRAINT "users_role_tenant_chk";
ALTER TABLE "users" ADD CONSTRAINT "users_role_tenant_chk"
  CHECK ((role::text IN ('SUPERADMIN', 'STAFF') AND tenant_id IS NULL) OR (role::text NOT IN ('SUPERADMIN', 'STAFF') AND tenant_id IS NOT NULL));

ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_subject_chk" CHECK (length(btrim(subject)) > 0);
ALTER TABLE "support_ticket_messages" ADD CONSTRAINT "support_ticket_messages_body_chk" CHECK (length(btrim(body)) > 0);

-- Nombres comerciales de los planes que se ofrecen al crear un cliente (Demo / Plan Básico / Plan Pro).
-- Solo si conservan el nombre original: si el dueño ya los renombró, se respetan.
UPDATE "plans" SET "name" = 'Plan Básico' WHERE "code" = 'standard' AND "name" = 'Estándar';
UPDATE "plans" SET "name" = 'Plan Pro' WHERE "code" = 'professional' AND "name" = 'Profesional';

-- Marca blanca: nombre de la plataforma que define el dueño en la primera instalación.
ALTER TABLE "platform_settings" DROP CONSTRAINT "platform_settings_key_chk";
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_key_chk" CHECK ("key" IN ('smtp', 'whatsapp', 'bank_transfer', 'branding'));
