# Instalar ControlFlota en un servidor Ubuntu Server

Esta guía deja ControlFlota funcionando en **cualquier equipo con Ubuntu Server 24.04 LTS de
64 bits**, sea un PC, un VPS (por ejemplo Contabo, para producción) o una Raspberry Pi 4 (para
pruebas). La API, la web y la base de datos corren en contenedores Docker. Los mismos archivos
(`deploy/`) sirven en procesadores **amd64** (Intel/AMD) y **arm64** (ARM, como la Raspberry):
Docker construye las imágenes para la arquitectura del equipo donde se ejecuta.

```
 Navegador / celular ──https──▶ Caddy (web + HTTPS) ──/api──▶ API NestJS ──▶ PostgreSQL
                                 puerto 443                   (fotos en disco)
```

Hay dos formas de dejarlo, y solo cambia el paso 5:

| | Red local (pruebas) | Servidor con dominio (producción) |
|---|---|---|
| Dirección | `https://IP-DEL-SERVIDOR` | `https://flota.midominio.cl` |
| Certificado | Propio de Caddy (aviso la primera vez) | Let's Encrypt, automático |
| Datos demo | Sí | Opcional |

## 1. Qué necesitas

| | Mínimo | Recomendado |
|---|---|---|
| Sistema | **Ubuntu Server 24.04 LTS de 64 bits** (amd64 o arm64) | |
| Memoria | 2 GB de RAM (justo) | **4 GB** o más |
| Disco | 32 GB | SSD; más espacio según fotos y facturas |
| Red | Acceso por SSH | IP fija (red local) o dominio con registro **A** (producción) |

En funcionamiento usa unos 150–300 MB y está limitado a ~1,3 GB en total (se puede subir, ver
paso 11). Lo que más memoria pide es **construir** las imágenes la primera vez; con menos de
4 GB de RAM activa el swap del paso 2.

## 2. Preparar Ubuntu Server

