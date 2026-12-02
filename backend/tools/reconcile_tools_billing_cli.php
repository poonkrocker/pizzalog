<?php
/**
 * Tarea diaria de reconciliación de suscripciones de Pizzalog Tools (Paddle + Mercado Pago).
 * Compatible con Cron Jobs de Ferozo / DonWeb (sin requerir SSH entrante):
 *   php /home/<usuario>/public_html/backend/tools/reconcile_tools_billing_cli.php
 */
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit('CLI only');
}

require dirname(__DIR__) . '/bootstrap.php';

use Pizzalog\Controllers\BillingWebhookController;
use Pizzalog\Core\Database;

$pdo = Database::pdo();
$env = BillingWebhookController::resolveServerEnvironment();
$summary = BillingWebhookController::reconcileSubscriptions($pdo, $env);

echo json_encode([
    'ok' => true,
    'reconciled_at' => date('c'),
    'summary' => $summary,
], JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT) . PHP_EOL;
