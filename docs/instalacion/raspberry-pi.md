# Instalar la demo de ControlFlota en una Raspberry Pi 4

Esta guía deja ControlFlota funcionando en una Raspberry Pi 4 con Ubuntu Server, con la API,
la web y la base de datos en contenedores Docker y datos demo listos para probar. Los mismos
archivos (`deploy/`) sirven después para el servidor de producción en Contabo (ver el final).

```
 Navegador / celular ──https──▶ Caddy (web + HTTPS) ──/api──▶ API NestJS ──▶ PostgreSQL
                                 puerto 443                   (fotos en disco)
```

## 1. Qué necesitas

| | Mínimo | Recomendado |
|---|---|---|
| Raspberry Pi 4 | 2 GB de RAM (justo) | **4 GB** u 8 GB |
| Disco | Tarjeta microSD de 32 GB (clase A1/A2) | SSD por USB 3 (más rápido y dura más) |
| Sistema | **Ubuntu Server 24.04 LTS de 64 bits** (arm64) | |
| Red | Cable o Wi-Fi, en la misma red que tu PC y tu celular | IP fija o reservada en el router |

Con 4 GB sobra: en funcionamiento la demo usa unos 150–300 MB y está limitada a ~1,3 GB en
total. Lo que más memoria pide es **construir** las imágenes la primera vez, por eso se activa
un archivo de intercambio (swap) en el paso 2.

## 2. Preparar Ubuntu Server

1. Graba **Ubuntu Server 24.04 LTS (64-bit)** con *Raspberry Pi Imager*. En la rueda de
   ajustes activa SSH, define usuario y clave, y la Wi-Fi si no usarás cable.
2. Arranca la Pi, busca su IP en el router (o con `hostname -I` en la Pi) y entra desde tu PC:
   ```bash
   ssh tu-usuario@192.168.1.50
   ```
3. Actualiza el sistema:
   ```bash
   sudo apt update && sudo apt full-upgrade -y && sudo reboot
   ```
4. Crea 2 GB de swap (Ubuntu en la Pi no trae):
   ```bash
   sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
   sudo mkswap /swapfile && sudo swapon /swapfile
   echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
   ```
5. En el router, **reserva la IP** de la Pi (DHCP estático). La app y su certificado quedan
   ligados a esa IP; si cambia, hay que repetir el paso 5 (ver «Problemas comunes»).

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
`ControlFlotaSaaS`). Cuando `git` pida la clave, pega el token.

```bash
sudo apt install -y git
git clone https://github.com/luissolisdiaz-afk/ControlFlotaSaaS.git
cd ControlFlotaSaaS
```

Todo está en la rama `main` (la que se descarga por defecto). Para actualizar más
adelante: `git pull` dentro de la carpeta y volver a levantar los contenedores.

## 5. Configurar

```bash
cd deploy
./preparar.sh
```

Crea `deploy/.env` con claves aleatorias y la IP de la Pi (`PUBLIC_HOST`). Si quieres otra IP o
nombre: `./preparar.sh 192.168.1.80`. **Guarda una copia de `deploy/.env`**: contiene la clave
que cifra las credenciales GPS y de correo; si se pierde hay que volver a ingresarlas.

## 6. Construir y arrancar

```bash
docker compose up -d --build
```

La primera vez tarda (en una Pi 4, del orden de **15 a 30 minutos**: descarga imágenes, instala
dependencias y compila la web). Las siguientes veces arranca en segundos. Al iniciar, la API
aplica las migraciones y, si la base está vacía, carga los datos demo.

Para ver cómo va: `docker compose ps` (la API debe quedar `healthy`) y `docker compose logs -f api`.

## 7. Entrar

Abre **https://IP-DE-LA-PI** (por ejemplo `https://192.168.1.50`). El navegador mostrará un aviso
de certificado la primera vez: es esperable, porque el certificado lo emite la propia Pi.
Elige *Configuración avanzada → Continuar*. (Para quitar el aviso, ver el paso 8.)

Usuarios demo, todos con la clave **`Demo1234!`**:

| Rol | Correo |
|---|---|
| Dueño de la plataforma (Superadmin) | `superadmin@controlflota.example` |
| Admin de la empresa demo | `admin@transportes-andinos.example` |
| Supervisor | `supervisor@transportes-andinos.example` |
| Conductores | `conductor1@transportes-andinos.example`, `conductor2@transportes-andinos.example` |

