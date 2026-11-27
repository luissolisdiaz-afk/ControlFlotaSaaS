# ControlFlota API (Paso 3)

API REST de ControlFlotaSaaS: NestJS 11 + Prisma 6 + PostgreSQL 16. Sirve al panel web
(`apps/web`, cliente `src/lib/api/client.ts`) y a las apps móviles del Paso 5.

Todas las rutas cuelgan de `/api/v1`. Los errores tienen siempre la forma
`{ code, message, details? }` con códigos estables (`invalid_credentials`, `tenant_suspended`,
`legal_acceptance_required`, `missing_permission`, `period_already_invoiced`, …).

## Puesta en marcha

```bash
cp .env.example .env          # rellena los secretos (openssl rand -base64 32)
npm install                   # desde la raíz del monorepo
npm run prisma:deploy -w @controlflota/api
npm run prisma:seed -w @controlflota/api
npm run start:dev -w @controlflota/api
```

Usuarios demo (clave en `SEED_DEFAULT_PASSWORD`): `superadmin@controlflota.example`,
`admin@`, `supervisor@` (SUBADMIN), `conductor1@` y `conductor2@transportes-andinos.example`.

## Pruebas

| Comando | Qué hace |
| --- | --- |
| `npm test` | Pruebas unitarias (reglas del checklist, tokens de baja). |
| `npm run typecheck` | Comprobación de tipos. |
| `npm run test:e2e` | Compila, levanta la API en el puerto 3999 contra la base de `DATABASE_URL` y recorre los flujos completos: auth, aislamiento entre empresas, roles, motor de checklists, facturación, GPS (con un Traccar simulado) y cumplimiento. Necesita la base migrada y con el seed. |

## Seguridad y multi-empresa

- Access token JWT HS256 de 15 min; refresh token opaco de 30 días, rotado en cada uso. Si se
  reutiliza un refresh ya rotado se revoca toda la familia (robo de token).
- Un guard global carga usuario y empresa desde la base en cada petición. Toda consulta filtra
  por la empresa del token y las FK compuestas `(id, tenant_id)` impiden cruzar datos en la base.
- Empresa `SUSPENDED`: 403 `tenant_suspended`. `CANCELLED`: solo el ADMIN entra, en solo lectura.
- Si hay términos o privacidad sin aceptar: 403 `legal_acceptance_required`, salvo las rutas que
  la app móvil necesita para no perder datos offline (envío de checklists, cierre de viajes,
  incidentes, subidas).
- Roles: SUPERADMIN (dueño de la plataforma), ADMIN, SUBADMIN y WORKER.
- Supervisor (SUBADMIN): el Admin define sus permisos (propios o los de la empresa) y su alcance:
  `vehicleScope` y `driverScope` (lista de ids, o `null` = todos, incluidos los que se creen después).
  **Crear vehículos y usuarios es exclusivo del Admin**; con `vehicles.write` / `users.write` el
  supervisor solo edita los vehículos y conductores de su alcance (no activa ni desactiva cuentas).
- Modo vacaciones / licencia médica: el Admin crea un reemplazo (`substitutions`, `kind` = `VACATION`
  o `MEDICAL_LEAVE`; sin diagnósticos, es dato sensible) con fechas de inicio y fin
  (inclusive, zona horaria de la empresa). Durante ese periodo el reemplazante suma el alcance y los
  permisos del titular; se calcula en cada petición, así que al terminar vuelve solo a lo suyo.
  `GET auth/me` devuelve `access` con permisos y alcance efectivos y `coveringFor`.
- Límites de peticiones por IP (300/min general, 10/min en login).

## Endpoints

**Auth**: `POST auth/login`, `auth/refresh`, `auth/logout`, `GET auth/me`,
`POST auth/password/change`, `auth/password/forgot`, `auth/password/reset` (también activa invitaciones).

**Empresa (ADMIN)**: `GET|PATCH tenant` (incluye `settings.subadminPermissions` y
`settings.notifications`), `POST tenant/alert-webhook/secret`, `POST tenant/subscription/cancel|resume`,
`GET tenant/invoices`, `GET tenant/invoices/:id`.

**Usuarios**: `GET|POST users` (alta solo ADMIN), `PATCH users/:id`, `POST users/:id/invitation`.

**Vacaciones, licencias y auditoría (ADMIN)**: `GET|POST substitutions`, `PATCH substitutions/:id` (mover
la fecha de término: prórroga de licencia o regreso antes), `POST substitutions/:id/cancel`
(cancela uno programado o termina antes uno en curso), `GET audit-logs?entityType=&entityId=&limit=`.

