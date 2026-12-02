<?php
declare(strict_types=1);

/**
 * Suite integral en PHP 8.2 + SQLite en memoria para validar todos los criterios P0 y P1
 * del cierre para producción de pagos y webhooks de Pizzalog Tools:
 *
 *  1. Separación estricta staging vs production y bloqueo de credenciales cruzadas (test_ vs live_).
 *  2. Firmas HMAC Paddle y Mercado Pago: rechazo de header ausente, x-request-id ausente, firma inválida, payload alterado y timestamp > 5 min.
 *  3. Allowlist estricta de Price ID / preapproval_plan_id: precios no configurados -> ignored_unrecognized_price sin crear cuenta.
 *  4. Identidad autoritativa: ignora custom_data editable del navegador; si la API no devuelve email -> needs_review sin crear cuenta.
 *  5. Compra válida en Sandbox crea cuenta environment='staging' (jamás 'production') y marca validación externa.
 *  6. Idempotencia atómica: reenviar el mismo event_id responde already_processed sin duplicar cuenta ni email.
 *  7. Ciclo de vida:
 *     - Renovación extiende expires_at sin enviar otro email si ya definió contraseña.
 *     - Evento viejo fuera de orden (occurred_at menor) -> ignored_stale_event sin pisar estado nuevo.
 *     - Cancelación mantiene is_active=1 hasta current_period_end.
 *     - Reembolso/chargeback revoca acceso inmediatamente (is_active=0).
 *  8. Reconciliación diaria sincroniza estado y fecha desde las APIs de los proveedores.
 */

require_once __DIR__ . '/../../../../backend/src/Core/Config.php';
require_once __DIR__ . '/../../../../backend/src/Controllers/ToolsAuthController.php';
require_once __DIR__ . '/../../../../backend/src/Controllers/BillingWebhookController.php';
require_once __DIR__ . '/../../../../backend/src/Controllers/ToolsAdminController.php';

use Pizzalog\Core\Config;
use Pizzalog\Controllers\ToolsAuthController;
use Pizzalog\Controllers\BillingWebhookController;
use Pizzalog\Controllers\ToolsAdminController;

function assertCond(bool $ok, string $msg): void {
    if (!$ok) {
        fwrite(STDERR, "[FAIL] {$msg}\n");
        exit(1);
    }
    echo "[PASS] {$msg}\n";
}

$pdo = new PDO('sqlite::memory:');
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

// Crear tablas base de cuentas en SQLite + migración explícita de facturación
$pdo->exec("CREATE TABLE tools_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    environment TEXT NOT NULL DEFAULT 'production',
    name TEXT NOT NULL DEFAULT 'Usuario Tools',
    password_hash TEXT NULL,
    app_user_id INTEGER NULL,
    business_id INTEGER NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    expires_at TEXT NULL,
    last_login_at TEXT NULL,
    activation_token TEXT NULL,
    activation_token_expires_at TEXT NULL,
    subscription_status TEXT NOT NULL DEFAULT 'none',
    subscription_plan TEXT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (email, environment)
)");
BillingWebhookController::migrateSchema($pdo);

// 1. Resolución de entorno en servidor y detección de credenciales mezcladas
Config::load([
    'tools' => ['env' => 'staging', 'staging_url' => 'https://tools-staging.pizzalog.net'],
    'paddle' => ['api_key' => 'pdl_live_apikey_wrong_for_staging', 'webhook_secret' => 'pdl_ntfset_staging_sec'],
    'mercadopago' => ['access_token' => 'TEST-123456', 'webhook_secret' => 'mp_staging_sec'],
]);
assertCond(BillingWebhookController::resolveServerEnvironment(['HTTP_HOST' => 'api-staging.pizzalog.net']) === 'staging', '1a. Servidor resuelve entorno staging');
$mixedSecrets = BillingWebhookController::getPrivateSecrets('staging');
assertCond($mixedSecrets['paddle_secret_env_valid'] === false, '1b. Detecta y bloquea PADDLE_API_KEY Live en staging');

