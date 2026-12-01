-- Gasto "Otro": quien lo sube escribe qué es. Solo se guarda con categoría OTHER.
-- Las rendiciones "Otro" ya cargadas quedan sin detalle; la API lo pide al volver a editarlas.
ALTER TABLE "expense_invoices" ADD COLUMN "category_detail" VARCHAR(120);

ALTER TABLE "expense_invoices"
  ADD CONSTRAINT "expense_invoices_category_detail_chk"
  CHECK ("category" = 'OTHER' OR "category_detail" IS NULL);