**Vehículos y asignaciones**: `GET|POST vehicles` (alta solo ADMIN), `GET|PATCH|DELETE vehicles/:id`,
`PUT vehicles/:id/gps-link`, `GET|POST assignments`, `DELETE assignments/:id`.

**Plantillas**: `GET|POST checklist-templates`, `GET|PATCH checklist-templates/:id`,
`POST checklist-templates/:id/clone|publish|archive`. Publicar crea una versión inmutable; los
envíos se validan contra la versión que vio el conductor.

**Checklists y viajes**: `POST checklist-submissions` (idempotente por `clientSubmissionId`),
`GET checklist-submissions`, `GET checklist-submissions/:id`, `GET checklist-submissions/:id/photos.zip`
(todas las fotos y la firma en un ZIP, nombradas "03 - Sección - Pregunta.jpg"), `POST checklist-submissions/:id/review`,
`GET trips`, `POST trips/:id/end`. Un FAIL crítico rechaza el checklist, crea una alerta
bloqueante y deja el vehículo en `MAINTENANCE_REQUIRED`.

**Alertas**: `GET alerts`, `PATCH alerts/:id`, `POST alerts/incidents`. Las críticas se envían por
correo y al webhook de la empresa, firmado con `X-ControlFlota-Signature: sha256=HMAC(secreto, timestamp.cuerpo)`.

**Evidencias**: `POST uploads` (multipart), `GET uploads/:key/url`, `GET files/:token`.

**Dashboard**: `GET dashboard/company`, `GET dashboard/worker`. **Geo**: `GET geo/reverse`.

**Legal**: `GET legal/documents/current`, `POST legal/acceptances`, `GET legal/acceptances/me`,
`POST cookie-consents`, `GET|PUT me/email-preferences`, `GET|POST email/unsubscribe`.

**Mensajería del dueño (SUPERADMIN)**: `GET|PUT platform/settings/smtp`, `POST platform/settings/smtp/test`,
`GET|PUT platform/settings/whatsapp`, `POST platform/settings/whatsapp/test`.

**Panel del dueño (SUPERADMIN)**: `GET platform/metrics`, `GET|POST platform/tenants`,
`PATCH platform/tenants/:id`, `POST platform/tenants/:id/status`, `GET platform/tenants/:id/quote`,
`GET|POST platform/plans`, `PATCH platform/plans/:id`, `GET platform/billing/summary`,
`GET|POST platform/invoices`, `GET platform/invoices/:id`, `POST platform/invoices/generate`,
`POST platform/invoices/:id/issue|void|mark-paid|payments`.

**GPS (ADMIN)**: `GET|POST integrations/gps`, `PATCH|DELETE integrations/gps/:id`,
`POST integrations/gps/:id/test`, `GET integrations/gps/:id/devices` (con `suggestedVehicleId` por patente),
`POST integrations/gps/:id/auto-link`.
Webhooks entrantes: `POST webhooks/gps/:id/:token` o `POST webhooks/gps/:id` con `Authorization: Bearer <token>`.

**Salud**: `GET health`.

## Facturación del dueño

Precio mensual = `monthlyPrice` + `pricePerVehicle` × vehículos sobre `includedVehicles`, más IVA
(19 % por defecto). Las facturas pasan por `DRAFT → ISSUED → PAID` (o `VOID`) y se numeran
`CF-AAAA-NNNNNN` con una secuencia de Postgres. Un índice único impide facturar dos veces el mismo
periodo. `POST platform/invoices/generate` es idempotente. Los montos se redondean según la
moneda (CLP sin decimales). La factura electrónica del SII queda fuera de este paso.

## Correo y WhatsApp

El dueño configura desde su panel el **servidor SMTP** (host, puerto, TLS / STARTTLS / sin cifrar,
usuario, clave, remitente y responder-a) y lo prueba con un correo real. Todos los correos de la
plataforma (invitaciones, recuperación de clave, alertas críticas, cancelación) salen por ese SMTP.
Sin SMTP activo, los correos solo se escriben en el log (desarrollo).

**WhatsApp** usa Evolution API con un número central "Control Flota" que también configura el
dueño (URL, instancia y API key; `POST /message/sendText/{instancia}`). Se envía **solo para alertas
críticas** (severidad CRITICAL o que bloquean el vehículo) a los números que cada empresa define en
`PATCH /tenant` → `settings.notifications.whatsappNumbers` con `whatsappCritical: true`.

