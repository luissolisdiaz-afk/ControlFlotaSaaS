# Acuerdo de Nivel de Servicio (SLA) de ControlFlota

**Versión:** 2026-11-25 · **Vigente desde:** [FECHA DE LANZAMIENTO]

> ⚠️ **Borrador para revisión legal y comercial.** Los porcentajes y créditos están
> calculados para la infraestructura actual (un servidor en Contabo, EE. UU.); ver la
> justificación interna en [docs/compliance/sla-justificacion.md](../compliance/sla-justificacion.md).

## 1. Compromiso de disponibilidad

ControlFlota se compromete a una **disponibilidad mensual del 99,5 %** de la API y la
aplicación web.

Esto equivale a un máximo de **3 horas y 39 minutos** de indisponibilidad no programada
por mes calendario.

**Disponibilidad mensual** = (minutos del mes − minutos de indisponibilidad no
excluida) ÷ minutos del mes × 100.

Hay **indisponibilidad** cuando nuestro monitoreo externo, que consulta
`GET /api/v1/health` cada minuto desde al menos dos ubicaciones, recibe errores o no
recibe respuesta en 30 segundos durante 3 minutos seguidos o más.

## 2. Qué no cuenta como indisponibilidad

- **Mantenimiento programado** avisado con al menos **72 horas** de anticipación, en la
  ventana de **domingo de 02:00 a 05:00 (hora del Este de EE. UU., America/New_York)**,
  hasta 4 horas por mes.
- Mantenimiento de emergencia por una vulnerabilidad de seguridad crítica (lo
  avisaremos apenas sea posible).
- Fallas de internet, del dispositivo o de la red del Cliente.
- Servicios de terceros que el Cliente conecta (proveedores de GPS, webhooks, n8n,
  Zapier, WhatsApp), y la entrega final de correos por parte de los proveedores de
  correo del destinatario.
- Suspensiones por falta de pago o por incumplir los Términos.
- Fuerza mayor: desastres naturales, ataques de denegación de servicio de gran escala
  que superen las protecciones razonables, o fallas generalizadas de internet.
- Funciones marcadas como "beta".

## 3. Funcionamiento sin conexión

La app móvil permite **completar y firmar checklists sin conexión** y los sincroniza
automáticamente cuando el servidor vuelve a estar disponible, sin perder datos ni
duplicarlos. Una interrupción del servidor no impide que los conductores hagan su
inspección.

## 4. Créditos de servicio

Si en un mes no cumplimos el 99,5 %, el Cliente recibe un crédito sobre la cuota
mensual de ese mes:

| Disponibilidad mensual | Crédito |
|---|---|
| Menor a 99,5 % y hasta 99,0 % | 10 % |
| Menor a 99,0 % y hasta 95,0 % | 25 % |
| Menor a 95,0 % | 50 % |

- El Cliente debe pedirlo en los 30 días siguientes al fin del mes a [soporte@dominio].
- El crédito se descuenta en la siguiente factura; no se paga en efectivo.
- Los créditos son la única compensación por no cumplir este SLA, salvo lo que
  disponga la ley aplicable.

## 5. Respaldos y recuperación

| Indicador | Compromiso |
|---|---|
| Respaldo completo de la base de datos | Diario, cifrado, guardado fuera del servidor principal |
| Retención de respaldos | 35 días |
| **RPO** (pérdida máxima de datos ante un desastre) | 24 horas |
| **RTO** (tiempo máximo para restablecer el servicio ante la pérdida total del servidor) | 8 horas |

Las pruebas de restauración se realizan al menos una vez por trimestre.

## 6. Soporte

| Severidad | Ejemplo | Primera respuesta |
|---|---|---|
| Crítica | Servicio caído para todos | 2 horas, todos los días |
| Alta | Una función principal no funciona | 1 día hábil |
| Normal | Consultas, errores menores | 2 días hábiles |

Canal: [soporte@dominio]. Horario hábil: lunes a viernes de 09:00 a 18:00, hora de Chile continental (America/Santiago), excepto feriados legales en Chile.

## 7. Estado del servicio

Publicamos el estado en tiempo real y el historial de incidentes en [URL DE ESTADO].