1. Instala **Ubuntu Server 24.04 LTS (64-bit)** con SSH activado. En un VPS ya viene instalado;
   en una Raspberry Pi ver el [anexo](#anexo-raspberry-pi-4).
2. Entra desde tu PC:
   ```bash
   ssh tu-usuario@IP-DEL-SERVIDOR
   ```
3. Actualiza el sistema:
   ```bash
   sudo apt update && sudo apt full-upgrade -y && sudo reboot
   ```
4. Si el equipo tiene menos de 4 GB de RAM o no tiene swap (`free -h`), crea 2 GB de swap:
   ```bash
   sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
   sudo mkswap /swapfile && sudo swapon /swapfile
   echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
   ```
5. Red local: **reserva la IP** del servidor en el router (DHCP estático); la app y su
   certificado quedan ligados a esa IP. Producción: abre los puertos 80 y 443
   (`sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw enable`) y apunta el
   dominio a la IP del servidor.

## 3. Instalar Docker

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
exit   # vuelve a entrar por SSH para que tome el grupo
docker run --rm hello-world   # comprueba que funciona
```

## 4. Descargar el código

El repositorio es privado: necesitas un *token* de GitHub (GitHub → Settings → Developer
settings → Personal access tokens → *Fine-grained*, con permiso de lectura de *Contents* sobre
`ControlFlotaSaaS`). Cuando `git` pida usuario pon tu usuario de GitHub y, como clave, pega el token.

```bash
sudo apt install -y git
git clone -b main https://github.com/luissolisdiaz-afk/ControlFlotaSaaS.git
cd ControlFlotaSaaS
```

Todo está en la rama `main`; el `-b main` asegura descargar esa rama aunque la portada de
GitHub muestre otra. Para actualizar más adelante: `git pull` dentro de la carpeta y volver a levantar los contenedores.

## 5. Configurar

```bash
cd deploy
./preparar.sh                       # red local: usa la IP del servidor
./preparar.sh flota.midominio.cl    # producción: usa el dominio y Let's Encrypt
```

Crea `deploy/.env` con claves aleatorias y la dirección del servidor (`PUBLIC_HOST`). Con un
dominio, Caddy obtiene el certificado de Let's Encrypt solo y `ALLOW_PRIVATE_URLS` queda en
`false`. En producción revisa además `DEMO_SEED` (ponlo en `false` si no quieres la empresa
demo) antes del primer arranque. **Guarda una copia de `deploy/.env`**: contiene la clave
que cifra las credenciales GPS y de correo; si se pierde hay que volver a ingresarlas.

## 6. Construir y arrancar

```bash
sudo apt install -y tmux && tmux   # opcional: la construcción sigue aunque se corte el SSH
docker compose up -d --build
```

La primera vez tarda (unos minutos en un VPS y del orden de **15 a 30 minutos** en una Raspberry Pi 4: descarga imágenes, instala
dependencias y compila la web). Las siguientes veces arranca en segundos. Al iniciar, la API
aplica las migraciones y, si la base está vacía, carga los datos demo.

Para ver cómo va: `docker compose ps` (la API debe quedar `healthy`) y `docker compose logs -f api`.

## 7. Entrar

Abre **https://PUBLIC_HOST** (por ejemplo `https://192.168.1.50` o `https://flota.midominio.cl`).
En red local el navegador mostrará un aviso de certificado la primera vez: es esperable, porque
el certificado lo emite el propio servidor. Elige *Configuración avanzada → Continuar*. (Para
quitar el aviso, ver el paso 8.) Con dominio no hay aviso.

Usuarios demo, todos con la clave **`Demo1234!`**:

| Rol | Correo |
|---|---|
| Dueño de la plataforma (Superadmin) | `superadmin@controlflota.example` |
| Admin de la empresa demo | `admin@transportes-andinos.example` |
| Supervisor | `supervisor@transportes-andinos.example` |
| Conductores | `conductor1@transportes-andinos.example`, `conductor2@transportes-andinos.example` |

La clave demo se cambia en `SEED_DEFAULT_PASSWORD` de `deploy/.env` **antes** del primer arranque.

## 8. Usarla desde el celular en red local (conductor)

Con dominio y Let's Encrypt este paso no hace falta. En red local, el celular debe estar en la
misma red Wi-Fi. La ubicación GPS y la cámara del navegador **solo
funcionan con HTTPS**, por eso la instalación siempre usa `https://`. Para que el celular confíe
en el certificado del servidor y no muestre avisos, instala su certificado raíz:

```bash
# En el servidor: copia el certificado raíz de Caddy a tu carpeta
docker compose cp web:/data/caddy/pki/authorities/local/root.crt ~/controlflota-ca.crt
# En tu PC: tráelo desde el servidor
scp tu-usuario@IP-DEL-SERVIDOR:controlflota-ca.crt .
```

Envíalo al celular (correo, WhatsApp a ti mismo, cable) y:

- **Android**: Ajustes → Seguridad → Más ajustes / Cifrado y credenciales → Instalar un
  certificado → **Certificado de CA** → elige el archivo.
- **iPhone**: ábrelo para descargar el perfil → Ajustes → Perfil descargado → Instalar. Luego
  Ajustes → General → Información → **Ajustes de confianza de certificados** → actívalo.

Puedes hacer lo mismo en el PC si no quieres ver el aviso. Este certificado solo vale para
este servidor; se conserva aunque reinicies o actualices.

## 9. Operación diaria

Todos los comandos se ejecutan en `ControlFlotaSaaS/deploy`.

| Qué | Comando |
|---|---|
| Ver estado | `docker compose ps` |
| Ver registros de la API | `docker compose logs -f api` |
| Detener / volver a iniciar | `docker compose stop` / `docker compose start` |
| Actualizar a la última versión | `git pull && docker compose up -d --build` |
| Respaldo de la base | `docker compose exec -T postgres pg_dump -U controlflota controlflota > respaldo-$(date +%F).sql` |
| Respaldo de fotos y facturas | `docker run --rm -v controlflota_uploads:/d -v $PWD:/r alpine tar czf /r/archivos-$(date +%F).tgz -C /d .` |
| Volver a la demo desde cero (**borra datos y fotos**) | `docker compose down && docker volume rm controlflota_pgdata controlflota_uploads && docker compose up -d` |

Los contenedores se inician solos al encender el servidor (`restart: unless-stopped`).

### Probar con un servidor GPS de tu red

`ALLOW_PRIVATE_URLS=true` (valor por defecto en red local) permite conectar un Traccar u otro
servidor GPS que esté en tu red local (`http://192.168...`). En producción queda en `false`.

### Entrar desde fuera de casa (servidor en red local)

Hay dos caminos:

- **Tailscale** (sin abrir puertos, lo más seguro): instálalo en el servidor y en tu celular/PC,
  pon la IP de Tailscale del servidor (100.x.y.z) en `PUBLIC_HOST` de `deploy/.env` y ejecuta
  `docker compose up -d`.
- **Dominio público gratis con DuckDNS** y certificado real de Let's Encrypt (sin avisos en el
  navegador ni certificado que instalar en el celular). Ver el paso siguiente.

### Publicar con DuckDNS (o con un dominio propio)

Requisitos: IP pública real (no CGNAT: la IP WAN del router debe coincidir con la que muestra
<https://ifconfig.me>) y en el router los puertos **TCP 80 y 443** redirigidos a la IP local
fija del servidor. Let's Encrypt usa el puerto 80 para validar el dominio, así que debe llegar.
Por IP pública (`https://201.x.y.z`) no funciona: los certificados reales solo se emiten para
nombres de dominio.

1. Entra a <https://www.duckdns.org> (con Google, GitHub, etc.), crea un subdominio (por
   ejemplo `miflota`) y copia el **token** que aparece arriba.
2. En el servidor:

   ```bash
   cd ~/ControlFlotaSaaS && git pull
   cd deploy
   ./dominio.sh miflota.duckdns.org TU-TOKEN
   docker compose up -d --build
   docker compose logs -f duckdns web   # Ctrl+C para salir
   ```

