# ControlFlota Web (`apps/web`)

Frontend responsivo y *mobile-first* de ControlFlota: una sola base de código para la web
y las apps Android/iOS (Capacitor).

**Stack:** React 19 · TypeScript · Vite 8 · Tailwind CSS 4 · componentes estilo shadcn/ui
(Radix) · react-router 7 · i18next (es / en / pt) · Leaflet · Capacitor 7.

## Puesta en marcha

```bash
npm install                      # desde la raíz del monorepo
npm run dev -w @controlflota/web # http://localhost:5173
```

| Script | Qué hace |
|---|---|
| `dev` | Servidor de desarrollo |
| `build` | Copia los textos legales, genera la lista de licencias, typecheck y build a `dist/` |
| `test` | Tests de reglas del checklist y formatos (vitest) |
| `typecheck` | `tsc -b` |
| `licenses:check` | Falla si una dependencia de producción tiene licencia no permitida |
| `contrast:check` | Verifica contraste WCAG AA de todos los pares de color del tema |
| `cap:sync` | Build + `cap sync` para Android/iOS (Paso 5) |

## Datos: modo demo y modo API

La API (Paso 3) aún no existe, así que la web trae dos implementaciones del mismo
contrato `ApiClient` (`src/lib/api/client.ts`, cada método documenta su endpoint REST):

- `VITE_DATA_SOURCE=mock` (por defecto): datos demo en el navegador (IndexedDB), con las
  reglas de negocio reales: bloqueo por falla crítica, validación de odómetro,
  idempotencia por `clientSubmissionId`, permisos por rol y empresa.
- `VITE_DATA_SOURCE=http`: cliente REST con JWT y renovación de sesión (`VITE_API_URL`).

Los IDs y plantillas del modo demo salen del seed de la API (`@seed`) y el esquema de
plantillas es el mismo contrato zod (`@contract`), así que ambos lados no se desalinean.

Cuentas demo (contraseña `Demo1234!`), también como botones en el login:
`superadmin@controlflota.example`, `admin@transportes-andinos.example`,
`supervisor@transportes-andinos.example`, `conductor1@transportes-andinos.example`.

## Vistas

| Rol | Rutas |
|---|---|
| Superadmin | `/platform` (KPIs globales), `/platform/tenants`, `/platform/templates` |
| Admin / Subadmin | `/company` (KPIs, mapa, alertas), `fleet`, `assignments`, `users`, `templates` (constructor), `alerts`, `audit`, `settings` (solo Admin: empresa y plan) |
| Trabajador | `/driver` (vehículos asignados, ruta en curso, incidencias), `/driver/checklist/:id`, `/driver/history` |
| Públicas | `/login`, `/legal/{terminos,privacidad,cookies,sla,licencias}`, `/unsubscribe?token=` |

## Checklist en terreno y modo offline

- GPS obligatorio al iniciar; si falla, usa la última posición de menos de 5 minutos.
- "No cumple" exige comentario y al menos una foto. Un ítem crítico que no cumple bloquea
  el vehículo y avisa antes de enviar.
- Sin señal, el checklist y sus fotos quedan en una cola en IndexedDB y se envían solos al
  volver la conexión (barra de estado de sincronización arriba).
- Firma dibujada o escrita con teclado.

## Accesibilidad (WCAG 2.1 AA)

- Contraste verificado por script (`contrast:check`) y escaneo axe sin infracciones en
  todas las pantallas principales.
- Navegación completa con teclado: enlace "Saltar al contenido" como primera parada,
  foco visible, foco al contenido al cambiar de página, Escape cierra menús y diálogos.
- Radios nativos para Cumple / No cumple / N/A; errores asociados con `aria-describedby`.
- Mapa y gráfico tienen su tabla equivalente. Fotos con texto alternativo.
- Áreas táctiles de 44 px y `prefers-reduced-motion` respetado.

## Cumplimiento

- Banner de cookies que bloquea rastreadores hasta el consentimiento (y respeta GPC).
- Aceptación de Términos y Privacidad con casilla sin marcar, registrando quién, qué
  versión y cuándo; se vuelve a pedir si cambia la versión.
- Cancelación del plan en un paso desde Configuración > Plan, reversible hasta el fin del
  periodo.
- Baja de correos por enlace con token y preferencias por categoría.
- Textos legales: se leen de `docs/legal/*.md` en el build. Si aún no existen, la página
  muestra un aviso.
- Recursos y licencias: ver [ASSETS.md](ASSETS.md) y
  [docs/compliance/auditoria-web.md](../../docs/compliance/auditoria-web.md).
