# Política de Privacidad de ControlFlota

**Versión:** 2026-11-27 · **Vigente desde:** [FECHA DE LANZAMIENTO]

> ⚠️ **Borrador para revisión legal.** Este texto fue preparado como base técnica y debe
> ser revisado por un abogado antes de publicarse. Los campos entre corchetes
> (`[...]`) deben completarse. Ver [README](README.md).

## 1. Quiénes somos

ControlFlota (en adelante, "ControlFlota", "nosotros") es una plataforma en la nube
para el control operativo de flotas de vehículos y checklists pre-operacionales,
operada por **[RAZÓN SOCIAL]**, identificada con **[RUT / NIF / EIN]**, con domicilio en
**[DIRECCIÓN]**, Chile. Este tratamiento se rige por la ley chilena (Ley N.º 19.628 y,
desde el 1 de diciembre de 2026, Ley N.º 21.719), sin perjuicio de las leyes de
protección de datos de otros países que te apliquen según dónde te encuentres.

Contacto de privacidad: **[privacidad@dominio]**.
[Si corresponde: Delegado de Protección de Datos (DPO): [NOMBRE, CORREO].]
[Si se ofrecen servicios a personas en la UE sin establecimiento allí: Representante en la UE (art. 27 RGPD): [NOMBRE, DIRECCIÓN].]

## 2. A quién aplica y en qué calidad tratamos los datos

ControlFlota se vende a empresas ("Clientes"). Según el tipo de dato, actuamos en
uno de dos papeles:

| Papel | Datos | Quién decide |
|---|---|---|
| **Encargado del tratamiento** (procesador) | Los datos que el Cliente carga o genera en la plataforma sobre sus trabajadores y vehículos: conductores, checklists, fotos, firmas, ubicaciones, rutas, alertas, documentos de vehículos y telemetría. | El Cliente, que es el **responsable**. Tratamos estos datos solo según sus instrucciones y el Acuerdo de Tratamiento de Datos (DPA). |
| **Responsable del tratamiento** | Datos de la cuenta del Cliente (administradores, facturación), visitantes de nuestro sitio web, comunicaciones comerciales, registros de aceptación de términos y de consentimiento de cookies, y registros de seguridad. | ControlFlota. |

**Si eres trabajador o conductor de una empresa cliente**, tu empleador es quien
decide qué datos tuyos se registran y para qué. Para ejercer tus derechos, dirígete
primero a tu empleador; si nos escribes a nosotros, reenviaremos tu solicitud al
Cliente y lo apoyaremos para responderla.

## 3. Qué datos tratamos

**Datos de cuenta y de usuario:** nombre, apellido, correo electrónico, teléfono,
idioma, rol, empresa, y contraseña (guardada solo como hash bcrypt, nunca en claro).
Si el Cliente lo configura: número de identificación nacional (RUT, DNI, CPF…) y datos
de licencia de conducir (número, clase y vencimiento).

**Datos operativos (cargados por el Cliente o sus trabajadores):**
- Respuestas de checklists, comentarios, odómetro y nivel de combustible.
- **Ubicación geográfica** del teléfono **solo al iniciar y al enviar un checklist** y al
  iniciar o cerrar una ruta, con su precisión, zona horaria y la dirección aproximada.
  La app **no** rastrea la ubicación de forma continua ni en segundo plano.
- Fotografías de evidencia (que pueden incluir la ubicación y hora de la toma) y firmas.
- Datos de vehículos, documentos (seguros, revisiones técnicas) y telemetría GPS del
  vehículo enviada por el proveedor telemático que el Cliente conecte.

**Datos técnicos:** dirección IP, navegador o dispositivo (user agent, modelo, versión
de la app), fecha y hora de acceso, y registros de seguridad.

**Datos de cumplimiento:** qué versión de los Términos y de esta Política aceptó cada
usuario, cuándo, y desde qué IP y navegador; y tus elecciones sobre cookies.

**Datos de facturación:** razón social, identificación tributaria, dirección y datos de
contacto de facturación. [Los datos de tarjeta los trata directamente el procesador
de pagos [NOMBRE]; ControlFlota no los almacena.]