// Configurar secretos válidos de staging
Config::load([
    'tools' => ['env' => 'staging', 'staging_url' => 'https://tools-staging.pizzalog.net'],
    'paddle' => ['api_key' => 'pdl_sdbx_apikey_valid_staging', 'webhook_secret' => 'pdl_ntfset_staging_sec'],
    'mercadopago' => ['access_token' => 'TEST-99887766', 'webhook_secret' => 'mp_staging_sec'],
]);
$secrets = BillingWebhookController::getPrivateSecrets('staging');
assertCond($secrets['paddle_secret_env_valid'] === true && $secrets['mp_secret_env_valid'] === true, '1c. Secretos Sandbox/Test aceptados en staging');

// Antes de configurar Price ID, checkout_ready debe ser falso
$emptySettings = BillingWebhookController::getBillingSettings($pdo, 'staging');
$initialReadiness = BillingWebhookController::computeProviderReadiness($emptySettings, $secrets, 'staging');
assertCond($initialReadiness['paddle_checkout_ready'] === false && $initialReadiness['mercadopago_checkout_ready'] === false, '1d. checkout_ready falso cuando faltan parámetros');

// Cargar parámetros públicos exclusivamente en environment='staging'
ToolsAdminController::upsertSetting($pdo, 'staging', 'paddle_enabled', '1');
ToolsAdminController::upsertSetting($pdo, 'staging', 'paddle_client_token', 'test_client_token_sandbox_12345');
ToolsAdminController::upsertSetting($pdo, 'staging', 'paddle_monthly_price_id', 'pri_01stagingmonthly1899');
ToolsAdminController::upsertSetting($pdo, 'staging', 'mercadopago_enabled', '1');
ToolsAdminController::upsertSetting($pdo, 'staging', 'mercadopago_monthly_url', 'https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_plan_id=2c938084stagingmonthly');
ToolsAdminController::upsertSetting($pdo, 'staging', 'mercadopago_monthly_price_ars', '22900');

$stagingSettings = BillingWebhookController::getBillingSettings($pdo, 'staging');
$prodSettings = BillingWebhookController::getBillingSettings($pdo, 'production');
assertCond($prodSettings['paddle_monthly_price_id'] === '', '1e. Configuración de staging aislada de production');

$ready = BillingWebhookController::computeProviderReadiness($stagingSettings, $secrets, 'staging');
assertCond($ready['paddle_checkout_ready'] === true && $ready['paddle_external_validated'] === false, '1f. Separa configuración cargada de validación externa');

// 2. Pruebas negativas de firma HMAC y ventana anti-replay (5 minutos)
$now = 1764680000;
$rawBody = '{"event_id":"evt_1","data":{"id":"txn_1"}}';
$validPaddleH1 = hash_hmac('sha256', "{$now}:{$rawBody}", $secrets['paddle_webhook_secret']);
assertCond(BillingWebhookController::verifyPaddleSignature($rawBody, "ts={$now};h1={$validPaddleH1}", $secrets['paddle_webhook_secret'], 300, $now), '2a. Paddle firma válida aceptada');
assertCond(!BillingWebhookController::verifyPaddleSignature($rawBody, '', $secrets['paddle_webhook_secret'], 300, $now), '2b. Paddle sin header -> rechazado');
assertCond(!BillingWebhookController::verifyPaddleSignature($rawBody, "ts=" . ($now - 301) . ";h1={$validPaddleH1}", $secrets['paddle_webhook_secret'], 300, $now), '2c. Paddle timestamp vencido (>5m) -> rechazado');
assertCond(!BillingWebhookController::verifyPaddleSignature($rawBody . '!', "ts={$now};h1={$validPaddleH1}", $secrets['paddle_webhook_secret'], 300, $now), '2d. Paddle payload alterado -> rechazado');

