# Recursos gráficos y tipografías de `apps/web`

Registro de cada fuente, ícono e imagen que se distribuye con la web y las apps. Antes de
agregar un recurso nuevo, regístralo aquí con autor, fuente, licencia y enlace.

## Tipografías (autohospedadas, sin CDN)

| Familia | Uso | Paquete | Licencia |
|---|---|---|---|
| Barlow | Texto | `@fontsource/barlow` | SIL OFL 1.1 |
| Barlow Condensed | Títulos y cifras | `@fontsource/barlow-condensed` | SIL OFL 1.1 |
| IBM Plex Mono | Patentes, odómetros | `@fontsource/ibm-plex-mono` | SIL OFL 1.1 |

Se importan desde `src/main.tsx` y Vite las empaqueta en `dist/`: el navegador nunca
contacta a Google Fonts ni a otro tercero para cargarlas.

## Íconos

| Recurso | Licencia |
|---|---|
| Lucide (`lucide-react`) | ISC |

## Imágenes

| Archivo | Autor | Licencia |
|---|---|---|
| `public/favicon.svg` | ControlFlota (propio) | Propietaria |
| `public/demo/photo-placeholder.svg` | ControlFlota (propio) | Propietaria |
| Logo (`src/components/domain/logo.tsx`, SVG en código) | ControlFlota (propio) | Propietaria |

No hay fotografías ni ilustraciones de terceros. Todas las imágenes informativas tienen
texto alternativo; las decorativas usan `alt=""` o `aria-hidden`.

## Mapas

Mosaicos de OpenStreetMap (datos © OpenStreetMap contributors, ODbL), con la atribución
visible que exige su licencia. Ver `docs/compliance/auditoria-web.md` sobre su política de uso.

## Verificación automática

`npm run licenses:check -w @controlflota/web` recorre todas las dependencias de producción
y falla si aparece una licencia fuera de la lista permitida (MIT, ISC, Apache-2.0,
BSD-2/3-Clause, 0BSD, OFL-1.1). El listado se publica en la pantalla
*Licencias de código abierto* (`/legal/licencias`).
