<?php
namespace Pizzalog\Controllers;

use Pizzalog\Core\Database;
use Pizzalog\Core\Request;
use Pizzalog\Core\Response;
use Pizzalog\Services\Mailer;

class ToolsAdminController
{
    private static function maskSecret(string $value): string
    {
        $trimmed = trim($value);
        if ($trimmed === '') {
            return '';
        }
        if (strlen($trimmed) <= 8) {
            return '••••••••';
        }
        return substr($trimmed, 0, 4) . '••••••••' . substr($trimmed, -4);
    }

    private static function detectApiBaseUrl(): string
    {
        $host = trim((string) ($_SERVER['HTTP_HOST'] ?? ''));
        if ($host === '' || str_contains($host, 'tools.pizzalog.net')) {
            return 'https://api.pizzalog.net';
        }
        $scheme = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 'https' : 'http';
        return "{$scheme}://{$host}";
    }

    private static function validateOptionalCheckoutUrl(string $url, string $fieldLabel): string
    {
        $trimmed = trim($url);
        if ($trimmed === '') {
            return '';
        }
        if (!filter_var($trimmed, FILTER_VALIDATE_URL)) {
            Response::error("La URL de {$fieldLabel} no tiene un formato válido", 422);
        }
        $scheme = strtolower((string) parse_url($trimmed, PHP_URL_SCHEME));
        $host = strtolower((string) parse_url($trimmed, PHP_URL_HOST));
        if ($scheme !== 'https' && !($scheme === 'http' && in_array($host, ['localhost', '127.0.0.1'], true))) {
            Response::error("La URL de {$fieldLabel} debe usar HTTPS", 422);
        }
        return $trimmed;
    }

