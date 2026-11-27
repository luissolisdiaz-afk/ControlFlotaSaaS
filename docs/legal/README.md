# Documentos legales

> ⚠️ **Todos estos textos son borradores técnicos y requieren revisión de un abogado**
> antes de publicarse, idealmente con experiencia en protección de datos en los países
> donde se venderá ControlFlota (Chile, resto de Latinoamérica, EE. UU., UE, Brasil).
> Completa los campos entre corchetes (`[RAZÓN SOCIAL]`, correos, URLs).
> **Ley aplicable y jurisdicción: Chile** (tribunales ordinarios de Santiago).

| Documento | Archivo | Público |
|---|---|---|
| Términos y Condiciones | [terminos-y-condiciones.md](terminos-y-condiciones.md) | `/legal/terminos` |
| Política de Privacidad | [politica-de-privacidad.md](politica-de-privacidad.md) | `/legal/privacidad` |
| Política de Cookies | [politica-de-cookies.md](politica-de-cookies.md) | `/legal/cookies` |
| SLA de disponibilidad | [sla-disponibilidad.md](sla-disponibilidad.md) | `/legal/sla` |
| Acuerdo de Tratamiento de Datos (DPA) | Pendiente: lo redacta el abogado a partir de las Cláusulas Contractuales Tipo | — |

Marco cubierto: RGPD (UE), CCPA/CPRA (California), LGPD (Brasil), Ley 19.628 y Ley
21.719 de Chile (vigente desde el 1 de diciembre de 2026), CAN-SPAM, y requisitos de
Gmail/Yahoo para remitentes masivos.

Documentos internos relacionados (no se publican):
- [Recomendación de retención de datos](../compliance/retencion-de-datos.md) — la regla aplicada (6 meses tras cancelar o suspender) está en la sección 8 de los Términos y la sección 7 de la Privacidad (versiones 2026-11-27).
- [Diseño de cancelación simple y baja de correos](../compliance/cancelacion-y-baja-de-correos.md).
- [Justificación del SLA](../compliance/sla-justificacion.md).
- [Auditoría de licencias y SDKs](../compliance/auditoria-licencias-y-sdks.md).

## Cómo se versionan y cómo se registra la aceptación

1. Cada documento lleva una **versión** con fecha (`2026-11-25`) en su encabezado.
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
