#!/bin/sh
# Arranque de la API: aplica migraciones, carga los datos demo la primera vez y arranca.
set -e
cd /app/apps/api

echo "[controlflota] Aplicando migraciones…"
npx --no-install prisma migrate deploy

if [ "${DEMO_SEED:-false}" = "true" ]; then
  # Solo si la base está vacía: el seed restablece los datos demo, y no queremos
  # borrar lo que se haya probado cada vez que se reinicia el contenedor.
  if node -e "const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();p.user.count().then(n=>process.exit(n>0?1:0)).catch(e=>{console.error(e);process.exit(2)})"; then
    echo "[controlflota] Base vacía: cargando datos demo…"
    npx --no-install prisma db seed
  else
    echo "[controlflota] La base ya tiene datos: no se carga el seed."
  fi
fi

echo "[controlflota] Iniciando API…"
exec node dist/main.js
