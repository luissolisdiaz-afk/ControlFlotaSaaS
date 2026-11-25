-- CreateEnum
CREATE TYPE "legal_document_type" AS ENUM ('TERMS_OF_SERVICE', 'PRIVACY_POLICY', 'DATA_PROCESSING_AGREEMENT', 'COOKIE_POLICY');

-- CreateEnum
CREATE TYPE "legal_acceptance_method" AS ENUM ('SIGNUP_CHECKBOX', 'RE_ACCEPT_PROMPT', 'ADMIN_ON_BEHALF_OF_TENANT');

-- CreateEnum
CREATE TYPE "email_category" AS ENUM ('PRODUCT_UPDATES', 'MARKETING', 'ACTIVITY_DIGEST');

-- CreateEnum
CREATE TYPE "email_preference_source" AS ENUM ('SIGNUP', 'SETTINGS', 'UNSUBSCRIBE_LINK', 'ONE_CLICK_HEADER', 'ADMIN');

-- AlterEnum
ALTER TYPE "tenant_status" ADD VALUE 'CANCELLED';

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "cancel_effective_at" TIMESTAMPTZ(3),
ADD COLUMN     "cancel_requested_at" TIMESTAMPTZ(3),
ADD COLUMN     "cancel_requested_by_id" UUID,
ADD COLUMN     "cancellation_reason" VARCHAR(500),
ADD COLUMN     "cancelled_at" TIMESTAMPTZ(3),
ADD COLUMN     "current_period_ends_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "legal_documents" (
    "id" UUID NOT NULL,
    "type" "legal_document_type" NOT NULL,
    "version" VARCHAR(20) NOT NULL,
    "locale" "locale" NOT NULL DEFAULT 'es',
    "title" VARCHAR(200) NOT NULL,
    "url" TEXT NOT NULL,
    "content_sha256" CHAR(64) NOT NULL,
    "requires_reacceptance" BOOLEAN NOT NULL DEFAULT true,
    "effective_at" TIMESTAMPTZ(3) NOT NULL,
    "published_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legal_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "legal_acceptances" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "tenant_id" UUID,
    "document_id" UUID NOT NULL,
    "method" "legal_acceptance_method" NOT NULL,
    "accepted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip_address" VARCHAR(45),
    "user_agent" VARCHAR(512),

    CONSTRAINT "legal_acceptances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_preferences" (
    "user_id" UUID NOT NULL,
    "category" "email_category" NOT NULL,
    "subscribed" BOOLEAN NOT NULL,
    "source" "email_preference_source" NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_preferences_pkey" PRIMARY KEY ("user_id","category")
);

