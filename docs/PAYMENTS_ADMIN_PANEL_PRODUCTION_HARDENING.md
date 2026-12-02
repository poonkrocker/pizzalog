# Pizzalog Tools — cierre del panel de pagos para producción

## Objetivo

Dejar el panel `?admin=billing` listo para operar cobros automáticos de Pizzalog Tools con Paddle (internacional) y Mercado Pago (Argentina), sin habilitar cuentas por pagos falsos, eventos de prueba ni una configuración incompleta.

Este documento es una especificación de implementación. **No publicar ni habilitar checkouts reales hasta completar todos los puntos P0 y la batería de pruebas de aceptación.**

## Alcance y decisión comercial inicial

Para reducir riesgo en el lanzamiento inicial:

- Publicar solamente `Pizzalog Tools Monthly` a **USD 18.99 por mes** en Paddle.
- Mercado Pago tendrá un plan mensual en ARS con un precio fijo definido por negocio.
- Ocultar por ahora el plan anual.
- No publicar aún la oferta de USD 49.99 por tres meses. Requiere una transición de precio recurrente verificable en ambos proveedores y se resolverá como una tarea posterior.

## Estado verificado

La base ya existe y debe preservarse:

- Panel protegido por autenticación y rol administrador: `frontend/apps/tools/src/ToolsBillingAdminPanel.tsx`.
- Endpoints administrativos protegidos en `backend/public/index.php`.
- Checkout público dinámico en `frontend/apps/tools/src/CommercialPlansModal.tsx`.
- Verificación HMAC de Paddle y Mercado Pago en `backend/src/Controllers/BillingWebhookController.php`.
- Configuración sin secretos expuestos en `GET /billing/checkout-config`.
- Simulador interno de eventos y alta automática por email.

La prueba estática actual debe seguir pasando:

```powershell
cd frontend
pnpm --filter @pizzalog/cost-engine exec node --test tests/billing-admin-webhooks.test.mjs
```

## P0 — bloqueos obligatorios de seguridad y operación

### 1. Separar por completo staging, Sandbox y producción

Problema actual:

- El panel puede configurarse como `sandbox` estando publicado en `tools.pizzalog.net`.
- `provisionOrRenewToolsAccount()` usa `production` como entorno por defecto.
- Una compra Sandbox puede crear o renovar una cuenta de producción.
- Mercado Pago no tiene un selector de entorno equivalente.

Implementar:

1. Crear una configuración de facturación por entorno (`staging` y `production`), nunca global.
2. Resolver el entorno en servidor a partir de la instalación/dominio, no desde un campo que el navegador pueda alterar.
3. La API y DB de staging deben crear cuentas `environment = staging`; la producción solo `environment = production`.
4. Prohibir credenciales mezcladas:
   - Paddle Sandbox: token `test_...`, API key Sandbox y endpoint Sandbox.
   - Paddle Live: token `live_...`, API key Live y endpoint Live.
   - Mercado Pago Test y Producción con credenciales y destinos separados.
5. Mostrar en el encabezado del panel una insignia grande e inequívoca: `STAGING / PRUEBAS` o `PRODUCCIÓN / COBROS REALES`.
6. En producción, impedir guardar un token de Paddle que comience con `test_`; en staging, impedir un token `live_`.
7. En producción, exigir URLs HTTPS públicas; no aceptar hosts de staging.

### 2. Rechazar todo webhook sin firma válida

Problema actual de Mercado Pago:

La validación se ejecuta solamente cuando existen a la vez el secreto y `HTTP_X_SIGNATURE`. Si el secreto está configurado pero el header no llega, el request puede continuar.

Implementar:

1. Si existe `mercadopago_webhook_secret`, exigir `x-signature` y `x-request-id`; si falta cualquiera, responder `401` y no persistir ni provisionar nada.
2. Validar HMAC antes de decodificar/procesar el evento como confiable.
3. Validar el timestamp `ts` contra una tolerancia máxima de 5 minutos, igual que Paddle.
4. Si el secreto de un proveedor no está configurado, responder `503 Billing webhook not configured`; nunca procesar un webhook no firmado en producción.
5. Mantener `hash_equals()` para las comparaciones.
6. Agregar tests negativos para: header ausente, header inválido, timestamp expirado y payload alterado.

Paddle ya maneja correctamente la firma cuando el secreto existe, pero también debe rechazar el request cuando el secreto falta en producción.

### 3. Aceptar solo los productos configurados

Problema actual:

`resolvePaddleEvent()` tiene fallbacks a `monthly` basados en texto, intervalo o valor por defecto. Un evento firmado de otro producto del mismo catálogo podría otorgar acceso a Tools.

Implementar:

