#!/usr/bin/env bash
# Crea deploy/.env con secretos aleatorios y la dirección de este servidor Ubuntu.
#   ./preparar.sh                       -> usa la IP local (https://<ip>, certificado propio)
#   ./preparar.sh flota.midominio.cl    -> usa ese dominio con Let's Encrypt
#   ./preparar.sh miflota.duckdns.org <token>  -> DuckDNS (actualiza la IP pública sola)
#   --demo (en cualquier posición)      -> SOLO PRUEBAS: carga la empresa demo y 5 usuarios con Demo1234!
# Sin --demo (producción) la base parte vacía y la web pide crear el administrador de la plataforma.
# Para pasar a dominio una instalación que ya existe: ./dominio.sh
set -euo pipefail
cd "$(dirname "$0")"

DEMO=false
ARGS=()
for a in "$@"; do
  if [ "$a" = "--demo" ]; then DEMO=true; else ARGS+=("$a"); fi
done
set -- "${ARGS[@]+"${ARGS[@]}"}"

if [ -f .env ]; then
  echo "Ya existe deploy/.env: no se toca (bórralo si quieres generarlo de nuevo)."
  exit 0
fi
command -v openssl >/dev/null || { echo "Falta openssl: sudo apt install -y openssl"; exit 1; }
command -v docker >/dev/null || echo "Aviso: falta Docker (ver paso 3 de docs/instalacion/ubuntu-server.md)."

rand() { openssl rand -base64 48 | tr -d '\n/+=' | cut -c1-48; }
# Código de instalación legible (sin 0/O ni 1/l): XXXX-XXXX-XXXX
setup_code() { openssl rand -base64 96 | LC_ALL=C tr -dc 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' | cut -c1-12 | sed -E 's/(.{4})(.{4})(.{4})/\1-\2-\3/'; }
CODE="$(setup_code)"
if [ "$DEMO" = true ]; then SEED_PASS='"Demo1234!"'; else SEED_PASS=''; fi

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
  -e "s|^SEED_DEFAULT_PASSWORD=.*|SEED_DEFAULT_PASSWORD=$SEED_PASS|" \
  -e "s|^DEMO_SEED=.*|DEMO_SEED=$DEMO|" \
  -e "s|^SETUP_CODE=.*|SETUP_CODE=$CODE|" \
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
  # Desde la red local también se entra por la IP del equipo (certificado propio).
  IP="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^(10|192\.168|172\.(1[6-9]|2[0-9]|3[01]))\.' | head -n1 || true)"
  [ -n "$IP" ] && sed -i -e "s|^LAN_HOST=.*|LAN_HOST=$IP|" .env
  if [[ "$HOST" == *.duckdns.org ]]; then
    [ -n "${2:-}" ] || echo "Aviso: falta el token de DuckDNS (./preparar.sh $HOST <token>); la IP no se actualizará sola."
    if [ -n "${2:-}" ]; then
      sed -i -e "s|^DUCKDNS_TOKEN=.*|DUCKDNS_TOKEN=$2|" -e "s|^COMPOSE_PROFILES=.*|COMPOSE_PROFILES=duckdns|" .env
    fi
  fi
fi

echo "Listo: deploy/.env creado para https://$HOST"
echo "Guarda una copia de deploy/.env en un lugar seguro (contiene las claves)."
echo
if [ "$DEMO" = true ]; then
  echo "Modo PRUEBAS: se cargará la empresa demo con 5 usuarios (contraseña Demo1234!)."
else
  echo "Primera instalación: cuando levantes los contenedores abre https://$HOST"
  echo "y crea el administrador de la plataforma. El asistente te pedirá este código:"
  echo
  echo "    $CODE"
  echo
  echo "(Queda guardado en deploy/.env como SETUP_CODE.)"
fi
