# Checklist de Variables de Entorno y Despliegue — Facturación en Lotes ARCA (`pizzalog`)

## 1. Variables de entorno (servidor / Ferozo / `.env` fuera del docroot)

| Variable | Requerida | Default | Descripción |
| --- | --- | --- | --- |
| `PIZZALOG_ARCA_ENV` | Sí | `homo` | Entorno ARCA: `homo` (homologación) o `prod` (producción). |
| `PIZZALOG_ARCA_ALLOW_PROD` | Para prod | `false` | Doble candado de seguridad: debe ser `true` junto con `PIZZALOG_ARCA_ENV=prod` para habilitar emisión real en producción. |
| `PIZZALOG_ARCA_DRY_RUN` | Recomendada | `true` | Modo simulación por defecto; no envía requests a WSAA/WSFEv1 ni marca `operation_id` como emitidos. |
| `PIZZALOG_ARCA_CUIT` | Para emisión real | `""` | CUIT del emisor (11 dígitos sin guiones). |
| `PIZZALOG_ARCA_PTO_VTA` | Para emisión real | `1` | Punto de venta habilitado en ARCA para Web Services (WSFEv1). |
| `PIZZALOG_ARCA_CBTE_TIPO` | Para emisión real | `11` | `11` = Factura C (Monotributo), `6` = Factura B (RI). |
| `PIZZALOG_ARCA_CERT_PATH` | Para emisión real | `""` | Ruta absoluta al certificado `.crt` fuera del docroot (permisos `0600`). |
| `PIZZALOG_ARCA_KEY_PATH` | Para emisión real | `""` | Ruta absoluta a la clave privada `.key` fuera del docroot (permisos `0600`). |
| `PIZZALOG_ARCA_KEY_PASSPHRASE` | Opcional | `""` | Passphrase de la clave privada si está encriptada. |
| `PIZZALOG_ARCA_CACHE_DIR` | Opcional | `/tmp/pizzalog_arca_ta` | Directorio privado (`0700`) para caché de Ticket de Acceso (TA) WSAA. |
| `PIZZALOG_BILLING_SEED_OPERATION_IDS` | Recomendada | `195544828476` | Lista separada por comas de `operation_id` ya emitidos históricamente (semilla de deduplicación). |
| `PIZZALOG_BILLING_ALLOWED_ROLES` | Opcional | `admin,manager` | Roles habilitados para operar `/api/billing/*`. |
| `PIZZALOG_BILLING_COOKIE_SAMESITE` | Recomendada | `Lax` (`None` en cross-origin HTTPS) | Política SameSite de la cookie `HttpOnly` `pizzalog_billing_sid`. |
| `PIZZALOG_BILLING_OP_PIN_HASH` | Opcional | `""` | Hash `password_hash()` de un PIN operativo adicional para confirmación step-up. |
| `PIZZALOG_BILLING_TOTP_SECRET` | Opcional | `""` | Secreto Base32 RFC 6238 para confirmación step-up por app autenticadora (6 dígitos). |
| `PIZZALOG_BILLING_LOYVERSE_HOOK_ENABLED` | Opcional | `false` | Adaptador solo-lectura de conciliación contra `sales` cerradas (desactivado por defecto). |

## 2. Checklist de despliegue

1. **Base de datos**: ejecutar `backend/migrations/migration_039_arca_batch_billing.sql`.
2. **Certificados ARCA**: ubicar `.crt` y `.key` fuera de `public_html` (ej. `/home/<usuario>/secrets/arca/`) con `chmod 600`. Verificar que nunca entren en Git ni en el bundle frontend.
3. **HTTPS + Cookies**: confirmar HTTPS activo para que `pizzalog_billing_sid` viaje con `Secure; HttpOnly; SameSite=None` (si API y Panel están en subdominios distintos) o `SameSite=Lax` (mismo sitio).
4. **CORS**: confirmar que el dominio del panel figura en `Cors::DEFAULT_ALLOWED_ORIGINS` o `config['cors']['allowed_origins']` (con `Access-Control-Allow-Credentials: true` y `X-CSRF-Token`).
5. **Validación previa a producción**:
   - Correr `php backend/tests/BillingBatchTestSuite.php` y `php backend/tests/HardeningTestSuite.php`.
   - Emitir primero un lote con `dry_run=true` y luego un lote de prueba en `homo`.
   - Recién después habilitar `PIZZALOG_ARCA_ENV=prod` + `PIZZALOG_ARCA_ALLOW_PROD=true`.