La clave demo se cambia en `SEED_DEFAULT_PASSWORD` de `deploy/.env` **antes** del primer arranque.

## 8. Usarla desde el celular (conductor)

El celular debe estar en la misma red Wi-Fi. La ubicación GPS y la cámara del navegador **solo
funcionan con HTTPS**, por eso la instalación siempre usa `https://`. Para que el celular confíe
en el certificado de la Pi y no muestre avisos, instala su certificado raíz:

```bash
# En la Pi: copia el certificado raíz de Caddy a tu carpeta
docker compose cp web:/data/caddy/pki/authorities/local/root.crt ~/controlflota-ca.crt
# En tu PC: tráelo desde la Pi
scp tu-usuario@192.168.1.50:controlflota-ca.crt .
```

Envíalo al celular (correo, WhatsApp a ti mismo, cable) y:

- **Android**: Ajustes → Seguridad → Más ajustes / Cifrado y credenciales → Instalar un
  certificado → **Certificado de CA** → elige el archivo.
- **iPhone**: ábrelo para descargar el perfil → Ajustes → Perfil descargado → Instalar. Luego
  Ajustes → General → Información → **Ajustes de confianza de certificados** → actívalo.

Puedes hacer lo mismo en el PC si no quieres ver el aviso. Este certificado solo vale para
la Pi; se conserva aunque reinicies o actualices.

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

Los contenedores se inician solos al encender la Pi (`restart: unless-stopped`).

### Probar con un servidor GPS de tu red

`ALLOW_PRIVATE_URLS=true` (valor por defecto en la Pi) permite conectar un Traccar u otro
servidor GPS que esté en tu red local (`http://192.168...`). En producción queda en `false`.

### Entrar desde fuera de casa

No abras puertos del router hacia la Pi. Lo más simple y seguro es **Tailscale** (gratis para uso
personal): instálalo en la Pi y en tu celular/PC, pon la IP de Tailscale de la Pi (100.x.y.z)
en `PUBLIC_HOST` de `deploy/.env` y ejecuta `docker compose up -d`.

## 10. Problemas comunes

- **La construcción se corta o la Pi se congela**: falta memoria. Revisa que el swap esté activo
  (`free -h`) y vuelve a ejecutar `docker compose up -d --build`; retoma donde quedó.
- **«Configuración inválida» en los registros de la API**: falta o es débil alguna clave de
  `deploy/.env`. Bórralo y vuelve a ejecutar `./preparar.sh`. Si la base ya existía, bórrala
  también (`docker compose down && docker volume rm controlflota_pgdata`), porque cambia su clave.
- **Cambió la IP de la Pi**: edita `PUBLIC_HOST` en `deploy/.env` y ejecuta
  `docker compose up -d`. El certificado nuevo se genera solo con la misma autoridad, así
  que el celular lo sigue aceptando.
- **El celular no pide permiso de ubicación**: estás entrando por `http://` o el certificado no
  es de confianza. Usa `https://` e instala el certificado del paso 8.
- **Puerto 80 o 443 ocupado** (`address already in use`): hay otro servidor web en la Pi.
  Revisa con `sudo ss -ltnp | grep -E ':80|:443'` y desactívalo (por ejemplo
  `sudo systemctl disable --now apache2` o `nginx`).

## 11. Después: producción en Contabo

Se usan los mismos archivos; solo cambia la configuración:

1. VPS con Ubuntu 24.04, Docker (paso 3) y el dominio (por ejemplo `flota.midominio.cl`)
   apuntando con un registro **A** a la IP del VPS. Puertos 80 y 443 abiertos.
2. `./preparar.sh flota.midominio.cl` → Caddy obtiene un certificado de **Let's Encrypt** solo,
   sin avisos en ningún navegador, y `ALLOW_PRIVATE_URLS` queda en `false`.
3. En `deploy/.env`: `DEMO_SEED=false` si no quieres la empresa demo, y sube los límites de
   memoria (`POSTGRES_MEMORY`, `API_MEMORY`, `API_HEAP_MB`) según el plan del VPS.
4. Correo SMTP y WhatsApp se configuran desde el panel del dueño, no en archivos.
5. Para muchos archivos conviene guardar fotos y facturas en Contabo Object Storage
   (`STORAGE_DRIVER=s3` y las variables `S3_*` de `apps/api/.env.example`).
