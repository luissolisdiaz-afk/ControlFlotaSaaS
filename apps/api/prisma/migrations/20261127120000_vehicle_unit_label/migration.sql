-- El nombre del móvil lo define el cliente (texto libre), no un número fijo.
ALTER TABLE "vehicles" ADD COLUMN "unit_label" VARCHAR(40);
UPDATE "vehicles" SET "unit_label" = "unit_number"::text WHERE "unit_number" IS NOT NULL;

DROP INDEX IF EXISTS "vehicles_group_unit_number_key";
ALTER TABLE "vehicles" DROP CONSTRAINT IF EXISTS "vehicles_unit_number_chk";
ALTER TABLE "vehicles" DROP COLUMN "unit_number";

-- Invariantes que Prisma no expresa
-- El nombre del móvil no se repite dentro del mismo grupo (sin distinguir mayúsculas, solo activos).
CREATE UNIQUE INDEX "vehicles_group_unit_label_key" ON "vehicles" ("tenant_id", "group_id", lower("unit_label"))
  WHERE "group_id" IS NOT NULL AND "unit_label" IS NOT NULL AND "archived_at" IS NULL;
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_unit_label_chk" CHECK ("unit_label" IS NULL OR length(btrim("unit_label")) > 0);
