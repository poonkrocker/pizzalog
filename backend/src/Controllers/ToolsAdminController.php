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
        $host = trim((string) ($_SERVER['HTTP_HOST'] ?? ''));
        if ($host !== '' && !str_contains($host, 'tools.pizzalog.net') && !str_contains($host, 'tools-staging.pizzalog.net')) {
            $scheme = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 'https' : 'http';
            return "{$scheme}://{$host}";
        }
        $toolsCfg = (array) Config::get('tools', []);
        if ($env === 'staging' && str_contains($host, 'staging')) {
            return rtrim((string) ($toolsCfg['staging_api_url'] ?? 'https://api-staging.pizzalog.net'), '/');
        }
        return rtrim((string) ($toolsCfg['api_url'] ?? 'https://api.pizzalog.net'), '/');
    }

    private static function isHostPinnedToStaging(): bool
    {
        $toolsCfg = (array) Config::get('tools', []);
        $configuredEnv = strtolower(trim((string) (getenv('PIZZALOG_TOOLS_ENV') ?: ($toolsCfg['env'] ?? ''))));
        $host = strtolower(trim((string) ($_SERVER['HTTP_HOST'] ?? ($_SERVER['SERVER_NAME'] ?? ''))));
        $host = preg_replace('/:\d+$/', '', $host) ?? $host;

        return $configuredEnv === 'staging'
            || ($host !== '' && (
                str_contains($host, 'staging')
                || $host === 'localhost'
                || $host === '127.0.0.1'
                || str_ends_with($host, '.test')
                || str_ends_with($host, '.local')
            ));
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
        $secrets = BillingWebhookController::getPrivateSecrets($env, $pdo);
        $readiness = BillingWebhookController::computeProviderReadiness($s, $secrets, $env);
        $apiBase = self::detectApiBaseUrl($env);

        return [
            'environment' => $env,
            'can_switch_mode' => !self::isHostPinnedToStaging(),
            'environment_badge' => $env === 'staging' ? 'MODO PRUEBAS (SANDBOX / TEST)' : 'MODO PRODUCCIÓN (COBROS REALES)',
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
                'paddle_checkout_mode' => ($s['paddle_checkout_mode'] ?? 'overlay') === 'payment_link' ? 'payment_link' : 'overlay',
                'paddle_client_token' => $s['paddle_client_token'],
                'paddle_monthly_price_usd' => $s['paddle_monthly_price_usd'] ?: BillingWebhookController::DEFAULT_MONTHLY_PRICE_USD,
                'paddle_monthly_price_id' => $s['paddle_monthly_price_id'],
                'paddle_monthly_checkout_url' => $s['paddle_monthly_checkout_url'],
                'paddle_yearly_price_usd' => $s['paddle_yearly_price_usd'],
                'paddle_yearly_price_id' => $s['paddle_yearly_price_id'],
                'paddle_yearly_checkout_url' => $s['paddle_yearly_checkout_url'],
                'paddle_quarterly_price_usd' => $s['paddle_quarterly_price_usd'],
                'paddle_quarterly_price_id' => $s['paddle_quarterly_price_id'],
                'paddle_quarterly_checkout_url' => $s['paddle_quarterly_checkout_url'],
                'paddle_external_validated_at' => $s['paddle_external_validated_at'] ?: null,

                'mercadopago_enabled' => $s['mercadopago_enabled'] === '1',
                'mercadopago_monthly_price_ars' => $s['mercadopago_monthly_price_ars'],
                'mercadopago_monthly_url' => $s['mercadopago_monthly_url'],
                'mercadopago_monthly_plan_id' => $s['mercadopago_monthly_plan_id'],
                'mercadopago_yearly_price_ars' => $s['mercadopago_yearly_price_ars'],
                'mercadopago_yearly_url' => $s['mercadopago_yearly_url'],
                'mercadopago_yearly_plan_id' => $s['mercadopago_yearly_plan_id'],
                'mercadopago_quarterly_price_ars' => $s['mercadopago_quarterly_price_ars'],
                'mercadopago_quarterly_url' => $s['mercadopago_quarterly_url'],
                'mercadopago_quarterly_plan_id' => $s['mercadopago_quarterly_plan_id'],
                'mercadopago_external_validated_at' => $s['mercadopago_external_validated_at'] ?: null,

                'yearly_plan_enabled' => ($s['yearly_plan_enabled'] ?? '0') === '1',
                'quarterly_promo_enabled' => ($s['quarterly_promo_enabled'] ?? '0') === '1',
                'quarterly_promo_label' => $s['quarterly_promo_label'] ?: 'Promo Lanzamiento 3 Meses',
                'guarantee_days' => (string) ($s['guarantee_days'] ?? '7'),

                'tools_public_url' => $s['tools_public_url'],
                'whatsapp_phone' => $s['whatsapp_phone'],
                'support_email' => $s['support_email'],
            ],
            'server_secrets_status' => [
                'paddle_api_key_configured' => $secrets['paddle_api_key'] !== '',
                'paddle_api_key_masked' => BillingWebhookController::maskSecretPreview($secrets['paddle_api_key']),
                'paddle_api_key_source' => $secrets['sources']['paddle_api_key'] ?? 'none',
                'paddle_webhook_secret_configured' => $secrets['paddle_webhook_secret'] !== '',
                'paddle_webhook_secret_masked' => BillingWebhookController::maskSecretPreview($secrets['paddle_webhook_secret']),
                'paddle_webhook_secret_source' => $secrets['sources']['paddle_webhook_secret'] ?? 'none',
                'paddle_secret_env_valid' => $secrets['paddle_secret_env_valid'],
                'paddle_secret_env_error' => $secrets['paddle_secret_env_error'],

                'mp_access_token_configured' => $secrets['mercadopago_access_token'] !== '',
                'mp_access_token_masked' => BillingWebhookController::maskSecretPreview($secrets['mercadopago_access_token']),
                'mp_access_token_source' => $secrets['sources']['mercadopago_access_token'] ?? 'none',
                'mp_webhook_secret_configured' => $secrets['mercadopago_webhook_secret'] !== '',
                'mp_webhook_secret_masked' => BillingWebhookController::maskSecretPreview($secrets['mercadopago_webhook_secret']),
                'mp_webhook_secret_source' => $secrets['sources']['mercadopago_webhook_secret'] ?? 'none',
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
        $env = BillingWebhookController::resolveServerEnvironment(null, $pdo);
        Response::ok(self::buildConfigPayload($pdo, $env));
    }

    /** POST /tools/admin/billing/mode — Alterna entre Modo Pruebas (Sandbox aislado) y Modo Producción (Live). */
    public function setBillingMode(Request $req): void
    {
        $pdo = Database::pdo();
        $schemaStatus = BillingWebhookController::inspectSchemaStatus($pdo);
        if (!$schemaStatus['ready']) {
            Response::error('Primero aplicá la Migración 037 antes de cambiar de modo.', 409);
        }
        if (self::isHostPinnedToStaging()) {
            Response::error('Este servidor es una instalación dedicada de staging/pruebas y permanece fijo en modo Sandbox.', 422);
        }
        $targetMode = strtolower(trim((string) $req->input('mode', 'production')));
        if (!in_array($targetMode, ['staging', 'production'], true)) {
            Response::error('El modo debe ser staging (pruebas) o production (cobros reales)', 422);
        }
        $effectiveEnv = BillingWebhookController::setActiveBillingMode($pdo, $targetMode);
        $adminUserId = (int) ($req->auth['user_id'] ?? ($req->auth['sub'] ?? 0));
        error_log("[pizzalog-tools-admin] Active billing mode set to {$effectiveEnv} by admin_user_id={$adminUserId}");
        Response::ok(self::buildConfigPayload($pdo, $effectiveEnv));
    }

    /** POST /tools/admin/billing/migrate */
    public function migrateBillingSchema(Request $req): void
    {
        $pdo = Database::pdo();
        $env = BillingWebhookController::resolveServerEnvironment(null, $pdo);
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
     * Guarda toda la configuración de planes, links y secretos cifrados (AES-256-GCM) del modo activo.
     */
    public function saveBillingConfig(Request $req): void
    {
        $pdo = Database::pdo();
        $schemaStatus = BillingWebhookController::inspectSchemaStatus($pdo);
        if (!$schemaStatus['ready']) {
            Response::error('Primero aplicá la Migración 037 desde el botón superior antes de guardar.', 409);
        }

        $env = BillingWebhookController::resolveServerEnvironment(null, $pdo);
        $prev = BillingWebhookController::getBillingSettings($pdo, $env);

        $paddleCheckoutMode = ($req->input('paddle_checkout_mode', 'overlay') === 'payment_link') ? 'payment_link' : 'overlay';
        $paddleClientToken = trim((string) $req->input('paddle_client_token', ''));
        if ($paddleClientToken !== '') {
            if ($env === 'production' && str_starts_with($paddleClientToken, 'test_')) {
                Response::error('Estás en MODO PRODUCCIÓN: el Client-side Token de Paddle debe comenzar con live_... (cambiá a Modo Pruebas arriba si querés cargar claves test_...)', 422);
            }
            if ($env === 'staging' && str_starts_with($paddleClientToken, 'live_')) {
                Response::error('Estás en MODO PRUEBAS (SANDBOX): el Client-side Token debe comenzar con test_... (cambiá a Modo Producción arriba para claves live_...)', 422);
            }
            $expectedPrefix = $env === 'production' ? 'live_' : 'test_';
            if (!str_starts_with($paddleClientToken, $expectedPrefix) || strlen($paddleClientToken) < 12) {
                Response::error("El Client-side Token de Paddle debe comenzar con {$expectedPrefix}", 422);
            }
        }

        // Validar secretos entrantes (si se enviaron para actualizar) contra el modo activo antes de cifrarlos
        $incomingPaddleApiKey = trim((string) $req->input('paddle_api_key', ''));
        if ($incomingPaddleApiKey !== '') {
            if ($env === 'production' && (str_starts_with($incomingPaddleApiKey, 'pdl_sdbx_') || str_starts_with($incomingPaddleApiKey, 'test_'))) {
                Response::error('En MODO PRODUCCIÓN no podés guardar una API Key de Sandbox (pdl_sdbx_...). Usá una clave Live (pdl_live_...).', 422);
            }
            if ($env === 'staging' && (str_starts_with($incomingPaddleApiKey, 'pdl_live_') || str_starts_with($incomingPaddleApiKey, 'live_'))) {
                Response::error('En MODO PRUEBAS no podés guardar una API Key de Producción (pdl_live_...). Usá una clave Sandbox (pdl_sdbx_...).', 422);
            }
        }
        $incomingMpToken = trim((string) $req->input('mercadopago_access_token', ''));
        if ($incomingMpToken !== '' && $env === 'production' && str_starts_with($incomingMpToken, 'TEST-')) {
            Response::error('En MODO PRODUCCIÓN no podés guardar un Access Token TEST- de Mercado Pago. Usá tu credencial APP_USR-... de producción.', 422);
        }

        $validatePriceId = static function (string $val, string $label): string {
            $t = trim($val);
            if ($t !== '' && !preg_match('/^pri_[a-z0-9]{8,}$/i', $t)) {
                Response::error("El Price ID {$label} de Paddle debe tener formato pri_...", 422);
            }
            return $t;
        };

        $validatePositivePrice = static function ($raw, string $label, string $default = ''): string {
            $t = trim((string) $raw);
            if ($t === '') {
                return $default;
            }
            if (!is_numeric($t) || (float) $t <= 0) {
                Response::error("El precio de {$label} debe ser un número mayor a cero", 422);
            }
            return (string) round((float) $t, 2);
        };

        $validateUrl = static function (string $raw, string $label) use ($env): string {
            $t = trim($raw);
            if ($t !== '' && !BillingWebhookController::isPublicHttpsUrlValidForEnv($t, $env)) {
                Response::error("La URL de {$label} debe usar HTTPS válido para el entorno {$env}", 422);
            }
            return $t;
        };

        $paddleMonthlyPriceId = $validatePriceId((string) $req->input('paddle_monthly_price_id', ''), 'mensual');
        $paddleYearlyPriceId = $validatePriceId((string) $req->input('paddle_yearly_price_id', ''), 'anual');
        $paddleQuarterlyPriceId = $validatePriceId((string) $req->input('paddle_quarterly_price_id', ''), 'trimestral');

        $paddleMonthlyUrl = $validateUrl((string) $req->input('paddle_monthly_checkout_url', ''), 'Checkout Mensual Paddle');
        $paddleYearlyUrl = $validateUrl((string) $req->input('paddle_yearly_checkout_url', ''), 'Checkout Anual Paddle');
        $paddleQuarterlyUrl = $validateUrl((string) $req->input('paddle_quarterly_checkout_url', ''), 'Checkout Trimestral Paddle');

        $mpMonthlyUrl = $validateUrl((string) $req->input('mercadopago_monthly_url', ''), 'Suscripción Mensual Mercado Pago');
        $mpYearlyUrl = $validateUrl((string) $req->input('mercadopago_yearly_url', ''), 'Suscripción Anual Mercado Pago');
        $mpQuarterlyUrl = $validateUrl((string) $req->input('mercadopago_quarterly_url', ''), 'Suscripción Trimestral Mercado Pago');

        $resolveMpPlanId = static function (string $explicit, string $url, string $label): string {
            $id = trim($explicit);
            if ($id === '' && $url !== '') {
                $id = BillingWebhookController::extractMercadoPagoPlanId($url);
            }
            if ($id !== '' && !preg_match('/^[a-zA-Z0-9_-]{8,64}$/', $id)) {
                Response::error("El preapproval_plan_id {$label} de Mercado Pago no es válido", 422);
            }
            return $id;
        };

        $mpMonthlyPlanId = $resolveMpPlanId((string) $req->input('mercadopago_monthly_plan_id', ''), $mpMonthlyUrl, 'mensual');
        $mpYearlyPlanId = $resolveMpPlanId((string) $req->input('mercadopago_yearly_plan_id', ''), $mpYearlyUrl, 'anual');
        $mpQuarterlyPlanId = $resolveMpPlanId((string) $req->input('mercadopago_quarterly_plan_id', ''), $mpQuarterlyUrl, 'trimestral');

        $defaultToolsUrl = $env === 'staging' ? 'https://tools.pizzalog.net' : 'https://tools.pizzalog.net';
        $toolsPublicUrl = $validateUrl((string) $req->input('tools_public_url', $defaultToolsUrl), 'Pizzalog Tools');
        $supportEmail = trim((string) $req->input('support_email', 'soporte@pizzalog.net'));
        if ($supportEmail !== '' && !filter_var($supportEmail, FILTER_VALIDATE_EMAIL)) {
            Response::error('El email de soporte no es válido', 422);
        }

        $guaranteeDays = max(0, min(90, (int) $req->input('guarantee_days', 7)));

        $pairs = [
            'paddle_enabled' => $req->input('paddle_enabled', false) ? '1' : '0',
            'paddle_checkout_mode' => $paddleCheckoutMode,
            'paddle_client_token' => $paddleClientToken,
            'paddle_monthly_price_usd' => $validatePositivePrice($req->input('paddle_monthly_price_usd', '18.99'), 'Paddle Mensual USD', '18.99'),
            'paddle_monthly_price_id' => $paddleMonthlyPriceId,
            'paddle_monthly_checkout_url' => $paddleMonthlyUrl,
            'paddle_yearly_price_usd' => $validatePositivePrice($req->input('paddle_yearly_price_usd', ''), 'Paddle Anual USD'),
            'paddle_yearly_price_id' => $paddleYearlyPriceId,
            'paddle_yearly_checkout_url' => $paddleYearlyUrl,
            'paddle_quarterly_price_usd' => $validatePositivePrice($req->input('paddle_quarterly_price_usd', ''), 'Paddle Trimestral USD'),
            'paddle_quarterly_price_id' => $paddleQuarterlyPriceId,
            'paddle_quarterly_checkout_url' => $paddleQuarterlyUrl,

            'mercadopago_enabled' => $req->input('mercadopago_enabled', false) ? '1' : '0',
            'mercadopago_monthly_price_ars' => $validatePositivePrice($req->input('mercadopago_monthly_price_ars', ''), 'Mercado Pago Mensual ARS'),
            'mercadopago_monthly_url' => $mpMonthlyUrl,
            'mercadopago_monthly_plan_id' => $mpMonthlyPlanId,
            'mercadopago_yearly_price_ars' => $validatePositivePrice($req->input('mercadopago_yearly_price_ars', ''), 'Mercado Pago Anual ARS'),
            'mercadopago_yearly_url' => $mpYearlyUrl,
            'mercadopago_yearly_plan_id' => $mpYearlyPlanId,
            'mercadopago_quarterly_price_ars' => $validatePositivePrice($req->input('mercadopago_quarterly_price_ars', ''), 'Mercado Pago Trimestral ARS'),
            'mercadopago_quarterly_url' => $mpQuarterlyUrl,
            'mercadopago_quarterly_plan_id' => $mpQuarterlyPlanId,

            'yearly_plan_enabled' => $req->input('yearly_plan_enabled', false) ? '1' : '0',
            'quarterly_promo_enabled' => $req->input('quarterly_promo_enabled', false) ? '1' : '0',
            'quarterly_promo_label' => substr(trim((string) $req->input('quarterly_promo_label', 'Promo Lanzamiento 3 Meses')) ?: 'Promo Lanzamiento 3 Meses', 0, 80),
            'guarantee_days' => (string) $guaranteeDays,

            'tools_public_url' => rtrim($toolsPublicUrl ?: $defaultToolsUrl, '/'),
            'whatsapp_phone' => preg_replace('/[^0-9+]/', '', (string) $req->input('whatsapp_phone', '5491100000000')) ?: '5491100000000',
            'support_email' => $supportEmail ?: 'soporte@pizzalog.net',
        ];

        if ($prev['paddle_monthly_price_id'] !== $paddleMonthlyPriceId) {
            $pairs['paddle_external_validated_at'] = '';
        }
        if ($prev['mercadopago_monthly_plan_id'] !== $mpMonthlyPlanId) {
            $pairs['mercadopago_external_validated_at'] = '';
        }

        $secretMappings = [
            'paddle_api_key' => 'enc_paddle_api_key',
            'paddle_webhook_secret' => 'enc_paddle_webhook_secret',
            'mercadopago_access_token' => 'enc_mp_access_token',
            'mercadopago_webhook_secret' => 'enc_mp_webhook_secret',
        ];

        $pdo->beginTransaction();
        try {
            foreach ($pairs as $k => $v) {
                self::upsertSetting($pdo, $env, $k, $v);
            }
            foreach ($secretMappings as $inputKey => $dbKey) {
                $shouldClear = (bool) $req->input("clear_{$inputKey}", false);
                $incomingVal = trim((string) $req->input($inputKey, ''));
                if ($shouldClear) {
                    self::upsertSetting($pdo, $env, $dbKey, '');
                } elseif ($incomingVal !== '') {
                    self::upsertSetting($pdo, $env, $dbKey, BillingWebhookController::encryptSecret($incomingVal));
                }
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
        $env = BillingWebhookController::resolveServerEnvironment(null, $pdo);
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
              LIMIT 100'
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
              LIMIT 40'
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
            'schema_ready' => true,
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
     */
    public function testWebhook(Request $req): void
    {
        $pdo = Database::pdo();
        $env = BillingWebhookController::resolveServerEnvironment(null, $pdo);
        $settings = BillingWebhookController::getBillingSettings($pdo, $env);
        $secrets = BillingWebhookController::getPrivateSecrets($env, $pdo);

        $provider = strtolower(trim((string) $req->input('provider', 'paddle')));
        $cycle = strtolower(trim((string) $req->input('cycle', 'monthly')));
        if (!in_array($cycle, ['monthly', 'yearly', 'quarterly'], true)) {
            $cycle = 'monthly';
        }
        $eventKind = strtolower(trim((string) $req->input('event_kind', 'purchase')));
        if (!in_array($eventKind, ['purchase', 'cancel', 'refund'], true)) {
            $eventKind = 'purchase';
        }
        $mode = strtolower(trim((string) $req->input('mode', 'dry_run'))) === 'execute' ? 'execute' : 'dry_run';
        $email = strtolower(trim((string) $req->input('email', 'prueba.sandbox@example.test')));
        $name = trim((string) $req->input('name', 'Pizzería Prueba')) ?: 'Pizzería Prueba';

        if (!in_array($provider, ['paddle', 'mercadopago'], true)) {
            Response::error('provider debe ser paddle o mercadopago', 422);
        }
        if ($mode === 'execute' && $env === 'production') {
            Response::error('En MODO PRODUCCIÓN el probador opera en modo diagnóstico (dry_run) para no crear cuentas ficticias. Cambiá arriba a Modo Pruebas (Sandbox) si querés ejecutar altas simuladas.', 403);
        }
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            Response::error('Ingresá un email válido para la prueba', 422);
        }

        if ($provider === 'paddle') {
            $priceId = trim((string) ($settings["paddle_{$cycle}_price_id"] ?? ''));
            $secret = $secrets['paddle_webhook_secret'];
            $eventType = match ($eventKind) {
                'cancel' => 'subscription.canceled',
                'refund' => 'transaction.refunded',
                default => 'transaction.completed',
            };
            $samplePayload = [
                'event_id' => 'evt_diag_' . bin2hex(random_bytes(6)),
                'event_type' => $eventType,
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
            $statusOut = $priceId !== '' ? 'ready_for_external_test' : "missing_{$cycle}_price_id";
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
                'cycle' => $cycle,
                'mode' => $mode,
                'signature_configured' => $secret !== '',
                'signature_verified' => $sigOk,
                'configured_price_or_plan_id' => $priceId ?: null,
                'status' => $statusOut,
                'provisioned' => $provisioned,
            ]);
        }

        $mpPlanId = trim((string) ($settings["mercadopago_{$cycle}_plan_id"] ?? ''));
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
        $statusOut = $mpPlanId !== '' ? 'ready_for_external_test' : "missing_{$cycle}_plan_id";
        if ($mode === 'execute' && $env === 'staging' && $mpPlanId !== '' && $mpSigOk) {
            $mpStatus = match ($eventKind) {
                'cancel' => 'cancelled',
                'refund' => 'refunded',
                default => 'authorized',
            };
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
                    'status' => $mpStatus,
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
            'cycle' => $cycle,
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
        $env = BillingWebhookController::resolveServerEnvironment(null, $pdo);
        $summary = BillingWebhookController::reconcileSubscriptions($pdo, $env);
        $adminUserId = (int) ($req->auth['user_id'] ?? ($req->auth['sub'] ?? 0));
        error_log("[pizzalog-tools-admin] Reconcile executed env={$env} admin_user_id={$adminUserId} checked={$summary['checked']} updated={$summary['updated']}");
        Response::ok($summary);
    }

    /**
     * POST /tools/admin/billing/resend-activation
     * Genera enlace de activación para que el admin lo copie en 1 clic o lo envíe por email (nunca lo registra en logs).
     */
    public function resendActivation(Request $req): void
    {
        $pdo = Database::pdo();
        $env = BillingWebhookController::resolveServerEnvironment(null, $pdo);
        $accountId = (int) $req->input('account_id', 0);
        $sendEmail = (bool) $req->input('send_email', false);
        if ($accountId <= 0) {
            Response::error('account_id inválido', 422);
        }

        $stmt = $pdo->prepare('SELECT id, email, name FROM tools_accounts WHERE id = ? AND environment = ? LIMIT 1');
        $stmt->execute([$accountId, $env]);
        $acc = $stmt->fetch(\PDO::FETCH_ASSOC);
        if (!$acc) {
            Response::error('Cuenta de Tools no encontrada en este modo/entorno', 404);
        }

        $token = bin2hex(random_bytes(32));
        $expires = date('Y-m-d H:i:s', strtotime('+7 days'));
        $pdo->prepare('UPDATE tools_accounts SET activation_token = ?, activation_token_expires_at = ?, is_active = 1 WHERE id = ? AND environment = ?')
            ->execute([$token, $expires, $accountId, $env]);

        $settings = BillingWebhookController::getBillingSettings($pdo, $env);
        $baseUrl = rtrim((string) ($settings['tools_public_url'] ?? 'https://tools.pizzalog.net'), '/');
        $link = "{$baseUrl}/?activate={$token}";

        $emailSent = false;
        if ($sendEmail) {
            $emailSent = Mailer::sendToolsActivation((string) $acc['email'], (string) ($acc['name'] ?? 'Cliente Pizzalog'), $link, 'Suscripción Activa');
        }

        Response::ok([
            'account_id' => $accountId,
            'environment' => $env,
            'email' => (string) $acc['email'],
            'activation_link' => $link,
            'email_sent' => $emailSent,
        ]);
    }

    /**
     * POST /tools/admin/accounts/update
     * Permite activar/suspender una cuenta o modificar/extender su vencimiento desde el panel.
     */
    public function updateAccount(Request $req): void
    {
        $pdo = Database::pdo();
        $env = BillingWebhookController::resolveServerEnvironment(null, $pdo);
        $accountId = (int) $req->input('account_id', 0);
        if ($accountId <= 0) {
            Response::error('account_id inválido', 422);
        }

        $stmt = $pdo->prepare('SELECT id, email, is_active, expires_at FROM tools_accounts WHERE id = ? AND environment = ? LIMIT 1');
        $stmt->execute([$accountId, $env]);
        $acc = $stmt->fetch(\PDO::FETCH_ASSOC);
        if (!$acc) {
            Response::error('Cuenta no encontrada en este entorno', 404);
        }

        $newActive = $req->input('is_active') !== null ? ((bool) $req->input('is_active') ? 1 : 0) : (int) $acc['is_active'];
        $newExpires = $acc['expires_at'];

        $extendPreset = strtolower(trim((string) $req->input('extend_preset', '')));
        if ($extendPreset !== '') {
            $baseTs = (!empty($acc['expires_at']) && strtotime((string) $acc['expires_at']) > time())
                ? strtotime((string) $acc['expires_at'])
                : time();
            $newExpires = match ($extendPreset) {
                '30d', '1m' => date('Y-m-d H:i:s', strtotime('+1 month', $baseTs)),
                '90d', '3m' => date('Y-m-d H:i:s', strtotime('+3 months', $baseTs)),
                '1y' => date('Y-m-d H:i:s', strtotime('+1 year', $baseTs)),
                'unlimited' => null,
                default => $newExpires,
            };
        } elseif ($req->input('expires_at_Provided', false) || array_key_exists('expires_at', (array) $req->json())) {
            $rawExp = trim((string) $req->input('expires_at', ''));
            if ($rawExp === '') {
                $newExpires = null;
            } elseif (preg_match('/^\d{4}-\d{2}-\d{2}$/', $rawExp)) {
                $newExpires = "{$rawExp} 23:59:59";
            } else {
                $ts = strtotime($rawExp);
                if ($ts === false) {
                    Response::error('Formato de fecha de vencimiento inválido', 422);
                }
                $newExpires = date('Y-m-d H:i:s', $ts);
            }
        }

        $pdo->prepare('UPDATE tools_accounts SET is_active = ?, expires_at = ? WHERE id = ? AND environment = ?')
            ->execute([$newActive, $newExpires, $accountId, $env]);

        $adminUserId = (int) ($req->auth['user_id'] ?? ($req->auth['sub'] ?? 0));
        error_log("[pizzalog-tools-admin] Account updated account_id={$accountId} env={$env} active={$newActive} admin_user_id={$adminUserId}");

        Response::ok([
            'account_id' => $accountId,
            'is_active' => $newActive === 1,
            'expires_at' => $newExpires,
        ]);
    }

    /**
     * POST /tools/admin/accounts
     * Alta manual completa: permite definir contraseña directa O dejarla en blanco para generar link de activación (?activate=...),
     * y elegir duración rápida ('1m', '3m', '1y', 'unlimited') o fecha exacta.
     */
    public function createAccount(Request $req): void
    {
        $pdo = Database::pdo();
        $email = strtolower(trim((string) $req->input('email', '')));
        $name = trim((string) $req->input('name', ''));
        $password = (string) $req->input('password', '');
        $environment = BillingWebhookController::resolveServerEnvironment(null, $pdo);
        $duration = strtolower(trim((string) $req->input('duration', '')));
        $expiresAt = $req->input('expires_at');
        $sendEmail = (bool) $req->input('send_email', false);

        if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($email) > 190) {
            Response::error('Ingresá un email válido', 422);
        }
        if ($name === '' || strlen($name) > 120) {
            Response::error('El nombre es obligatorio (máximo 120 caracteres)', 422);
        }
        if ($password !== '' && (strlen($password) < 12 || strlen($password) > 1024)) {
            Response::error('Si definís contraseña inicial, debe tener entre 12 y 1024 caracteres (o dejala vacía para enviar link de activación)', 422);
        }

        if ($duration !== '') {
            $expiresAt = match ($duration) {
                '1m' => date('Y-m-d H:i:s', strtotime('+1 month')),
                '3m' => date('Y-m-d H:i:s', strtotime('+3 months')),
                '1y' => date('Y-m-d H:i:s', strtotime('+1 year')),
                default => null,
            };
        } elseif ($expiresAt !== null && $expiresAt !== '') {
            $rawExp = trim((string) $expiresAt);
            if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $rawExp)) {
                $expiresAt = "{$rawExp} 23:59:59";
            } else {
                $date = \DateTimeImmutable::createFromFormat('Y-m-d H:i:s', $rawExp);
                if (!$date || $date->format('Y-m-d H:i:s') !== $rawExp) {
                    Response::error('expires_at debe tener formato YYYY-MM-DD o YYYY-MM-DD HH:MM:SS', 422);
                }
                $expiresAt = $date->format('Y-m-d H:i:s');
            }
        } else {
            $expiresAt = null;
        }

        $driver = (string) $pdo->getAttribute(\PDO::ATTR_DRIVER_NAME);
        $hash = $password !== '' ? password_hash($password, PASSWORD_DEFAULT) : null;
        $actToken = $password === '' ? bin2hex(random_bytes(32)) : null;
        $actExpires = $actToken !== null ? date('Y-m-d H:i:s', strtotime('+7 days')) : null;

        try {
            if ($driver === 'sqlite') {
                $stmt = $pdo->prepare(
                    'INSERT INTO tools_accounts (email, environment, name, password_hash, activation_token, activation_token_expires_at, is_active, expires_at)
                     VALUES (?, ?, ?, ?, ?, ?, 1, ?)
                     ON CONFLICT(email, environment) DO UPDATE SET
                        name = excluded.name,
                        password_hash = COALESCE(excluded.password_hash, tools_accounts.password_hash),
                        activation_token = excluded.activation_token,
                        activation_token_expires_at = excluded.activation_token_expires_at,
                        is_active = 1,
                        expires_at = excluded.expires_at'
                );
            } else {
                $stmt = $pdo->prepare(
                    'INSERT INTO tools_accounts (email, environment, name, password_hash, activation_token, activation_token_expires_at, is_active, expires_at)
                     VALUES (?, ?, ?, ?, ?, ?, 1, ?)
                     ON DUPLICATE KEY UPDATE
                        name = VALUES(name),
                        password_hash = COALESCE(VALUES(password_hash), password_hash),
                        activation_token = VALUES(activation_token),
                        activation_token_expires_at = VALUES(activation_token_expires_at),
                        is_active = 1,
                        expires_at = VALUES(expires_at)'
                );
            }
            $stmt->execute([$email, $environment, $name, $hash, $actToken, $actExpires, $expiresAt]);
        } catch (\PDOException $e) {
            Response::error('No se pudo crear la cuenta de Tools', 500);
        }

        $activationLink = null;
        $emailSent = false;
        if ($actToken !== null) {
            $settings = BillingWebhookController::getBillingSettings($pdo, $environment);
            $baseUrl = rtrim((string) ($settings['tools_public_url'] ?? 'https://tools.pizzalog.net'), '/');
            $activationLink = "{$baseUrl}/?activate={$actToken}";
            if ($sendEmail) {
                $emailSent = Mailer::sendToolsActivation($email, $name, $activationLink, 'Acceso Habilitado');
            }
        }

        Response::ok([
            'activated' => true,
            'email' => $email,
            'environment' => $environment,
            'expires_at' => $expiresAt,
            'activation_link' => $activationLink,
            'email_sent' => $emailSent,
        ]);
    }
}
