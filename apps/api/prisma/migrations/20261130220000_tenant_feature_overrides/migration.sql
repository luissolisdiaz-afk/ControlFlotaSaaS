-- Funciones Pro por empresa: el dueño de la plataforma puede activar o desactivar cada una
-- sin importar el plan. Lo que no aparece en el JSON sigue al plan.
ALTER TABLE "tenants" ADD COLUMN "feature_overrides" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_feature_overrides_object_chk" CHECK (jsonb_typeof("feature_overrides") = 'object');

-- Plan Pro (y planes superiores que ya traían Power BI): ahora incluyen también la rendición de
-- gastos con e-RUT y la integración GPS. El Plan Básico no incluye funciones Pro.
UPDATE "plans"
SET "features" = ARRAY(SELECT DISTINCT unnest("features" || ARRAY['expenses', 'powerbi', 'gps', 'driver_scoring']::text[]) ORDER BY 1)
WHERE "code" IN ('professional', 'enterprise');

-- Las empresas que ya usan GPS o rendiciones con un plan sin esas funciones no pierden nada:
-- se les deja activada la función como excepción del dueño.
UPDATE "tenants" t
SET "feature_overrides" = t."feature_overrides" || '{"gps": true}'::jsonb
WHERE EXISTS (SELECT 1 FROM "gps_integrations" g WHERE g."tenant_id" = t."id")
  AND NOT EXISTS (SELECT 1 FROM "plans" p WHERE p."code" = t."plan" AND 'gps' = ANY(p."features"));

UPDATE "tenants" t
SET "feature_overrides" = t."feature_overrides" || '{"expenses": true}'::jsonb
WHERE (EXISTS (SELECT 1 FROM "expense_invoices" e WHERE e."tenant_id" = t."id")
       OR EXISTS (SELECT 1 FROM "erut_documents" d WHERE d."tenant_id" = t."id"))
  AND NOT EXISTS (SELECT 1 FROM "plans" p WHERE p."code" = t."plan" AND 'expenses' = ANY(p."features"));
