<?php
namespace Pizzalog\Controllers;

use Pizzalog\Core\Config;
use Pizzalog\Core\Database;
use Pizzalog\Core\Request;
use Pizzalog\Core\Response;
use Pizzalog\Services\Mailer;

class ToolsAdminController
{
    private static function detectApiBaseUrl(string $env): string
    {
        $toolsCfg = (array) Config::get('tools', []);
        if ($env === 'staging') {
            return rtrim((string) ($toolsCfg['staging_api_url'] ?? 'https://api-staging.pizzalog.net'), '/');
        }
        return rtrim((string) ($toolsCfg['api_url'] ?? 'https://api.pizzalog.net'), '/');
    }

    public static function upsertSetting(\PDO $pdo, string $env, string $key, string $value): void
    {
        $driver = (string) $pdo->getAttribute(\PDO::ATTR_DRIVER_NAME);
        if ($driver === 'sqlite') {
            $stmt = $pdo->prepare(
                "INSERT INTO tools_billing_settings (environment, setting_key, setting_value, updated_at)
                 VALUES (?, ?, ?, datetime('now'))
                 ON CONFLICT(environment, setting_key) DO UPDATE SET
                    setting_value = excluded.setting_value,
                    updated_at = datetime('now')"
            );
        } else {
            $stmt = $pdo->prepare(
                'INSERT INTO tools_billing_settings (environment, setting_key, setting_value)
                 VALUES (?, ?, ?)
                 ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)'
            );
        }
        $stmt->execute([$env, $key, $value]);
    }

    public static function buildConfigPayload(\PDO $pdo, string $env): array
    {
        $schemaStatus = BillingWebhookController::inspectSchemaStatus($pdo);
        $s = BillingWebhookController::getBillingSettings($pdo, $env);
        $secrets = BillingWebhookController::getPrivateSecrets($env);
        $readiness = BillingWebhookController::computeProviderReadiness($s, $secrets, $env);
        $apiBase = self::detectApiBaseUrl($env);

        return [
            'environment' => $env,
            'environment_badge' => $env === 'staging' ? 'STAGING / PRUEBAS' : 'PRODUCCIÓN / COBROS REALES',
            'paddle_target_environment' => $env === 'staging' ? 'sandbox' : 'production',
            'schema_status' => $schemaStatus,
            'webhook_urls' => [
                'paddle' => "{$apiBase}/billing/webhook/paddle",
                'mercadopago' => "{$apiBase}/billing/webhook/mercadopago",
            ],
            'recommended_events' => [
                'paddle' => [
                    'transaction.completed',
                    'subscription.created',
                    'subscription.updated',
                    'subscription.past_due',
                    'subscription.canceled',
                ],
                'mercadopago' => [
                    'subscription_preapproval',
                    'subscription_authorized_payment',
                    'payment',
                ],
            ],
            'settings' => [
                'paddle_enabled' => $s['paddle_enabled'] === '1',
                'paddle_client_token' => $s['paddle_client_token'],
                'paddle_monthly_price_id' => $s['paddle_monthly_price_id'],
                'paddle_monthly_price_usd' => BillingWebhookController::MONTHLY_PRICE_USD,
                'paddle_external_validated_at' => $s['paddle_external_validated_at'] ?: null,

                'mercadopago_enabled' => $s['mercadopago_enabled'] === '1',
                'mercadopago_monthly_url' => $s['mercadopago_monthly_url'],
                'mercadopago_monthly_plan_id' => $s['mercadopago_monthly_plan_id'],
                'mercadopago_monthly_price_ars' => $s['mercadopago_monthly_price_ars'],
                'mercadopago_external_validated_at' => $s['mercadopago_external_validated_at'] ?: null,

                'tools_public_url' => $s['tools_public_url'],
                'whatsapp_phone' => $s['whatsapp_phone'],
                'support_email' => $s['support_email'],
            ],
            'server_secrets_status' => [
                'paddle_api_key_configured' => $secrets['paddle_api_key'] !== '',
                'paddle_webhook_secret_configured' => $secrets['paddle_webhook_secret'] !== '',
                'paddle_secret_env_valid' => $secrets['paddle_secret_env_valid'],
                'paddle_secret_env_error' => $secrets['paddle_secret_env_error'],
                'mp_access_token_configured' => $secrets['mercadopago_access_token'] !== '',
                'mp_webhook_secret_configured' => $secrets['mercadopago_webhook_secret'] !== '',
                'mp_secret_env_valid' => $secrets['mp_secret_env_valid'],
                'mp_secret_env_error' => $secrets['mp_secret_env_error'],
            ],
            'checklist' => $readiness,
        ];
    }

    /** GET /tools/admin/billing/config */
    public function getBillingConfig(Request $req): void
    {
        $pdo = Database::pdo();
        $env = BillingWebhookController::resolveServerEnvironment();
        Response::ok(self::buildConfigPayload($pdo, $env));
    }

    /**
     * POST /tools/admin/billing/migrate
     * Ejecuta explícitamente la Migración 037 (idempotente) por acción directa del administrador.
     */
    public function migrateBillingSchema(Request $req): void
    {
        $pdo = Database::pdo();
        $env = BillingWebhookController::resolveServerEnvironment();
        try {
            $migrationResult = BillingWebhookController::migrateSchema($pdo);
            $adminUserId = (int) ($req->auth['user_id'] ?? ($req->auth['sub'] ?? 0));
            error_log("[pizzalog-tools-admin] Migration 037 executed env={$env} admin_user_id={$adminUserId} changes=" . count($migrationResult['applied']));
            Response::ok([
                'migrated' => true,
                'applied' => $migrationResult['applied'],
                'config' => self::buildConfigPayload($pdo, $env),
            ]);
        } catch (\Throwable $e) {
            error_log("[pizzalog-tools-admin] Migration 037 failed env={$env} code=" . $e->getCode() . ' msg=' . $e->getMessage());
            Response::error('No se pudo completar la migración de esquema (código ' . $e->getCode() . '). Verificá permisos DDL del usuario MySQL.', 500);
        }
    }

    /**
     * POST /tools/admin/billing/config
     * Guarda exclusivamente parámetros públicos NO secretos del entorno actual del servidor.
     */
    public function saveBillingConfig(Request $req): void
    {
        // P1: Prohibir envío o escritura de secretos desde el navegador
        foreach (['paddle_webhook_secret', 'paddle_api_key', 'mercadopago_access_token', 'mercadopago_webhook_secret'] as $forbiddenSecret) {
            $val = trim((string) $req->input($forbiddenSecret, ''));
            if ($val !== '') {
                Response::error(
                    "Por seguridad, {$forbiddenSecret} no puede guardarse desde el navegador. Definilo en las variables privadas del servidor o config.local.php.",
                    422
                );
            }
        }

        $pdo = Database::pdo();
        $schemaStatus = BillingWebhookController::inspectSchemaStatus($pdo);
        if (!$schemaStatus['ready']) {
            Response::error('Primero ejecutá la Migración 037 desde el cartel superior antes de guardar la configuración.', 409);
        }
        $env = BillingWebhookController::resolveServerEnvironment();
        $prev = BillingWebhookController::getBillingSettings($pdo, $env);

        $paddleClientToken = trim((string) $req->input('paddle_client_token', ''));
        if ($paddleClientToken !== '') {
            if ($env === 'production' && str_starts_with($paddleClientToken, 'test_')) {
                Response::error('En PRODUCCIÓN está prohibido guardar un Client-side Token Sandbox (test_...). Usá un token live_...', 422);
            }
            if ($env === 'staging' && str_starts_with($paddleClientToken, 'live_')) {
                Response::error('En STAGING está prohibido guardar un Client-side Token de Producción (live_...). Usá un token test_...', 422);
            }
            $expectedPrefix = $env === 'production' ? 'live_' : 'test_';
            if (!str_starts_with($paddleClientToken, $expectedPrefix) || strlen($paddleClientToken) < 12) {
                Response::error("El Client-side Token de Paddle debe comenzar con {$expectedPrefix}", 422);
            }
        }

        $paddleMonthlyPriceId = trim((string) $req->input('paddle_monthly_price_id', ''));
        if ($paddleMonthlyPriceId !== '' && !preg_match('/^pri_[a-z0-9]{8,}$/i', $paddleMonthlyPriceId)) {
            Response::error('El Price ID mensual de Paddle debe tener formato pri_...', 422);
        }

        $mpMonthlyUrl = trim((string) $req->input('mercadopago_monthly_url', ''));
        if ($mpMonthlyUrl !== '' && !BillingWebhookController::isPublicHttpsUrlValidForEnv($mpMonthlyUrl, $env)) {
            Response::error(
                $env === 'production'
                    ? 'La URL mensual de Mercado Pago en producción debe usar HTTPS público (sin hosts de staging/localhost)'
                    : 'La URL mensual de Mercado Pago no es válida',
                422
            );
        }

        $mpMonthlyPlanId = trim((string) $req->input('mercadopago_monthly_plan_id', ''));
        if ($mpMonthlyPlanId === '' && $mpMonthlyUrl !== '') {
            $mpMonthlyPlanId = BillingWebhookController::extractMercadoPagoPlanId($mpMonthlyUrl);
        }
        if ($mpMonthlyPlanId !== '' && !preg_match('/^[a-zA-Z0-9_-]{8,64}$/', $mpMonthlyPlanId)) {
            Response::error('El preapproval_plan_id mensual de Mercado Pago no tiene formato válido', 422);
        }

        $mpMonthlyPriceRaw = trim((string) $req->input('mercadopago_monthly_price_ars', ''));
        $mpMonthlyPriceStr = '';
        if ($mpMonthlyPriceRaw !== '') {
            if (!is_numeric($mpMonthlyPriceRaw) || (float) $mpMonthlyPriceRaw <= 0) {
                Response::error('El precio mensual fijo en ARS de Mercado Pago debe ser mayor a cero', 422);
            }
            $mpMonthlyPriceStr = (string) round((float) $mpMonthlyPriceRaw, 2);
        }

        $defaultToolsUrl = $env === 'staging' ? 'https://tools-staging.pizzalog.net' : 'https://tools.pizzalog.net';
        $toolsPublicUrl = trim((string) $req->input('tools_public_url', $defaultToolsUrl));
        if ($toolsPublicUrl !== '' && !BillingWebhookController::isPublicHttpsUrlValidForEnv($toolsPublicUrl, $env)) {
            Response::error(
                $env === 'production'
                    ? 'La URL pública de Tools en producción debe ser HTTPS pública y no puede apuntar a staging'
                    : 'La URL pública de Tools no es válida',
                422
            );
        }

        $supportEmail = trim((string) $req->input('support_email', 'soporte@pizzalog.net'));
        if ($supportEmail !== '' && !filter_var($supportEmail, FILTER_VALIDATE_EMAIL)) {
            Response::error('El email de soporte no es válido', 422);
        }

        $pairs = [
            'paddle_enabled' => $req->input('paddle_enabled', false) ? '1' : '0',
            'paddle_client_token' => $paddleClientToken,
            'paddle_monthly_price_id' => $paddleMonthlyPriceId,
            'mercadopago_enabled' => $req->input('mercadopago_enabled', false) ? '1' : '0',
            'mercadopago_monthly_url' => $mpMonthlyUrl,
            'mercadopago_monthly_plan_id' => $mpMonthlyPlanId,
            'mercadopago_monthly_price_ars' => $mpMonthlyPriceStr,
            'tools_public_url' => rtrim($toolsPublicUrl ?: $defaultToolsUrl, '/'),
            'whatsapp_phone' => preg_replace('/[^0-9+]/', '', (string) $req->input('whatsapp_phone', '5491100000000')) ?: '5491100000000',
            'support_email' => $supportEmail ?: 'soporte@pizzalog.net',
        ];

        // Si cambió el Price ID o Plan ID, reiniciar marca de validación externa para exigir revalidación real
        if ($prev['paddle_monthly_price_id'] !== $paddleMonthlyPriceId) {
            $pairs['paddle_external_validated_at'] = '';
        }
        if ($prev['mercadopago_monthly_plan_id'] !== $mpMonthlyPlanId) {
            $pairs['mercadopago_external_validated_at'] = '';
        }

        $pdo->beginTransaction();
        try {
            foreach ($pairs as $k => $v) {
                self::upsertSetting($pdo, $env, $k, $v);
            }
            $pdo->commit();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            error_log("[pizzalog-tools-admin] Failed saving billing settings env={$env} code=" . $e->getCode());
            Response::error('No se pudo guardar la configuración de pagos', 500);
        }

        $adminUserId = (int) ($req->auth['user_id'] ?? ($req->auth['sub'] ?? 0));
        error_log("[pizzalog-tools-admin] Billing config updated env={$env} admin_user_id={$adminUserId}");

        Response::ok(self::buildConfigPayload($pdo, $env));
    }

    /** GET /tools/admin/billing/overview */
    public function billingOverview(Request $req): void
    {
        $pdo = Database::pdo();
        $env = BillingWebhookController::resolveServerEnvironment();
        $schemaStatus = BillingWebhookController::inspectSchemaStatus($pdo);

        if (!$schemaStatus['ready']) {
            Response::ok([
                'environment' => $env,
                'schema_ready' => false,
                'schema_missing' => $schemaStatus['missing'],
                'stats' => [
                    'total_accounts' => 0,
                    'active_accounts' => 0,
                    'paddle_active' => 0,
                    'mercadopago_active' => 0,
                    'webhook_events_total' => 0,
                    'needs_review_count' => 0,
                ],
                'accounts' => [],
                'events' => [],
            ]);
        }

        $cntStmt = $pdo->prepare('SELECT COUNT(*) FROM tools_accounts WHERE environment = ?');
        $cntStmt->execute([$env]);
        $totalAccounts = (int) $cntStmt->fetchColumn();

        $actStmt = $pdo->prepare('SELECT COUNT(*) FROM tools_accounts WHERE environment = ? AND is_active = 1');
        $actStmt->execute([$env]);
        $activeAccounts = (int) $actStmt->fetchColumn();

        $pdlStmt = $pdo->prepare("SELECT COUNT(*) FROM tools_subscriptions WHERE environment = ? AND provider = 'paddle' AND status = 'active'");
        $pdlStmt->execute([$env]);
        $paddleActive = (int) $pdlStmt->fetchColumn();

        $mpStmt = $pdo->prepare("SELECT COUNT(*) FROM tools_subscriptions WHERE environment = ? AND provider = 'mercadopago' AND status = 'active'");
        $mpStmt->execute([$env]);
        $mpActive = (int) $mpStmt->fetchColumn();

        $evTotalStmt = $pdo->prepare('SELECT COUNT(*) FROM billing_webhook_events WHERE environment = ?');
        $evTotalStmt->execute([$env]);
        $eventsTotal = (int) $evTotalStmt->fetchColumn();

        $reviewStmt = $pdo->prepare("SELECT COUNT(*) FROM billing_webhook_events WHERE environment = ? AND processing_status = 'needs_review'");
        $reviewStmt->execute([$env]);
        $needsReviewCount = (int) $reviewStmt->fetchColumn();

        $accStmt = $pdo->prepare(
            'SELECT a.id AS account_id, a.email, a.name, a.environment, a.is_active, a.expires_at,
                    a.password_hash, a.activation_token,
                    s.provider, s.provider_subscription_id, s.provider_price_or_plan_id, s.plan, s.status AS sub_status, s.current_period_end, s.grace_until
               FROM tools_accounts a
               LEFT JOIN tools_subscriptions s ON s.tools_account_id = a.id AND s.environment = a.environment
              WHERE a.environment = ?
              ORDER BY a.id DESC
              LIMIT 50'
        );
        $accStmt->execute([$env]);
        $accountsRows = $accStmt->fetchAll(\PDO::FETCH_ASSOC);

        $accounts = array_map(static function (array $r): array {
            return [
                'account_id' => (int) $r['account_id'],
                'email' => (string) $r['email'],
                'name' => (string) ($r['name'] ?? ''),
                'environment' => (string) $r['environment'],
                'is_active' => ((int) ($r['is_active'] ?? 0)) === 1,
                'expires_at' => $r['expires_at'] ? (string) $r['expires_at'] : null,
                'has_password' => !empty($r['password_hash']),
                'has_pending_activation' => empty($r['password_hash']) && !empty($r['activation_token']),
                'provider' => $r['provider'] ? (string) $r['provider'] : 'manual',
                'provider_subscription_id' => $r['provider_subscription_id'] ? (string) $r['provider_subscription_id'] : null,
                'provider_price_or_plan_id' => $r['provider_price_or_plan_id'] ? (string) $r['provider_price_or_plan_id'] : null,
                'plan' => $r['plan'] ? (string) $r['plan'] : null,
                'sub_status' => $r['sub_status'] ? (string) $r['sub_status'] : null,
                'current_period_end' => $r['current_period_end'] ? (string) $r['current_period_end'] : null,
                'grace_until' => $r['grace_until'] ? (string) $r['grace_until'] : null,
            ];
        }, $accountsRows);

        $evStmt = $pdo->prepare(
            'SELECT id, provider, event_id, event_type, occurred_at, processing_status, status_reason, received_at, processed_at
               FROM billing_webhook_events
              WHERE environment = ?
              ORDER BY id DESC
              LIMIT 30'
        );
        $evStmt->execute([$env]);
        $eventRows = $evStmt->fetchAll(\PDO::FETCH_ASSOC);

        $events = array_map(static function (array $ev): array {
            return [
                'id' => (int) $ev['id'],
                'provider' => (string) $ev['provider'],
                'event_id' => (string) $ev['event_id'],
                'event_type' => (string) $ev['event_type'],
                'occurred_at' => $ev['occurred_at'] ? (string) $ev['occurred_at'] : null,
                'processing_status' => (string) ($ev['processing_status'] ?? 'processed'),
                'status_reason' => $ev['status_reason'] ? (string) $ev['status_reason'] : null,
                'processed_at' => (string) ($ev['processed_at'] ?? ($ev['received_at'] ?? '')),
            ];
        }, $eventRows);

        Response::ok([
            'environment' => $env,
            'stats' => [
                'total_accounts' => $totalAccounts,
                'active_accounts' => $activeAccounts,
                'paddle_active' => $paddleActive,
                'mercadopago_active' => $mpActive,
                'webhook_events_total' => $eventsTotal,
                'needs_review_count' => $needsReviewCount,
            ],
            'accounts' => $accounts,
            'events' => $events,
        ]);
    }

    /**
     * POST /tools/admin/billing/test-webhook
     * Diagnóstico interno de firmas HMAC y mapeo estricto de Price ID / Plan ID.
     * En PRODUCCIÓN jamás crea cuentas (solo permite dry_run). En STAGING solo crea cuentas environment='staging'.
     */
    public function testWebhook(Request $req): void
    {
        $pdo = Database::pdo();
        $env = BillingWebhookController::resolveServerEnvironment();
        $settings = BillingWebhookController::getBillingSettings($pdo, $env);
        $secrets = BillingWebhookController::getPrivateSecrets($env);

        $provider = strtolower(trim((string) $req->input('provider', 'paddle')));
        $eventKind = strtolower(trim((string) $req->input('event_kind', 'purchase'))) === 'cancel' ? 'cancel' : 'purchase';
        $mode = strtolower(trim((string) $req->input('mode', 'dry_run'))) === 'execute' ? 'execute' : 'dry_run';
        $email = strtolower(trim((string) $req->input('email', 'prueba.staging@example.test')));
        $name = trim((string) $req->input('name', 'Pizzería Prueba Staging')) ?: 'Pizzería Prueba Staging';

        if (!in_array($provider, ['paddle', 'mercadopago'], true)) {
            Response::error('provider debe ser paddle o mercadopago', 422);
        }
        if ($mode === 'execute' && $env === 'production') {
            Response::error('Por seguridad, en PRODUCCIÓN el simulador solo permite modo diagnóstico (dry_run). Nunca crea cuentas por eventos simulados.', 403);
        }
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            Response::error('Ingresá un email válido para el diagnóstico', 422);
        }

        if ($provider === 'paddle') {
            $priceId = trim($settings['paddle_monthly_price_id']);
            $secret = $secrets['paddle_webhook_secret'];
            $samplePayload = [
                'event_id' => 'evt_diag_' . bin2hex(random_bytes(6)),
                'event_type' => $eventKind === 'cancel' ? 'subscription.canceled' : 'transaction.completed',
                'occurred_at' => gmdate('Y-m-d\TH:i:s\Z'),
                'data' => [
                    'id' => 'txn_diag_' . bin2hex(random_bytes(5)),
                    'subscription_id' => 'sub_diag_' . substr(hash('sha256', $email), 0, 12),
                    'customer_id' => 'ctm_diag_' . substr(hash('sha256', $email), 0, 12),
                    'status' => $eventKind === 'cancel' ? 'canceled' : 'completed',
                    'items' => $priceId !== '' ? [['quantity' => 1, 'price' => ['id' => $priceId]]] : [],
                ],
            ];
            $rawJson = (string) json_encode($samplePayload);
            $sigOk = false;
            if ($secret !== '') {
                $ts = (string) time();
                $h1 = hash_hmac('sha256', "{$ts}:{$rawJson}", $secret);
                $sigOk = BillingWebhookController::verifyPaddleSignature($rawJson, "ts={$ts};h1={$h1}", $secret);
            }

            $provisioned = null;
            $statusOut = $priceId !== '' ? 'ready_for_external_test' : 'missing_monthly_price_id';
            if ($mode === 'execute' && $env === 'staging' && $priceId !== '' && $sigOk) {
                $simRes = BillingWebhookController::processVerifiedPaddleEvent(
                    $pdo,
                    'staging',
                    $samplePayload,
                    $settings,
                    $secrets,
                    static fn(): array => ['email' => $email, 'name' => $name],
                    false
                );
                $statusOut = (string) $simRes['status'];
                if (!empty($simRes['account_id'])) {
                    $provisioned = ['account_id' => (int) $simRes['account_id'], 'environment' => 'staging'];
                }
            }

            Response::ok([
                'environment' => $env,
                'provider' => 'paddle',
                'mode' => $mode,
                'signature_configured' => $secret !== '',
                'signature_verified' => $sigOk,
                'configured_price_or_plan_id' => $priceId ?: null,
                'status' => $statusOut,
                'provisioned' => $provisioned,
            ]);
        }

        $mpPlanId = trim($settings['mercadopago_monthly_plan_id']);
        $mpSecret = $secrets['mercadopago_webhook_secret'];
        $simDataId = 'mpdiag' . substr(hash('sha256', $email), 0, 10);
        $mpSigOk = false;
        if ($mpSecret !== '') {
            $ts = (string) time();
            $reqId = 'req-diag-01';
            $manifest = 'id:' . strtolower($simDataId) . ";request-id:{$reqId};ts:{$ts};";
            $v1 = hash_hmac('sha256', $manifest, $mpSecret);
            $mpSigOk = BillingWebhookController::verifyMercadoPagoSignature($simDataId, $reqId, "ts={$ts},v1={$v1}", $mpSecret);
        }

        $provisioned = null;
        $statusOut = $mpPlanId !== '' ? 'ready_for_external_test' : 'missing_monthly_plan_id';
        if ($mode === 'execute' && $env === 'staging' && $mpPlanId !== '' && $mpSigOk) {
            $simRes = BillingWebhookController::processVerifiedMercadoPagoEvent(
                $pdo,
                'staging',
                ['id' => random_int(100000, 999999), 'action' => $eventKind, 'date_created' => gmdate('Y-m-d\TH:i:s\Z')],
                'subscription_preapproval',
                $simDataId,
                $settings,
                $secrets,
                static fn(): array => [
                    'id' => $simDataId,
                    'preapproval_plan_id' => $mpPlanId,
                    'payer_email' => $email,
                    'status' => $eventKind === 'cancel' ? 'cancelled' : 'authorized',
                ],
                false
            );
            $statusOut = (string) $simRes['status'];
            if (!empty($simRes['account_id'])) {
                $provisioned = ['account_id' => (int) $simRes['account_id'], 'environment' => 'staging'];
            }
        }

        Response::ok([
            'environment' => $env,
            'provider' => 'mercadopago',
            'mode' => $mode,
            'signature_configured' => $mpSecret !== '',
            'signature_verified' => $mpSigOk,
            'access_token_configured' => $secrets['mercadopago_access_token'] !== '',
            'configured_price_or_plan_id' => $mpPlanId ?: null,
            'status' => $statusOut,
            'provisioned' => $provisioned,
        ]);
    }

    /** POST /tools/admin/billing/reconcile */
    public function reconcile(Request $req): void
    {
        $pdo = Database::pdo();
        $env = BillingWebhookController::resolveServerEnvironment();
        $summary = BillingWebhookController::reconcileSubscriptions($pdo, $env);
        $adminUserId = (int) ($req->auth['user_id'] ?? ($req->auth['sub'] ?? 0));
        error_log("[pizzalog-tools-admin] Reconcile executed env={$env} admin_user_id={$adminUserId} checked={$summary['checked']} updated={$summary['updated']}");
        Response::ok($summary);
    }

    /**
     * POST /tools/admin/billing/resend-activation
     * Reenvía email de activación para una cuenta del entorno actual (sin exponer ni loguear tokens de activación).
     */
    public function resendActivation(Request $req): void
    {
        $pdo = Database::pdo();
        $env = BillingWebhookController::resolveServerEnvironment();
        $accountId = (int) $req->input('account_id', 0);
        if ($accountId <= 0) {
            Response::error('account_id inválido', 422);
        }

        $stmt = $pdo->prepare('SELECT id, email, name FROM tools_accounts WHERE id = ? AND environment = ? LIMIT 1');
        $stmt->execute([$accountId, $env]);
        $acc = $stmt->fetch(\PDO::FETCH_ASSOC);
        if (!$acc) {
            Response::error('Cuenta de Tools no encontrada en este entorno', 404);
        }

        $token = bin2hex(random_bytes(32));
        $expires = date('Y-m-d H:i:s', strtotime('+7 days'));
        $pdo->prepare('UPDATE tools_accounts SET activation_token = ?, activation_token_expires_at = ?, is_active = 1 WHERE id = ? AND environment = ?')
            ->execute([$token, $expires, $accountId, $env]);

        $settings = BillingWebhookController::getBillingSettings($pdo, $env);
        $baseUrl = rtrim((string) ($settings['tools_public_url'] ?? 'https://tools.pizzalog.net'), '/');
        $link = "{$baseUrl}/?activate={$token}";

        $emailSent = Mailer::sendToolsActivation((string) $acc['email'], (string) ($acc['name'] ?? 'Cliente Pizzalog'), $link, 'Mensual');

        Response::ok([
            'account_id' => $accountId,
            'environment' => $env,
            'email' => (string) $acc['email'],
            'email_sent' => $emailSent,
        ]);
    }

    /** POST /tools/admin/accounts — Alta manual estrictamente confinada al entorno del servidor. */
    public function createAccount(Request $req): void
    {
        $email = strtolower(trim((string) $req->input('email', '')));
        $name = trim((string) $req->input('name', ''));
        $password = (string) $req->input('password', '');
        $environment = BillingWebhookController::resolveServerEnvironment();
        $expiresAt = $req->input('expires_at');

        if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($email) > 190) {
            Response::error('Ingresá un email válido', 422);
        }
        if ($name === '' || strlen($name) > 120) {
            Response::error('El nombre es obligatorio (máximo 120 caracteres)', 422);
        }
        if (strlen($password) < 12 || strlen($password) > 1024) {
            Response::error('La contraseña inicial debe tener entre 12 y 1024 caracteres', 422);
        }
        if ($expiresAt !== null && $expiresAt !== '') {
            $date = \DateTimeImmutable::createFromFormat('Y-m-d H:i:s', (string) $expiresAt);
            if (!$date || $date->format('Y-m-d H:i:s') !== $expiresAt) {
                Response::error('expires_at debe tener formato YYYY-MM-DD HH:MM:SS', 422);
            }
            $expiresAt = $date->format('Y-m-d H:i:s');
        } else {
            $expiresAt = null;
        }

        $pdo = Database::pdo();
        $driver = (string) $pdo->getAttribute(\PDO::ATTR_DRIVER_NAME);
        $hash = password_hash($password, PASSWORD_DEFAULT);
        try {
            if ($driver === 'sqlite') {
                $stmt = $pdo->prepare(
                    'INSERT INTO tools_accounts (email, environment, name, password_hash, is_active, expires_at)
                     VALUES (?, ?, ?, ?, 1, ?)
                     ON CONFLICT(email, environment) DO UPDATE SET
                        name = excluded.name,
                        password_hash = excluded.password_hash,
                        is_active = 1,
                        expires_at = excluded.expires_at'
                );
            } else {
                $stmt = $pdo->prepare(
                    'INSERT INTO tools_accounts (email, environment, name, password_hash, is_active, expires_at)
                     VALUES (?, ?, ?, ?, 1, ?)
                     ON DUPLICATE KEY UPDATE
                        name = VALUES(name),
                        password_hash = VALUES(password_hash),
                        is_active = 1,
                        expires_at = VALUES(expires_at)'
                );
            }
            $stmt->execute([$email, $environment, $name, $hash, $expiresAt]);
        } catch (\PDOException $e) {
            Response::error('No se pudo crear la cuenta de Tools', 500);
        }

        Response::ok([
            'activated' => true,
            'email' => $email,
            'environment' => $environment,
            'expires_at' => $expiresAt,
        ]);
    }
}
