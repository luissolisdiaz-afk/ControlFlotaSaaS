# Conectar Power BI o Excel con ControlFlota

ControlFlota publica un **feed OData v4 de solo lectura** por empresa. Power BI y Excel lo
leen de forma nativa ("Fuente OData"), con tipos de columna, paginación y filtros que se
aplican en nuestro servidor (actualización incremental).

## Requisitos

- El plan de la empresa debe incluir la función **Power BI** (`plans.features` contiene
  `powerbi`). El Superadmin la activa por plan; en el seed la trae el plan Profesional.
- Solo el **Admin** de la empresa crea y revoca claves: Configuración → Power BI.

## Pasos (Power BI Desktop)

1. Configuración → Power BI → **Nueva clave**. Elige las tablas que puede leer y, si quieres,
   una fecha de vencimiento. Copia el usuario (`cfk_…`) y la contraseña: se muestran una vez.
2. Power BI Desktop → Inicio → Obtener datos → **Fuente OData**.
   Excel → Datos → Obtener datos → Desde otras fuentes → Desde fuente OData.
3. URL: `https://<tu-api>/api/v1/odata`. Autenticación **Básica**: usuario y contraseña de la clave.
4. Marca las tablas y relaciónalas por los campos `…Id` (por ejemplo `Gastos.VehiculoId → Vehiculos.Id`,
   `Gastos.GrupoId → Grupos.Id` para el gasto por cliente final,
   `Rutas.ConductorId → Personas.Id`).

En Power BI Service (actualización programada) se usan las mismas credenciales Básicas.

## Tablas

| Tabla | Contenido | Fecha para actualización incremental |
|---|---|---|
| Vehiculos | Flota, estado, grupo / cliente final y número de móvil, kilometraje, última posición GPS | Actualizado |
| Grupos | Clientes finales (B2B) o zonas a los que se asignan vehículos | Actualizado |
| Personas | Conductores, supervisores y admins con **Rut** (cruce con remuneraciones) | Actualizado |
| Asignaciones | Conductor de cada vehículo, desde/hasta | AsignadoEl |
| Checklists | Un registro por checklist: resultado, km, combustible, ubicación | Completado |
| Rutas | Viajes con duración y km recorridos | Inicio |
| Alertas | Fallas, incidencias, vencimientos y GPS con horas de resolución | Actualizado |
| Gastos | Facturas: neto, exento, IVA, otros impuestos, total, y `GrupoId` del cliente final al que se imputa; columnas `…ConSigno` restan notas de crédito | Actualizado |
| DocumentosVehiculo | Permiso de circulación, SOAP, revisión técnica… con vencimiento | Actualizado |
| LecturasGps | Posiciones GPS (tabla grande: filtra por fecha) | Registrado |

Cada estado viene como código (`EstadoCodigo`) y como texto en español (`Estado`). La
descripción de cada columna está en `$metadata` y en la pantalla de Configuración.

## Actualización incremental

Crea los parámetros `RangeStart` y `RangeEnd` (Fecha/Hora) y filtra la tabla por la columna
indicada arriba (`>= RangeStart` y `< RangeEnd`). Power BI envía el filtro como `$filter` y
solo se descargan las filas de cada período.

## Detalles técnicos

- Autenticación: `Authorization: Basic base64(cfk_…:secreto)` o `Authorization: Bearer cfk_….secreto`.
  El JWT de un usuario no sirve. Sin credenciales válidas responde 401 con `WWW-Authenticate: Basic`.
- Opciones soportadas: `$select`, `$filter` (`eq ne gt ge lt le`, `and or not`, `contains`,
  `startswith`, `endswith`), `$orderby`, `$top`, `$skip`, `$count`, `/Tabla/$count`.
  Lo no soportado responde 400 (nunca se ignora un filtro).
- Páginas de hasta 5.000 filas con `@odata.nextLink` (header `Prefer: odata.maxpagesize` para menos).
- Siempre filtrado por la empresa de la clave. Una clave puede limitarse a ciertas tablas.
- En la BD solo se guarda el SHA-256 del secreto. Revocar tiene efecto inmediato. Máximo 10 claves activas.
- Si la empresa está suspendida o su plan deja de incluir Power BI, el feed responde 403.

## Privacidad

La tabla Personas incluye correo, teléfono y RUT. Son datos de la propia empresa, pero
conviene crear claves sin esa tabla para quien no la necesite (por ejemplo, solo Gastos y
Vehiculos para Finanzas).