1. Para Paddle, extraer todos los `price.id` de `data.items`.
2. Aprobar el evento solo si aparece exactamente uno de los Price IDs configurados para Tools en el entorno actual.
3. Si no coincide, registrar un evento de auditoría con estado `ignored_unrecognized_price` y responder 2xx, pero **no** crear/renovar cuentas.
4. Para Mercado Pago, aceptar solo `preapproval_plan_id` iguales a los IDs configurados; eliminar fallbacks por texto de `reason`, `plan` o `external_reference` para decidir derechos de acceso.
5. Guardar el Price ID o Plan ID exacto junto a la suscripción local.

### 4. Identidad del comprador: no confiar en datos editables del navegador

Problema actual:

`customData.tools_email` puede ser enviado desde el navegador. Es útil como correlación, pero no es una fuente de identidad confiable.

Implementar:

1. Hacer obligatorio un email válido antes de habilitar el botón de checkout.
2. Crear la transacción/check-out desde el backend cuando sea necesario, usando un `checkout_session_id` interno y el email esperado.
3. En webhook Paddle, consultar el cliente/transacción mediante API autenticada cuando sea necesario y usar el email que devuelve Paddle como fuente de verdad.
4. En Mercado Pago, consultar la suscripción/pago mediante su API con Access Token y usar el email devuelto por Mercado Pago.
5. Solo usar `custom_data` / `external_reference` para correlacionar, nunca para otorgar acceso por sí solos.
6. Si la identidad no puede verificarse, dejar el evento en `needs_review` sin crear cuenta y alertar al administrador.

### 5. No mostrar un checkout inexistente

Problema actual:

Si faltan configuraciones, el frontend construye URLs de ejemplo como `pay.paddle.io/pizzalog-tools-*` y `preapproval_plan_id=tools-*`.

Implementar:

1. El endpoint público debe devolver por proveedor un booleano `checkout_ready` calculado en servidor.
2. Paddle está listo solo si: proveedor habilitado, entorno consistente, Client Token válido, Price ID mensual válido y Webhook Secret configurado.
3. Mercado Pago está listo solo si: proveedor habilitado, URL/Plan ID mensual válido, Access Token y Webhook Secret configurados.
4. Si `checkout_ready` es falso, ocultar el botón de ese proveedor y mostrar: `Próximamente` o el canal de soporte. No abrir enlaces de fallback.
5. El panel de administrador debe diferenciar `Configuración cargada` de `Validación externa completada`.

### 6. Corregir pricing y catálogo visible

Modificar `CommercialPlansModal.tsx` para que:

- Muestra USD 18.99 / mes, no USD 19.
- No renderiza selector anual ni equivalente anual mientras no haya un precio anual configurado.
- No muestra ARS calculado por una cotización fija en la tarjeta internacional.
- Muestra moneda y precio real del proveedor seleccionado, o separa claramente el checkout internacional del checkout argentino.
- No promete una oferta de tres meses hasta que exista soporte probado de transición recurrente.

## P1 — requeridos antes de una escala comercial

### Secretos y almacenamiento

Actualmente el panel guarda secretos en `tools_billing_settings`. Para producción:

1. Mover `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`, `MP_ACCESS_TOKEN` y `MP_WEBHOOK_SECRET` a variables privadas del hosting o un gestor de secretos.
2. El panel puede indicar si cada secreto está configurado, pero no debe escribir ni reemplazar secretos de producción.
3. Mantener rotación documentada: cambiar secreto/probar webhook/revocar clave anterior.
4. No loguear tokens, secretos, headers, payloads completos ni links de activación.

### Migraciones y despliegue

No depender de `CREATE TABLE IF NOT EXISTS` durante una solicitud HTTP.

Crear una migración explícita e idempotente para:

- `tools_subscriptions`
- `billing_webhook_events`
- `tools_billing_settings` si se mantiene para configuraciones no secretas
- Índices únicos de proveedor + event_id y proveedor + subscription_id
- Columnas necesarias de `tools_accounts`

Documentar la migración en el README de backend y en la guía comercial; actualizar los documentos antiguos que todavía indican Lemon Squeezy.

### Idempotencia, concurrencia y reconciliación

1. Reclamar el `event_id` en una operación atómica antes de generar email o modificar acceso.
2. Guardar `occurred_at` de proveedor y no permitir que un evento viejo pise un estado más nuevo.
3. Registrar estados de procesamiento: `received`, `processed`, `ignored`, `needs_review`, `failed`.
4. Implementar una tarea diaria de reconciliación con Paddle y, si es posible, Mercado Pago.
5. Guardar solo el mínimo necesario del payload o aplicar una política de retención/borrado por privacidad.

