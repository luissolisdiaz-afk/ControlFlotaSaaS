# Documentos legales

> Textos **revisados y aprobados por un abogado** (versión V1, vigente desde 2026-11-25).
> **Ley aplicable y jurisdicción: Chile** (tribunales ordinarios de Santiago). Por ahora
> no se agregan menciones a leyes de otros países.
>
> Los datos de la empresa (razón social, RUT, domicilio, correos y proveedor de correo)
> están en un solo lugar: [datos-empresa.json](datos-empresa.json). En los textos aparecen
> como `{{CLAVE}}`. Cambiar uno de esos valores cambia el texto aceptado, así que exige
> publicar una versión nueva (ver abajo).

| Documento | Archivo | Público |
|---|---|---|
| Términos y Condiciones | [terminos-y-condiciones.md](terminos-y-condiciones.md) | `/legal/terminos` |
| Política de Privacidad | [politica-de-privacidad.md](politica-de-privacidad.md) | `/legal/privacidad` |
| Política de Cookies | [politica-de-cookies.md](politica-de-cookies.md) | `/legal/cookies` |
| SLA de disponibilidad | [sla-disponibilidad.md](sla-disponibilidad.md) | `/legal/sla` |
| Acuerdo de Tratamiento de Datos (DPA) | Pendiente: lo redacta el abogado; se suscribe con cada Cliente | — |

Marco cubierto: Ley 19.628 y Ley 21.719 de Chile (vigente desde el 1 de diciembre de
2026) y Ley 19.496 de protección al consumidor.

Documentos internos relacionados (no se publican):
- [Recomendación de retención de datos](../compliance/retencion-de-datos.md) — la regla aplicada (6 meses tras cancelar o suspender) está en la sección 8 de los Términos y la sección 7 de la Privacidad (versión V1).
- [Diseño de cancelación simple y baja de correos](../compliance/cancelacion-y-baja-de-correos.md).
- [Justificación del SLA](../compliance/sla-justificacion.md).
- [Auditoría de licencias y SDKs](../compliance/auditoria-licencias-y-sdks.md).

## Cómo se versionan y cómo se registra la aceptación

1. Cada documento lleva una **versión** (`V1`, `V2`…) y su fecha de vigencia en el
   encabezado. Las versiones anteriores se guardan en `versiones/<archivo>.<versión>.md`
   (los borradores `2026-11-25` y `2026-11-27` quedaron ahí).
2. Al publicar, se inserta una fila en `legal_documents` con la versión y el SHA-256 del
   archivo (ver `apps/api/prisma/seed/legal.ts`). Esa tabla es **inmutable** (trigger):
   un cambio de texto, por pequeño que sea, es una versión nueva.
3. Cada aceptación se guarda en `legal_acceptances`: usuario, empresa, versión, fecha,
   IP, user agent y método (casilla al registrarse, nueva aceptación al iniciar sesión
   o admin en nombre de la empresa). La tabla es **solo inserción**; únicamente se puede
   anonimizar la IP y el user agent cuando venza su plazo.
4. Si una versión nueva tiene `requires_reacceptance = true`, la app pide aceptarla al
   iniciar sesión (Paso 3: guard que compare la última versión vigente con la aceptada).
5. Las versiones anteriores siguen accesibles en `/legal/<documento>/<versión>`.
