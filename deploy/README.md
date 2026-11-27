# Instalación con Docker

Instala ControlFlota completo (PostgreSQL, API, web con HTTPS) en un solo equipo: Raspberry Pi 4
(arm64) para pruebas o un VPS (amd64) para producción.

```bash
cd deploy
./preparar.sh                 # crea .env con claves aleatorias y la IP del equipo
docker compose up -d --build  # construye y arranca; la primera vez carga los datos demo
```

Guía paso a paso: [docs/instalacion/raspberry-pi.md](../docs/instalacion/raspberry-pi.md).

| Archivo | Para qué |
|---|---|
| `compose.yaml` | Servicios, volúmenes y límites de memoria (pensados para una Pi de 4 GB) |
| `.env.example` | Variables; `preparar.sh` genera `.env` a partir de este |
| `docker/api.Dockerfile` | API NestJS; al arrancar aplica migraciones y, si `DEMO_SEED=true` y la base está vacía, el seed |
| `docker/web.Dockerfile` | Compila la web en modo `http` (API real) y la sirve con Caddy |
| `docker/Caddyfile` | HTTPS (certificado propio en la LAN o Let's Encrypt con dominio) y proxy de `/api` |

El `docker-compose.yml` de la raíz sigue siendo solo para desarrollo (Postgres + MinIO).