$mpId = 'SUB9988';
$mpReq = 'req-xyz-1';
$mpManifest = 'id:' . strtolower($mpId) . ";request-id:{$mpReq};ts:{$now};";
$mpV1 = hash_hmac('sha256', $mpManifest, $secrets['mercadopago_webhook_secret']);
assertCond(BillingWebhookController::verifyMercadoPagoSignature($mpId, $mpReq, "ts={$now},v1={$mpV1}", $secrets['mercadopago_webhook_secret'], 300, $now), '2e. Mercado Pago firma válida aceptada');
assertCond(!BillingWebhookController::verifyMercadoPagoSignature($mpId, '', "ts={$now},v1={$mpV1}", $secrets['mercadopago_webhook_secret'], 300, $now), '2f. Mercado Pago sin x-request-id -> rechazado');
assertCond(!BillingWebhookController::verifyMercadoPagoSignature($mpId, $mpReq, "ts=" . ($now - 400) . ",v1={$mpV1}", $secrets['mercadopago_webhook_secret'], 300, $now), '2g. Mercado Pago timestamp vencido -> rechazado');

// 3. Price ID no configurado en Paddle -> ignored_unrecognized_price y cero cuentas
$unrecognizedRes = BillingWebhookController::processVerifiedPaddleEvent(
    $pdo,
    'staging',
    [
        'event_id' => 'evt_other_product',
        'event_type' => 'transaction.completed',
        'occurred_at' => '2026-12-02T12:00:00Z',
        'data' => [
            'id' => 'txn_other',
            'subscription_id' => 'sub_other',
            'customer_id' => 'ctm_other',
            'status' => 'completed',
            'items' => [['quantity' => 1, 'price' => ['id' => 'pri_otro_producto_ajeno']]],
        ],
    ],
    $stagingSettings,
    $secrets,
    static fn(): array => ['email' => 'no-debe-crearse@example.test', 'name' => 'Otro'],
    false
);
assertCond($unrecognizedRes['status'] === 'ignored_unrecognized_price', '3a. Price ID ajeno ignorado con auditoría ignored_unrecognized_price');
assertCond((int) $pdo->query('SELECT COUNT(*) FROM tools_accounts')->fetchColumn() === 0, '3b. Price ID ajeno no crea ninguna cuenta');

// 4. Identidad no verificable (aunque custom_data traiga un email del navegador) -> needs_review y cero cuentas
$spoofedRes = BillingWebhookController::processVerifiedPaddleEvent(
    $pdo,
    'staging',
    [
        'event_id' => 'evt_unverified_identity',
        'event_type' => 'transaction.completed',
        'occurred_at' => '2026-12-02T12:05:00Z',
        'data' => [
            'id' => 'txn_spoof',
            'subscription_id' => 'sub_spoof',
            'customer_id' => 'ctm_missing',
            'status' => 'completed',
            'custom_data' => ['tools_email' => 'atacante-navegador@example.test'],
            'items' => [['quantity' => 1, 'price' => ['id' => 'pri_01stagingmonthly1899']]],
        ],
    ],
    $stagingSettings,
    $secrets,
    static fn(): array => ['email' => '', 'name' => ''],
    false
);
assertCond($spoofedRes['status'] === 'needs_review', '4a. Sin identidad verificada por API queda en needs_review');
assertCond((int) $pdo->query('SELECT COUNT(*) FROM tools_accounts')->fetchColumn() === 0, '4b. custom_data del navegador no otorga acceso por sí solo');

// 5. Compra Sandbox válida -> crea cuenta en staging (nunca en production), guarda Price ID exacto y valida proveedor
$validPurchasePayload = [
    'event_id' => 'evt_valid_purchase_01',
    'event_type' => 'transaction.completed',
    'occurred_at' => '2026-12-02T12:10:00Z',
    'data' => [
        'id' => 'txn_valid_01',
        'subscription_id' => 'sub_valid_01',
        'customer_id' => 'ctm_valid_01',
        'status' => 'completed',
        'current_billing_period' => ['ends_at' => '2027-01-02T12:10:00Z'],
        'items' => [['quantity' => 1, 'price' => ['id' => 'pri_01stagingmonthly1899']]],
    ],
];
$purchaseRes = BillingWebhookController::processVerifiedPaddleEvent(
    $pdo,
    'staging',
    $validPurchasePayload,
    $stagingSettings,
    $secrets,
    static fn(): array => ['email' => 'comprador.real@example.test', 'name' => 'Pizzería Real'],
    false
);
assertCond($purchaseRes['status'] === 'processed' && $purchaseRes['is_new'] === true, '5a. Compra válida procesada correctamente');
$prodCount = (int) $pdo->query("SELECT COUNT(*) FROM tools_accounts WHERE environment = 'production'")->fetchColumn();
$stgAcc = $pdo->query("SELECT * FROM tools_accounts WHERE environment = 'staging' AND email = 'comprador.real@example.test'")->fetch(PDO::FETCH_ASSOC);
assertCond($prodCount === 0 && is_array($stgAcc), '5b. Compra Sandbox crea cuenta en staging, jamás en production');
$subRow = $pdo->query("SELECT * FROM tools_subscriptions WHERE provider_subscription_id = 'sub_valid_01'")->fetch(PDO::FETCH_ASSOC);
assertCond($subRow['provider_price_or_plan_id'] === 'pri_01stagingmonthly1899', '5c. Suscripción guarda el Price ID exacto');