    public static function upsertSetting(\PDO $pdo, string $key, string $value): void
    {
        $driver = (string) $pdo->getAttribute(\PDO::ATTR_DRIVER_NAME);
        if ($driver === 'sqlite') {
            $stmt = $pdo->prepare(
                "INSERT INTO tools_billing_settings (setting_key, setting_value, updated_at)
                 VALUES (?, ?, datetime('now'))
                 ON CONFLICT(setting_key) DO UPDATE SET
                    setting_value = excluded.setting_value,
                    updated_at = datetime('now')"
            );
        } else {
            $stmt = $pdo->prepare(
                'INSERT INTO tools_billing_settings (setting_key, setting_value)
                 VALUES (?, ?)
                 ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)'
            );
        }
        $stmt->execute([$key, $value]);
    }

    private static function buildConfigPayload(\PDO $pdo): array
    {
        $s = BillingWebhookController::getBillingSettings($pdo);
        $apiBase = self::detectApiBaseUrl();

        $hasPaddleOverlay = $s['paddle_client_token'] !== ''
            && ($s['paddle_monthly_price_id'] !== '' || $s['paddle_yearly_price_id'] !== '');
        $hasPaddleLinks = $s['paddle_monthly_checkout_url'] !== '' || $s['paddle_yearly_checkout_url'] !== '';
        $paddleCheckoutOk = $hasPaddleOverlay || $hasPaddleLinks;
        $paddleSecretOk = $s['paddle_webhook_secret'] !== '';

        $mpCheckoutOk = $s['mercadopago_monthly_url'] !== ''
            || $s['mercadopago_yearly_url'] !== ''
            || $s['mercadopago_monthly_plan_id'] !== ''
            || $s['mercadopago_yearly_plan_id'] !== '';
        $mpTokenOk = $s['mercadopago_access_token'] !== '';

        return [
            'webhook_urls' => [
                'paddle' => "{$apiBase}/billing/webhook/paddle",
                'mercadopago' => "{$apiBase}/billing/webhook/mercadopago",
                'lemonsqueezy_legacy' => "{$apiBase}/billing/webhook/lemonsqueezy",
            ],
            'recommended_events' => [
                'paddle' => [
                    'transaction.completed',
                    'subscription.activated',
                    'subscription.updated',
                    'subscription.past_due',
                    'subscription.canceled',
                ],
                'mercadopago' => [
                    'payment',
                    'subscription_preapproval',
                    'subscription_authorized_payment',
                ],
            ],
            'settings' => [
                'paddle_enabled' => $s['paddle_enabled'] !== '0',
                'paddle_environment' => $s['paddle_environment'] === 'sandbox' ? 'sandbox' : 'production',
                'paddle_client_token' => $s['paddle_client_token'],
                'paddle_monthly_price_id' => $s['paddle_monthly_price_id'],
                'paddle_yearly_price_id' => $s['paddle_yearly_price_id'],
                'paddle_monthly_checkout_url' => $s['paddle_monthly_checkout_url'],
                'paddle_yearly_checkout_url' => $s['paddle_yearly_checkout_url'],
                'has_paddle_webhook_secret' => $paddleSecretOk,
                'paddle_webhook_secret_masked' => self::maskSecret($s['paddle_webhook_secret']),
                'has_paddle_api_key' => $s['paddle_api_key'] !== '',
                'paddle_api_key_masked' => self::maskSecret($s['paddle_api_key']),

                'mercadopago_enabled' => $s['mercadopago_enabled'] !== '0',
                'mercadopago_monthly_url' => $s['mercadopago_monthly_url'],
                'mercadopago_yearly_url' => $s['mercadopago_yearly_url'],
                'mercadopago_monthly_plan_id' => $s['mercadopago_monthly_plan_id'],
                'mercadopago_yearly_plan_id' => $s['mercadopago_yearly_plan_id'],
                'has_mercadopago_access_token' => $mpTokenOk,
                'mercadopago_access_token_masked' => self::maskSecret($s['mercadopago_access_token']),
                'has_mercadopago_webhook_secret' => $s['mercadopago_webhook_secret'] !== '',
                'mercadopago_webhook_secret_masked' => self::maskSecret($s['mercadopago_webhook_secret']),

                'tools_public_url' => $s['tools_public_url'],
                'whatsapp_phone' => $s['whatsapp_phone'],
                'support_email' => $s['support_email'],
            ],
            'checklist' => [
                'paddle_checkout_configured' => $paddleCheckoutOk,
                'paddle_mode' => $hasPaddleOverlay ? 'overlay_v2' : ($hasPaddleLinks ? 'payment_links' : 'unconfigured'),
                'paddle_secret_configured' => $paddleSecretOk,
                'paddle_ready' => ($s['paddle_enabled'] !== '0') && $paddleCheckoutOk && $paddleSecretOk,
                'mercadopago_checkout_configured' => $mpCheckoutOk,
                'mercadopago_token_configured' => $mpTokenOk,
                'mercadopago_ready' => ($s['mercadopago_enabled'] !== '0') && $mpCheckoutOk && $mpTokenOk,
            ],
        ];
    }

    /** GET /tools/admin/billing/config — Lee configuración de checkouts y estado de webhooks (sin exponer secretos). */
    public function getBillingConfig(Request $req): void
    {
        $pdo = Database::pdo();
        ToolsAuthController::ensureTables($pdo);
        BillingWebhookController::ensureTables($pdo);
        Response::ok(self::buildConfigPayload($pdo));
    }

    /** POST /tools/admin/billing/config — Guarda configuración de Paddle + Mercado Pago en base de datos. */
    public function saveBillingConfig(Request $req): void
    {
        $pdo = Database::pdo();
        ToolsAuthController::ensureTables($pdo);
        BillingWebhookController::ensureTables($pdo);

        $paddleEnv = strtolower(trim((string) $req->input('paddle_environment', 'production')));
        if (!in_array($paddleEnv, ['production', 'sandbox'], true)) {
            Response::error('paddle_environment debe ser production o sandbox', 422);
        }

        $paddleMonthlyUrl = self::validateOptionalCheckoutUrl((string) $req->input('paddle_monthly_checkout_url', ''), 'Checkout Mensual de Paddle');
        $paddleYearlyUrl = self::validateOptionalCheckoutUrl((string) $req->input('paddle_yearly_checkout_url', ''), 'Checkout Anual de Paddle');
        $mpMonthlyUrl = self::validateOptionalCheckoutUrl((string) $req->input('mercadopago_monthly_url', ''), 'Checkout Mensual de Mercado Pago');
        $mpYearlyUrl = self::validateOptionalCheckoutUrl((string) $req->input('mercadopago_yearly_url', ''), 'Checkout Anual de Mercado Pago');
        $toolsPublicUrl = self::validateOptionalCheckoutUrl((string) $req->input('tools_public_url', 'https://tools.pizzalog.net'), 'URL pública de Tools');

        $supportEmail = trim((string) $req->input('support_email', 'soporte@pizzalog.net'));
        if ($supportEmail !== '' && !filter_var($supportEmail, FILTER_VALIDATE_EMAIL)) {
            Response::error('El email de soporte no es válido', 422);
        }

        $mpMonthlyPlanId = trim((string) $req->input('mercadopago_monthly_plan_id', ''));
        if ($mpMonthlyPlanId === '' && $mpMonthlyUrl !== '') {
            $mpMonthlyPlanId = BillingWebhookController::extractMercadoPagoPlanId($mpMonthlyUrl);
        }
        $mpYearlyPlanId = trim((string) $req->input('mercadopago_yearly_plan_id', ''));
        if ($mpYearlyPlanId === '' && $mpYearlyUrl !== '') {
            $mpYearlyPlanId = BillingWebhookController::extractMercadoPagoPlanId($mpYearlyUrl);
        }

        $publicPairs = [
            'paddle_enabled' => $req->input('paddle_enabled', true) ? '1' : '0',
            'paddle_environment' => $paddleEnv,
            'paddle_client_token' => trim((string) $req->input('paddle_client_token', '')),
            'paddle_monthly_price_id' => trim((string) $req->input('paddle_monthly_price_id', '')),
            'paddle_yearly_price_id' => trim((string) $req->input('paddle_yearly_price_id', '')),
            'paddle_monthly_checkout_url' => $paddleMonthlyUrl,
            'paddle_yearly_checkout_url' => $paddleYearlyUrl,

            'mercadopago_enabled' => $req->input('mercadopago_enabled', true) ? '1' : '0',
            'mercadopago_monthly_url' => $mpMonthlyUrl,
            'mercadopago_yearly_url' => $mpYearlyUrl,
            'mercadopago_monthly_plan_id' => $mpMonthlyPlanId,
            'mercadopago_yearly_plan_id' => $mpYearlyPlanId,

            'tools_public_url' => rtrim($toolsPublicUrl ?: 'https://tools.pizzalog.net', '/'),
            'whatsapp_phone' => preg_replace('/[^0-9+]/', '', (string) $req->input('whatsapp_phone', '5491100000000')) ?: '5491100000000',
            'support_email' => $supportEmail ?: 'soporte@pizzalog.net',
        ];

        $pdo->beginTransaction();
        try {
            foreach ($publicPairs as $k => $v) {
                self::upsertSetting($pdo, $k, $v);
            }

            $secretFields = [
                'paddle_webhook_secret',
                'paddle_api_key',
                'mercadopago_access_token',
                'mercadopago_webhook_secret',
            ];
            foreach ($secretFields as $secretKey) {
                $clearFlag = (bool) $req->input("clear_{$secretKey}", false);
                $incomingSecret = trim((string) $req->input($secretKey, ''));
                if ($clearFlag) {
                    self::upsertSetting($pdo, $secretKey, '');
                } elseif ($incomingSecret !== '') {
                    self::upsertSetting($pdo, $secretKey, $incomingSecret);
                }
            }

            $pdo->commit();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            error_log('[pizzalog-tools-admin] Failed saving billing settings code=' . $e->getCode());
            Response::error('No se pudo guardar la configuración de pagos', 500);
        }

        $adminUserId = (int) ($req->auth['user_id'] ?? ($req->auth['sub'] ?? 0));
        error_log("[pizzalog-tools-admin] Billing config updated by admin_user_id={$adminUserId}");

        Response::ok(self::buildConfigPayload($pdo));
    }

    /** GET /tools/admin/billing/overview — Estado de cuentas, suscripciones y últimos webhooks recibidos. */
    public function billingOverview(Request $req): void
    {
        $pdo = Database::pdo();
        ToolsAuthController::ensureTables($pdo);
        BillingWebhookController::ensureTables($pdo);

        $totalAccounts = (int) $pdo->query('SELECT COUNT(*) FROM tools_accounts')->fetchColumn();
        $activeAccounts = (int) $pdo->query('SELECT COUNT(*) FROM tools_accounts WHERE is_active = 1')->fetchColumn();
        $paddleActive = (int) $pdo->query("SELECT COUNT(*) FROM tools_subscriptions WHERE provider = 'paddle' AND status = 'active'")->fetchColumn();
        $mpActive = (int) $pdo->query("SELECT COUNT(*) FROM tools_subscriptions WHERE provider = 'mercadopago' AND status = 'active'")->fetchColumn();
        $eventsTotal = (int) $pdo->query('SELECT COUNT(*) FROM billing_webhook_events')->fetchColumn();

        $accountsRows = $pdo->query(
            'SELECT a.id AS account_id, a.email, a.name, a.environment, a.is_active, a.expires_at,
                    a.password_hash, a.activation_token,
                    s.provider, s.provider_subscription_id, s.plan, s.status AS sub_status, s.current_period_end
               FROM tools_accounts a
               LEFT JOIN tools_subscriptions s ON s.tools_account_id = a.id
              ORDER BY a.id DESC
              LIMIT 50'
        )->fetchAll(\PDO::FETCH_ASSOC);

        $accounts = array_map(static function (array $r): array {
            return [
                'account_id' => (int) $r['account_id'],
                'email' => (string) $r['email'],
                'name' => (string) ($r['name'] ?? ''),
                'environment' => (string) ($r['environment'] ?? 'production'),
                'is_active' => ((int) ($r['is_active'] ?? 0)) === 1,
                'expires_at' => $r['expires_at'] ? (string) $r['expires_at'] : null,
                'has_password' => !empty($r['password_hash']),
                'has_pending_activation' => empty($r['password_hash']) && !empty($r['activation_token']),
                'provider' => $r['provider'] ? (string) $r['provider'] : 'manual',
                'provider_subscription_id' => $r['provider_subscription_id'] ? (string) $r['provider_subscription_id'] : null,
                'plan' => $r['plan'] ? (string) $r['plan'] : null,
                'sub_status' => $r['sub_status'] ? (string) $r['sub_status'] : null,
                'current_period_end' => $r['current_period_end'] ? (string) $r['current_period_end'] : null,
            ];
        }, $accountsRows);

        $eventRows = $pdo->query(
            'SELECT id, provider, event_id, event_type, payload, processed_at
               FROM billing_webhook_events
              ORDER BY id DESC
              LIMIT 30'
        )->fetchAll(\PDO::FETCH_ASSOC);

        $events = array_map(static function (array $ev): array {
            $summaryEmail = '';
            $summaryPlan = '';
            $decoded = json_decode((string) ($ev['payload'] ?? ''), true);
            if (is_array($decoded)) {
                $summaryEmail = (string) (
                    $decoded['data']['custom_data']['tools_email']
                    ?? $decoded['data']['customer']['email']
                    ?? $decoded['payer_email']
                    ?? $decoded['payer']['email']
                    ?? $decoded['data']['attributes']['user_email']
                    ?? ''
                );
                $summaryPlan = (string) (
                    $decoded['data']['custom_data']['plan']
                    ?? $decoded['plan']
                    ?? ''
                );
            }
            return [
                'id' => (int) $ev['id'],
                'provider' => (string) $ev['provider'],
                'event_id' => (string) $ev['event_id'],
                'event_type' => (string) $ev['event_type'],
                'processed_at' => (string) $ev['processed_at'],
                'summary_email' => $summaryEmail,
                'summary_plan' => $summaryPlan,
            ];
        }, $eventRows);

        Response::ok([
            'stats' => [
                'total_accounts' => $totalAccounts,
                'active_accounts' => $activeAccounts,
                'paddle_active' => $paddleActive,
                'mercadopago_active' => $mpActive,
                'webhook_events_total' => $eventsTotal,
            ],
            'accounts' => $accounts,
            'events' => $events,
        ]);
    }

    /**
     * POST /tools/admin/billing/test-webhook
     * Simula y valida de punta a punta la vinculación Checkout <-> Webhook para Paddle y Mercado Pago.
     */
    public function testWebhook(Request $req): void
    {
        $pdo = Database::pdo();
        ToolsAuthController::ensureTables($pdo);
        BillingWebhookController::ensureTables($pdo);
        $settings = BillingWebhookController::getBillingSettings($pdo);

        $provider = strtolower(trim((string) $req->input('provider', 'paddle')));
        $plan = strtolower(trim((string) $req->input('plan', 'yearly'))) === 'monthly' ? 'monthly' : 'yearly';
        $eventKind = strtolower(trim((string) $req->input('event_kind', 'purchase'))) === 'cancel' ? 'cancel' : 'purchase';
        $mode = strtolower(trim((string) $req->input('mode', 'dry_run'))) === 'execute' ? 'execute' : 'dry_run';
        $email = strtolower(trim((string) $req->input('email', 'prueba.checkout@example.test')));
        $name = trim((string) $req->input('name', 'Pizzería Prueba Webhook')) ?: 'Pizzería Prueba Webhook';

        if (!in_array($provider, ['paddle', 'mercadopago'], true)) {
            Response::error('provider debe ser paddle o mercadopago', 422);
        }
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            Response::error('Ingresá un email válido para la simulación', 422);
        }

        if ($provider === 'paddle') {
            $configuredPriceId = $plan === 'yearly'
                ? ($settings['paddle_yearly_price_id'] ?: 'pri_demo_yearly')
                : ($settings['paddle_monthly_price_id'] ?: 'pri_demo_monthly');

            $samplePayload = [
                'event_id' => 'evt_sim_' . bin2hex(random_bytes(6)),
                'event_type' => $eventKind === 'cancel' ? 'subscription.canceled' : 'transaction.completed',
                'occurred_at' => gmdate('Y-m-d\TH:i:s\Z'),
                'data' => [
                    'id' => 'txn_sim_' . bin2hex(random_bytes(5)),
                    'subscription_id' => 'sub_sim_' . md5($email),
                    'customer_id' => 'ctm_sim_' . substr(md5($email), 0, 12),
                    'status' => $eventKind === 'cancel' ? 'canceled' : 'completed',
                    'custom_data' => [
                        'tools_email' => $email,
                        'tools_name' => $name,
                        'plan' => $plan,
                        'source' => 'pizzalog-tools',
                    ],
                    'items' => [
                        [
                            'quantity' => 1,
                            'price' => [
                                'id' => $configuredPriceId,
                                'billing_cycle' => ['interval' => $plan === 'yearly' ? 'year' : 'month', 'frequency' => 1],
                            ],
                        ],
                    ],
                ],
            ];
            $rawJson = (string) json_encode($samplePayload, JSON_UNESCAPED_UNICODE);
            $secret = trim((string) ($settings['paddle_webhook_secret'] ?? ''));
            $signatureOk = false;
            if ($secret !== '') {
                $ts = (string) time();
                $sigHeader = "ts={$ts};h1=" . hash_hmac('sha256', "{$ts}:{$rawJson}", $secret);
                $signatureOk = BillingWebhookController::verifyPaddleSignature($rawJson, $sigHeader, $secret);
            }

            $resolved = BillingWebhookController::resolvePaddleEvent($samplePayload, $settings);
            $provisionResult = null;
            if ($mode === 'execute' && $resolved['action'] === 'provision_or_renew') {
                $provisionResult = BillingWebhookController::provisionOrRenewToolsAccount([
                    'provider' => 'paddle',
                    'provider_subscription_id' => $resolved['sub_id'],
                    'provider_customer_id' => $resolved['customer_id'],
                    'email' => $resolved['email'],
                    'name' => $resolved['name'],
                    'plan' => $resolved['plan'],
                    'status' => $resolved['status'],
                    'period_end' => $resolved['period_end'],
                    'raw_event' => $rawJson,
                ], $pdo, false);
            }

            Response::ok([
                'provider' => 'paddle',
                'mode' => $mode,
                'signature_configured' => $secret !== '',
                'signature_verified' => $signatureOk,
                'resolved' => $resolved,
                'provisioned' => $provisionResult,
            ]);
        }

        // Mercado Pago simulation
        $configuredPlanId = $plan === 'yearly'
            ? ($settings['mercadopago_yearly_plan_id'] ?: 'mp_plan_demo_yearly')
            : ($settings['mercadopago_monthly_plan_id'] ?: 'mp_plan_demo_monthly');
        $simDataId = 'mp_sim_' . substr(md5($email . $plan), 0, 12);
        $sampleMpPayload = [
            'type' => 'subscription_preapproval',
            'action' => $eventKind === 'cancel' ? 'updated' : 'created',
            'data' => ['id' => $simDataId],
            'preapproval_plan_id' => $configuredPlanId,
            'payer_email' => $email,
            'payer_name' => $name,
            'status' => $eventKind === 'cancel' ? 'cancelled' : 'authorized',
            'reason' => 'Pizzalog Tools ' . ($plan === 'yearly' ? 'Anual' : 'Mensual'),
            'external_reference' => "tools:{$plan}:{$email}",
        ];
        $rawJson = (string) json_encode($sampleMpPayload, JSON_UNESCAPED_UNICODE);
        $mpSecret = trim((string) ($settings['mercadopago_webhook_secret'] ?? ''));
        $mpSigOk = false;
        if ($mpSecret !== '') {
            $ts = (string) time();
            $reqId = 'req-sim-001';
            $manifest = 'id:' . strtolower($simDataId) . ";request-id:{$reqId};ts:{$ts};";
            $v1 = hash_hmac('sha256', $manifest, $mpSecret);
            $mpSigOk = BillingWebhookController::verifyMercadoPagoSignature($simDataId, $reqId, "ts={$ts},v1={$v1}", $mpSecret);
        }

        $mpPlanInfo = BillingWebhookController::resolveMercadoPagoPlan($sampleMpPayload, $settings);
        $periodEnd = $mpPlanInfo['plan'] === 'yearly'
            ? date('Y-m-d H:i:s', strtotime('+1 year +3 days'))
            : date('Y-m-d H:i:s', strtotime('+1 month +3 days'));

        $provisionResult = null;
        if ($mode === 'execute' && $eventKind === 'purchase') {
            $provisionResult = BillingWebhookController::provisionOrRenewToolsAccount([
                'provider' => 'mercadopago',
                'provider_subscription_id' => $simDataId,
                'provider_customer_id' => null,
                'email' => $email,
                'name' => $name,
                'plan' => $mpPlanInfo['plan'],
                'status' => 'active',
                'period_end' => $periodEnd,
                'raw_event' => $rawJson,
            ], $pdo, false);
        }

        Response::ok([
            'provider' => 'mercadopago',
            'mode' => $mode,
            'signature_configured' => $mpSecret !== '',
            'signature_verified' => $mpSigOk,
            'access_token_configured' => trim((string) ($settings['mercadopago_access_token'] ?? '')) !== '',
            'resolved' => [
                'event_type' => 'subscription_preapproval',
                'email' => $email,
                'plan' => $mpPlanInfo['plan'],
                'matched_by' => $mpPlanInfo['matched_by'],
                'status' => $eventKind === 'cancel' ? 'cancelled' : 'active',
                'period_end' => $periodEnd,
                'action' => $eventKind === 'cancel' ? 'cancel' : 'provision_or_renew',
            ],
            'provisioned' => $provisionResult,
        ]);
    }

    /** POST /tools/admin/billing/resend-activation — Genera link de activación fresco y opcionalmente envía email. */
    public function resendActivation(Request $req): void
    {
        $pdo = Database::pdo();
        ToolsAuthController::ensureTables($pdo);
        BillingWebhookController::ensureTables($pdo);

        $accountId = (int) $req->input('account_id', 0);
        $sendEmail = (bool) $req->input('send_email', false);
        if ($accountId <= 0) {
            Response::error('account_id inválido', 422);
        }

        $stmt = $pdo->prepare('SELECT id, email, name FROM tools_accounts WHERE id = ? LIMIT 1');
        $stmt->execute([$accountId]);
        $acc = $stmt->fetch(\PDO::FETCH_ASSOC);
        if (!$acc) {
            Response::error('Cuenta de Tools no encontrada', 404);
        }

        $token = bin2hex(random_bytes(32));
        $expires = date('Y-m-d H:i:s', strtotime('+7 days'));
        $pdo->prepare('UPDATE tools_accounts SET activation_token = ?, activation_token_expires_at = ?, is_active = 1 WHERE id = ?')
            ->execute([$token, $expires, $accountId]);

        $settings = BillingWebhookController::getBillingSettings($pdo);
        $baseUrl = rtrim((string) ($settings['tools_public_url'] ?? 'https://tools.pizzalog.net'), '/');
        $link = "{$baseUrl}/?activate={$token}";

        $emailSent = false;
        if ($sendEmail) {
            $emailSent = Mailer::sendToolsActivation((string) $acc['email'], (string) ($acc['name'] ?? 'Cliente Pizzalog'), $link, 'Suscripción Activa');
        }

        Response::ok([
            'account_id' => $accountId,
            'email' => (string) $acc['email'],
            'activation_link' => $link,
            'email_sent' => $emailSent,
        ]);
    }

    /** POST /tools/admin/accounts — App administrator provisions a paid Tools account. */
    public function createAccount(Request $req): void
    {
        $email = strtolower(trim((string) $req->input('email', '')));
        $name = trim((string) $req->input('name', ''));
        $password = (string) $req->input('password', '');
        $environment = (string) $req->input('environment', 'production');
        $expiresAt = $req->input('expires_at');

        if (!in_array($environment, ['production', 'staging'], true)) {
            Response::error('Entorno de Tools inválido (debe ser production o staging)', 422);
        }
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
        ToolsAuthController::ensureTables($pdo);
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
