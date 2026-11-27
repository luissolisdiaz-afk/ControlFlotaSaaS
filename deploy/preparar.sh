#!/usr/bin/env bash
# Crea deploy/.env con secretos aleatorios y la dirección de este servidor Ubuntu.
#   ./preparar.sh                       -> usa la IP local (https://<ip>, certificado propio)
#   ./preparar.sh flota.midominio.cl    -> usa ese dominio con Let's Encrypt
set -euo pipefail
cd "$(dirname "$0")"

if [ -f .env ]; then
  echo "Ya existe deploy/.env: no se toca (bórralo si quieres generarlo de nuevo)."
  exit 0
fi
command -v openssl >/dev/null || { echo "Falta openssl: sudo apt install -y openssl"; exit 1; }
command -v docker >/dev/null || echo "Aviso: falta Docker (ver paso 3 de docs/instalacion/ubuntu-server.md)."

rand() { openssl rand -base64 48 | tr -d '\n/+=' | cut -c1-48; }

HOST="${1:-$(hostname -I 2>/dev/null | awk '{print $1}')}"
[ -n "$HOST" ] || { echo "No pude detectar la IP. Ejecuta: ./preparar.sh <ip-o-dominio>"; exit 1; }
# Una IP o un nombre .local no pueden tener certificado de Let's Encrypt: se usa el de Caddy.
if [[ "$HOST" =~ ^[0-9.]+$ || "$HOST" == *.local || "$HOST" == localhost ]]; then
  TLS='"tls internal"'
else
  TLS=""
fi

sed \
  -e "s|^PUBLIC_HOST=.*|PUBLIC_HOST=$HOST|" \
  -e "s|^TLS_MODE=.*|TLS_MODE=$TLS|" \
  -e "s|^SEED_DEFAULT_PASSWORD=.*|SEED_DEFAULT_PASSWORD=\"Demo1234!\"|" \
  -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(rand)|" \
  -e "s|^JWT_ACCESS_SECRET=.*|JWT_ACCESS_SECRET=$(rand)|" \
  -e "s|^PASSWORD_TOKEN_SECRET=.*|PASSWORD_TOKEN_SECRET=$(rand)|" \
  -e "s|^UNSUBSCRIBE_TOKEN_SECRET=.*|UNSUBSCRIBE_TOKEN_SECRET=$(rand)|" \
  -e "s|^FILE_URL_SECRET=.*|FILE_URL_SECRET=$(rand)|" \
  -e "s|^GPS_WEBHOOK_SECRET=.*|GPS_WEBHOOK_SECRET=$(rand)|" \
  -e "s|^GPS_CREDENTIALS_KEY=.*|GPS_CREDENTIALS_KEY=$(openssl rand -base64 32)|" \
  .env.example > .env
chmod 600 .env

if [ -z "$TLS" ]; then
  # Servidor con dominio público: no permitir URLs de la red interna (protección SSRF).
  sed -i -e 's|^ALLOW_PRIVATE_URLS=.*|ALLOW_PRIVATE_URLS=false|' .env
fi

echo "Listo: deploy/.env creado para https://$HOST"
echo "Guarda una copia de deploy/.env en un lugar seguro (contiene las claves)."
