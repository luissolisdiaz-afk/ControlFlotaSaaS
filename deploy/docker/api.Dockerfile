# API NestJS + Prisma. Funciona igual en amd64 (VPS como Contabo) y arm64 (p. ej. Raspberry Pi):
# Prisma descarga el motor de la arquitectura donde se construye la imagen y sharp
# (compresión de fotos y PDF) trae binarios oficiales musl para amd64 y arm64.
# Alpine ya trae libssl 3, que es lo que necesita Prisma.
FROM node:22-alpine

WORKDIR /app

# 1) Dependencias (capa en caché mientras no cambien los package.json).
#    Se instalan también las de desarrollo: el contenedor ejecuta `prisma migrate deploy`
#    y el seed (tsx) al arrancar.
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
#    pdf.js instala @napi-rs/canvas como opcional, pero la API no dibuja PDF (solo lee su
#    texto, que funciona sin él): se quita para no cargar un binario nativo que no se usa.
RUN npm ci -w @controlflota/api --no-audit --no-fund \
 && rm -rf node_modules/@napi-rs

# 2) Código y compilación.
COPY apps/api apps/api
COPY docs/legal docs/legal
RUN npm run prisma:generate -w @controlflota/api \
 && npm run build -w @controlflota/api

COPY deploy/docker/api-entrypoint.sh /usr/local/bin/api-entrypoint.sh
RUN chmod +x /usr/local/bin/api-entrypoint.sh \
 && mkdir -p /data/uploads && chown -R node:node /data

ENV NODE_ENV=production \
    PORT=3000 \
    STORAGE_DRIVER=local \
    STORAGE_LOCAL_DIR=/data/uploads

USER node
WORKDIR /app/apps/api
EXPOSE 3000
ENTRYPOINT ["api-entrypoint.sh"]
