-- Resúmenes periódicos por correo (diario, semanal o mensual) ya enviados.
CREATE TABLE "summary_deliveries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "recipient_hash" CHAR(64) NOT NULL,
    "period_key" VARCHAR(20) NOT NULL,
    "sent_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "summary_deliveries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "summary_deliveries_tenant_id_recipient_hash_period_key_key" ON "summary_deliveries"("tenant_id", "recipient_hash", "period_key");

ALTER TABLE "summary_deliveries" ADD CONSTRAINT "summary_deliveries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