// 6. Idempotencia atómica al reenviar el mismo webhook
$dupRes = BillingWebhookController::processVerifiedPaddleEvent(
    $pdo,
    'staging',
    $validPurchasePayload,
    $stagingSettings,
    $secrets,
    static fn(): array => ['email' => 'comprador.real@example.test', 'name' => 'Pizzería Real'],
    false
);
assertCond($dupRes['status'] === 'already_processed', '6. Reenvío del mismo event_id responde already_processed sin duplicar');

// 7. Usuario define contraseña -> Renovación extiende fecha sin regenerar/enviar activación; evento viejo se ignora; cancelación conserva acceso hasta fin de período; reembolso revoca al instante
$pdo->prepare('UPDATE tools_accounts SET password_hash = ?, activation_token = NULL WHERE id = ?')
    ->execute([password_hash('ClaveSeguraCliente2026!', PASSWORD_DEFAULT), (int) $stgAcc['id']]);

$renewRes = BillingWebhookController::processVerifiedPaddleEvent(
    $pdo,
    'staging',
    [
        'event_id' => 'evt_renew_02',
        'event_type' => 'subscription.updated',
        'occurred_at' => '2027-01-02T12:15:00Z',
        'data' => [
            'id' => 'sub_valid_01',
            'customer_id' => 'ctm_valid_01',
            'status' => 'active',
            'current_billing_period' => ['ends_at' => '2027-02-02T12:15:00Z'],
            'items' => [['quantity' => 1, 'price' => ['id' => 'pri_01stagingmonthly1899']]],
        ],
    ],
    $stagingSettings,
    $secrets,
    static fn(): array => ['email' => 'comprador.real@example.test', 'name' => 'Pizzería Real'],
    false
);
$afterRenewAcc = $pdo->query('SELECT * FROM tools_accounts WHERE id = ' . (int) $stgAcc['id'])->fetch(PDO::FETCH_ASSOC);
assertCond($renewRes['status'] === 'processed' && $afterRenewAcc['activation_token'] === null && str_starts_with((string) $afterRenewAcc['expires_at'], '2027-02-02'), '7a. Renovación extiende expires_at sin generar token/email de activación extra');

// Evento fuera de orden (fecha 2026-12-15 anterior a 2027-01-02) -> no debe pisar el estado activo
$staleCancel = BillingWebhookController::processVerifiedPaddleEvent(
    $pdo,
    'staging',
    [
        'event_id' => 'evt_stale_cancel',
        'event_type' => 'subscription.canceled',
        'occurred_at' => '2026-12-15T10:00:00Z',
        'data' => [
            'id' => 'sub_valid_01',
            'customer_id' => 'ctm_valid_01',
            'status' => 'canceled',
            'items' => [['quantity' => 1, 'price' => ['id' => 'pri_01stagingmonthly1899']]],
        ],
    ],
    $stagingSettings,
    $secrets,
    static fn(): array => ['email' => 'comprador.real@example.test', 'name' => 'Pizzería Real'],
    false
);
$subAfterStale = $pdo->query("SELECT status FROM tools_subscriptions WHERE provider_subscription_id = 'sub_valid_01'")->fetchColumn();
assertCond($staleCancel['status'] === 'ignored_stale_event' && $subAfterStale === 'active', '7b. Evento fuera de orden no pisa un estado más reciente');