### Acceso y ciclo de vida

Definir y probar explícitamente:

- Renovación: extender `expires_at` usando la fecha real del proveedor.
- Cancelación: mantener acceso hasta `current_period_end`, no desactivar de inmediato salvo fraude/reembolso.
- `past_due`: definir período de gracia y comportamiento.
- Reembolso/chargeback: desactivar o limitar acceso según política.
- Cambio de plan: conservar el mismo usuario y actualizar precio/fecha, sin enviar un email de activación extra.

## Guía de configuración, una vez terminado P0

### A. Paddle Sandbox en staging

1. Entrar al **Sandbox** de Paddle, no a Live.
2. Crear producto `Pizzalog Tools` con categoría fiscal SaaS.
3. Crear un precio recurrente mensual:
   - Nombre: `Pizzalog Tools Monthly`
   - USD 18.99
   - Periodo: mensual
   - Sin trial
4. Copiar el `Price ID` (`pri_...`).
5. Crear Client-side Token Sandbox (`test_...`).
6. Crear API key Sandbox de privilegio mínimo si el backend necesita consultar clientes.
7. En Paddle, crear destino de notificaciones hacia:

   ```text
   https://api-staging.pizzalog.net/billing/webhook/paddle
   ```

8. Seleccionar eventos:
   - `transaction.completed`
   - `subscription.created`
   - `subscription.updated`
   - `subscription.past_due`
   - `subscription.canceled`
9. Guardar el Webhook Secret exclusivamente en el entorno privado de staging.
10. Cargar en el panel de staging solamente el Client-side Token y Price ID mensual; dejar anual y links directos vacíos.
11. Ejecutar el webhook simulator de Paddle y una compra Sandbox de verdad.

### B. Mercado Pago Test en staging

1. Crear la aplicación `Pizzalog Tools` en Tus integraciones.
2. Obtener Public Key y Access Token de **Prueba**.
3. Crear un comprador de prueba argentino.
4. Crear un plan mensual de prueba en ARS y copiar su `preapproval_plan_id` y URL.
5. Crear webhook para staging:

   ```text
   https://api-staging.pizzalog.net/billing/webhook/mercadopago
   ```

6. Activar `subscription_preapproval`, `subscription_authorized_payment` y `payment`.
7. Guardar Access Token y Webhook Secret solo en secretos privados de staging.
8. Ejecutar una suscripción de prueba y validar el ciclo completo.

### C. Paso a producción

Solo después de aprobar todas las pruebas:

1. Paddle Live: volver a crear producto, precio, Client Token, API key y destino webhook Live; Sandbox y Live no comparten objetos ni claves.
2. Mercado Pago Producción: activar credenciales productivas, crear plan productivo y webhook productivo.
3. Configurar rutas:

   ```text
   https://api.pizzalog.net/billing/webhook/paddle
   https://api.pizzalog.net/billing/webhook/mercadopago
   ```

4. Cargar secretos solo en el entorno privado de producción.
5. Habilitar un proveedor a la vez, primero Paddle.
6. Hacer una compra real interna de bajo riesgo y verificar todo antes de habilitar el segundo proveedor.

## Criterios de aceptación

No considerar el panel listo hasta que todos estos escenarios pasen en staging:

- [ ] Un webhook Paddle sin firma recibe 401/503 y no crea cuenta.
- [ ] Un webhook Mercado Pago sin `x-signature` recibe 401/503 y no crea cuenta.
- [ ] Una firma inválida, payload alterado y timestamp vencido reciben rechazo.
- [ ] Un `price_id` o `preapproval_plan_id` no configurado no da acceso.
- [ ] Una compra Sandbox crea una cuenta de staging, nunca de producción.
- [ ] La compra real de prueba abre checkout, cobra, genera webhook, crea cuenta y envía email de activación.
- [ ] La contraseña se crea con el link y el login funciona.
- [ ] Reenviar el mismo webhook no crea otra cuenta ni otro email.
- [ ] Renovar actualiza la fecha de acceso.
- [ ] Cancelar mantiene acceso hasta el fin pagado y luego bloquea login.
- [ ] Un evento fuera de orden no pisa un estado más reciente.
- [ ] No hay secretos en respuestas públicas, repositorio, logs ni panel de eventos.
- [ ] Los tests PHP y Node pasan en CI.
- [ ] La documentación no recomienda Lemon Squeezy para nuevos cobros.

## Fuera de alcance de esta entrega

- Oferta USD 49.99 por tres meses y cambio automático a USD 18.99/mes.
- Plan anual.
- Cupones, afiliados, upgrades/downgrades y múltiples asientos.
- Portal de facturación propio; usar el portal del proveedor inicialmente.

