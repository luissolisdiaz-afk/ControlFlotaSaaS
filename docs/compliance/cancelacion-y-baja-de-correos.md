# Diseño: cancelación de plan simple y baja de correos

## Cancelación de plan

**Objetivo:** cancelar debe ser tan fácil como contratar (FTC "Click-to-Cancel" /
leyes de renovación automática de California, Ley del Consumidor de Chile, Directiva
UE 2023/2673). Sin llamadas, sin chat obligatorio, sin encuestas obligatorias, sin
"ofertas" que bloqueen el botón.

**Flujo (un paso):**

1. Admin de la empresa → *Configuración > Plan* → botón **"Cancelar plan"** (visible, no
   escondido en un submenú).
2. Diálogo con: fecha en que termina el acceso, qué pasa con los datos (30 días para
   exportar) y un campo de motivo **opcional**. Botones del mismo peso:
   **"Confirmar cancelación"** y **"Volver"**.
3. Confirmación en pantalla y por correo (transaccional).
4. Hasta la fecha efectiva aparece **"Reanudar plan"** (un clic).

**Modelo (`tenants`, migración `legal_compliance`):**

| Columna | Uso |
|---|---|
| `current_period_ends_at` | Fin del período pagado. |
| `cancel_requested_at`, `cancel_requested_by_id` | Quién y cuándo pidió cancelar (auditoría). |
| `cancel_effective_at` | Normalmente = `current_period_ends_at`. CHECK: ≥ `cancel_requested_at`. |
| `cancellation_reason` | Opcional, máx. 500 caracteres. |
| `cancelled_at` + `status = CANCELLED` | Lo fija el job al llegar `cancel_effective_at`. CHECK: `CANCELLED` exige `cancelled_at`. |

Reanudar = poner en NULL `cancel_requested_at`, `cancel_requested_by_id`,
`cancel_effective_at` y `cancellation_reason`.

**API (Paso 3):** `POST /api/v1/tenant/subscription/cancel` (`{ reason? }`) y
`POST /api/v1/tenant/subscription/resume`, solo rol ADMIN, idempotentes.

## Baja de correos

**Categorías (`EmailCategory`):** `PRODUCT_UPDATES`, `MARKETING`, `ACTIVITY_DIGEST`. Opt-in:
sin fila en `email_preferences` = no suscrito. Los correos transaccionales (alertas,
seguridad, contraseña, facturación, confirmación de cancelación) no usan categoría y
no llevan enlace de baja.

**Requisitos que cumple:** CAN-SPAM (baja efectiva en ≤ 10 días hábiles, sin login ni
pago), RGPD/LGPD (retirar consentimiento tan fácil como darlo), y requisitos de Gmail y
Yahoo para remitentes masivos desde 2024 (baja en un clic RFC 8058, procesada en ≤ 2 días).

**Cómo se arma cada correo no transaccional:**

```
List-Unsubscribe: <https://app.dominio/api/v1/email/unsubscribe?token=TOKEN>, <mailto:baja@dominio?subject=TOKEN>
List-Unsubscribe-Post: List-Unsubscribe=One-Click
```

más un enlace visible **"Darme de baja"** en el pie hacia `https://app.dominio/unsubscribe?token=TOKEN`.

**Token:** `src/legal/unsubscribe-token.ts` firma `v1.<userId>.<categoría>` con
HMAC-SHA256 (`UNSUBSCRIBE_TOKEN_SECRET`). No caduca (un enlace de baja debe funcionar
siempre), no requiere sesión y no revela el correo. Rotar el secreto invalida enlaces
antiguos, así que se admite una lista de secretos anteriores para verificar.

**API (Paso 3):**
- `POST /api/v1/email/unsubscribe?token=…` → público, idempotente, responde 200 aunque ya
  estuviera dado de baja. Hace upsert en `email_preferences` con `subscribed = false` y
  `source = ONE_CLICK_HEADER` o `UNSUBSCRIBE_LINK`.
- `GET` del mismo enlace **no** debe dar de baja (los antivirus de correo abren los
  enlaces): la página web muestra un botón "Confirmar baja" que hace el POST.
- `GET/PUT /api/v1/me/email-preferences` para la pantalla *Mi perfil > Notificaciones*.