Las claves SMTP y la API key se guardan cifradas (AES-256-GCM con `GPS_CREDENTIALS_KEY`) y nunca
se devuelven: la API solo informa `hasPassword` / `hasApiKey`.

## Integraciones GPS

Cada empresa conecta su propia plataforma. Las credenciales se guardan cifradas con AES-256-GCM
(`GPS_CREDENTIALS_KEY`). Un proceso consulta cada integración según `pollIntervalSeconds`
(120 s por defecto) con reintentos exponenciales. La telemetría nunca sobrescribe el odómetro
que registra el conductor.

| Proveedor | Datos que pide | Cómo llegan las posiciones |
| --- | --- | --- |
| Traccar | URL del servidor; usuario y clave, o solo token | Consulta periódica y, opcional, tiempo real: en `traccar.xml` poner `forward.enable=true`, `forward.type=json` y `forward.url=<webhookUrl>` que devuelve la integración. |
| Wialon | Token de 72 caracteres (URL opcional; por defecto `hst-api.wialon.com`) | Solo consulta periódica. El token se crea en `https://hosting.wialon.com/login.html?access_type=-1`. |
| Plaspy | Usuario y API key | Consulta periódica. Unidades de velocidad y kilometraje supuestas (km/h, km): verificar con una cuenta real. |
| Webhook genérico | Nada | La plataforma hace POST JSON a `webhookUrl` con `{ deviceId \| imei, latitude, longitude, timestamp, speedKph?, headingDeg?, odometerKm?, ignition?, alarm? }`. `alarm` (texto o lista) acepta `hardBraking`, `hardAcceleration`, `hardCornering` u `overspeed`. Sirve para WOX, Flespi, n8n, etc. |
| GPSWOX | — | Pendiente hasta que un cliente lo use (responde 501 `provider_not_available`). |

### Vinculación por patente

Cada adaptador entrega el nombre de la unidad (Wialon `nm`, Traccar `name`, Plaspy `name`). La
patente del vehículo se normaliza (mayúsculas, sin espacios, guiones ni puntos) y se busca dentro
de ese nombre: "Camión 12 - BB·CL·45" coincide con `BBCL-45`. `GET devices` sugiere el vehículo y
`POST auto-link` vincula solo las coincidencias únicas; las ambiguas se vinculan a mano. Ya
vinculado se usa el ID del equipo, así que renombrar la unidad no rompe nada.

### Alertas de ruta con GPS

Un proceso revisa cada minuto la telemetría normalizada (igual para todos los proveedores) y crea
alertas `TELEMETRY` sin bloquear al conductor:

| Alerta | Cuándo | Se cierra sola |
| --- | --- | --- |
| Ruta iniciada y el vehículo no se mueve | Tras el checklist de inicio, el GPS no detecta movimiento en `tripNoMovementMinutes` | Sí, cuando el GPS detecta movimiento |
| Vehículo en movimiento sin ruta iniciada (alta) | El GPS detecta movimiento y nadie inicia ruta en `movementWithoutTripMinutes` | Sí, cuando se inicia ruta |
| GPS sin señal al iniciar ruta | Sin lecturas en los `gpsSilentMinutes` previos al inicio | No |
| Conductor lejos del vehículo | Teléfono a más de `phoneToVehicleMaxM` del GPS al hacer el checklist | No |

"Se movió" = se alejó más de `movementDistanceM` del punto de referencia, o el kilometraje del
equipo subió `movementOdometerKm`, o `movementConsecutiveReadings` lecturas seguidas superaron
`movementSpeedKph`. Todo se ajusta por empresa en `PATCH /tenant` → `gpsRules` (0 desactiva una
alerta). Valores por defecto: 30 min, 15 min, 15 min, 500 m, 300 m, 0,5 km, 10 km/h y 2 lecturas.

Las URLs de proveedores se validan para que no apunten a redes privadas (`ALLOW_PRIVATE_URLS=true`
solo en desarrollo).

## Facturas de gastos (supervisor y admin)

El supervisor y el admin suben los PDF de las facturas de sus servicios (mantención,
reparaciones, neumáticos…) en `POST /expenses` (multipart `file` + `category` + `vehicleId?`).

- El texto se lee con pdf.js (`src/expenses/pdf-text.ts`) y `invoice-extract.ts` saca tipo de
  DTE, folio, RUT del emisor, fecha, neto, exento, IVA 19 %, otros impuestos y total. Si falta
  algo lo calcula y lo marca como `CALCULATED`. Un PDF escaneado queda `FAILED` y se ingresa a mano.
