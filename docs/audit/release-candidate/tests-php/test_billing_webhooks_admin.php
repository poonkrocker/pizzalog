<?php
declare(strict_types=1);

/**
 * Prueba de integración real en PHP (SQLite en memoria) para:
 *  - BillingWebhookController (Paddle Billing v2 + Mercado Pago: firmas HMAC, resolución de plan por price_id / preapproval_plan_id, provisión de cuenta y link de activación)
 *  - ToolsAdminController::upsertSetting + BillingWebhookController::getBillingSettings
 */

require_once __DIR__ . '/../../../../backend/src/Core/Config.php';
require_once __DIR__ . '/../../../../backend/src/Controllers/ToolsAuthController.php';
require_once __DIR__ . '/../../../../backend/src/Controllers/BillingWebhookController.php';
require_once __DIR__ . '/../../../../backend/src/Controllers/ToolsAdminController.php';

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

ToolsAuthController::ensureTables($pdo);
BillingWebhookController::ensureTables($pdo);

// 1. Guardar configuración desde el Admin en tools_billing_settings y extraer preapproval_plan_id automáticamente
ToolsAdminController::upsertSetting($pdo, 'paddle_monthly_price_id', 'pri_01monthly_usd');
ToolsAdminController::upsertSetting($pdo, 'paddle_yearly_price_id', 'pri_01yearly_usd');
ToolsAdminController::upsertSetting($pdo, 'paddle_webhook_secret', 'pdl_ntfset_real_test_secret');
ToolsAdminController::upsertSetting($pdo, 'mercadopago_yearly_url', 'https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_plan_id=2c93808499yearlyplan');
ToolsAdminController::upsertSetting($pdo, 'tools_public_url', 'https://tools.pizzalog.net');

$settings = BillingWebhookController::getBillingSettings($pdo);
assertCond($settings['mercadopago_yearly_plan_id'] === '2c93808499yearlyplan', '1. Extrae automáticamente preapproval_plan_id desde URL de Mercado Pago');

// 2. Validar firma oficial Paddle Billing v2
$paddlePayload = [
    'event_id' => 'evt_01test_yearly',
    'event_type' => 'transaction.completed',
    'data' => [
        'id' => 'txn_01abc',
        'subscription_id' => 'sub_01xyz',
        'customer_id' => 'ctm_01cust',
        'status' => 'completed',
        'custom_data' => [
            'tools_email' => 'comprador.paddle@example.test',
            'tools_name' => 'Pizzería Nápoles',
        ],
        'items' => [
            ['quantity' => 1, 'price' => ['id' => 'pri_01yearly_usd']],
        ],
    ],
];
$rawPaddle = (string) json_encode($paddlePayload);
$ts = (string) time();
$validSig = "ts={$ts};h1=" . hash_hmac('sha256', "{$ts}:{$rawPaddle}", $settings['paddle_webhook_secret']);
assertCond(BillingWebhookController::verifyPaddleSignature($rawPaddle, $validSig, $settings['paddle_webhook_secret']), '2a. Firma Paddle válida aceptada');
assertCond(!BillingWebhookController::verifyPaddleSignature($rawPaddle . 'x', $validSig, $settings['paddle_webhook_secret']), '2b. Firma Paddle rechaza payload modificado');

// 3. Resolución exacta de plan Anual por paddle_yearly_price_id y alta automática
$resolvedPaddle = BillingWebhookController::resolvePaddleEvent($paddlePayload, $settings);
assertCond($resolvedPaddle['plan'] === 'yearly' && $resolvedPaddle['matched_by'] === 'paddle_yearly_price_id', '3a. Vincula price_id de Paddle con plan Anual');
assertCond($resolvedPaddle['email'] === 'comprador.paddle@example.test', '3b. Vincula email desde custom_data.tools_email');

$prov = BillingWebhookController::provisionOrRenewToolsAccount([
    'provider' => 'paddle',
    'provider_subscription_id' => $resolvedPaddle['sub_id'],
    'provider_customer_id' => $resolvedPaddle['customer_id'],
    'email' => $resolvedPaddle['email'],
    'name' => $resolvedPaddle['name'],
    'plan' => $resolvedPaddle['plan'],
    'status' => $resolvedPaddle['status'],
    'period_end' => $resolvedPaddle['period_end'],
    'raw_event' => $rawPaddle,
], $pdo, false);

assertCond($prov['is_new'] === true && $prov['account_id'] > 0, '3c. Crea cuenta Tools automáticamente tras webhook Paddle');
assertCond(is_string($prov['activation_link']) && str_starts_with($prov['activation_link'], 'https://tools.pizzalog.net/?activate='), '3d. Genera enlace de activación válido');

// 4. Mercado Pago: firma x-signature y resolución por preapproval_plan_id
$mpSecret = 'mp_secret_xyz';
$mpTs = (string) time();
$mpDataId = 'sub_mp_7788';
$mpReqId = 'req-mp-99';
$mpManifest = 'id:' . strtolower($mpDataId) . ";request-id:{$mpReqId};ts:{$mpTs};";
$mpHeader = "ts={$mpTs},v1=" . hash_hmac('sha256', $mpManifest, $mpSecret);
assertCond(BillingWebhookController::verifyMercadoPagoSignature($mpDataId, $mpReqId, $mpHeader, $mpSecret), '4a. Firma x-signature de Mercado Pago verificada');

$mpPlan = BillingWebhookController::resolveMercadoPagoPlan([
    'preapproval_plan_id' => '2c93808499yearlyplan',
    'payer_email' => 'comprador.mp@example.test',
], $settings);
assertCond($mpPlan['plan'] === 'yearly' && $mpPlan['matched_by'] === 'mercadopago_yearly_plan_id', '4b. Vincula preapproval_plan_id de Mercado Pago con plan Anual');

echo "ALL BILLING WEBHOOK & ADMIN PHP TESTS PASSED\n";
