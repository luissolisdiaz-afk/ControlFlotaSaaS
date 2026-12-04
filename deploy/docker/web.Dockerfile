# Web (React + Vite) compilada y servida por Caddy, que además:
#  - reenvía /api/* a la API (mismo origen: sin CORS),
#  - pone HTTPS (certificado propio en la LAN o Let's Encrypt con dominio).
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci -w @controlflota/web --no-audit --no-fund

# La web reutiliza archivos de la API (contrato de plantillas, seed, lector de facturas)
# y lee los textos legales de docs/legal.
COPY apps/api/src apps/api/src
COPY apps/api/prisma/seed apps/api/prisma/seed
COPY apps/api/tsconfig.json apps/api/
COPY docs docs
COPY apps/web apps/web

# La demo instalada usa la API real (no los datos de prueba del navegador).
ARG VITE_DATA_SOURCE=http
ARG VITE_API_URL=/api/v1
ARG VITE_MAP_TILES_URL=
# Como módulos de Roadsafe GPS (compose.roadsafe.yaml): la web cuelga de /operacion/ y el
# enlace "Volver al mapa" lleva a la web de Traccar.
ARG VITE_BASE_PATH=/
ARG VITE_TRACCAR_URL=
ENV VITE_DATA_SOURCE=$VITE_DATA_SOURCE \
    VITE_API_URL=$VITE_API_URL \
    VITE_MAP_TILES_URL=$VITE_MAP_TILES_URL \
    VITE_BASE_PATH=$VITE_BASE_PATH \
    VITE_TRACCAR_URL=$VITE_TRACCAR_URL \
    NODE_OPTIONS=--max-old-space-size=2048
RUN npm run build -w @controlflota/web

FROM caddy:2.10-alpine
# Caddyfile = instalación propia con HTTPS; Caddyfile.roadsafe = detrás del nginx de Roadsafe.
ARG CADDYFILE=Caddyfile
COPY deploy/docker/${CADDYFILE} /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/dist /srv
