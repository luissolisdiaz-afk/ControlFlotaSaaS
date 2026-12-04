# Instalación con Docker

Instala ControlFlota completo (PostgreSQL, API, web con HTTPS) en un servidor **Ubuntu Server
24.04** de 64 bits, amd64 o arm64: un VPS (Contabo) para producción o un equipo de la red local
(por ejemplo una Raspberry Pi 4) para pruebas.

```bash
cd deploy
./preparar.sh                 # crea .env con claves aleatorias y la IP del equipo (o: ./preparar.sh midominio.cl)
docker compose up -d --build  # construye y arranca; la primera vez carga los datos demo
```

Para publicar en internet una instalación ya hecha (dominio propio o DuckDNS, certificado de
Let's Encrypt): `./dominio.sh miflota.duckdns.org <token>` y `docker compose up -d`.

Guía paso a paso: [docs/instalacion/ubuntu-server.md](../docs/instalacion/ubuntu-server.md).

| Archivo | Para qué |
|---|---|
| `compose.yaml` | Servicios, volúmenes y límites de memoria (pensados para un equipo de 4 GB) |
| `dominio.sh` | Cambia `.env` a un dominio público (y activa el actualizador de DuckDNS) |
| `.env.example` | Variables; `preparar.sh` genera `.env` a partir de este |
| `docker/api.Dockerfile` | API NestJS; al arrancar aplica migraciones y, si `DEMO_SEED=true` y la base está vacía, el seed |
| `docker/web.Dockerfile` | Compila la web en modo `http` (API real) y la sirve con Caddy |
| `compose.roadsafe.yaml` | Mismo servidor que Roadsafe GPS (Traccar): web en `/operacion/` detrás de su nginx. Guía: [docs/instalacion/roadsafe.md](../docs/instalacion/roadsafe.md) |
| `docker/Caddyfile` | HTTPS (certificado propio en la LAN o Let's Encrypt con dominio) y proxy de `/api` |

El `docker-compose.yml` de la raíz sigue siendo solo para desarrollo (Postgres + MinIO).