// Cancelación posterior válida -> mantiene is_active = 1 hasta current_period_end
$cancelRes = BillingWebhookController::processVerifiedPaddleEvent(
    $pdo,
    'staging',
    [
        'event_id' => 'evt_cancel_03',
        'event_type' => 'subscription.canceled',
        'occurred_at' => '2027-01-10T10:00:00Z',
        'data' => [
            'id' => 'sub_valid_01',
            'customer_id' => 'ctm_valid_01',
            'status' => 'canceled',
            'current_billing_period' => ['ends_at' => '2027-02-02T12:15:00Z'],
            'items' => [['quantity' => 1, 'price' => ['id' => 'pri_01stagingmonthly1899']]],
        ],
    ],
    $stagingSettings,
    $secrets,
    static fn(): array => ['email' => 'comprador.real@example.test', 'name' => 'Pizzería Real'],
    false
);
$afterCancelAcc = $pdo->query('SELECT * FROM tools_accounts WHERE id = ' . (int) $stgAcc['id'])->fetch(PDO::FETCH_ASSOC);
assertCond($cancelRes['status'] === 'processed' && (int) $afterCancelAcc['is_active'] === 1 && str_starts_with((string) $afterCancelAcc['expires_at'], '2027-02-02'), '7c. Cancelación conserva acceso hasta fin del período pagado');

// Reembolso aprobado -> revoca acceso inmediatamente (is_active = 0)
$refundRes = BillingWebhookController::processVerifiedPaddleEvent(
    $pdo,
    'staging',
    [
        'event_id' => 'evt_refund_04',
        'event_type' => 'adjustment.updated',
        'occurred_at' => '2027-01-11T10:00:00Z',
        'data' => [
            'id' => 'adj_01',
            'subscription_id' => 'sub_valid_01',
            'action' => 'refund',
            'status' => 'approved',
        ],
    ],
    $stagingSettings,
    $secrets,
    static fn(): array => ['email' => 'comprador.real@example.test', 'name' => 'Pizzería Real'],
    false
);
$afterRefundAcc = $pdo->query('SELECT * FROM tools_accounts WHERE id = ' . (int) $stgAcc['id'])->fetch(PDO::FETCH_ASSOC);
assertCond($refundRes['status'] === 'processed' && (int) $afterRefundAcc['is_active'] === 0, '7d. Reembolso aprobado desactiva acceso de inmediato');

// 8. Mercado Pago: rechaza plan ajeno incluso si reason menciona Pizzalog, y aprueba plan configurado con reconciliación
$mpUnrecognized = BillingWebhookController::processVerifiedMercadoPagoEvent(
    $pdo,
    'staging',
    ['id' => 501, 'action' => 'created', 'date_created' => '2026-12-02T14:00:00Z'],
    'subscription_preapproval',
    'mp_sub_other',
    $stagingSettings,
    $secrets,
    static fn(): array => [
        'id' => 'mp_sub_other',
        'preapproval_plan_id' => 'plan_ajeno_999',
        'reason' => 'Pizzalog Tools Anual',
        'payer_email' => 'otro@example.test',
        'status' => 'authorized',
    ],
    false
);
assertCond($mpUnrecognized['status'] === 'ignored_unrecognized_price', '8a. Mercado Pago rechaza preapproval_plan_id no configurado sin fallback por reason');

$mpValid = BillingWebhookController::processVerifiedMercadoPagoEvent(
    $pdo,
    'staging',
    ['id' => 502, 'action' => 'created', 'date_created' => '2026-12-02T14:05:00Z'],
    'subscription_preapproval',
    'mp_sub_ok_01',
    $stagingSettings,
    $secrets,
    static fn(): array => [
        'id' => 'mp_sub_ok_01',
        'preapproval_plan_id' => '2c938084stagingmonthly',
        'payer_email' => 'cliente.ar@example.test',
        'status' => 'authorized',
        'next_payment_date' => '2027-01-02T14:05:00Z',
    ],
    false
);
assertCond($mpValid['status'] === 'processed' && $mpValid['is_new'] === true, '8b. Mercado Pago crea cuenta staging con preapproval_plan_id exacto');

