-- Configuración de la plataforma (SMTP, WhatsApp / Evolution API) editable desde el panel del dueño.
CREATE TABLE "platform_settings" (
    "key" VARCHAR(40) NOT NULL,
    "value" JSONB NOT NULL,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "platform_settings_pkey" PRIMARY KEY ("key")
);

-- Solo claves conocidas y siempre un objeto JSON.
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_key_chk" CHECK ("key" IN ('smtp', 'whatsapp'));
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_value_chk" CHECK (jsonb_typeof("value") = 'object');
