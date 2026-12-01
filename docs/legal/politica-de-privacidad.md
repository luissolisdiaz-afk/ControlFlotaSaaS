# Política de Privacidad de ControlFlota

**Versión:** V1 · **Vigente desde:** 2026-11-25

## 1. Quiénes somos

ControlFlota (en adelante, "ControlFlota", "nosotros") es una plataforma en la nube
para el control operativo de flotas de vehículos y checklists pre-operacionales,
operada por **{{RAZON_SOCIAL}}**, RUT **{{RUT}}**, con domicilio en
**{{DOMICILIO}}**. Este tratamiento se rige por la ley chilena: la Ley N.º 19.628
sobre protección de la vida privada y, desde el 1 de diciembre de 2026, sus
modificaciones de la Ley N.º 21.719.

Contacto de privacidad: **{{CORREO_PRIVACIDAD}}**.

## 2. A quién aplica y en qué calidad tratamos los datos

ControlFlota se vende a empresas ("Clientes"). Según el tipo de dato, actuamos en
uno de dos papeles:

| Papel | Datos | Quién decide |
|---|---|---|
| **Encargado del tratamiento** | Los datos que el Cliente carga o genera en la plataforma sobre sus trabajadores y vehículos: conductores, checklists, fotos, firmas, ubicaciones, rutas, alertas, documentos de vehículos y de personas, telemetría GPS, rendiciones de gastos, vacaciones y licencias médicas, evaluaciones de conductores y KPI. | El Cliente, que es el **responsable**. Tratamos estos datos solo según sus instrucciones y el Acuerdo de Tratamiento de Datos (DPA). |
| **Responsable del tratamiento** | Datos de la cuenta del Cliente (administradores, facturación y comprobantes de pago), visitantes de nuestro sitio web, comunicaciones comerciales, tickets de soporte, registros de aceptación de términos y de consentimiento de cookies, y registros de seguridad. | ControlFlota. |

**Si eres trabajador o conductor de una empresa cliente**, tu empleador es quien
decide qué datos tuyos se registran y para qué. Para ejercer tus derechos, dirígete
primero a tu empleador; si nos escribes a nosotros, reenviaremos tu solicitud al
Cliente y lo apoyaremos para responderla.

## 3. Qué datos tratamos

**Datos de cuenta y de usuario:** nombre, apellido, correo electrónico, teléfono
(también para recibir alertas críticas por WhatsApp, si el Cliente lo activa),
idioma, rol, empresa, y contraseña (guardada solo como hash bcrypt, nunca en claro).
Si el Cliente lo configura: RUT y datos de licencia de conducir (número, clase y
vencimiento).

**Datos operativos (cargados por el Cliente o sus trabajadores):**
- Respuestas de checklists, comentarios, odómetro y nivel de combustible.
- **Ubicación geográfica del teléfono** **solo al iniciar y al enviar un checklist** y
  al iniciar o cerrar una ruta, con su precisión, zona horaria y la dirección
  aproximada. La app **no** rastrea la ubicación del teléfono de forma continua ni en
  segundo plano.
- Fotografías de evidencia (que pueden incluir la ubicación y hora de la toma) y firmas.
- Datos de vehículos y sus documentos (seguros, revisiones técnicas, permisos de
  circulación).
- **Telemetría GPS del vehículo**, si el Cliente conecta su proveedor GPS: posición,
  velocidad, encendido, kilometraje y eventos de manejo (excesos de velocidad,
  frenadas, aceleraciones y giros bruscos), recibidos de forma periódica mientras el
  vehículo transmite. Estos datos se asocian al conductor asignado al vehículo.
- **Evaluación de conductores** (plan Pro): un puntaje de 1 a 100 calculado con la
  telemetría del vehículo y las multas de tránsito que registre el Cliente.
- **Rendición de gastos** (plan Pro): boletas y facturas (PDF o foto), montos, fechas,
  proveedor, vehículo, y quién las aprueba o rechaza; y, si el Cliente lo activa, una
  copia del **e-RUT** de cada persona.
- **Vacaciones y licencias médicas** de conductores y supervisores: tipo de ausencia,
  fechas, estado de aprobación y, en las licencias médicas, el folio y una copia del
  documento. De ese documento la plataforma solo lee las fechas, los días y el folio.