No solicitamos categorías especiales de datos (salud, origen étnico, opiniones
políticas, biometría, etc.). Pedimos a los Clientes que no las incluyan en
comentarios ni fotografías.

## 4. Para qué los usamos y con qué base legal

| Finalidad | Base legal (RGPD / LGPD) |
|---|---|
| Prestar el servicio contratado: cuentas, checklists, rutas, alertas, reportes. | Ejecución del contrato (art. 6.1.b RGPD; art. 7.V LGPD). Para datos de trabajadores, la base la determina el Cliente como responsable. |
| Seguridad, prevención de fraude y abuso, registros de acceso. | Interés legítimo (art. 6.1.f RGPD; art. 7.IX LGPD). |
| Registrar la aceptación de los Términos y la Política. | Obligación legal y defensa de reclamaciones (art. 6.1.c y 6.1.f RGPD). |
| Facturación y obligaciones tributarias. | Obligación legal (art. 6.1.c RGPD; art. 7.II LGPD). |
| Correos transaccionales (alertas críticas, recuperación de contraseña, avisos de seguridad o de facturación). | Ejecución del contrato. No se pueden desactivar mientras la cuenta esté activa. |
| Novedades del producto, boletines y resúmenes informativos. | **Consentimiento** (opt-in), revocable en cualquier momento con un clic (ver §8). |
| Analítica del sitio web (solo si en el futuro se incorpora). | **Consentimiento** mediante el banner de cookies. Ver la [Política de Cookies](politica-de-cookies.md). |

**No vendemos ni compartimos** datos personales con terceros para publicidad
conductual, en el sentido de la CCPA/CPRA, y no lo hemos hecho en los últimos 12 meses.

**Decisiones automatizadas:** cuando un checklist tiene un ítem crítico marcado como
"No cumple", la plataforma bloquea **el vehículo** hasta que un supervisor resuelva la
alerta. Es una decisión sobre la aptitud del vehículo, no una evaluación de la persona,
y siempre puede ser revisada por un supervisor humano. No elaboramos perfiles con
efectos jurídicos sobre las personas.

## 5. Con quién compartimos los datos

Solo con proveedores que necesitamos para prestar el servicio (subencargados),
bajo contratos que los obligan a proteger los datos:

| Proveedor | Servicio | Ubicación de los datos |
|---|---|---|
| Contabo GmbH | Servidores (hosting) y respaldos | Estados Unidos [y respaldo en: [REGIÓN]] |
| [PROVEEDOR DE ALMACENAMIENTO S3] | Fotos, firmas y documentos | [REGIÓN] |
| [PROVEEDOR DE CORREO] | Envío de correos | [REGIÓN] |
| [PROCESADOR DE PAGOS] | Cobros | [REGIÓN] |
| [PROVEEDOR DE MOSAICOS DE MAPA] | Mostrar los mapas de rutas y checklists (recibe la IP del navegador al cargar el mapa) | [REGIÓN] |

La lista actualizada se publica en [URL DE SUBENCARGADOS] y avisamos a los Clientes
con al menos 30 días de anticipación antes de agregar uno nuevo.

Además, la plataforma puede enviar datos a destinos que **el propio Cliente**
configura (por ejemplo, un webhook hacia n8n, Zapier o WhatsApp, o un proveedor de
telemetría). Esos envíos los decide y controla el Cliente.

También podemos divulgar datos si lo exige la ley o una orden judicial válida, o para
proteger derechos y la seguridad de las personas.

## 6. Transferencias internacionales

Nuestros servidores están en **Estados Unidos**. Si accedes desde otro país, tus datos
se transfieren allí. Protegemos esas transferencias con:
- **Unión Europea / EEE / Reino Unido / Suiza:** Cláusulas Contractuales Tipo de la
  Comisión Europea (y el anexo del Reino Unido), más medidas técnicas adicionales
  (cifrado en tránsito y en reposo).
- **Chile:** garantías contractuales adecuadas conforme a la Ley 19.628 y, desde su
  entrada en vigencia el 1 de diciembre de 2026, la Ley 21.719.
- **Brasil:** cláusulas contractuales estándar conforme al art. 33 de la LGPD y la
  Resolución CD/ANPD n.º 19/2024.
- **Otros países:** los mecanismos equivalentes que exija su ley.

