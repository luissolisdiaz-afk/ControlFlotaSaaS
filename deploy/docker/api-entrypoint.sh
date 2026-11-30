#!/bin/sh
# Arranque de la API: aplica migraciones, carga el catálogo base y (solo en pruebas) los datos demo.
set -e
cd /app/apps/api

echo "[controlflota] Aplicando migraciones…"
npx --no-install prisma migrate deploy

# Planes, plantillas globales y textos legales: solo crea lo que falta, nunca pisa lo editado.
npx --no-install tsx prisma/seed-base.ts

if [ "${DEMO_SEED:-false}" = "true" ]; then
  # Solo si la base está vacía: el seed restablece los datos demo, y no queremos
  # borrar lo que se haya probado cada vez que se reinicia el contenedor.
  if node -e "const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();p.user.count().then(n=>process.exit(n>0?1:0)).catch(e=>{console.error(e);process.exit(2)})"; then
    echo "[controlflota] Base vacía: cargando datos demo (DEMO_SEED=true)…"
    npx --no-install prisma db seed
  else
    echo "[controlflota] La base ya tiene datos: no se carga el seed."
  fi
fi

# Sin administrador de la plataforma: la web muestra el asistente de primera instalación.
if node -e "const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();p.user.count({where:{role:'SUPERADMIN'}}).then(n=>process.exit(n>0?1:0)).catch(()=>process.exit(1))"; then
  echo "[controlflota] Primera instalación: abre la web y crea el administrador de la plataforma."
  if [ -n "${SETUP_CODE:-}" ]; then echo "[controlflota] Código de instalación: ${SETUP_CODE}"; fi
fi

echo "[controlflota] Iniciando API…"
exec node dist/main.js