`dominio.sh` guarda una copia de `deploy/.env` (`.env.respaldo-FECHA`) y cambia solo la
dirección: `PUBLIC_HOST` pasa a ser el dominio, `TLS_MODE` queda vacío (Let's Encrypt), la IP
local anterior queda en `LAN_HOST` (en casa se sigue entrando por `https://192.168.x.y` con el
certificado propio), `ALLOW_PRIVATE_URLS=false`, y se activa el contenedor `duckdns`, que
avisa la IP pública a DuckDNS cada 5 minutos (en sus registros debe decir `OK`). Las claves, la
base y las fotos no se tocan.

En los registros de `web` debe aparecer `certificate obtained successfully` en uno o dos
minutos; luego abre **https://miflota.duckdns.org** desde cualquier lugar. Con un dominio
propio es igual: crea el registro **A** hacia tu IP pública y ejecuta `./dominio.sh
flota.midominio.cl` (sin token).

**Seguridad**: la app queda en internet. Cambia de inmediato la clave de los usuarios demo
(`Demo1234!`) o desactívalos, y usa claves largas.

Si el router no permite entrar a tu propio dominio desde dentro de casa (*NAT loopback*), en casa
usa `https://IP-LOCAL` o los datos del celular.

## 10. Problemas comunes

- **La construcción se corta o el servidor se congela**: falta memoria. Revisa que el swap esté activo
  (`free -h`) y vuelve a ejecutar `docker compose up -d --build`; retoma donde quedó.
- **«Configuración inválida» en los registros de la API**: falta o es débil alguna clave de
  `deploy/.env`. Bórralo y vuelve a ejecutar `./preparar.sh`. Si la base ya existía, bórrala
  también (`docker compose down && docker volume rm controlflota_pgdata`), porque cambia su clave.
- **Cambió la IP del servidor**: edita `PUBLIC_HOST` en `deploy/.env` y ejecuta
  `docker compose up -d`. El certificado nuevo se genera solo con la misma autoridad, así
  que el celular lo sigue aceptando.
- **El celular no pide permiso de ubicación**: estás entrando por `http://` o el certificado no
  es de confianza. Usa `https://` e instala el certificado del paso 8.
- **`ERR_SSL_PROTOCOL_ERROR` o certificado «Caddy Local Authority» al entrar por la IP pública**:
  Caddy solo tiene certificado para `PUBLIC_HOST` (y `LAN_HOST`). Para entrar desde internet
  usa un dominio (sección DuckDNS del paso 9), no la IP.
- **Let's Encrypt no entrega el certificado** (`docker compose logs web` muestra errores de
  *challenge*): el dominio no apunta a tu IP pública (`ping miflota.duckdns.org`), el puerto 80
  no llega al servidor, o tu proveedor usa CGNAT. Corrige y ejecuta `docker compose restart web`.
- **Error `http_502` al entrar o al iniciar sesión**: la web no logra hablar con la API. Revisa
  `docker compose ps` y `docker compose logs --tail=80 api`. El contenedor `vigia` reinicia la
  API sola si queda `unhealthy` (sus avisos: `docker compose logs vigia`); a mano:
  `docker compose restart api`.
- **Puerto 80 o 443 ocupado** (`address already in use`): hay otro servidor web en el equipo.
  Revisa con `sudo ss -ltnp | grep -E ':80|:443'` y desactívalo (por ejemplo
  `sudo systemctl disable --now apache2` o `nginx`).

## 11. Producción (Contabo u otro VPS)

1. VPS con Ubuntu Server 24.04 y Docker (pasos 2 y 3), dominio apuntando a su IP con un registro
   **A** y puertos 80 y 443 abiertos.
2. `./preparar.sh flota.midominio.cl` (paso 5; con DuckDNS: `./preparar.sh miflota.duckdns.org TOKEN`) y `DEMO_SEED=false` si no quieres la empresa demo.
3. Sube los límites de memoria en `deploy/.env` (`POSTGRES_MEMORY`, `API_MEMORY`, `API_HEAP_MB`)
   según el plan del VPS: los valores de fábrica están pensados para un equipo de 4 GB.
4. Correo SMTP y WhatsApp se configuran desde el panel del dueño, no en archivos.
5. Para muchos archivos conviene guardar fotos y facturas en Contabo Object Storage
   (`STORAGE_DRIVER=s3` y las variables `S3_*` de `apps/api/.env.example`).
6. Programa los respaldos del paso 9 (por ejemplo con `cron`) y cópialos fuera del servidor.

## Anexo: Raspberry Pi 4

La Raspberry Pi 4 es solo un equipo más con Ubuntu Server (arm64); el resto de la guía es igual.

- Usa una Pi de **4 GB** u 8 GB y, si puedes, un SSD por USB 3 en vez de la microSD.
- Graba **Ubuntu Server 24.04 LTS (64-bit)** con *Raspberry Pi Imager*. En la rueda de ajustes
  activa SSH, define usuario y clave, y la Wi-Fi si no usarás cable.
- Busca su IP en el router (o con `hostname -I` en la Pi) para entrar por SSH.
- Ubuntu en la Pi no trae swap: crea el del paso 2.