- La factura queda `PENDING_REVIEW` hasta que la persona confirma (`PATCH /expenses/:id` con
  `confirm: true`); un CHECK en la base exige fecha y total = neto + exento + IVA + otros.
- `GET /expenses/summary`: gasto mensual (solo confirmadas; las notas de crédito restan) por
  tipo, vehículo y persona. `GET /expenses/export.zip?month=` baja los PDF del mes y un `resumen.csv`.
- El supervisor solo ve las que subió; el admin, todas. Se rechaza el mismo archivo o la misma
  factura (RUT + tipo + folio) dos veces.
- pdf.js es un módulo ES: se carga con `require()` de ESM, que necesita Node ≥ 22.13.

## Compresión de archivos y retención de datos

Para que una empresa pueda estar 10 años o más sin que el almacenamiento se dispare:

- **Fotos** (`src/uploads/compress.ts`): al subirlas se reducen a 1600 px por lado y JPEG
  calidad 72, con la orientación aplicada y sin metadatos (se quita la ubicación del celular).
  Una foto de 4-6 MB queda en ~200-400 KB. Si no conviene, se guarda la original.
- **PDF**: las facturas electrónicas normales (con texto) no se tocan; ya pesan poco. Los PDF
  escaneados de más de 400 KB (o con texto de más de 5 MB) se vuelven a dibujar a 120 dpi
  **después** de leer los montos, y solo se guardan si quedan en menos del 70 %.

Retención (`src/tenant/data-retention.service.ts`, job cada 30 min):

1. Mientras la empresa está activa se guarda todo.
2. Al quedar `CANCELLED` o `SUSPENDED` se fija `data_purge_at` = hoy + 6 meses y se arma una
   exportación completa (ZIP de hasta 2 GB por parte: planillas CSV, datos en JSON y todos los
   archivos). Se envía a los Admin un enlace público firmado (`GET /data-export/:token`) que
   vence el día del borrado. El Admin de una empresa cancelada también la ve en
   *Configuración > Plan* (`GET /tenant/data-export`).
3. Si la empresa se reactiva antes (`POST /platform/tenants/:id/status` → `ACTIVE`), se anula el
   borrado y se eliminan los ZIP.
4. Cumplido el plazo se borran todos sus archivos y datos operativos. Se conserva la ficha
   mínima de la empresa, las facturas y pagos del servicio y las aceptaciones legales (el
   usuario queda anonimizado). Una empresa borrada ya no se puede reactivar (409).
## API de reportes (Power BI / Excel)

Feed OData v4 de solo lectura en `/api/v1/odata` (servicio, `$metadata`, 9 tablas planas en
español). Autenticación con claves por empresa (Básica `cfk_…:secreto` o Bearer), que el Admin
gestiona en `GET/POST /tenant/reporting`, `POST /tenant/reporting/keys` y
`DELETE /tenant/reporting/keys/:id`. Función premium por plan (`plans.features` incluye
`powerbi`). Código en `src/reporting`; guía para clientes en `docs/integraciones/power-bi.md`.

## Evaluación de conductores (puntaje 1-100)

Función premium por plan (`plans.features` incluye `driver_scoring`; en el seed la trae el plan
Profesional). Sin ella la API responde 403 `feature_not_in_plan` y la ingesta GPS no detecta nada.
Lo ven el Admin y los supervisores con el permiso `drivers.scoring` (solo los conductores de su
alcance). Código en `src/driver-scoring`; `scoring.ts` es puro y el web lo reutiliza vía `@scoring`.

**Qué se detecta al recibir posiciones GPS** (tabla `driving_events`, atribuido a la ruta en curso o,
sin ruta, al único conductor asignado):

- Exceso de velocidad: lecturas seguidas sobre el límite de la empresa para el tipo de vehículo más
  la tolerancia, agrupadas en un episodio (se unen si hay menos de 180 s entre lecturas) con la
  velocidad máxima. Es idempotente: reenviar posiciones no duplica episodios.
- Alarmas del proveedor: frenada, aceleración y giro brusco, y exceso de velocidad (si ControlFlota
  no lo detectó ya). Traccar las envía en `attributes.alarm`; el webhook genérico en `alarm`.
  Wialon no las entrega por esta integración.

**Multas** (tabla `traffic_fines`): se registran a mano con gravedad según la Ley de Tránsito
(gravísima, grave, menos grave, leve). Si no se indica conductor se atribuye solo según la ruta o
asignación en esa fecha y hora. Una multa anulada no resta.