-- CreateTable
CREATE TABLE "cookie_consents" (
    "id" UUID NOT NULL,
    "visitor_id" UUID NOT NULL,
    "user_id" UUID,
    "policy_version" VARCHAR(20) NOT NULL,
    "analytics" BOOLEAN NOT NULL,
    "marketing" BOOLEAN NOT NULL,
    "ip_truncated" VARCHAR(45),
    "user_agent" VARCHAR(512),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cookie_consents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "legal_documents_type_locale_effective_at_idx" ON "legal_documents"("type", "locale", "effective_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "legal_documents_type_version_locale_key" ON "legal_documents"("type", "version", "locale");

-- CreateIndex
CREATE INDEX "legal_acceptances_tenant_id_accepted_at_idx" ON "legal_acceptances"("tenant_id", "accepted_at" DESC);

-- CreateIndex
CREATE INDEX "legal_acceptances_document_id_idx" ON "legal_acceptances"("document_id");

-- CreateIndex
CREATE UNIQUE INDEX "legal_acceptances_user_id_document_id_key" ON "legal_acceptances"("user_id", "document_id");

-- CreateIndex
CREATE INDEX "email_preferences_category_subscribed_idx" ON "email_preferences"("category", "subscribed");

-- CreateIndex
CREATE INDEX "cookie_consents_visitor_id_created_at_idx" ON "cookie_consents"("visitor_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "cookie_consents_user_id_idx" ON "cookie_consents"("user_id");

-- AddForeignKey
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_cancel_requested_by_id_fkey" FOREIGN KEY ("cancel_requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_acceptances" ADD CONSTRAINT "legal_acceptances_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_acceptances" ADD CONSTRAINT "legal_acceptances_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_acceptances" ADD CONSTRAINT "legal_acceptances_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "legal_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_preferences" ADD CONSTRAINT "email_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cookie_consents" ADD CONSTRAINT "cookie_consents_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- =============================================================================
-- Invariantes que Prisma no sabe expresar
-- =============================================================================

-- Cancelación de plan: fechas coherentes y estado CANCELLED con fecha.
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_cancel_dates_chk" CHECK (
  (cancel_effective_at IS NULL OR cancel_requested_at IS NOT NULL) AND
  (cancel_effective_at IS NULL OR cancel_effective_at >= cancel_requested_at)
);
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_cancelled_status_chk"
  CHECK (status::text <> 'CANCELLED' OR cancelled_at IS NOT NULL);

-- Documentos legales: hash SHA-256 en hexadecimal minúscula.
ALTER TABLE "legal_documents" ADD CONSTRAINT "legal_documents_sha256_chk"
  CHECK (content_sha256 ~ '^[0-9a-f]{64}$');

-- Una versión publicada de un documento legal no se modifica ni se borra:
-- un cambio de texto es una versión nueva.
CREATE FUNCTION "legal_documents_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'legal_documents es inmutable: publica una versión nueva en lugar de modificar %', OLD.id
    USING ERRCODE = 'restrict_violation';
END;
$$;
CREATE TRIGGER "legal_documents_immutable_trg"
  BEFORE UPDATE OR DELETE ON "legal_documents"
  FOR EACH ROW EXECUTE FUNCTION "legal_documents_immutable"();

-- Aceptaciones legales: solo inserción. La única modificación permitida es
-- anonimizar la evidencia técnica (IP y user agent a NULL) al vencer su plazo
-- de retención; quién, qué versión y cuándo se conservan.
CREATE FUNCTION "legal_acceptances_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'legal_acceptances es solo inserción (no se puede borrar %)', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.document_id IS DISTINCT FROM OLD.document_id
     OR NEW.method IS DISTINCT FROM OLD.method
     OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
     OR (NEW.ip_address IS NOT NULL AND NEW.ip_address IS DISTINCT FROM OLD.ip_address)
     OR (NEW.user_agent IS NOT NULL AND NEW.user_agent IS DISTINCT FROM OLD.user_agent) THEN
    RAISE EXCEPTION 'legal_acceptances solo permite anonimizar ip_address/user_agent (fila %)', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "legal_acceptances_append_only_trg"
  BEFORE UPDATE OR DELETE ON "legal_acceptances"
  FOR EACH ROW EXECUTE FUNCTION "legal_acceptances_append_only"();

-- Consentimiento de cookies: también es evidencia, solo inserción.
CREATE FUNCTION "cookie_consents_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Permitido: ON DELETE SET NULL de user_id cuando se borra el usuario.
  IF TG_OP = 'UPDATE' AND NEW.user_id IS NULL
     AND (to_jsonb(NEW) - 'user_id') = (to_jsonb(OLD) - 'user_id') THEN
    RETURN NEW;
  END IF;
  -- Permitido: purga por plazo de retención (DELETE de filas antiguas).
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'cookie_consents es solo inserción: registra una elección nueva (fila %)', OLD.id
    USING ERRCODE = 'restrict_violation';
END;
$$;
CREATE TRIGGER "cookie_consents_append_only_trg"
  BEFORE UPDATE OR DELETE ON "cookie_consents"
  FOR EACH ROW EXECUTE FUNCTION "cookie_consents_append_only"();