- Metas e indicadores (KPI) de supervisores y grupos de vehículos.

**Datos técnicos:** dirección IP, navegador o dispositivo (user agent, modelo, versión
de la app), fecha y hora de acceso, y registros de seguridad.

**Datos de cumplimiento:** qué versión de los Términos y de esta Política aceptó cada
usuario, cuándo, y desde qué IP y navegador; y tus elecciones sobre cookies.

**Datos de facturación:** razón social, RUT, dirección, datos de contacto de
facturación y los comprobantes de transferencia que el Cliente sube al portal de pago.
Hoy los pagos se hacen por transferencia; si en el futuro se habilita el pago en línea,
los datos de la tarjeta los recibirá directamente el procesador de pagos y ControlFlota
no los guardará.

**Datos sensibles:** una licencia médica puede revelar información de salud, que la
ley considera un dato sensible. Ese documento lo carga el Cliente para gestionar las
ausencias de su personal, y solo lo ven quienes deben aprobarlo. No solicitamos otros
datos sensibles (origen étnico, opiniones políticas, biometría, etc.) y pedimos a los
Clientes que no los incluyan en comentarios ni fotografías.

## 4. Para qué los usamos y con qué base legal

| Finalidad | Base legal |
|---|---|
| Prestar el servicio contratado: cuentas, checklists, rutas, alertas, telemetría GPS, rendiciones, ausencias, evaluaciones, KPI y reportes. | Ejecución del contrato. Para datos de trabajadores, la base la determina el Cliente como responsable. |
| Seguridad, prevención de fraude y abuso, registros de acceso. | Interés legítimo. |
| Registrar la aceptación de los Términos y la Política. | Obligación legal y defensa ante reclamos. |
| Facturación, cobro y obligaciones tributarias. | Obligación legal y ejecución del contrato. |
| Avisos necesarios del servicio: alertas críticas por correo y por WhatsApp, recuperación de contraseña, avisos de seguridad o de facturación. | Ejecución del contrato. No se pueden desactivar mientras la cuenta esté activa. |
| Novedades del producto, boletines y resúmenes informativos por correo. | **Tu consentimiento previo y expreso.** Puedes retirarlo cuando quieras con un clic (ver §8). |
| Analítica del sitio web (solo si en el futuro se incorpora). | **Tu consentimiento** mediante el aviso de cookies. Ver la [Política de Cookies](politica-de-cookies.md). |

**No vendemos** datos personales ni los compartimos con terceros para publicidad.

**Decisiones automatizadas:** cuando un checklist tiene un ítem crítico marcado como
"No cumple", la plataforma bloquea **el vehículo** hasta que un supervisor resuelva la
alerta. Es una decisión sobre la aptitud del vehículo, no una evaluación de la persona,
y siempre puede ser revisada por un supervisor humano. La **evaluación de
conductores** es un puntaje de apoyo para el Cliente: la plataforma no toma por sí sola
ninguna medida sobre el conductor, y cualquier decisión la toma una persona del Cliente.
El conductor puede pedir a su empleador que la revise. No elaboramos perfiles con
efectos jurídicos sobre las personas.

## 5. Con quién compartimos los datos

Solo con proveedores que necesitamos para prestar el servicio (subencargados),
bajo contratos que los obligan a proteger los datos:

| Proveedor | Servicio | Ubicación de los datos |
|---|---|---|
| Contabo | Servidores (hosting), base de datos, fotos, firmas y documentos, y respaldos | Estados Unidos (Este) |
| {{PROVEEDOR_CORREO}} | Envío de correos | {{UBICACION_CORREO}} |
| WhatsApp (Meta Platforms) | Entrega de alertas críticas desde el número central de ControlFlota; recibe el número de teléfono y el texto de la alerta | Estados Unidos |
| OpenStreetMap Foundation | Mostrar los mapas de vehículos, rutas y checklists (recibe la IP del navegador al cargar el mapa) | Reino Unido |

Esta lista se mantiene actualizada en esta sección, y avisamos a los Clientes con al
menos 30 días de anticipación antes de agregar un proveedor nuevo.