**Cálculo**, por periodo (30 días por defecto; multas de los últimos 180 días):

| Factor | Peso por defecto | Puntaje del factor |
| --- | --- | --- |
| Velocidad | 45 % | 100 − 10 × (puntos cada 100 km GPS). Leve 1 pt (menos de 10 km/h sobre el límite), medio 3 (10 a 19), grave 6 (20 o más) |
| Conducción brusca | 25 % | 100 − 10 × (eventos cada 100 km GPS) |
| Multas | 30 % | 100 − puntos (gravísima 50, grave 25, menos grave 10, leve 5) |

El puntaje es el promedio ponderado (1 a 100). Bandas: 90+ excelente, 75+ bueno, 60+ regular, bajo
60 en riesgo. Con menos de 100 km en vehículos con GPS no hay puntaje. Los km salen del odómetro de
las rutas cerradas. La gravedad del exceso se calcula al consultar, así que un cambio de umbrales
vale también hacia atrás. Todo se ajusta por empresa en `PUT /driver-scoring/settings` (pesos,
límites por tipo de vehículo, tolerancia, umbrales, puntos y km mínimos).

Endpoints: `GET /driver-scoring` (ranking), `GET /driver-scoring/drivers/:id` (detalle y 6 meses),
`GET/PATCH /driver-scoring/events` (descartar con motivo, restaurar, asignar conductor; queda en
auditoría), `GET/POST/PATCH /driver-scoring/fines`, `GET /driver-scoring/fines/suggest-driver`.

## KPI de supervisores

El gerente de flota (Admin) decide qué medir. En el constructor crea sus KPI eligiendo:

- **Métrica base:** gasto, costo por km, km recorridos, rutas terminadas, cumplimiento de checklists, checklists con fallas, alertas nuevas, alertas abiertas, tiempo de resolución de alertas, documentos vencidos, multas (cantidad o monto) y eventos de manejo.
- **Filtros** según la métrica (categorías de gasto, gravedad u origen de la alerta, tipo de documento, días con checklist obligatorio, etc.).
- **Divisor:** total, por vehículo, por conductor o por cada 100 km.
- **Dirección** (menos o más es mejor), **período** (semanal, mensual o trimestral) y **tolerancia** para "en riesgo".

Después asigna cada KPI a uno o más supervisores con su meta, opcionalmente limitado a uno de sus grupos (por ejemplo, Zona Norte). Los valores se calculan en vivo sobre el alcance propio del supervisor (sus vehículos, grupos y conductores, sin los reemplazos de vacaciones). En el período en curso, las métricas acumulativas (gasto, km, multas) se proyectan al cierre para avisar antes de pasarse del presupuesto. Las reglas puras están en `src/kpis/kpi-rules.ts` y la web las usa con el alias `@kpis`.

| Endpoint | Quién | Qué hace |
| --- | --- | --- |
| `GET /kpis/catalog` | Admin, supervisor | Métricas, filtros, divisores y ejemplos |
| `GET/POST /kpis/definitions`, `PATCH/DELETE /kpis/definitions/:id` | Admin (el supervisor solo lista los suyos) | Constructor de KPI (DELETE archiva) |
| `POST /kpis/definitions/:id/assignments`, `PATCH/DELETE /kpis/assignments/:id` | Admin | Metas por supervisor y grupo |
| `GET /kpis/results?date=&supervisorId=` | Admin: todos; supervisor: los suyos | Valor, proyección, estado y ranking de cumplimiento |
| `GET /kpis/assignments/:id/history?periods=` | Igual | Tendencia de los últimos períodos |
| `GET/PUT/DELETE /kpis/dashboard` | Cada usuario | Dashboard armado a gusto (bloques, orden, ancho, KPI y supervisores) |

Los documentos vencidos solo se miden en el período en curso, porque la base guarda solo el vencimiento vigente.

## Variables de entorno

Ver `.env.example`. En producción la API no arranca si algún secreto conserva el valor de
ejemplo. `DISABLE_JOBS=true` apaga los procesos de fondo y `DISABLE_THROTTLE=true` (solo con
`NODE_ENV=test`) apaga los límites de peticiones.

## Pendientes

- Factura electrónica SII (DTE).
- Adaptador GPSWOX.
- Webhooks salientes: validar la IP resuelta al enviar (hoy se valida la URL al guardarla).
- El cliente http del web puede reutilizar `src/checklists/rules.ts` vía `@contract`.
