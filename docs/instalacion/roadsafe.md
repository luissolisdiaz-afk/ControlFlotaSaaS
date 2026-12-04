# Control Flota como módulos de empresa de Roadsafe GPS (Traccar)

Roadsafe GPS (Traccar, repositorio `trapupgrade`) es la plataforma de todos los clientes. Los
particulares siguen solo con Traccar. A las empresas se les activan módulos de Control Flota y
entran a ellos desde el menú **Operación** del mapa, sin otra contraseña.

```
https://gps.roadsafe.cl/            -> Traccar (nginx -> 127.0.0.1:8082)
https://gps.roadsafe.cl/operacion/  -> Control Flota (nginx -> 127.0.0.1:8090 -> Caddy -> web y API)
```

## 1. Instalar Control Flota en el mismo servidor

Necesita Docker y Docker Compose 2.24 o más nuevo (`docker compose version`).

```bash
cd ~/ControlFlotaSaaS/deploy
./preparar.sh gps.roadsafe.cl
docker compose -f compose.yaml -f compose.roadsafe.yaml up -d --build
```

No usa los puertos 80 y 443 (los tiene nginx): la web queda en `127.0.0.1:8090`.

## 2. Publicarlo en nginx

El instalador de `trapupgrade` ya trae este bloque. En un nginx hecho a mano, dentro del
`server` de `gps.roadsafe.cl`:

```nginx
location /operacion/ {
    client_max_body_size 25m;
    proxy_pass http://127.0.0.1:8090;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

## 3. Activar módulos a una empresa

En Traccar, como administrador: **Configuración → Usuarios → (usuario de la empresa) → Módulos
Roadsafe**. Cada casilla es un atributo que solo un administrador puede cambiar:

| Atributo de Traccar | Módulo de Control Flota |
| --- | --- |
| `modulo.checklists` | Checklists y rutas |
| `modulo.mantenciones` | Mantenciones |
| `modulo.documentos` | Documentos de vehículos |
| `modulo.gastos` | Gastos y facturas (e-RUT) |
| `modulo.conductores` | Evaluación de conductores |
| `modulo.powerbi` | Power BI / Excel |
| `modulo.gpsExterno` | GPS de otro proveedor por API (Wialon, Plaspy…) |
| `modulo.empresa` | (texto) Nombre de la empresa al crearla |
| `modulo.cuenta` | (texto) Correo de una cuenta que ya existe en Control Flota y que este usuario debe usar |

La primera vez que la empresa abre **Operación** se crea sola su empresa en Control Flota, con
ese usuario como gerente (Admin) y el plan de `TRACCAR_SSO_PLAN` (vacío = el plan activo más
barato). Desde ahí el gerente crea supervisores y conductores como siempre; los conductores usan
la app de Control Flota con su correo y contraseña.

Cada vez que el gerente entra, los módulos de Traccar mandan sobre las funciones de su empresa.
Sin ningún módulo activo, ya no entra a Operación.

Reglas de seguridad:
- Control Flota no confía en el navegador: pregunta a Traccar (`GET /api/session` con la cookie
  de sesión) quién es la persona.
- Nunca vincula una cuenta solo porque el correo coincide (en Traccar el correo no se verifica).
  Para una empresa que ya usaba Control Flota, el administrador de Traccar escribe su correo en
  `modulo.cuenta`.
- Un administrador de Traccar solo entra a la cuenta que se le indique en `modulo.cuenta`.

## Variables (deploy/.env)

| Variable | Para qué |
| --- | --- |
| `TRACCAR_SSO_URL` | Dirección de Traccar para validar la sesión. Por defecto `https://<PUBLIC_HOST>` (el nginx del mismo servidor). |
| `TRACCAR_SSO_PLAN` | Código del plan para las empresas que se crean desde Traccar. |
| `VITE_TRACCAR_URL` | A dónde lleva "Volver al mapa" (por defecto `/`). |

## Raspberry de pruebas (sin dominio con HTTPS)

En la Raspberry Traccar atiende directo en el puerto 8082. Para probar Operación hace falta un
nginx simple delante, en el puerto 80, así el mapa y `/operacion/` quedan en la misma dirección:

```bash
sudo apt install -y nginx
sudo tee /etc/nginx/sites-available/roadsafe-prueba >/dev/null <<'NGINX'
map $http_upgrade $connection_upgrade { default upgrade; '' close; }
server {
    listen 80 default_server;
    client_max_body_size 25m;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    location /operacion/ { proxy_pass http://127.0.0.1:8090; }
    location /api/socket {
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 3600s;
        proxy_pass http://127.0.0.1:8082;
    }
    location / { proxy_buffering off; proxy_pass http://127.0.0.1:8082; }
}
NGINX
sudo rm -f /etc/nginx/sites-enabled/default
sudo ln -sf /etc/nginx/sites-available/roadsafe-prueba /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

Y en `deploy/.env`: `PUBLIC_HOST=192.168.1.90` (la IP de la Raspberry) y
`TRACCAR_SSO_URL=http://192.168.1.90:8082`. Se entra por `http://192.168.1.90/`; sin HTTPS el
navegador no deja usar la cámara para las fotos de los checklists, eso queda para producción.
