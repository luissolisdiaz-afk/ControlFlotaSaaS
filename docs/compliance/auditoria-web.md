# Auditoría de SDKs, analítica y rastreo de la web (`apps/web`)

**Fecha:** 2026-11-25 · **Alcance:** `apps/web` (web y base de las apps Capacitor).
Complementa `docs/compliance/auditoria-licencias-y-sdks.md`, que cubre la API.

## Resumen

| Área | Resultado |
|---|---|
| Analítica, publicidad, mapas de calor, monitoreo de errores | ✅ **Ninguno.** Se revisó `package.json`, `package-lock.json` y el código (`src/`): no hay Google Analytics/gtag, GTM, Meta Pixel, Segment, Mixpanel, Amplitude, PostHog, Hotjar, Clarity, Sentry, Datadog, New Relic ni Firebase. |
| Conexiones a terceros desde el navegador | Una sola: mosaicos del mapa (`tile.openstreetmap.org`), configurable con `VITE_MAP_TILES_URL`. Solo se cargan en el panel de administración, no en el login ni en la app del conductor. |
| Tipografías | ✅ Autohospedadas con `@fontsource` (OFL). Sin Google Fonts por CDN. |
| Geocodificación inversa (dirección a partir del GPS) | No se hace en el navegador. La resolverá la API (Paso 3) y la web solo muestra el texto recibido. |
| Cookies y almacenamiento | `cf_consent` (elección de cookies, 12 meses), `cf_locale` (idioma), `cf_refresh` (sesión, HttpOnly, la pone la API). IndexedDB local para la cola offline de checklists y sus fotos. Todo estrictamente necesario. |
| Licencias de dependencias de producción | ✅ 60 paquetes: MIT, ISC, Apache-2.0, BSD-2-Clause, 0BSD, OFL-1.1. Comprobado con `npm run licenses:check -w @controlflota/web`. |

## Bloqueo de rastreadores hasta el consentimiento

- El banner aparece en la primera visita. "Rechazar todo" está al mismo nivel que
  "Aceptar todo", y cerrar el banner equivale a rechazar.
- Si el navegador envía **Global Privacy Control**, analítica y marketing quedan en
  `false` sin preguntar y no se pueden activar.
- Cualquier script futuro de terceros se carga **solo** a través de
  `loadWhenAllowed(nombre, categoría, cargador)` en `src/lib/consent/consent.ts`, que no
  hace nada sin consentimiento para esa categoría. Nunca en `index.html`.
- Si el usuario retira un consentimiento ya dado, la página se recarga para descargar el
  script (`needsReloadAfter`).
- Hoy no hay ningún script en las categorías analítica ni marketing.

## Plugins de Capacitor (apps móviles)

| Plugin | Para qué | Permiso del sistema | Licencia |
|---|---|---|---|
| `@capacitor/core` | Puente nativo | — | MIT |
| `@capacitor/geolocation` | GPS al iniciar y finalizar checklist y ruta | Ubicación (solo en uso, no en segundo plano) | MIT |
| `@capacitor/camera` | Fotos de evidencia | Cámara | MIT |
| `@capacitor/preferences` | Guardar sesión e idioma en el dispositivo | — | MIT |

Ninguno envía datos a terceros. La ubicación se toma solo en los momentos del checklist
y del fin de ruta; el seguimiento continuo de la flota llega desde los GPS de los
vehículos (Traccar), no desde el teléfono del conductor.

## Licencias excluidas

`react-leaflet` y `@react-leaflet/core` usan la **Hippocratic License 2.1**, que no es
de código abierto (OSI) y restringe usos. Se reemplazaron por Leaflet directo
(BSD-2-Clause) y la licencia no está en la lista permitida del verificador.

## Mosaicos de OpenStreetMap

El servidor público `tile.openstreetmap.org` es apto para la demo y volumen bajo, con
atribución visible (ya incluida). Su política de uso prohíbe el uso intensivo
comercial: antes de producción configurar `VITE_MAP_TILES_URL` con un proveedor con
contrato (por ejemplo MapTiler, Stadia Maps o Thunderforest) o un servidor propio, y
agregarlo a la tabla de subencargados de la Política de Privacidad si recibe la IP del
usuario.

## Cómo se mantiene

- `npm run licenses:check -w @controlflota/web` en CI.
- Antes de agregar un SDK que envíe datos a terceros, seguir las reglas de
  `auditoria-licencias-y-sdks.md` (DPA, Política de Privacidad, Política de Cookies,
  `loadWhenAllowed`).