Además, la plataforma puede intercambiar datos con servicios que **el propio Cliente**
conecta: su proveedor o servidor GPS (por ejemplo, Wialon, Traccar o WOX), Power BI u
otras herramientas que lean sus datos con una clave de acceso, o un webhook hacia n8n,
Zapier u otros sistemas. Esos intercambios los decide y controla el Cliente, y cada
servicio se rige por sus propias condiciones.

También podemos divulgar datos si lo exige la ley o una orden judicial válida, o para
proteger derechos y la seguridad de las personas.

## 6. Transferencia internacional

Nuestros servidores están en **Estados Unidos (Este)**, por lo que los datos se
transfieren a ese país. Protegemos esa transferencia con garantías contractuales
adecuadas conforme a la Ley N.º 19.628 y la Ley N.º 21.719, y con cifrado en tránsito
y en reposo.

## 7. Cuánto tiempo los conservamos

Conservamos los datos mientras el Cliente mantenga su contrato, sin borrarlos por
antigüedad. Para que quepan años de registros, las fotos y los PDF se comprimen al
subirse, manteniendo su contenido legible. Después de la fecha efectiva de
cancelación, o si la cuenta se suspende por falta de pago, los conservamos durante
**6 meses**. Al inicio de ese plazo enviamos automáticamente al administrador un
enlace para descargar toda su información (planillas, datos y archivos), válido hasta
el final del plazo. Si el Cliente vuelve a contratar antes, no se borra nada. Cumplido
el plazo, eliminamos de forma definitiva todos los datos y archivos de la plataforma, y
de los respaldos cuando estos rotan, salvo los que la ley nos obliga a conservar
(facturación del servicio y registro de aceptación de los Términos y de esta
Política). Es el mismo plazo de la sección 8 de los
[Términos y Condiciones](terminos-y-condiciones.md).

## 8. Correos y cómo darte de baja

Los correos no esenciales (novedades, boletines, resúmenes) solo se envían si los
activas. Cada uno incluye un enlace **"Darme de baja"** que funciona con un clic y sin
iniciar sesión, y también puedes desactivarlos en *Mi perfil > Notificaciones*. La
baja se aplica de inmediato y, a más tardar, en 2 días hábiles.

## 9. Tus derechos

Conforme a la Ley N.º 19.628 y la Ley N.º 21.719, puedes:
- **Acceder** a tus datos y obtener una copia.
- **Rectificar** datos inexactos.
- **Suprimir** tus datos.
- **Oponerte** a ciertos tratamientos, incluidas las decisiones basadas únicamente en
  un tratamiento automatizado.
- **Portabilidad:** recibir tus datos en un formato estructurado (CSV/JSON).
- **Bloquear** temporalmente el tratamiento de tus datos.
- **Retirar tu consentimiento** en cualquier momento, sin afectar lo tratado antes.

Escríbenos a **{{CORREO_PRIVACIDAD}}**. Verificaremos tu identidad y responderemos sin
demora y dentro del plazo que fija la ley. Ejercer tus derechos es gratuito.

También puedes reclamar ante la **Agencia de Protección de Datos Personales** de Chile.

## 10. Seguridad

Aplicamos, entre otras, estas medidas: cifrado TLS en todas las conexiones;
contraseñas con hash bcrypt; tokens de sesión y claves de acceso guardados solo como
hash; credenciales de integraciones cifradas; aislamiento de los datos de cada empresa
garantizado por la base de datos; control de acceso por roles; respaldos cifrados; y
registros de acceso. Si ocurre una brecha de seguridad que afecte tus datos,
notificaremos al Cliente y a la autoridad en los plazos que exige la ley chilena.

## 11. Menores de edad

ControlFlota es un servicio para empresas y sus trabajadores. No está dirigido a
menores de 18 años y no recopilamos sus datos a sabiendas.

## 12. Cookies

Usamos solo las cookies y el almacenamiento local estrictamente necesarios para que
funcione la plataforma. Cualquier cookie de analítica o marketing queda **bloqueada
hasta que la aceptes**. Ver la [Política de Cookies](politica-de-cookies.md).

## 13. Cambios a esta Política

Publicaremos cada versión con su fecha. Si un cambio es relevante, te avisaremos por
correo o dentro de la aplicación con al menos 30 días de anticipación y, cuando la ley
lo exija, te pediremos que la aceptes de nuevo. Conservamos las versiones anteriores y
las entregamos a quien las solicite.
