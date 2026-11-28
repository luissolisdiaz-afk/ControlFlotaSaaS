#!/usr/bin/env bash
# Publica una instalación existente con un dominio y certificado real de Let's Encrypt.
# Cambia solo deploy/.env (las claves y los datos no se tocan).
#   ./dominio.sh miflota.duckdns.org <token-de-duckdns>   -> DuckDNS (actualiza la IP sola)
#   ./dominio.sh flota.midominio.cl                       -> dominio propio (registro A ya creado)
# Después: docker compose up -d
set -euo pipefail
cd "$(dirname "$0")"

DOMINIO="${1:-}"
TOKEN="${2:-}"
[ -f .env ] || { echo "Falta deploy/.env: ejecuta primero ./preparar.sh"; exit 1; }
if [ -z "$DOMINIO" ] || [[ "$DOMINIO" =~ ^[0-9.]+$ ]] || [[ "$DOMINIO" != *.* ]]; then
  echo "Uso: ./dominio.sh miflota.duckdns.org <token>   o   ./dominio.sh flota.midominio.cl"
  exit 1
fi
DOMINIO="$(echo "$DOMINIO" | tr 'A-Z' 'a-z' | sed -e 's|^https\?://||' -e 's|/.*$||')"
if [[ "$DOMINIO" == *.duckdns.org && -z "$TOKEN" ]]; then
  echo "Para DuckDNS falta el token (aparece arriba en duckdns.org al iniciar sesión)."
  exit 1
fi

cp .env ".env.respaldo-$(date +%Y%m%d-%H%M%S)"
chmod 600 .env.respaldo-*

# Pone (o agrega) una variable en .env.
poner() {
  if grep -q "^$1=" .env; then
    sed -i "s|^$1=.*|$1=$2|" .env
  else
    echo "$1=$2" >> .env
  fi
}

# La IP local anterior sigue funcionando (certificado propio de Caddy) como LAN_HOST.
ANTES="$(grep -E '^PUBLIC_HOST=' .env | cut -d= -f2- | tr -d '"')"
if [[ "$ANTES" =~ ^[0-9.]+$ ]]; then
  poner LAN_HOST "$ANTES"
elif ! grep -q '^LAN_HOST=.' .env; then
  IP="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^(10|192\.168|172\.(1[6-9]|2[0-9]|3[01]))\.' | head -n1 || true)"
  [ -n "$IP" ] && poner LAN_HOST "$IP"
fi

poner PUBLIC_HOST "$DOMINIO"
poner TLS_MODE ""
# Expuesto a internet: no permitir que la app llame a direcciones de la red interna (SSRF).
poner ALLOW_PRIVATE_URLS false

if [[ "$DOMINIO" == *.duckdns.org ]]; then
  poner DUCKDNS_TOKEN "$TOKEN"
  poner COMPOSE_PROFILES duckdns
fi

echo "Listo: deploy/.env apunta a https://$DOMINIO"
grep -q '^LAN_HOST=.' .env && echo "En la red local también: https://$(grep '^LAN_HOST=' .env | cut -d= -f2)"
echo "Ahora ejecuta:  docker compose up -d"
