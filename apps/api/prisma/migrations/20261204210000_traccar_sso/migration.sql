-- Entrada desde Roadsafe GPS (Traccar): id del usuario de Traccar vinculado a cada cuenta.
ALTER TABLE "users" ADD COLUMN "traccar_user_id" INTEGER;
CREATE UNIQUE INDEX "users_traccar_user_id_key" ON "users"("traccar_user_id");
