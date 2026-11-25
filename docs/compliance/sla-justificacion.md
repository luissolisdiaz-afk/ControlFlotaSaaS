# Justificación del SLA del 99,5 % (documento interno)

## Infraestructura supuesta

- **Un solo VPS de Contabo en EE. UU.** con todo el stack: API NestJS, PostgreSQL 16,
  almacenamiento de fotos (S3 compatible) y proxy inverso.
- Sin réplica, sin balanceador, sin IP flotante: **no hay alta disponibilidad**.

## Por qué no prometer 99,9 % o más

| SLA | Caída máx. al mes | Caída máx. al año | ¿Viable con 1 VPS? |
|---|---|---|---|
| 99 % | 7 h 18 min | 3 d 15 h | Sí, holgado |
| **99,5 %** | **3 h 39 min** | **1 d 19 h** | **Sí, con margen razonable** |
| 99,9 % | 43 min | 8 h 46 min | No: un solo incidente del host lo rompe |
| 99,99 % | 4 min | 53 min | Imposible sin redundancia multi-región |

Eventos que no controlamos con un solo VPS y que consumen ese margen:

1. **Mantenimiento o falla del nodo físico de Contabo.** En un VPS compartido, un
   reinicio del host o la migración de la máquina suele tomar de 30 minutos a varias
   horas. Contabo no ofrece, hasta donde sabemos, un SLA con créditos para VPS
   (verificar las condiciones vigentes del contrato antes de publicar); no podemos
   prometer más de lo que nuestro proveedor nos asegura.
2. **Recursos compartidos** ("vecinos ruidosos" en CPU o disco) que degradan la
   latencia.
3. **Despliegues y actualizaciones** propias: reinicio de contenedores, actualizaciones
   del kernel y de PostgreSQL (estas últimas van a la ventana de mantenimiento, que está
   excluida).
4. **Pérdida total del servidor:** restaurar el último respaldo en un VPS nuevo toma
   horas, de ahí el RTO de 8 h.

Con 99,5 % un incidente de ~3 horas al mes no genera créditos; con 99,9 % cualquier
incidente del host los generaría.

## Por qué el riesgo operativo es aceptable

- La **app móvil es offline-first**: los checklists se guardan en el teléfono y se
  sincronizan de forma idempotente (`client_submission_id`). Una caída no detiene la
  operación de la flota, solo retrasa la visibilidad en el panel.
- Las alertas por webhook tienen reintentos (`webhook_status`, `webhook_attempts`).

## Medidas mínimas para cumplir el 99,5 % (antes del lanzamiento)

1. Monitoreo externo de `/api/v1/health` cada minuto desde dos regiones (por ejemplo,
   UptimeRobot o Better Stack) con alerta al teléfono, y página pública de estado.
   El health check ya verifica la conexión a PostgreSQL (`src/health`).
2. Contenedores con `restart: unless-stopped` y healthchecks; despliegues sin tiempo de
   inactividad cuando sea posible (iniciar la nueva versión antes de detener la anterior).
3. **Respaldos fuera del VPS:** `pg_dump` diario cifrado (y, idealmente, archivado
   continuo de WAL con pgBackRest o WAL-G para bajar el RPO real a minutos) en un
   almacenamiento de otra región o proveedor (Contabo Object Storage en la UE,
   Backblaze B2, etc.). Las fotos también deben replicarse fuera del VPS.
4. Prueba de restauración trimestral documentada (medir el RTO real).
5. Runbook de recuperación: crear VPS, desplegar con Docker Compose, restaurar base y
   objetos, cambiar DNS (TTL bajo, 300 s).
6. Protección DDoS básica y TLS mediante un proxy/CDN delante del VPS (por ejemplo,
   Cloudflare en plan gratuito) — si se usa, agregarlo a la lista de subencargados.

## Camino a 99,9 % (cuando el negocio lo justifique)

- Segundo VPS en otra región de Contabo con réplica en streaming de PostgreSQL.
- Almacenamiento de objetos gestionado (Contabo Object Storage, Cloudflare R2 o S3)
  en lugar de MinIO dentro del mismo VPS.
- Conmutación por DNS con health checks o IP flotante, y despliegues azul/verde.
- Solo entonces subir el SLA comercial a 99,9 %.
