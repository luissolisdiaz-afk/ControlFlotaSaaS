# ControlFlota SaaS

Plataforma SaaS multi-tenant de **control operativo de flotas y checklists pre-operacionales geolocalizados**.
Arquitectura API-First: una API REST (NestJS + Prisma + PostgreSQL) consumida por la web (React + Vite) y por las apps móviles (Capacitor, Android/iOS).

## Estado

| Paso | Contenido | Estado |
|------|-----------|--------|
| 1 | Esquema de base de datos (`apps/api/prisma/schema.prisma` + migración) | ✅ |
| 2 | Seed de datos demo y 2 plantillas predefinidas | ✅ |
| — | Cumplimiento legal: textos legales, registro de aceptación, baja de correos, cancelación simple, licencias, SLA (`docs/legal`, `docs/compliance`) | ✅ (textos pendientes de revisión legal) |
| 3 | Backend API: auth JWT, guards de tenant/roles, CRUD, motor de checklists, dashboards | Pendiente |
| 4 | Frontend web responsivo (`apps/web`, ver [README](apps/web/README.md)) | ✅ (con datos demo hasta que exista la API) |
| 5 | Empaquetado móvil con Capacitor (APK / Xcode) | Pendiente |

## Estructura del monorepo

```
.
├── apps/
│   └── api/                      # NestJS + Prisma
│       ├── prisma/
│       │   ├── schema.prisma     # Modelo de datos
│       │   ├── migrations/       # SQL versionado (incluye CHECK e índices parciales)
│       │   ├── seed.ts           # Seed idempotente
│       │   └── seed/
│       │       ├── ids.ts        # IDs fijos de los datos demo
│       │       └── templates/    # Plantillas JSON: light-vehicle.json, cargo-truck.json
│       └── src/
│           ├── checklists/template-schema.ts  # Contrato zod del JSON de plantillas
│           ├── prisma/           # PrismaService global
│           └── health/           # GET /api/v1/health
├── docs/
│   ├── legal/                    # Términos, Privacidad, Cookies, SLA (borradores versionados)
│   └── compliance/               # Retención (recomendación), licencias/SDKs, diseño de cancelación y baja
├── scripts/generate-third-party-notices.mjs  # THIRD_PARTY_NOTICES.md + chequeo de licencias
├── LICENSE                       # Propietario
├── THIRD_PARTY_NOTICES.md        # Avisos de licencias de dependencias (generado)
├── docker-compose.yml            # PostgreSQL 16 + MinIO (S3)
└── package.json                  # npm workspaces
```

`apps/web` (React + Vite + Tailwind + Capacitor) está en el mismo workspace; ver [apps/web/README.md](apps/web/README.md).

## Puesta en marcha

**Instalar en un servidor Ubuntu Server** (amd64 o arm64) con Docker: ver
[deploy/README.md](deploy/README.md) y la guía [docs/instalacion/ubuntu-server.md](docs/instalacion/ubuntu-server.md).

Para desarrollar:

Requisitos: Node 22 (ver `.nvmrc`), Docker.

```bash
npm install
cp apps/api/.env.example apps/api/.env
npm run db:up          # PostgreSQL + MinIO (bucket controlflota-evidence)
npm run db:migrate     # Aplica la migración y genera Prisma Client
npm run db:seed        # Datos demo (idempotente)
npm run api:dev        # http://localhost:3000/api/v1/health
```

`npm run db:reset` borra la base, reaplica migraciones y vuelve a sembrar.

### Usuarios demo

Todos usan la contraseña de `SEED_DEFAULT_PASSWORD` (por defecto `Demo1234!` en `.env.example`).

| Rol | Email |
|-----|-------|
| Superadmin | `superadmin@controlflota.example` |
| Admin Empresa | `admin@transportes-andinos.example` |
| Subadmin | `supervisor@transportes-andinos.example` |
| Trabajador | `conductor1@transportes-andinos.example` |
| Trabajador | `conductor2@transportes-andinos.example` |

Empresa demo: **Transportes Andinos Demo** (Chile, `es`, `America/Santiago`, km, litros).

| Vehículo | Tipo | Plantilla | Conductores |
|----------|------|-----------|-------------|
| RKTB-21 Toyota Hilux | Camioneta | Vehículo Liviano | Juan (turno día), Marcela (turno noche) |
| SFGH-58 Nissan Navara | Camioneta | Vehículo Liviano | Juan |
| PZLW-90 Volvo FH 460 | Camión | Camión de Carga | Marcela · GPS Traccar `357073291234567` |

La revisión técnica de la Hilux y la licencia de Marcela vencen en menos de 30 días para alimentar el KPI de vencimientos.

## Diseño del modelo de datos

