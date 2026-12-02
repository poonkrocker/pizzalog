# 🚀 Guía de Lanzamiento Comercial y Operación de Pagos — Pizzalog Tools

Esta guía detalla los pasos técnicos, de seguridad y operativos para operar cobros automáticos de **Pizzalog Tools Monthly** con **Paddle Billing v2** (internacional en USD) y **Mercado Pago** (Argentina en ARS), manteniendo separación estricta entre **Staging (Sandbox/Test)** y **Producción (Live)**.

> **Nota sobre pasarelas anteriores:** No utilizar Lemon Squeezy para nuevos cobros. El endpoint histórico se conserva únicamente en modo pasivo para suscripciones previas existentes.

---

## 1. Alcance Comercial Vigente

- **Internacional (Paddle Billing v2):** `Pizzalog Tools Monthly` a **USD 18.99 / mes** (cobro mensual recurrente, sin trial, sin plan anual publicado por ahora).
- **Argentina (Mercado Pago):** `Pizzalog Tools Mensual` con precio fijo mensual en **ARS** definido por negocio.
- **Visibilidad segura (`checkout_ready`):** ningún botón de pago se muestra al público hasta que el servidor verifique que existen credenciales válidas del entorno correspondiente, el Price ID / Plan ID mensual y los secretos privados del webhook. Jamás se generan URLs de demostración o fallback.

---

## 2. Migraciones de Base de Datos (Obligatorias antes de habilitar pagos)

La API en producción **no ejecuta `CREATE TABLE` durante solicitudes HTTP**. Ejecutá en phpMyAdmin (tanto en la base de staging como en la de producción, por separado):

1. `backend/migrations/migration_031_tools_accounts_workspace.sql`
2. `backend/migrations/migration_034_tools_app_identity_link.sql`
3. `backend/migrations/migration_036_tools_staging_prod_parity.sql`
4. `backend/migrations/migration_037_tools_billing_production_hardening.sql`

---

## 3. Secretos Privados del Servidor (`config.local.php` o Variables de Entorno)

El panel web (`?admin=billing`) **jamás recibe, muestra ni guarda secretos privados**. Cargalos exclusivamente en el entorno privado del hosting o en `backend/config/config.local.php` (ignorado por Git):

```php
<?php
// backend/config/config.local.php (ejemplo PRODUCCIÓN)
return [
    'debug' => false,

    'tools' => [
        'env' => 'production', // 'staging' en api-staging.pizzalog.net
        'url' => 'https://tools.pizzalog.net',
        'api_url' => 'https://api.pizzalog.net',
    ],

    // Paddle Billing v2 — Claves LIVE en producción / SANDBOX en staging
    'paddle' => [
        'api_key'        => 'pdl_live_apikey_...', // o vía PADDLE_API_KEY
        'webhook_secret' => 'pdl_ntfset_...',      // o vía PADDLE_WEBHOOK_SECRET
    ],

    // Mercado Pago — Credenciales productivas en producción / de prueba en staging
    'mercadopago' => [
        'access_token'   => 'APP_USR-...',         // o vía MP_ACCESS_TOKEN
        'webhook_secret' => 'TU_CLAVE_X_SIGNATURE' // o vía MP_WEBHOOK_SECRET
    ],
];
```

### Procedimiento de Rotación de Secretos
1. Generar el nuevo secreto de webhook o API key en Paddle / Mercado Pago.
2. Actualizar `config.local.php` (o la variable de entorno privada) en el servidor correspondiente.
3. Abrir `/?admin=billing` → pestaña **Diagnóstico** para confirmar firma HMAC en verde y disparar una notificación real desde el proveedor.
4. Revocar el secreto anterior en el panel del proveedor.

---

## 4. Configuración Paso a Paso

### A. Primero en Staging (`https://tools-staging.pizzalog.net/?admin=billing`)
1. **Paddle Sandbox:**
   - Crear producto `Pizzalog Tools` (categoría SaaS) y precio mensual `Pizzalog Tools Monthly` a **USD 18.99 / mes**.
   - Crear Client-side Token Sandbox (`test_...`) y API Key Sandbox (`pdl_sdbx_apikey_...`).
   - Configurar destino de webhook hacia `https://api-staging.pizzalog.net/billing/webhook/paddle` con los eventos: `transaction.completed`, `subscription.created`, `subscription.updated`, `subscription.past_due`, `subscription.canceled`.
   - Guardar `PADDLE_API_KEY` y `PADDLE_WEBHOOK_SECRET` en staging; cargar `test_...` y `pri_...` en el panel `?admin=billing` de staging.
2. **Mercado Pago Test:**
   - Crear aplicación en *Tus integraciones*, obtener credenciales de prueba, crear comprador de prueba argentino y plan mensual de prueba en ARS (`preapproval_plan_id`).
   - Configurar webhook hacia `https://api-staging.pizzalog.net/billing/webhook/mercadopago` con `subscription_preapproval`, `subscription_authorized_payment` y `payment`.
   - Guardar `MP_ACCESS_TOKEN` y `MP_WEBHOOK_SECRET` en staging; cargar URL, Plan ID y precio ARS en el panel de staging.
3. Ejecutar una compra real de prueba en ambos proveedores y verificar alta en `environment = staging`, email de activación, login, idempotencia y cancelación.

### B. Paso a Producción (`https://tools.pizzalog.net/?admin=billing`)
1. Crear objetos **nuevos** en Paddle Live (`live_...`, `pri_...`, `pdl_live_apikey_...`) y Mercado Pago Producción (Sandbox y Live no comparten IDs ni claves).
2. Apuntar webhooks productivos a:
   - `https://api.pizzalog.net/billing/webhook/paddle`
   - `https://api.pizzalog.net/billing/webhook/mercadopago`
3. Cargar secretos únicamente en el servidor de producción (`PIZZALOG_TOOLS_ENV=production`).
4. Habilitar un proveedor por vez (primero Paddle, verificar compra real controlada, luego Mercado Pago).

---

## 5. Ciclo de Vida de Acceso y Reconciliación Diaria

- **Renovación:** extiende `expires_at` con la fecha real del proveedor sin enviar emails de activación duplicados a cuentas que ya definieron contraseña.
- **Cancelación:** conserva el acceso activo hasta `current_period_end`; una vez vencida esa fecha, bloquea el login automáticamente.
- **Mora (`past_due`):** otorga 3 días de gracia para reintentos de cobro antes de bloquear el acceso.
- **Reembolso / Contracargo (`refund` / `chargeback`):** revoca el acceso de inmediato (`is_active = 0`).
- **Tarea programada (Cron diario en Ferozo):**
  ```bash
  php /home/USUARIO/public_html/backend/tools/reconcile_tools_billing_cli.php
  ```
