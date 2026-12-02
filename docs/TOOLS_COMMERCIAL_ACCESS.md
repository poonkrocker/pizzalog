# Pizzalog Tools — Acceso Comercial y Facturación Automática

Pizzalog Tools opera con cuentas comerciales aisladas por entorno (`staging` y `production`) y admite alta automática vía webhook verificado (**Paddle Billing v2** para cobros internacionales a USD 18.99/mes y **Mercado Pago** para suscripciones mensuales en ARS en Argentina), además de alta manual administrativa.

## Despliegue y Migraciones

1. Ejecutar en orden sobre la base de datos de cada entorno:
   - `backend/migrations/migration_031_tools_accounts_workspace.sql`
   - `backend/migrations/migration_034_tools_app_identity_link.sql`
   - `backend/migrations/migration_036_tools_staging_prod_parity.sql`
   - `backend/migrations/migration_037_tools_billing_production_hardening.sql`
2. Configurar en variables privadas del servidor o `backend/config/config.local.php` (nunca en el navegador ni en el repositorio):
   - `PIZZALOG_TOOLS_ENV` (`staging` o `production`)
   - `PADDLE_API_KEY` y `PADDLE_WEBHOOK_SECRET`
   - `MP_ACCESS_TOKEN` y `MP_WEBHOOK_SECRET`
   - `PIZZALOG_DEEPSEEK_API_KEY` (opcional para previsualización asistida de importación)
3. Programar en el panel de Ferozo/DonWeb la reconciliación diaria:
   ```bash
   php backend/tools/reconcile_tools_billing_cli.php
   ```

## Consola de Administración (`/?admin=billing`)

Accediendo a `https://tools.pizzalog.net/?admin=billing` (o `tools-staging` en pruebas) con un usuario `admin` de Pizzalog App se gestionan únicamente los parámetros públicos del entorno actual (`paddle_client_token`, `paddle_monthly_price_id`, `mercadopago_monthly_url`, `mercadopago_monthly_plan_id`, `mercadopago_monthly_price_ars`), el monitoreo de webhooks (`processed`, `ignored_unrecognized_price`, `ignored_stale_event`, `needs_review`) y la reconciliación bajo demanda.

## Alta manual de comprador

```http
POST /tools/admin/accounts
Authorization: Bearer <JWT de administrador>
Content-Type: application/json
```

```json
{
  "email": "comprador@example.com",
  "name": "Nombre del comprador",
  "password": "una-contraseña-inicial-de-12-o-más-caracteres",
  "expires_at": "2027-11-03 23:59:59"
}
```

> El entorno (`staging` o `production`) lo resuelve exclusivamente el servidor según la instalación donde corre la API.

## Endpoints Principales

- Públicos de Checkout y Webhooks:
  - `GET /billing/checkout-config` (expone `checkout_ready` calculado en servidor; cero secretos)
  - `POST /billing/checkout-session` (valida email obligatorio y crea `checkout_session_id`)
  - `POST /billing/webhook/paddle` (exige `Paddle-Signature` válida y `PADDLE_WEBHOOK_SECRET` configurado)
  - `POST /billing/webhook/mercadopago` (exige `x-signature` + `x-request-id` válidos y `MP_WEBHOOK_SECRET` + `MP_ACCESS_TOKEN`)
- Autenticación y operación de Tools:
  - `POST /tools/auth/login`, `POST /tools/auth/activate`, `GET /tools/auth/me`
  - `GET/POST/PUT /tools/workspace`, `GET /tools/workspace/backups`, `POST /tools/workspace/restore`
  - `GET /tools/import/limits`, `POST /tools/import/preview`
- Administración (`[$auth, $admin]`):
  - `GET/POST /tools/admin/billing/config`
  - `GET /tools/admin/billing/overview`
  - `POST /tools/admin/billing/test-webhook`
  - `POST /tools/admin/billing/reconcile`
  - `POST /tools/admin/billing/resend-activation`
  - `POST /tools/admin/accounts`
