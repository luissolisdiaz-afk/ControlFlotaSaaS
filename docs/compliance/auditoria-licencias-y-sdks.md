# Auditoría de licencias, recursos y SDKs de rastreo

**Fecha:** 2026-11-25 · **Alcance:** este repositorio en la rama de cumplimiento (API
NestJS + Prisma, `docker-compose.yml`). La web (`apps/web`) se construye en paralelo;
al integrarse, `npm run licenses:check` la cubrirá automáticamente.

## Resumen

| Área | Resultado |
|---|---|
| Dependencias npm de producción (138) | ✅ Todas permisivas: MIT 114, Apache-2.0 11, ISC 5, BSD-3-Clause 4, BSD-2-Clause 3, 0BSD 1. Ninguna GPL/AGPL/LGPL/SSPL. |
| Dependencias npm solo de desarrollo | ✅ Permisivas. Dos casos a notar, sin obligación para el producto: `caniuse-lite` (CC-BY-4.0, datos de compatibilidad de navegadores, no se distribuye) y `memfs`/`fs-monkey` (Unlicense, dominio público). |
| Imágenes Docker | ⚠️ MinIO es **AGPL-3.0** (ver abajo). PostgreSQL: licencia PostgreSQL (permisiva). |
| Motores de Prisma | ✅ Apache-2.0 (incluyen `LICENSE`; se respetan con THIRD_PARTY_NOTICES). |
| Fuentes tipográficas | ✅ Ninguna en el repositorio. |
| Imágenes, íconos, logos | ✅ Ninguno en el repositorio. |
| SDKs de analítica, rastreo, publicidad o monitoreo de errores | ✅ **Ninguno.** Se buscó en el código y en `package-lock.json`: Google Analytics/gtag, Google Tag Manager, Meta Pixel, Segment, Mixpanel, Amplitude, PostHog, Hotjar, Microsoft Clarity, Sentry, Datadog, New Relic, Firebase Analytics, Google Fonts por CDN. |
| Licencia propia | ✅ Agregado `LICENSE` (propietario, todos los derechos reservados) y `"license": "UNLICENSED"` en los `package.json`. **Falta completar el nombre del titular.** |
| Avisos de terceros | ✅ `THIRD_PARTY_NOTICES.md` generado con el texto de licencia de cada dependencia de producción. |

Detalles verificados:
- `busboy` y `streamsearch` no declaran `license` en `package-lock.json` porque usan el
  formato antiguo `licenses: []`; su archivo LICENSE es MIT. El script lo resuelve.
- `@tokenizer/token` (MIT) no trae archivo de licencia; se cita la licencia declarada.

## MinIO (AGPL-3.0)

`docker-compose.yml` usa `minio/minio` y `minio/mc` como almacenamiento S3 **para
desarrollo local**. La AGPL obliga a publicar el código fuente de MinIO **si se
modifica** y se ofrece por red. Usarlo sin modificar, como servicio aparte al que la
API llama por la API S3, no convierte en AGPL el código de ControlFlota.

Recomendación para producción: usar un almacenamiento S3 gestionado (**Contabo Object
Storage**, Cloudflare R2 o AWS S3). Además de evitar la duda de licencia, saca las
fotos del VPS (mejor para el SLA y los respaldos). Si se mantiene MinIO en producción,
no modificarlo y conservar su aviso de licencia.

## Cómo se mantiene

- `npm run licenses:notices` regenera `THIRD_PARTY_NOTICES.md` tras cambiar
  dependencias.
- `npm run licenses:check` falla si aparece una licencia fuera de la lista permitida
  (GPL, AGPL, LGPL, SSPL, BUSL, licencias no comerciales, paquetes sin licencia) o si
  el archivo de avisos está desactualizado. Agregarlo al CI cuando exista.
- La app móvil y la web deben mostrar un enlace a "Licencias de código abierto"
  (por ejemplo en *Acerca de*) que muestre THIRD_PARTY_NOTICES, porque ahí sí se
  **distribuye** código de terceros al dispositivo del usuario.

## Reglas para el frontend y las apps (Paso 4 y 5)

**Fuentes**
- Solo fuentes con licencia **SIL OFL 1.1** o similar (Inter, Roboto, Noto, Source Sans…).
- **Autohospedarlas** (por ejemplo, con `@fontsource/*`), nunca cargarlas desde
  `fonts.googleapis.com`: esa carga envía la IP del visitante a Google sin
  consentimiento (sentencia LG München, 20-01-2022, 3 O 17493/20).
- Incluir el texto de la OFL en THIRD_PARTY_NOTICES (los paquetes `@fontsource` lo traen).

**Íconos e ilustraciones**
- Lucide (ISC) y los componentes de shadcn/ui (MIT) son compatibles.
- Imágenes: propias, o con licencia que permita uso comercial (CC0, Unsplash License,
  Pexels License). Registrar cada imagen de terceros en `apps/web/ASSETS.md` con
  autor, fuente, licencia y enlace. No usar imágenes "encontradas en Google".
- Toda imagen con contenido informativo necesita `alt`; las decorativas, `alt=""`.

**SDKs de terceros (analítica, errores, chat, mapas)**

Antes de agregar cualquier SDK que envíe datos a un tercero:
1. Revisar su licencia y su ubicación de datos; firmar su DPA.
2. Agregarlo a la tabla de subencargados de la Política de Privacidad (§5).
3. Si deja cookies o identificadores no esenciales, listarlo en la Política de Cookies y
   cargarlo **solo después del consentimiento** (cookie `cf_consent`), nunca en el
   `index.html` estático.
4. Preferir opciones sin cookies y autohospedadas (Plausible o Umami en el mismo VPS).
5. **Licencias no OSI:** la Hippocratic License (usada por `react-leaflet` y
   `@react-leaflet/core`) impone restricciones de uso y no es de código abierto según
   la OSI; no está en la lista permitida. El frontend (PR #3) usa Leaflet (BSD-2-Clause)
   directamente por esa razón.
6. Mapas: los mosaicos de OpenStreetMap exigen atribución visible
   ("© OpenStreetMap contributors") y respetar su política de uso; para volumen
   comercial usar un proveedor de mosaicos con contrato y agregarlo a la tabla de
   subencargados de la Política de Privacidad (recibe la IP del visitante). Auditoría
   del frontend: `docs/compliance/auditoria-web.md` (PR #3).