## 7. Cuánto tiempo los conservamos

Conservamos los datos mientras el Cliente mantenga su contrato. Después de la fecha
efectiva de cancelación, o si la cuenta se suspende por falta de pago, los conservamos
durante **6 meses**. Al inicio de ese plazo enviamos al administrador un enlace para
descargar toda su información (planillas, datos y archivos), válido hasta el final del
plazo. Si el Cliente vuelve a contratar antes, no se borra nada. Cumplido el plazo,
eliminamos de forma definitiva los datos y archivos de la plataforma, y de los
respaldos cuando estos rotan, salvo los que la ley nos obliga a conservar (facturación
del servicio y registro de aceptación de los Términos y de esta Política). Es el mismo
plazo de la sección 8 de los [Términos y Condiciones](terminos-y-condiciones.md).

[PLAZOS CONCRETOS POR CATEGORÍA: pendientes de definir antes del lanzamiento.]

## 8. Correos y cómo darte de baja

Los correos no esenciales (novedades, boletines, resúmenes) solo se envían si los
activas. Cada uno incluye un enlace **"Darme de baja"** que funciona con un clic y sin
iniciar sesión, y también puedes desactivarlos en *Mi perfil > Notificaciones*. La
baja se aplica de inmediato y, a más tardar, en 2 días hábiles.

## 9. Tus derechos

Según la ley que te aplique, puedes:
- **Acceder** a tus datos y obtener una copia.
- **Rectificar** datos inexactos.
- **Suprimir** tus datos ("derecho al olvido").
- **Oponerte** o **limitar** ciertos tratamientos.
- **Portabilidad:** recibir tus datos en un formato estructurado (CSV/JSON).
- **Retirar tu consentimiento** en cualquier momento, sin afectar lo tratado antes.
- **CCPA/CPRA (California):** saber qué datos recopilamos, eliminarlos, corregirlos,
  limitar el uso de datos sensibles y no ser discriminado por ejercer tus derechos.
  Puedes actuar mediante un agente autorizado.
- **LGPD (Brasil):** además, confirmar la existencia del tratamiento, saber con quién
  se comparten tus datos y solicitar la anonimización o el bloqueo.
- **Chile (Leyes 19.628 y 21.719):** acceso, rectificación, supresión, oposición,
  portabilidad y bloqueo.

Escríbenos a **[privacidad@dominio]**. Verificaremos tu identidad y responderemos sin
demora y dentro del plazo legal aplicable (como máximo, 30 días; 15 días para
solicitudes de acceso bajo la LGPD; 45 días bajo la CCPA, prorrogables según la ley).
Ejercer tus derechos es gratuito.

También puedes reclamar ante la autoridad de protección de datos de tu país (por
ejemplo, la Agencia de Protección de Datos Personales en Chile, la ANPD en Brasil, la
autoridad de control de tu Estado miembro en la UE, o la California Privacy Protection
Agency).

## 10. Seguridad

Aplicamos, entre otras, estas medidas: cifrado TLS en todas las conexiones;
contraseñas con hash bcrypt; tokens de sesión guardados solo como hash; aislamiento
de los datos de cada empresa garantizado por la base de datos; control de acceso por
roles; respaldos cifrados; y registros de acceso. Si ocurre una brecha de seguridad
que afecte tus datos, notificaremos al Cliente y a las autoridades en los plazos que
exige la ley (por ejemplo, 72 horas bajo el RGPD).

## 11. Menores de edad

ControlFlota es un servicio para empresas y sus trabajadores. No está dirigido a
menores de 18 años y no recopilamos sus datos a sabiendas.

## 12. Cookies

Usamos solo las cookies estrictamente necesarias para que funcione la plataforma.
Cualquier cookie de analítica o marketing queda **bloqueada hasta que la aceptes**. Ver
la [Política de Cookies](politica-de-cookies.md).

## 13. Cambios a esta Política

Publicaremos cada versión con su fecha. Si un cambio es relevante, te avisaremos por
correo o dentro de la aplicación con al menos 30 días de anticipación y, cuando la ley
lo exija, te pediremos que la aceptes de nuevo. Las versiones anteriores quedan
disponibles en [URL DE VERSIONES ANTERIORES].