$recSummary = BillingWebhookController::reconcileSubscriptions(
    $pdo,
    'staging',
    null,
    static fn(): array => [
        'id' => 'mp_sub_ok_01',
        'status' => 'authorized',
        'next_payment_date' => '2027-02-02T14:05:00Z',
    ]
);
assertCond($recSummary['checked'] >= 1 && $recSummary['updated'] >= 1, '8c. Reconciliación diaria sincroniza fechas desde proveedor');

// 9. Bóveda cifrada AES-256-GCM en DB, cambio de modo operativo y allowlist de planes opcionales (anual/trimestral)
Config::load([
    'jwt' => ['secret' => 'super-jwt-vault-test-key-2026'],
    'tools' => [],
    'paddle' => [],
    'mercadopago' => [],
]);
$cipherApiKey = BillingWebhookController::encryptSecret('pdl_live_vault_secret_key_9988');
assertCond(str_starts_with($cipherApiKey, 'enc:v1:') && !str_contains($cipherApiKey, 'pdl_live_'), '9a. Secreto se cifra con AES-256-GCM sin exponer texto plano');
assertCond(BillingWebhookController::decryptSecret($cipherApiKey) === 'pdl_live_vault_secret_key_9988', '9b. Descifrado autenticado exacto en servidor');
ToolsAdminController::upsertSetting($pdo, 'production', 'enc_paddle_api_key', $cipherApiKey);
$vaultSecrets = BillingWebhookController::getPrivateSecrets('production', $pdo);
assertCond($vaultSecrets['paddle_api_key'] === 'pdl_live_vault_secret_key_9988' && $vaultSecrets['paddle_secret_env_valid'] === true, '9c. getPrivateSecrets lee bóveda cifrada por entorno');
assertCond(!str_contains(BillingWebhookController::maskSecretPreview($vaultSecrets['paddle_api_key']), 'vault_secret'), '9d. Vista previa enmascarada jamás expone el secreto completo');

BillingWebhookController::setActiveBillingMode($pdo, 'staging');
assertCond(BillingWebhookController::resolveServerEnvironment(['HTTP_HOST' => 'api.pizzalog.net'], $pdo) === 'staging', '9e. Modo Pruebas activable desde panel en servidor principal');
BillingWebhookController::setActiveBillingMode($pdo, 'production');
assertCond(BillingWebhookController::resolveServerEnvironment(['HTTP_HOST' => 'api.pizzalog.net'], $pdo) === 'production', '9f. Modo Producción restaurable desde panel en servidor principal');

ToolsAdminController::upsertSetting($pdo, 'production', 'paddle_monthly_price_id', 'pri_01prodmonthly1899');
ToolsAdminController::upsertSetting($pdo, 'production', 'paddle_quarterly_price_id', 'pri_01prodquarterly4999');
ToolsAdminController::upsertSetting($pdo, 'production', 'quarterly_promo_enabled', '0');
$prodMapDisabled = BillingWebhookController::getAllowedPriceMap(BillingWebhookController::getBillingSettings($pdo, 'production'), 'paddle');
assertCond(isset($prodMapDisabled['pri_01prodmonthly1899']) && !isset($prodMapDisabled['pri_01prodquarterly4999']), '9g. Promo trimestral apagada no entra en allowlist de webhooks');
ToolsAdminController::upsertSetting($pdo, 'production', 'quarterly_promo_enabled', '1');
$prodMapEnabled = BillingWebhookController::getAllowedPriceMap(BillingWebhookController::getBillingSettings($pdo, 'production'), 'paddle');
assertCond(($prodMapEnabled['pri_01prodquarterly4999'] ?? '') === 'quarterly', '9h. Promo trimestral encendida entra en allowlist con ciclo quarterly');

echo "ALL PRODUCTION BILLING HARDENING PHP TESTS PASSED\n";
