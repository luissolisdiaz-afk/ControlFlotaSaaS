# Recomendación de plazos de retención de datos

> **Estado: SOLO RECOMENDACIÓN, NO IMPLEMENTADO.** Por decisión de producto, no hay
> todavía tareas de borrado ni plazos activos en el código. Este documento propone
> los plazos para validarlos con un abogado antes de implementarlos (Paso 3 o
> posterior) y de publicarlos en la §7 de la Política de Privacidad.

## Principios

1. **Minimización (RGPD art. 5.1.e, LGPD art. 16, Ley 21.719):** no guardar datos
   personales más tiempo del necesario para su finalidad.
2. **El Cliente decide sobre sus datos operativos:** somos encargados; los plazos de
   checklists, fotos y rutas deberían ser **configurables por tenant** dentro de un
   mínimo y un máximo, con un valor por defecto razonable.
3. **Borrar o anonimizar:** cuando un registro tiene valor estadístico o de auditoría
   (por ejemplo, el historial de un vehículo), se anonimiza a la persona en lugar de
   borrar la fila.
4. **Retención legal (legal hold):** un tenant con un reclamo o accidente en curso
   debe poder congelar el borrado.

## Plazos propuestos

| Dato (tabla) | Plazo recomendado | Después | Por qué |
|---|---|---|---|
| Checklists, rutas y alertas (`checklist_submissions`, `trips`, `maintenance_alerts`) | Mientras dure el contrato; por defecto **5 años** desde su fecha, configurable entre 1 y 10 años | Borrar (o anonimizar conductor) | Evidencia ante accidentes, fiscalizaciones de transporte y juicios; plazos de prescripción civil y laboral típicos de 2 a 5 años en la región. |
| Fotos y firmas (`attachments` + objetos S3) | Por defecto **2 años**, configurable entre 6 meses y el plazo del checklist | Borrar objeto y fila | Son el dato más pesado y más sensible (rostros, patentes de terceros, ubicación EXIF). |
| Ubicación del checklist (lat/long/dirección) | Igual que el checklist | Igual | Es parte de la evidencia del checklist. |
| Telemetría GPS cruda (`telemetry_readings`) | **12 meses** | Borrar (conservar solo agregados por vehículo y día si se necesitan) | Alto volumen; revela movimientos continuos del conductor. |
| Usuarios desactivados (`users.is_active = false`) | **24 meses** sin actividad | Anonimizar nombre, correo, teléfono, identificación y licencia; conservar el id | Las FK de checklists usan `Restrict`: la fila no se borra, se anonimiza. |
| Tenant cancelado (`status = CANCELLED`) | **30 días** de solo lectura para exportar | Borrado completo en los **60 días** siguientes | Coherente con los Términos (§8). |
| Respaldos | **35 días** (7 diarios + 4 semanales) | Rotan solos | Un borrado queda completo cuando el último respaldo que lo contiene rota. |
| Tokens de sesión (`refresh_tokens`) | **30 días** después de vencer o revocarse | Borrar | Solo sirven para detectar reutilización. |
| Aceptaciones legales (`legal_acceptances`) | Quién, qué versión y cuándo: mientras exista la cuenta + **6 años** | Borrar | Prueba de contrato; plazos de prescripción contractual de hasta 6 años (EE. UU.) |
| IP y user agent de aceptaciones | **2 años** | Poner en NULL (el trigger de la migración solo permite esto) | Minimización: la prueba principal se mantiene. |
| Consentimientos de cookies (`cookie_consents`) | **3 años** | Borrar | Prueba del consentimiento; la elección se vuelve a pedir cada 12 meses. |
| Preferencias de correo (`email_preferences`) | Mientras exista la cuenta | Borrar con el usuario (cascade) | — |
| Lista de supresión de correos (pendiente) | **Indefinido**, solo hash SHA-256 del correo | — | Para no volver a escribir a quien se dio de baja aunque se borre su cuenta. |
| Logs de aplicación y de acceso | **90 días** | Borrar | Seguridad e investigación de incidentes. |
| Facturación | **6 años** (Chile, Código Tributario) / **7 años** (EE. UU., IRS); el mayor que aplique por país | Borrar | Obligación tributaria. |

## Cómo implementarlo cuando se apruebe (no hacer aún)

- Campo `settings.retention` en `tenants` con los plazos configurables.
- Un job diario idempotente (cron dentro de la API o worker) que borre por lotes
  pequeños usando los índices existentes por `tenant_id` + fecha, y que registre
  cuántas filas eliminó.
- Borrar primero los objetos de S3 y luego las filas `attachments`.
- Bandera `legal_hold` por tenant que salte todo el proceso.
- Documentar los plazos finales en la Política de Privacidad y en el DPA.
