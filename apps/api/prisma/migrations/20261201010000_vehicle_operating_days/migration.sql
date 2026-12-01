-- Días de operación propios de cada vehículo (vacío = calendario de la empresa).
ALTER TABLE "vehicles" ADD COLUMN "operating_days" SMALLINT[] NOT NULL DEFAULT ARRAY[]::SMALLINT[];
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_operating_days_valid" CHECK ("operating_days" <@ ARRAY[1,2,3,4,5,6,7]::SMALLINT[]);