### Aislamiento multi-tenant en la base de datos
Toda tabla de negocio tiene `tenant_id`. Las relaciones entre entidades de una empresa usan **claves foráneas compuestas** `(id, tenant_id)`: PostgreSQL rechaza, por ejemplo, asignar un vehículo de la empresa A a un conductor de la empresa B, aunque la aplicación tuviera un bug. El `TenantGuard` del Paso 3 es la primera barrera; la base de datos es la última.

### Modelos

| Modelo | Propósito |
|--------|-----------|
| `Tenant` | Empresa: estado (TRIAL/ACTIVE/SUSPENDED), límites de vehículos/usuarios, idioma, zona horaria, km/mi, L/gal, etiqueta del identificador ("Patente", "Placa"…), webhook de alertas firmado con HMAC y permisos configurables del Subadmin. |
| `User` | Roles `SUPERADMIN` (sin tenant, garantizado por CHECK), `ADMIN`, `SUBADMIN`, `WORKER`. Email único global en minúsculas para login sin elegir empresa. Datos de licencia del conductor. |
| `RefreshToken` | Refresh tokens hasheados (SHA-256) con rotación por familia. |
| `Vehicle` | Identificador libre (sin formato de país), marca, modelo, año, tipo, estado, odómetro, `external_gps_provider` + `external_gps_id` (único global para que el webhook resuelva el vehículo) y última posición conocida. |
| `VehicleDocument` | Documentos con vencimiento (seguro, revisión técnica, permisos…). |
| `VehicleAssignment` | Relación N:M vehículo-conductor con turno. Vigente = `unassigned_at IS NULL`; índice único parcial evita duplicados. |
| `ChecklistTemplate` | `tenant_id NULL` = plantilla global del Superadmin; con tenant = plantilla propia o clonada (`source_template_id`). Estructura en `schema` JSONB con índice GIN y versión. |
| `ChecklistSubmission` | Respuestas JSONB + **copia de la plantilla** usada (el historial no cambia si se edita la plantilla), GPS de inicio y fin (lat, lng, precisión, hora UTC, zona horaria, dirección), cruce con telemetría, odómetro/combustible desnormalizados y `client_submission_id` para sincronización offline idempotente. |
| `Trip` | Ruta: se abre con un checklist aprobado y se cierra al finalizar. Un índice único parcial asegura una sola ruta en curso por vehículo y por conductor. Alimenta el mapa de inicios de ruta. |
| `MaintenanceAlert` | Falla crítica, observación, incidencia en ruta, vencimiento, telemetría o manual. `blocks_vehicle` mantiene el vehículo bloqueado hasta resolverla; estado de entrega del webhook con reintentos; `dedupe_key` para alertas automáticas. |
| `Attachment` | Registro de cada archivo en S3 (fotos, firmas, documentos). |
| `TelemetryReading` | Posiciones/odómetro recibidos en `/api/v1/webhooks/telemetry`, idempotentes por `(vehicle_id, recorded_at)`. |

### Invariantes en SQL
La migración inicial agrega lo que Prisma no puede expresar: CHECK de rol/tenant, email en minúsculas, rangos de coordenadas, `completed_at >= started_at`, coherencia entre el estado del checklist y sus contadores de fallas (`REJECTED_CRITICAL` exige al menos una falla crítica), odómetro de fin de ruta ≥ inicio, y los índices únicos parciales mencionados.

### Formato de plantillas (JSONB)
Definido y validado con zod en `apps/api/src/checklists/template-schema.ts`:

```jsonc
{
  "schemaVersion": 1,
  "sections": [
    {
      "id": "cabin_safety",
      "title": { "es": "Cabina y seguridad", "en": "Cabin and safety", "pt": "Cabine e segurança" },
      "questions": [
        { "id": "service_brake", "type": "boolean_tri", "isCritical": true, "allowNotApplicable": false,
          "label": { "es": "Freno de servicio…", "en": "…", "pt": "…" } },
        { "id": "odometer", "type": "number", "unit": "distance", "semantic": "odometer", "min": 0 }
      ]
    }
  ]
}
```

- Tipos: `boolean_tri` (PASS / FAIL / NA), `number`, `text`, `photo`, `signature`.
- El orden es la posición en el arreglo (reordenar en el constructor = mover elementos).
- `semantic: "odometer"` activa la validación "no menor al último registrado"; `fuel_level` y `engine_hours` se desnormalizan.
- Solo las preguntas `boolean_tri` pueden ser críticas. "No Cumple" siempre exige foto + comentario.
- Las respuestas se guardan como `{ "<questionId>": { "value": …, "comment"?: "…", "photoKeys"?: ["…"] } }`.

### Unidades y fechas
La base guarda km y litros; la conversión a mi/gal se hace en la UI según el tenant. Todas las fechas son `timestamptz` en UTC, con la zona horaria del dispositivo guardada aparte.
